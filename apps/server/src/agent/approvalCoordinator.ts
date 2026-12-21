import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentToolSource,
  ApprovalDecision,
  ApprovalRiskLevel,
  GenerateSSEEvent,
  PendingApprovalSnapshot,
} from '@snapbuild/shared';
import { createGenerationStep } from '../db/repositories.js';

export const APPROVAL_TIMEOUT_MS = 120_000;

interface PendingApprovalEntry {
  approvalId: string;
  runId: string;
  sessionId: string;
  stepIndex: number;
  callId: string;
  toolSource: AgentToolSource;
  toolName: string;
  title: string;
  summary: string;
  riskLevel: ApprovalRiskLevel;
  argsPreview: Record<string, unknown>;
  codePreview?: string;
  expiresAt: number;
  trustKey: string;
  settle: (outcome: { decision: ApprovalDecision; reason?: string }) => void;
}

export interface RequestApprovalParams {
  db: DatabaseSync;
  sessionId: string;
  runId: string;
  stepIndex: number;
  callId: string;
  toolSource: AgentToolSource;
  toolName: string;
  trustKey: string;
  title: string;
  summary: string;
  riskLevel: ApprovalRiskLevel;
  argsPreview: Record<string, unknown>;
  codePreview?: string;
  signal: AbortSignal;
  emit: (event: GenerateSSEEvent) => Promise<void> | void;
}

export interface RequestApprovalOutcome {
  decision: ApprovalDecision;
  reason?: string;
  approvalId: string | null;
  cachedTrust: boolean;
}

function formatApprovalStepSummary(
  decision: ApprovalDecision,
  title: string,
  reason?: string,
): string {
  switch (decision) {
    case 'approve_once':
      return `人工批准（单次）：${title}`;
    case 'approve_session':
      return `人工批准（本会话信任）：${title}`;
    case 'reject':
      return reason ? `人工拒绝（${reason}）：${title}` : `人工拒绝执行：${title}`;
    case 'timeout':
      return `人工审批超时（120秒未响应）：${title}`;
    case 'aborted':
      return `人工审批已随任务中止：${title}`;
  }
}

class ApprovalCoordinator {
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly sessionTrustedKeys = new Map<string, Set<string>>();

  isTrusted(sessionId: string, trustKey: string): boolean {
    return this.sessionTrustedKeys.get(sessionId)?.has(trustKey) ?? false;
  }

  getPendingForRun(runId: string): PendingApprovalSnapshot | null {
    for (const entry of this.pendingApprovals.values()) {
      if (entry.runId === runId) {
        return {
          runId: entry.runId,
          approvalId: entry.approvalId,
          stepIndex: entry.stepIndex,
          callId: entry.callId,
          toolSource: entry.toolSource,
          toolName: entry.toolName,
          title: entry.title,
          summary: entry.summary,
          riskLevel: entry.riskLevel,
          argsPreview: { ...entry.argsPreview },
          ...(entry.codePreview ? { codePreview: entry.codePreview } : {}),
          expiresAt: entry.expiresAt,
        };
      }
    }
    return null;
  }

  clearSessionTrust(sessionId: string): void {
    this.sessionTrustedKeys.delete(sessionId);
    for (const [approvalId, entry] of Array.from(this.pendingApprovals.entries())) {
      if (entry.sessionId === sessionId) {
        this.pendingApprovals.delete(approvalId);
        entry.settle({ decision: 'aborted', reason: '会话已被删除' });
      }
    }
  }

  submitDecision(
    runId: string,
    approvalId: string,
    decision: 'approve_once' | 'approve_session' | 'reject',
    reason?: string,
  ): 'ok' | 'not_found' {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry || entry.runId !== runId) {
      return 'not_found';
    }
    this.pendingApprovals.delete(approvalId);
    entry.settle({ decision, reason: reason?.trim() || undefined });
    return 'ok';
  }

  async requestApproval(params: RequestApprovalParams): Promise<RequestApprovalOutcome> {
    if (this.isTrusted(params.sessionId, params.trustKey)) {
      return {
        decision: 'approve_session',
        approvalId: null,
        cachedTrust: true,
      };
    }

    if (params.signal.aborted) {
      return {
        decision: 'aborted',
        reason: '生成任务已中止',
        approvalId: null,
        cachedTrust: false,
      };
    }

    const approvalId = crypto.randomUUID();
    const startedAt = Date.now();
    const expiresAt = startedAt + APPROVAL_TIMEOUT_MS;

    let cleanupAndResolve!: (res: { decision: ApprovalDecision; reason?: string }) => void;
    const pendingPromise = new Promise<{ decision: ApprovalDecision; reason?: string }>((resolve) => {
      let settled = false;

      cleanupAndResolve = (res: { decision: ApprovalDecision; reason?: string }) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        params.signal.removeEventListener('abort', onAbort);
        this.pendingApprovals.delete(approvalId);
        resolve(res);
      };

      const onAbort = () => {
        cleanupAndResolve({ decision: 'aborted', reason: '客户端已断开或中止任务' });
      };

      const timer = setTimeout(() => {
        cleanupAndResolve({ decision: 'timeout', reason: '等待人工审批超过 120 秒自动超时' });
      }, APPROVAL_TIMEOUT_MS);

      params.signal.addEventListener('abort', onAbort, { once: true });

      // 先登记待审批快照再发出 approval_required，避免重连查询 active-run 或快速提交时产生竞态窗口
      this.pendingApprovals.set(approvalId, {
        approvalId,
        runId: params.runId,
        sessionId: params.sessionId,
        stepIndex: params.stepIndex,
        callId: params.callId,
        toolSource: params.toolSource,
        toolName: params.toolName,
        title: params.title,
        summary: params.summary,
        riskLevel: params.riskLevel,
        argsPreview: params.argsPreview,
        ...(params.codePreview ? { codePreview: params.codePreview } : {}),
        expiresAt,
        trustKey: params.trustKey,
        settle: cleanupAndResolve,
      });

      if (params.signal.aborted) {
        onAbort();
      }
    });

    try {
      await params.emit({
        event: 'approval_required',
        data: {
          runId: params.runId,
          approvalId,
          stepIndex: params.stepIndex,
          callId: params.callId,
          toolSource: params.toolSource,
          toolName: params.toolName,
          title: params.title,
          summary: params.summary,
          riskLevel: params.riskLevel,
          argsPreview: params.argsPreview,
          ...(params.codePreview ? { codePreview: params.codePreview } : {}),
          expiresAt,
        },
      });
    } catch (err) {
      cleanupAndResolve({ decision: 'aborted', reason: '推送审批事件失败' });
      throw err;
    }

    const outcome = await pendingPromise;

    if (outcome.decision === 'approve_session') {
      let trustedSet = this.sessionTrustedKeys.get(params.sessionId);
      if (!trustedSet) {
        trustedSet = new Set<string>();
        this.sessionTrustedKeys.set(params.sessionId, trustedSet);
      }
      trustedSet.add(params.trustKey);
    }

    const durationMs = Date.now() - startedAt;
    const isError =
      outcome.decision === 'reject' ||
      outcome.decision === 'timeout' ||
      outcome.decision === 'aborted';

    try {
      createGenerationStep(params.db, {
        runId: params.runId,
        stepIndex: params.stepIndex,
        callId: params.callId,
        kind: 'approval',
        toolName: params.toolName,
        toolSource: params.toolSource,
        argsPreview: {
          ...params.argsPreview,
          approvalId,
          decision: outcome.decision,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        },
        resultSummary: formatApprovalStepSummary(outcome.decision, params.title, outcome.reason),
        isError,
        durationMs,
      });
    } catch (err) {
      console.warn('[approval] 写入审批步骤记录失败:', err instanceof Error ? err.message : err);
    }

    try {
      await params.emit({
        event: 'approval_resolved',
        data: {
          runId: params.runId,
          approvalId,
          callId: params.callId,
          decision: outcome.decision,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        },
      });
    } catch {
      // 忽略客户端已断连时的写流失败
    }

    return {
      decision: outcome.decision,
      reason: outcome.reason,
      approvalId,
      cachedTrust: false,
    };
  }
}

export const approvalCoordinator = new ApprovalCoordinator();
