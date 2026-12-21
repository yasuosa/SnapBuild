import type {
  ActiveRunSnapshot,
  AgentMode,
  GenerateSSEEvent,
  GenerationRunStatus,
} from '@snapbuild/shared';
import { approvalCoordinator } from '../agent/approvalCoordinator.js';
import { questionCoordinator } from '../agent/questionCoordinator.js';
import { AppError } from '../utils/httpError.js';

export const MAX_ACTIVE_RUNS_PER_OWNER = 2;
const MAX_BUFFERED_EVENTS = 2000;
const FINISHED_RUN_RETENTION_MS = 5 * 60 * 1000;
const RECENT_FINISHED_DISCOVERY_MS = 60 * 1000;

const EVICTABLE_DELTA_EVENTS = new Set<GenerateSSEEvent['event']>([
  'reasoning_delta',
  'text_delta',
  'file_delta',
]);

export interface BufferedRunEvent {
  seq: number;
  event: GenerateSSEEvent;
}

export type RunEventSubscriber = (item: BufferedRunEvent) => void;
export type RunFinishListener = (status: GenerationRunStatus) => void;

export interface RegisterRunMeta {
  runId: string;
  sessionId: string;
  ownerId: string;
  messageId: string;
  mode: AgentMode;
  providerId: string;
  model: string;
  isByok: boolean;
  abortController: AbortController;
  startedAt?: number;
}

export interface ManagedRun {
  runId: string;
  sessionId: string;
  ownerId: string;
  messageId: string;
  mode: AgentMode;
  providerId: string;
  model: string;
  isByok: boolean;
  abortController: AbortController;
  startedAt: number;
  status: GenerationRunStatus;
  seq: number;
  events: BufferedRunEvent[];
  subscribers: Set<RunEventSubscriber>;
  finishListeners: Set<RunFinishListener>;
  finishedAt: number | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

export interface SubscribeRunResult {
  snapshot: ActiveRunSnapshot;
  alreadyFinished: boolean;
  unsubscribe: () => void;
}

/**
 * 进程内后台 Run 事件总线与断线续传注册表：
 * - 将生成任务执行生命周期与单次 HTTP SSE 连接彻底解耦，客户端刷新或网络抖动不中断后台生成；
 * - 维护递增 seq 环形事件缓冲（上限 2000 条，溢出时优先淘汰高频 delta 保留关键结构化事件）；
 * - 强制执行单 owner 最多 2 个并发后台任务的安全红线。
 */
class ActiveRunRegistry {
  private readonly runs = new Map<string, ManagedRun>();
  private readonly sessionToRunId = new Map<string, string>();

  private toSnapshot(run: ManagedRun): ActiveRunSnapshot {
    const isRunning = run.status === 'running';
    return {
      runId: run.runId,
      sessionId: run.sessionId,
      messageId: run.messageId,
      mode: run.mode,
      providerId: run.providerId,
      model: run.model,
      status: run.status,
      lastSeq: run.seq,
      startedAt: run.startedAt,
      isByok: run.isByok,
      pendingApproval: isRunning ? approvalCoordinator.getPendingForRun(run.runId) : null,
      pendingQuestion: isRunning ? questionCoordinator.getPendingForRun(run.runId) : null,
    };
  }

  countActiveRunsForOwner(ownerId: string): number {
    let count = 0;
    for (const run of this.runs.values()) {
      if (run.ownerId === ownerId && run.status === 'running') {
        count += 1;
      }
    }
    return count;
  }

  registerRun(meta: RegisterRunMeta): ManagedRun {
    const activeCount = this.countActiveRunsForOwner(meta.ownerId);
    if (activeCount >= MAX_ACTIVE_RUNS_PER_OWNER) {
      throw new AppError(
        429,
        'TOO_MANY_ACTIVE_RUNS',
        `当前已有 ${MAX_ACTIVE_RUNS_PER_OWNER} 个正在运行的后台生成任务，请等待任一任务完成或手动取消后再发起新任务`,
      );
    }

    const managed: ManagedRun = {
      runId: meta.runId,
      sessionId: meta.sessionId,
      ownerId: meta.ownerId,
      messageId: meta.messageId,
      mode: meta.mode,
      providerId: meta.providerId,
      model: meta.model,
      isByok: meta.isByok,
      abortController: meta.abortController,
      startedAt: meta.startedAt ?? Date.now(),
      status: 'running',
      seq: 0,
      events: [],
      subscribers: new Set(),
      finishListeners: new Set(),
      finishedAt: null,
      cleanupTimer: null,
    };

    this.runs.set(meta.runId, managed);
    this.sessionToRunId.set(meta.sessionId, meta.runId);
    return managed;
  }

  publish(runId: string, event: GenerateSSEEvent): BufferedRunEvent | null {
    const run = this.runs.get(runId);
    if (!run) {
      return null;
    }

    // 收到 run_started 时回填实际落库的 messageId 与可能降级后的 mode
    if (event.event === 'run_started') {
      if (event.data.messageId) {
        run.messageId = event.data.messageId;
      }
      if (event.data.mode) {
        run.mode = event.data.mode;
      }
      if (typeof event.data.isByok === 'boolean') {
        run.isByok = event.data.isByok;
      }
    }

    run.seq += 1;
    const item: BufferedRunEvent = { seq: run.seq, event };

    if (run.events.length >= MAX_BUFFERED_EVENTS) {
      const evictIdx = run.events.findIndex((entry) =>
        EVICTABLE_DELTA_EVENTS.has(entry.event.event),
      );
      if (evictIdx !== -1) {
        run.events.splice(evictIdx, 1);
      } else {
        run.events.shift();
      }
    }
    run.events.push(item);

    for (const subscriber of Array.from(run.subscribers)) {
      try {
        subscriber(item);
      } catch {
        // 单个订阅者写流异常不得影响后台任务或其他订阅连接
      }
    }

    return item;
  }

  markFinished(runId: string, status: Exclude<GenerationRunStatus, 'running'>): void {
    const run = this.runs.get(runId);
    if (!run) {
      return;
    }
    if (run.status !== 'running') {
      return;
    }

    run.status = status;
    run.finishedAt = Date.now();

    for (const onFinish of Array.from(run.finishListeners)) {
      try {
        onFinish(status);
      } catch {
        // 忽略订阅者清理回调异常
      }
    }
    run.subscribers.clear();
    run.finishListeners.clear();

    if (run.cleanupTimer) {
      clearTimeout(run.cleanupTimer);
    }
    run.cleanupTimer = setTimeout(() => {
      this.runs.delete(runId);
      if (this.sessionToRunId.get(run.sessionId) === runId) {
        this.sessionToRunId.delete(run.sessionId);
      }
    }, FINISHED_RUN_RETENTION_MS);
    run.cleanupTimer.unref?.();
  }

  subscribe(
    runId: string,
    ownerId: string,
    afterSeq: number,
    listener: RunEventSubscriber,
    onFinish?: RunFinishListener,
  ): SubscribeRunResult {
    const run = this.runs.get(runId);
    if (!run) {
      throw new AppError(404, 'RUN_NOT_FOUND', '后台运行任务不存在或已过期');
    }
    if (run.ownerId !== ownerId) {
      throw new AppError(403, 'RUN_FORBIDDEN', '无权访问其他用户的运行任务');
    }

    const safeAfterSeq = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
    for (const item of run.events) {
      if (item.seq > safeAfterSeq) {
        listener(item);
      }
    }

    if (run.status !== 'running') {
      return {
        snapshot: this.toSnapshot(run),
        alreadyFinished: true,
        unsubscribe: () => {},
      };
    }

    run.subscribers.add(listener);
    if (onFinish) {
      run.finishListeners.add(onFinish);
    }

    return {
      snapshot: this.toSnapshot(run),
      alreadyFinished: false,
      unsubscribe: () => {
        run.subscribers.delete(listener);
        if (onFinish) {
          run.finishListeners.delete(onFinish);
        }
      },
    };
  }

  getActiveRunForSession(sessionId: string, ownerId: string): ActiveRunSnapshot | null {
    const runId = this.sessionToRunId.get(sessionId);
    if (!runId) {
      return null;
    }
    const run = this.runs.get(runId);
    if (!run || run.ownerId !== ownerId) {
      return null;
    }
    if (run.status === 'running') {
      return this.toSnapshot(run);
    }
    if (
      run.finishedAt !== null &&
      Date.now() - run.finishedAt <= RECENT_FINISHED_DISCOVERY_MS
    ) {
      return this.toSnapshot(run);
    }
    return null;
  }

  getRun(runId: string): ManagedRun | null {
    return this.runs.get(runId) ?? null;
  }

  cancelRun(runId: string, ownerId: string): boolean {
    const run = this.runs.get(runId);
    if (!run) {
      throw new AppError(404, 'RUN_NOT_FOUND', '后台运行任务不存在或已过期');
    }
    if (run.ownerId !== ownerId) {
      throw new AppError(403, 'RUN_FORBIDDEN', '无权取消其他用户的运行任务');
    }
    if (run.status !== 'running' || run.abortController.signal.aborted) {
      return false;
    }
    run.abortController.abort('user_cancelled');
    return true;
  }

  cancelActiveRunForSession(
    sessionId: string,
    reason = 'session_deleted',
    expectedOwnerId?: string,
  ): boolean {
    const runId = this.sessionToRunId.get(sessionId);
    if (!runId) {
      return false;
    }
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') {
      return false;
    }
    if (expectedOwnerId && run.ownerId !== expectedOwnerId) {
      throw new AppError(403, 'RUN_FORBIDDEN', '无权取消其他用户的运行任务');
    }
    if (run.abortController.signal.aborted) {
      return false;
    }
    run.abortController.abort(reason);
    return true;
  }

  /**
   * 账号级批量中止运行中的后台生成任务（用于管理员封禁/踢出用户时即时止损，避免继续消耗模型额度）。
   */
  cancelActiveRunsForOwner(ownerId: string, reason = 'owner_revoked'): number {
    let cancelled = 0;
    for (const run of this.runs.values()) {
      if (run.ownerId === ownerId && run.status === 'running' && !run.abortController.signal.aborted) {
        run.abortController.abort(reason);
        cancelled += 1;
      }
    }
    return cancelled;
  }
}

export const activeRunRegistry = new ActiveRunRegistry();
