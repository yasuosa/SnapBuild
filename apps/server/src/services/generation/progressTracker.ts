import crypto from 'node:crypto';
import type { AgentRunCheckpoint, AgentTaskItem } from '@snapbuild/shared';
import { MAX_CONTINUATION_DEPTH } from '../../db/repositories.js';

export function computeWorkspaceHash(fileMap: Map<string, string>): string {
  const hash = crypto.createHash('sha256');
  const sortedPaths = Array.from(fileMap.keys()).sort((a, b) => a.localeCompare(b));
  for (const filePath of sortedPaths) {
    hash.update(filePath);
    hash.update('\0');
    hash.update(fileMap.get(filePath) ?? '');
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function computeVerifyErrorHash(errors: string[]): string | null {
  const normalized = errors
    .slice(0, 8)
    .map((e) => e.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort()
    .join('\n');
  if (!normalized) {
    return null;
  }
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

export interface StepProgressSignals {
  /** 本步是否首次加载了尚未加载过的新 Skill（同一 Skill 重复加载不计入进展） */
  loadedNewSkill?: boolean;
  /** 本步是否通过了 verify_build 编译预检 */
  verifyPassed?: boolean;
  /** 本步是否执行了需求澄清反问（ask_user_question） */
  executedQuestion?: boolean;
  /** 本步是否成功生成或检索落盘了新的图片素材 */
  generatedMedia?: boolean;
  /** 本步是否执行了真实调试/验证/环境排查动作（inspect_preview / run_command / web_search / fetch_url） */
  ranDiagnosticTool?: boolean;
  /** 本步调试/验证动作的稳定签名，用于区分“递进排查”与“原地重复打转” */
  diagnosticActionSignature?: string | null;
}

const MAX_CONSECUTIVE_DIAGNOSTIC_ONLY_STEPS = 10;
const SAME_DIAGNOSTIC_ACTION_STREAK_LIMIT = 3;

function getTaskStatusRank(status: AgentTaskItem['status']): number {
  if (status === 'completed') return 2;
  if (status === 'in_progress') return 1;
  return 0;
}

function buildTaskRankMap(tasks: AgentTaskItem[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tasks) {
    const key = t.id || t.title;
    const rank = getTaskStatusRank(t.status);
    const prev = map.get(key);
    if (prev === undefined || rank > prev) {
      map.set(key, rank);
    }
  }
  return map;
}

/**
 * 追踪 Agent 多步执行期间的任务清单、构建校验状态、工作区哈希变化与打转指纹，
 * 驱动事中节奏纠偏、恶性打转熔断、同 Run 有界自动续跑与结构化断点保存。
 */
export class ProgressTracker {
  latestTasks: AgentTaskItem[] = [];
  lastVerifyOk: boolean | null = null;
  lastVerifyErrors: string[] = [];
  lastWorkspaceHash: string;
  noProgressSteps = 0;
  lastVerifyErrorHash: string | null = null;
  sameVerifyErrorStreak = 0;
  stuckNudgeInjected = false;
  stuckNudgeSource: 'verify' | 'no_progress' | null = null;

  private lastCompletedTaskCount = 0;
  private lastTaskRankMap = new Map<string, number>();
  private stageStartWorkspaceHash: string;
  private stageStartCompletedTaskCount = 0;
  private stageVerifyImproved = false;
  private stageDiagnosticAdvanced = false;
  private prevVerifyErrorCount: number | null = null;
  private consecutiveDiagnosticOnlySteps = 0;
  private lastDiagnosticActionHash: string | null = null;
  private sameDiagnosticActionStreak = 0;

  constructor(initialFileMap: Map<string, string>) {
    this.lastWorkspaceHash = computeWorkspaceHash(initialFileMap);
    this.stageStartWorkspaceHash = this.lastWorkspaceHash;
  }

  updateTasks(tasks: AgentTaskItem[]): void {
    this.latestTasks = tasks.map((t) => ({
      id: String(t.id),
      title: String(t.title),
      status: t.status,
    }));
  }

  recordVerifyResult(ok: boolean, errors: string[]): { hitSameErrorFingerprint: boolean } {
    this.lastVerifyOk = ok;
    this.lastVerifyErrors = errors
      .map((e) => String(e).trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 8);

    if (ok) {
      if (this.prevVerifyErrorCount !== null && this.prevVerifyErrorCount > 0) {
        this.stageVerifyImproved = true;
      }
      this.prevVerifyErrorCount = 0;
      this.lastVerifyErrorHash = null;
      this.sameVerifyErrorStreak = 0;
      return { hitSameErrorFingerprint: false };
    }

    const errHash = computeVerifyErrorHash(
      this.lastVerifyErrors.length > 0 ? this.lastVerifyErrors : ['verify_failed_empty'],
    );
    let hitSameErrorFingerprint = false;
    if (errHash && errHash === this.lastVerifyErrorHash) {
      this.sameVerifyErrorStreak += 1;
      hitSameErrorFingerprint = this.sameVerifyErrorStreak >= 2;
    } else {
      this.lastVerifyErrorHash = errHash;
      this.sameVerifyErrorStreak = errHash ? 1 : 0;
    }

    if (
      this.prevVerifyErrorCount !== null &&
      this.lastVerifyErrors.length < this.prevVerifyErrorCount
    ) {
      this.stageVerifyImproved = true;
    }
    this.prevVerifyErrorCount = this.lastVerifyErrors.length;
    return { hitSameErrorFingerprint };
  }

  getCompletedTasks(): AgentTaskItem[] {
    return this.latestTasks.filter((t) => t.status === 'completed');
  }

  getRemainingTasks(): AgentTaskItem[] {
    return this.latestTasks.filter((t) => t.status !== 'completed');
  }

  hasUnfinishedTasks(): boolean {
    return this.latestTasks.some((t) => t.status === 'pending' || t.status === 'in_progress');
  }

  clearStuckNudge(source: 'verify' | 'no_progress' | 'all' = 'all'): void {
    if (source === 'all' || this.stuckNudgeSource === source) {
      this.stuckNudgeInjected = false;
      this.stuckNudgeSource = null;
    }
  }

  recordStepEnd(
    currentFileMap: Map<string, string>,
    signals: StepProgressSignals = {},
  ): {
    madeProgress: boolean;
    workspaceChanged: boolean;
    completedTaskCount: number;
    taskStateAdvanced: boolean;
  } {
    const nextHash = computeWorkspaceHash(currentFileMap);
    const workspaceChanged = nextHash !== this.lastWorkspaceHash;
    const completedTaskCount = this.getCompletedTasks().length;
    const taskCompletedAdvanced = completedTaskCount > this.lastCompletedTaskCount;

    // 单调正向任务推进：首次建立任务清单，或任一已有任务状态单调升阶（pending -> in_progress -> completed）
    // 防止模型反复提交相同任务表或来回切换状态绕过停滞检测
    const nextTaskRankMap = buildTaskRankMap(this.latestTasks);
    let taskStateAdvanced = taskCompletedAdvanced;
    if (!taskStateAdvanced && nextTaskRankMap.size > 0) {
      if (this.lastTaskRankMap.size === 0) {
        taskStateAdvanced = true;
      } else {
        for (const [key, rank] of nextTaskRankMap.entries()) {
          const prevRank = this.lastTaskRankMap.get(key);
          if (prevRank !== undefined && rank > prevRank) {
            taskStateAdvanced = true;
            break;
          }
        }
      }
    }

    this.lastWorkspaceHash = nextHash;
    this.lastCompletedTaskCount = completedTaskCount;
    this.lastTaskRankMap = nextTaskRankMap;

    const coreProgress =
      workspaceChanged ||
      taskStateAdvanced ||
      Boolean(signals.loadedNewSkill) ||
      Boolean(signals.verifyPassed) ||
      Boolean(signals.executedQuestion) ||
      Boolean(signals.generatedMedia);

    let diagnosticProgress = false;
    if (coreProgress) {
      this.consecutiveDiagnosticOnlySteps = 0;
      this.lastDiagnosticActionHash = null;
      this.sameDiagnosticActionStreak = 0;
    } else if (signals.ranDiagnosticTool) {
      const sigHash = signals.diagnosticActionSignature
        ? crypto
            .createHash('sha256')
            .update(signals.diagnosticActionSignature, 'utf8')
            .digest('hex')
            .slice(0, 16)
        : null;
      if (sigHash && sigHash === this.lastDiagnosticActionHash) {
        this.sameDiagnosticActionStreak += 1;
      } else {
        this.lastDiagnosticActionHash = sigHash;
        this.sameDiagnosticActionStreak = 1;
      }
      this.consecutiveDiagnosticOnlySteps += 1;
      // 递进式浏览器/命令行排查允许连续多步不改代码（如打开->看图->eval->拖拽->切视口），
      // 仅对连续执行完全相同排查动作或超过 10 步纯排查未落码的情况才视为停滞
      if (
        this.consecutiveDiagnosticOnlySteps <= MAX_CONSECUTIVE_DIAGNOSTIC_ONLY_STEPS &&
        this.sameDiagnosticActionStreak < SAME_DIAGNOSTIC_ACTION_STREAK_LIMIT
      ) {
        diagnosticProgress = true;
        this.stageDiagnosticAdvanced = true;
      }
    }

    const madeProgress = coreProgress || diagnosticProgress;

    if (madeProgress) {
      this.noProgressSteps = 0;
    } else {
      this.noProgressSteps += 1;
    }

    return { madeProgress, workspaceChanged, completedTaskCount, taskStateAdvanced };
  }

  hasPositiveProgressInStage(currentFileMap: Map<string, string>): boolean {
    const currentHash = computeWorkspaceHash(currentFileMap);
    return (
      currentHash !== this.stageStartWorkspaceHash ||
      this.getCompletedTasks().length > this.stageStartCompletedTaskCount ||
      this.stageVerifyImproved ||
      this.stageDiagnosticAdvanced
    );
  }

  markNewStage(currentFileMap: Map<string, string>): void {
    this.stageStartWorkspaceHash = computeWorkspaceHash(currentFileMap);
    this.stageStartCompletedTaskCount = this.getCompletedTasks().length;
    this.stageVerifyImproved = false;
    this.stageDiagnosticAdvanced = false;
  }
}

export function buildContinuePromptFromCheckpoint(
  checkpoint: AgentRunCheckpoint,
  userHint: string,
): string {
  const nextDepth = checkpoint.continuationDepth + 1;
  const sections: string[] = [
    `【断点续做任务（第 ${nextDepth}/${MAX_CONTINUATION_DEPTH} 次续做）】`,
    '请基于当前工作区已有代码继续完成未收尾部分，不要重写已经完成且正常工作的模块。',
  ];

  const promptSummary = checkpoint.originalPrompt.trim().slice(0, 800);
  if (promptSummary) {
    sections.push('', `【原始核心需求摘要】\n${promptSummary}`);
  }

  if (checkpoint.changedFiles.length > 0) {
    sections.push(
      '',
      `【当前工作区已变更文件（共 ${checkpoint.changedFiles.length} 个）】\n${checkpoint.changedFiles
        .slice(0, 20)
        .map((p) => `- ${p}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.completedTasks.length > 0) {
    sections.push(
      '',
      `【已完成任务（请勿重复实现）】\n${checkpoint.completedTasks
        .slice(0, 12)
        .map((t) => `- [x] ${t.title}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.remainingTasks.length > 0) {
    sections.push(
      '',
      `【剩余未完成任务（请优先逐项完成）】\n${checkpoint.remainingTasks
        .slice(0, 12)
        .map((t) => `- [${t.status}] ${t.title}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.lastVerifyOk === false && checkpoint.lastVerifyErrors.length > 0) {
    sections.push(
      '',
      `【末次 verify_build 编译报错清单（请优先修复）】\n${checkpoint.lastVerifyErrors
        .slice(0, 8)
        .map((err, idx) => `${idx + 1}. ${err}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.stuckHint) {
    sections.push(
      '',
      `【上次运行止损诊断（请更换策略规避）】\n${checkpoint.stuckHint}`,
    );
  }

  if (userHint) {
    sections.push('', `【用户补充指示】\n${userHint}`);
  }

  sections.push(
    '',
    '请先按需核对当前工作区关键文件，然后直接续写剩余功能与修复报错，调用 update_task_list 同步最新任务进度，并在完成后运行 verify_build 确认编译无错。',
  );

  return sections.join('\n');
}

export function buildStageHandoffMessage(params: {
  progress: ProgressTracker;
  changedSummary: { created: string[]; modified: string[]; totalChanged: number };
  nextContinuationIndex: number;
  effectiveMaxAutoContinuations: number;
  nextStageEndStep: number;
  reason: 'unfinished_tasks' | 'verify_failed';
}): string {
  const {
    progress,
    changedSummary,
    nextContinuationIndex,
    effectiveMaxAutoContinuations,
    nextStageEndStep,
    reason,
  } = params;
  const completed = progress.getCompletedTasks();
  const remaining = progress.getRemainingTasks();
  const changedPaths = [...changedSummary.created, ...changedSummary.modified].slice(0, 15);
  const lines: string[] = [
    `【同任务自动续跑交接（第 ${nextContinuationIndex}/${effectiveMaxAutoContinuations} 次自动续跑，本阶段步数上限扩至第 ${nextStageEndStep} 步）】`,
    reason === 'verify_failed'
      ? '当前编译预检（verify_build）仍有报错，请直接定位并修复报错，不要重写已完成且正常工作的部分。'
      : '当前仍有未完成任务或未收尾代码，请基于工作区现有文件直接续写剩余部分，不要重复重写已完成的部分。',
  ];
  if (changedPaths.length > 0) {
    lines.push(`已变更文件（${changedSummary.totalChanged} 个）：${changedPaths.join(', ')}`);
  }
  if (completed.length > 0) {
    lines.push(
      '已完成任务（请勿重写）：',
      ...completed.slice(0, 10).map((t) => `- [x] ${t.title}`),
    );
  }
  if (remaining.length > 0) {
    lines.push(
      '剩余未完成任务（请优先继续完成）：',
      ...remaining.slice(0, 10).map((t) => `- [${t.status}] ${t.title}`),
    );
  }
  if (progress.lastVerifyOk === false && progress.lastVerifyErrors.length > 0) {
    lines.push(
      '待修编译报错：',
      ...progress.lastVerifyErrors.slice(0, 6).map((err, idx) => `${idx + 1}. ${err}`),
    );
  }
  lines.push(
    '请直接继续推进剩余工作、调用 update_task_list 更新状态，并在收尾前运行 verify_build 确认编译通过。',
  );
  return lines.join('\n');
}
