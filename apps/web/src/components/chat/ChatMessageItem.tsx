import { memo, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronRight,
  Circle,
  ClipboardList,
  HardDriveDownload,
  History,
  KeyRound,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  Palette,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Undo2,
  User,
  Wrench,
} from 'lucide-react';
import type {
  AgentPlanSummary,
  AgentRunCheckpointSummary,
  AgentStopReason,
  GenerationStep,
  Message,
  SkillItem,
  Version,
} from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { computeLineStats, type FileDiffSummary } from '../../lib/fileDiff';
import { MarkdownText } from '../../lib/markdown';
import {
  getStyleSkillLabel,
  getStyleSkillVisualMeta,
  isStyleSkillSlug,
} from '../../lib/styleSkills';
import { formatClockTime } from '../../lib/time';
import {
  useStreamStore,
  type LiveContinuationInfo,
  type StreamingFileState,
} from '../../stores/useStreamStore';
import {
  extractPlanFromMessageContent,
  extractSuggestionsFromMessageContent,
  stripPlanCommentFromContent,
  useWorkspaceStore,
} from '../../stores/useWorkspaceStore';
import { AgentTraceTimeline } from './AgentTraceTimeline';
import { AttachmentTray } from './AttachmentTray';
import { FileChangesCard } from './FileChangesCard';
import { GenerationStepsCard } from './GenerationStepsCard';
import { ToolApprovalCard } from './ToolApprovalCard';
import { UserQuestionCard } from './UserQuestionCard';
import { VersionSnapshotCard } from './VersionSnapshotCard';

const COMPACT_SYSTEM_PREFIX = '[CONTEXT_COMPACTED]';
const STAGE_HANDOFF_STOP_REASONS = new Set<AgentStopReason>([
  'max_steps',
  'max_duration',
  'verify_failed',
  'stuck_loop',
  'quota_exhausted',
]);

function parseCompactedSystemMessage(content: string): { headline: string; body: string } {
  const withoutPrefix = content.slice(COMPACT_SYSTEM_PREFIX.length).trim();
  const splitIdx = withoutPrefix.indexOf('\n\n');
  if (splitIdx === -1) {
    return {
      headline: withoutPrefix || '已自动压缩早期历史上下文',
      body: '',
    };
  }
  return {
    headline: withoutPrefix.slice(0, splitIdx).trim() || '已压缩早期历史上下文',
    body: withoutPrefix.slice(splitIdx + 2).trim(),
  };
}

interface ExecutionPlanCardProps {
  plan: AgentPlanSummary;
  carriedStyleSlug?: string | null;
  carriedStyleSkill?: SkillItem;
  disabled: boolean;
  onExecute: () => void;
  onAdjust: () => void;
}

function ExecutionPlanCard({
  plan,
  carriedStyleSlug,
  carriedStyleSkill,
  disabled,
  onExecute,
  onAdjust,
}: ExecutionPlanCardProps) {
  const carriedStyleMeta = carriedStyleSlug
    ? getStyleSkillVisualMeta(carriedStyleSkill ?? carriedStyleSlug)
    : null;
  const carriedStyleLabel = carriedStyleSlug
    ? getStyleSkillLabel(carriedStyleSlug, carriedStyleSkill)
    : null;

  return (
    <div className="mt-2.5 overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]">
      {/* 卡片头部 */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent-focus)]">
            <ClipboardList className="h-3.5 w-3.5" />
          </span>
          <span className="shrink-0 rounded border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-focus)]">
            执行计划
          </span>
          <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
            {plan.title}
          </span>
        </div>
        <span className="shrink-0 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
          {plan.files.length} 文件 · {plan.steps.length} 步
        </span>
      </div>

      {/* 主体：目标 + 文件清单 + 实施步骤 + 风险提示 */}
      <div className="space-y-3 p-3 text-[12px]">
        {plan.goal && (
          <p className="leading-relaxed text-[var(--text-secondary)]">{plan.goal}</p>
        )}

        {(plan.visualDirection || carriedStyleLabel) && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-2.5 py-2 text-[11.5px]">
            {carriedStyleLabel && carriedStyleMeta && (
              <span
                title={`点击「按计划开始构建」将自动沿用视觉风格 /${carriedStyleSlug}`}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)]/50 px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]"
              >
                <span className="inline-flex items-center -space-x-1" aria-hidden="true">
                  {carriedStyleMeta.swatches.map((hex, idx) => (
                    <span
                      key={`${hex}-${idx}`}
                      style={{ backgroundColor: hex }}
                      className="h-2.5 w-2.5 rounded-full border border-black/15 ring-1 ring-[var(--bg-surface)]"
                    />
                  ))}
                </span>
                <span>风格 · {carriedStyleLabel}</span>
              </span>
            )}
            {plan.visualDirection && (
              <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-[var(--text-secondary)]">
                {!carriedStyleLabel && (
                  <Palette className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                )}
                <span className="break-words leading-snug">{plan.visualDirection}</span>
              </span>
            )}
          </div>
        )}

        {plan.files.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              涉及文件
            </div>
            <div className="divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70">
              {plan.files.map((item, idx) => {
                const actionLabel =
                  item.action === 'create' ? '增' : item.action === 'delete' ? '删' : '改';
                const actionClass =
                  item.action === 'create'
                    ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-500'
                    : item.action === 'delete'
                      ? 'border-rose-500/30 bg-rose-500/12 text-rose-500'
                      : 'border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] text-[var(--accent-focus)]';
                return (
                  <div
                    key={`${item.path}-${idx}`}
                    className="flex items-start gap-2 px-2.5 py-1.5"
                  >
                    <span
                      className={cn(
                        'mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-semibold leading-none',
                        actionClass,
                      )}
                    >
                      {actionLabel}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                        {item.path}
                      </div>
                      {item.description && (
                        <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                          {item.description}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {plan.steps.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              实施步骤
            </div>
            <ol className="space-y-1">
              {plan.steps.map((step, idx) => (
                <li
                  key={idx}
                  className="flex items-start gap-2 text-[12px] leading-relaxed text-[var(--text-secondary)]"
                >
                  <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] font-mono tabular-nums text-[10px] font-medium text-[var(--text-muted)]">
                    {idx + 1}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{step}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {plan.risks && plan.risks.length > 0 && (
          <div className="rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)]/75 px-2.5 py-2 text-[11.5px] text-[var(--status-warning)]">
            <div className="mb-1 flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>风险与注意事项</span>
            </div>
            <ul className="space-y-0.5 pl-5 list-disc text-[11px] leading-relaxed opacity-95">
              {plan.risks.map((risk, idx) => (
                <li key={idx}>{risk}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* 操作底栏 */}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3 py-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onAdjust}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" />
          <span>补充调整</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onExecute}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Play className="h-3 w-3 fill-current" />
          <span>按计划开始构建</span>
        </button>
      </div>
    </div>
  );
}

interface StageHandoffCardProps {
  stopReason: AgentStopReason;
  canContinue: boolean;
  checkpointSummary: AgentRunCheckpointSummary | null;
  continuationCount: number;
  hasPreviousVersion: boolean;
  disabled: boolean;
  onContinue: (userHint?: string) => void;
  onRollback: () => void;
  onOpenByok: () => void;
  onDismiss: () => void;
}

function StageHandoffCard({
  stopReason,
  canContinue,
  checkpointSummary,
  continuationCount,
  hasPreviousVersion,
  disabled,
  onContinue,
  onRollback,
  onOpenByok,
  onDismiss,
}: StageHandoffCardProps) {
  const [userHint, setUserHint] = useState('');
  const [tasksExpanded, setTasksExpanded] = useState(false);

  // awaiting_question 由专属 UserQuestionCard(mode="paused") 承接，避免重复渲染两张续跑卡
  if (stopReason === 'awaiting_question') {
    return null;
  }

  const remainingTasks = checkpointSummary?.remainingTasks ?? [];
  const verifyErrors = checkpointSummary?.lastVerifyErrors ?? [];
  const topErrors = verifyErrors.slice(0, 3);
  const completedCount = checkpointSummary?.completedTaskCount ?? 0;
  const totalCount = checkpointSummary?.totalTaskCount ?? 0;
  const remainingCount =
    remainingTasks.length > 0
      ? remainingTasks.length
      : totalCount > completedCount
        ? totalCount - completedCount
        : 0;

  const isQuotaCase = stopReason === 'quota_exhausted';
  const hasVerifyErrorsForStuck =
    verifyErrors.length > 0 ||
    checkpointSummary?.lastVerifyOk === false ||
    Boolean(checkpointSummary?.stuckHint && checkpointSummary.stuckHint.includes('编译'));
  const isErrorFixCase =
    !isQuotaCase &&
    (stopReason === 'verify_failed' ||
      stopReason === 'stuck_loop' ||
      (checkpointSummary?.lastVerifyOk === false && verifyErrors.length > 0));
  const isDangerTone = isErrorFixCase && stopReason !== 'stuck_loop';

  const headerTitle = isQuotaCase
    ? '今日站点 Token 额度不足，当前阶段进度已安全保存'
    : isErrorFixCase
      ? stopReason === 'stuck_loop'
        ? hasVerifyErrorsForStuck
          ? '检测到重复编译报错，已自动止损'
          : '连续多步未产生新进展，已自动止损'
        : `任务已暂停：编译存在 ${verifyErrors.length || 1} 处错误（已保存阶段快照）`
      : stopReason === 'server_restarted'
        ? '服务端重启导致本次生成中断，可从工作区恢复代码或继续完成'
        : stopReason === 'aborted'
          ? '已暂停自动续跑并保存当前阶段进度，可随时一键继续'
        : stopReason === 'error'
          ? '生成中途异常中断，已自动保存中断前的阶段版本，可随时一键继续'
          : remainingCount > 0
            ? `已完成当前阶段（已保存阶段版本），还剩 ${remainingCount} 项任务待继续`
            : '已完成当前阶段（已保存阶段版本），可继续完善剩余任务';

  const handleSubmitContinue = () => {
    if (disabled) return;
    const trimmed = userHint.trim();
    onContinue(trimmed || undefined);
  };

  return (
    <div
      className={cn(
        'mt-2.5 overflow-hidden rounded-lg border bg-[var(--bg-canvas)]',
        isDangerTone
          ? 'border-[var(--status-danger)]/35'
          : 'border-[var(--status-warning)]/35',
      )}
    >
      {/* 顶栏 */}
      <div
        className={cn(
          'flex items-center justify-between gap-2 border-b px-3 py-2',
          isDangerTone
            ? 'border-[var(--status-danger)]/20 bg-[var(--status-danger-soft)]/45'
            : 'border-[var(--status-warning)]/20 bg-[var(--status-warning-soft)]/45',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isQuotaCase ? (
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
          ) : isDangerTone ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
          )}
          <span className="min-w-0 flex-1 text-[12px] font-semibold leading-snug text-[var(--text-primary)]">
            {headerTitle}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {totalCount > 0 && (
            <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none text-[var(--text-secondary)]">
              {completedCount}/{totalCount}
            </span>
          )}
          {continuationCount > 0 && (
            <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-muted)]">
              已续跑×{continuationCount}
            </span>
          )}
        </div>
      </div>

      {/* 卡片主体 */}
      <div className="space-y-2.5 p-3 text-[12px]">
        {/* 情况 A：可折叠剩余任务清单 */}
        {!isQuotaCase && !isErrorFixCase && remainingTasks.length > 0 && (
          <div className="overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70">
            <button
              type="button"
              onClick={() => setTasksExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <ListChecks className="h-3.5 w-3.5 text-[var(--status-warning)]" />
                <span>查看待继续任务（{remainingTasks.length} 项）</span>
              </span>
              {tasksExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              )}
            </button>
            {tasksExpanded && (
              <div className="space-y-1 border-t border-[var(--border-subtle)]/70 px-2.5 py-2">
                {remainingTasks.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-start gap-2 text-[11.5px] leading-snug text-[var(--text-secondary)]"
                  >
                    {task.status === 'in_progress' ? (
                      <Loader2 className="mt-0.5 h-3 w-3 shrink-0 text-[var(--status-warning)]" />
                    ) : (
                      <Circle className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="min-w-0 flex-1 break-words">{task.title}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 情况 B：停滞提示与前 3 条编译报错摘要 */}
        {isErrorFixCase && (
          <div className="space-y-2">
            {checkpointSummary?.stuckHint && (
              <div className="rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)]/50 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--status-warning)]">
                {checkpointSummary.stuckHint}
              </div>
            )}
            {topErrors.length > 0 && (
              <div className="space-y-1 rounded-md border border-[var(--status-danger)]/25 bg-[var(--status-danger-soft)]/50 px-2.5 py-2 font-mono text-[11px] leading-[1.5] text-[var(--status-danger)]">
                {topErrors.map((errLine, idx) => (
                  <div key={idx} className="break-words">
                    • {errLine}
                  </div>
                ))}
                {verifyErrors.length > 3 && (
                  <div className="pt-0.5 font-sans text-[10.5px] opacity-80">
                    另有 {verifyErrors.length - 3} 处编译错误，继续诊断修复时将一并处理
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 情况 C：配额不足说明 */}
        {isQuotaCase && (
          <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            {totalCount > 0
              ? `当前已完成 ${completedCount}/${totalCount} 项任务，配置个人 API Key (BYOK) 后可从检查点无缝继续，不消耗站点每日额度。`
              : '配置个人 API Key (BYOK) 后可立即从当前保存的阶段快照无缝继续，不消耗站点每日额度。'}
          </p>
        )}

        {/* 达到 5 次续做深度上限时的明确说明 */}
        {!canContinue && (
          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            已达到单任务连续断点续做上限（5 次），建议在下方输入框拆分具体子需求继续迭代，或回退上一稳定版本。
          </div>
        )}

        {/* 情况 A / B：轻量可选补充输入框 */}
        {!isQuotaCase && canContinue && (
          <input
            type="text"
            disabled={disabled}
            value={userHint}
            onChange={(e) => setUserHint(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSubmitContinue();
              }
            }}
            placeholder={
              isErrorFixCase
                ? '可补充一句修复要求或直接诊断修复'
                : '可补充一句要求或直接继续'
            }
            className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-50"
          />
        )}

        {/* 操作按钮组 */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {isQuotaCase ? (
              <>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={onOpenByok}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>配置个人自带 Key</span>
                </button>
                {canContinue && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onContinue()}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <Play className="h-3 w-3" />
                    <span>切换 Key 后继续</span>
                  </button>
                )}
              </>
            ) : isErrorFixCase ? (
              <>
                {canContinue && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={handleSubmitContinue}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    <span>一键诊断并继续修复</span>
                  </button>
                )}
                {hasPreviousVersion && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={onRollback}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>回退上一版本</span>
                  </button>
                )}
              </>
            ) : (
              <>
                {canContinue && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={handleSubmitContinue}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>一键继续完成剩余任务</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onDismiss}
                  className="inline-flex h-7 items-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  就此使用当前版本
                </button>
              </>
            )}
          </div>

          {(isErrorFixCase || isQuotaCase) && (
            <button
              type="button"
              onClick={onDismiss}
              className="inline-flex h-7 items-center rounded px-1.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              就此使用当前版本
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const EMPTY_STREAM_FILES: Record<string, StreamingFileState> = {};
const EMPTY_STRING_MAP: Record<string, string> = {};
const EMPTY_BOOL_MAP: Record<string, boolean> = {};
const EMPTY_STRINGS: string[] = [];
const EMPTY_STEPS: GenerationStep[] = [];
const EMPTY_CONTINUATIONS: LiveContinuationInfo[] = [];

interface ChatMessageItemProps {
  message: Message;
  versions: Version[];
  isLatestMessage?: boolean;
}

export const ChatMessageItem = memo(function ChatMessageItem({
  message,
  versions,
  isLatestMessage = false,
}: ChatMessageItemProps) {
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  // 按 message.id 作用域订阅高频流式状态，确保历史消息在流式 delta 期间返回稳定常量引用、零重渲染
  const isStreamingTarget = useStreamStore((s) => s.streamingMessageId === message.id);
  const streamingStartedAt = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.streamingStartedAt : null,
  );
  const liveStreamingText = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.streamingText : '',
  );
  const liveStreamingReasoning = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.streamingReasoning : '',
  );
  const streamingFiles = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.streamingFiles : EMPTY_STREAM_FILES,
  );
  const streamingFileOrder = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.streamingFileOrder : EMPTY_STRINGS,
  );
  const streamingActiveFilePath = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.streamingActiveFilePath : null,
  );
  const streamingBaseFiles = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.streamingBaseFiles : EMPTY_STRING_MAP,
  );
  const savedReasoningText = useWorkspaceStore((s) => s.reasoningByMessage[message.id] ?? '');
  const savedFileChanges = useWorkspaceStore((s) => s.fileChangesByMessage[message.id]);
  const savedRun = useWorkspaceStore((s) => s.runsByMessageId[message.id]);
  const resolvedRunId = message.runId ?? savedRun?.id ?? null;
  const storedOutcome = useWorkspaceStore((s) =>
    resolvedRunId ? s.runOutcomeByRunId[resolvedRunId] : undefined,
  );
  const storedPlan = useWorkspaceStore((s) => s.planByMessageId[message.id]);
  const archivedTasksForRun = useWorkspaceStore((s) =>
    resolvedRunId ? s.completedTasksByRunId[resolvedRunId] : undefined,
  );
  const executeApprovedPlan = useWorkspaceStore((s) => s.executeApprovedPlan);
  const requestFocusComposer = useWorkspaceStore((s) => s.requestFocusComposer);
  const liveTraceSteps = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveTraceSteps : EMPTY_STEPS,
  );
  const liveRunningCallIds = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveRunningCallIds : EMPTY_BOOL_MAP,
  );
  const liveStepIndex = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveStepIndex : 0,
  );
  const liveMaxSteps = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveMaxSteps : 0,
  );
  const liveActiveSkills = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveActiveSkills : EMPTY_STRINGS,
  );
  const liveContinuation = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveContinuation : null,
  );
  const liveContinuationEvents = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveContinuationEvents : EMPTY_CONTINUATIONS,
  );
  const liveRunMode = useStreamStore((s) =>
    s.streamingMessageId === message.id ? s.liveRunMode : 'agent',
  );
  const agentMode = useWorkspaceStore((s) => s.agentMode);
  const skillsCatalog = useWorkspaceStore((s) => s.skills);
  const pendingApproval = useWorkspaceStore((s) =>
    isStreamingTarget ? s.pendingApproval : null,
  );
  const submittingApprovalId = useWorkspaceStore((s) =>
    isStreamingTarget ? s.submittingApprovalId : null,
  );
  const respondToApproval = useWorkspaceStore((s) => s.respondToApproval);
  const pendingQuestion = useWorkspaceStore((s) =>
    isStreamingTarget ? s.pendingQuestion : null,
  );
  const submittingQuestion = useWorkspaceStore((s) =>
    isStreamingTarget ? s.submittingQuestion : false,
  );
  const submitQuestionAnswer = useWorkspaceStore((s) => s.submitQuestionAnswer);
  const resumePausedQuestion = useWorkspaceStore((s) => s.resumePausedQuestion);
  const ensureRunSteps = useWorkspaceStore((s) => s.ensureRunSteps);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const setMobilePane = useWorkspaceStore((s) => s.setMobilePane);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);
  const selectViewingVersion = useWorkspaceStore((s) => s.selectViewingVersion);
  const sendPrompt = useWorkspaceStore((s) => s.sendPrompt);
  const pauseAndSaveContinuation = useWorkspaceStore((s) => s.pauseAndSaveContinuation);
  const continueFromRun = useWorkspaceStore((s) => s.continueFromRun);
  const rollbackToPreviousVersion = useWorkspaceStore((s) => s.rollbackToPreviousVersion);
  const openRewindModal = useWorkspaceStore((s) => s.openRewindModal);
  const openByokSettings = useWorkspaceStore((s) => s.openByokSettings);
  const recoverableWorkspace = useWorkspaceStore((s) => s.recoverableWorkspace);
  const recoveringWorkspace = useWorkspaceStore((s) => s.recoveringWorkspace);
  const recoverWorkspaceSnapshot = useWorkspaceStore((s) => s.recoverWorkspaceSnapshot);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);

  const isCurrentStreaming = isGenerating && isStreamingTarget;
  const reasoningText = isCurrentStreaming
    ? liveStreamingReasoning || savedReasoningText
    : savedReasoningText;
  const effectiveContent = isCurrentStreaming
    ? liveStreamingText || message.content
    : message.content;
  const [elapsedSec, setElapsedSec] = useState(0);
  const [compactedExpanded, setCompactedExpanded] = useState(false);
  const [handoffDismissed, setHandoffDismissed] = useState(false);

  const runOutcome = useMemo(() => {
    const stopReason = storedOutcome?.stopReason ?? savedRun?.stopReason;
    if (!stopReason) return null;
    return {
      stopReason,
      continuationCount: storedOutcome?.continuationCount ?? savedRun?.continuationCount ?? 0,
      canContinue: storedOutcome?.canContinue ?? savedRun?.canContinue ?? false,
      checkpointSummary: storedOutcome?.checkpointSummary ?? savedRun?.checkpointSummary ?? null,
    };
  }, [storedOutcome, savedRun]);

  const isStageHandoff =
    !isCurrentStreaming &&
    Boolean(
      runOutcome &&
        runOutcome.stopReason !== 'awaiting_question' &&
        (STAGE_HANDOFF_STOP_REASONS.has(runOutcome.stopReason) ||
          ((runOutcome.stopReason === 'aborted' ||
            runOutcome.stopReason === 'error' ||
            runOutcome.stopReason === 'server_restarted') &&
            runOutcome.canContinue)),
    );

  const pausedQuestion =
    !isCurrentStreaming &&
    !isGenerating &&
    isLatestMessage &&
    runOutcome?.stopReason === 'awaiting_question'
      ? (runOutcome.checkpointSummary?.pausedQuestion ?? null)
      : null;

  const stageSnapshotBadge = useMemo<{
    label: string;
    tone: 'warning' | 'danger';
  } | null>(() => {
    if (!isStageHandoff || !runOutcome) return null;
    const hasCompileError =
      runOutcome.stopReason === 'verify_failed' ||
      runOutcome.stopReason === 'stuck_loop' ||
      (runOutcome.checkpointSummary?.lastVerifyOk === false &&
        (runOutcome.checkpointSummary.lastVerifyErrors?.length ?? 0) > 0);
    if (hasCompileError) {
      return { label: '阶段快照 · 待修复', tone: 'danger' };
    }
    return { label: '阶段快照 · 待续做', tone: 'warning' };
  }, [isStageHandoff, runOutcome]);

  const planSummary = useMemo(
    () => storedPlan ?? extractPlanFromMessageContent(effectiveContent),
    [storedPlan, effectiveContent],
  );
  const planCarriedStyleSlug = useMemo(() => {
    const fromPlan = planSummary?.styleSkills?.find(isStyleSkillSlug);
    if (fromPlan) return fromPlan;
    const activeList = isCurrentStreaming ? liveActiveSkills : (savedRun?.activeSkills ?? []);
    return activeList.find(isStyleSkillSlug) ?? null;
  }, [planSummary, isCurrentStreaming, liveActiveSkills, savedRun?.activeSkills]);
  const planCarriedStyleSkill = useMemo(
    () =>
      planCarriedStyleSlug
        ? skillsCatalog.find((s) => s.slug === planCarriedStyleSlug)
        : undefined,
    [planCarriedStyleSlug, skillsCatalog],
  );
  const displayContent = useMemo(
    () => stripPlanCommentFromContent(effectiveContent),
    [effectiveContent],
  );
  const followUpSuggestions = useMemo(
    () => (isCurrentStreaming ? [] : extractSuggestionsFromMessageContent(effectiveContent)),
    [isCurrentStreaming, effectiveContent],
  );
  const archivedTasks = isCurrentStreaming ? undefined : archivedTasksForRun;

  // 若后端历史 run 未内联返回 steps，自动按需补拉一次
  useEffect(() => {
    if (isCurrentStreaming) return;
    if (savedRun && savedRun.steps === undefined && savedRun.stepCount > 0) {
      void ensureRunSteps(message.id, savedRun.id);
    }
  }, [isCurrentStreaming, savedRun, message.id, ensureRunSteps]);

  useEffect(() => {
    if (!isCurrentStreaming || !streamingStartedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - streamingStartedAt) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [isCurrentStreaming, streamingStartedAt]);

  const resultVersion = message.resultVersionId
    ? versions.find((v) => v.id === message.resultVersionId) ?? null
    : null;

  const hasPreviousVersion = useMemo(() => {
    if (versions.length < 2) return false;
    const refVersion = resultVersion ?? versions.find((v) => v.id === viewingVersionId) ?? null;
    if (!refVersion) return false;
    return versions.some((v) => v.versionNumber < refVersion.versionNumber);
  }, [versions, resultVersion, viewingVersionId]);

  // 实时流式文件变更列表（带精准 +N -M 统计）
  const streamingChangeItems = useMemo<FileDiffSummary[]>(() => {
    if (!isCurrentStreaming || streamingFileOrder.length === 0) return [];
    return streamingFileOrder.map((path) => {
      const f = streamingFiles[path];
      const stats = computeLineStats(
        streamingBaseFiles[path],
        f?.content ?? '',
        f?.action ?? 'upsert',
      );
      return {
        path,
        action: f?.action ?? 'upsert',
        added: stats.added,
        removed: stats.removed,
        isNew: stats.isNew,
        completed: Boolean(f?.completed),
        isActive: path === streamingActiveFilePath && !f?.completed,
      };
    });
  }, [
    isCurrentStreaming,
    streamingFileOrder,
    streamingFiles,
    streamingBaseFiles,
    streamingActiveFilePath,
  ]);

  // 已完成消息的文件变更清单（优先内存精确 Diff，其次基于缓存版本文件自动构造）
  const completedChangeItems = useMemo<FileDiffSummary[]>(() => {
    if (isCurrentStreaming) return [];
    if (savedFileChanges && savedFileChanges.length > 0) return savedFileChanges;
    if (!resultVersion) return [];
    const currentFiles = versionFilesCache[resultVersion.id];
    if (!currentFiles || currentFiles.length === 0) return [];
    const parentFiles = resultVersion.parentVersionId
      ? versionFilesCache[resultVersion.parentVersionId]
      : undefined;
    const parentMap = new Map((parentFiles ?? []).map((f) => [f.path, f.content]));
    const items: FileDiffSummary[] = [];
    for (const f of currentFiles) {
      const oldContent = parentFiles ? parentMap.get(f.path) : undefined;
      if (parentFiles && oldContent === f.content) continue;
      const stats = computeLineStats(oldContent, f.content, 'upsert');
      items.push({
        path: f.path,
        action: 'upsert',
        added: stats.added,
        removed: stats.removed,
        isNew: stats.isNew,
        completed: true,
      });
    }
    return items.length > 0
      ? items
      : currentFiles.map((f) => {
          const stats = computeLineStats(undefined, f.content, 'upsert');
          return {
            path: f.path,
            action: 'upsert' as const,
            added: stats.added,
            removed: 0,
            isNew: true,
            completed: true,
          };
        });
  }, [isCurrentStreaming, savedFileChanges, resultVersion, versionFilesCache]);

  // 系统消息：区分上下文压缩摘要胶囊与普通系统事件分隔线
  if (message.role === 'system') {
    if (message.content.startsWith(COMPACT_SYSTEM_PREFIX)) {
      const { headline, body } = parseCompactedSystemMessage(message.content);
      return (
        <div className="my-3 space-y-2 px-1">
          <div className="flex items-center gap-3">
            <div className="h-px flex-1 bg-[var(--border-subtle)]" />
            <button
              type="button"
              onClick={() => setCompactedExpanded((prev) => !prev)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Archive className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span className="truncate">{headline}</span>
              <span className="shrink-0 font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
                {formatClockTime(message.createdAt)}
              </span>
              {body &&
                (compactedExpanded ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                ))}
            </button>
            <div className="h-px flex-1 bg-[var(--border-subtle)]" />
          </div>

          {compactedExpanded && body && (
            <div className="mx-auto max-w-2xl overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-1.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                <span>滚动上下文记忆摘要（只读）</span>
                <button
                  type="button"
                  onClick={() => setCompactedExpanded(false)}
                  className="hover:text-[var(--text-primary)] cursor-pointer"
                >
                  收起
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                {body}
              </div>
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="group my-3 flex items-center gap-3 px-1">
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
          <History className="h-3 w-3 text-[var(--status-warning)]" />
          <span>{message.content}</span>
          <span className="font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
            {formatClockTime(message.createdAt)}
          </span>
          {!isLatestMessage && !isGenerating && Boolean(message.resultVersionId) && (
            <button
              type="button"
              onClick={() => openRewindModal(message.id, 'after')}
              title="回溯会话与代码至此节点（清除此后的对话与版本）"
              className="ml-0.5 inline-flex items-center gap-0.5 rounded-full border border-transparent px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] opacity-80 hover:opacity-100 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-all cursor-pointer"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              <span>回溯到此</span>
            </button>
          )}
        </div>
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
      </div>
    );
  }

  const baseVersion = message.baseVersionId
    ? versions.find((v) => v.id === message.baseVersionId)
    : null;

  // 用户消息
  if (message.role === 'user') {
    const attachments = message.attachments ?? [];
    const hasAttachments = attachments.length > 0;
    const hasText = message.content.trim().length > 0;

    return (
      <div className="group space-y-1.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
            <span className="flex h-4 w-4 items-center justify-center rounded bg-[var(--bg-subtle)] text-[var(--text-primary)]">
              <User className="h-2.5 w-2.5" />
            </span>
            <span>你</span>
            {baseVersion && (
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
                基于 v{baseVersion.versionNumber}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isGenerating && (
              <button
                type="button"
                onClick={() => openRewindModal(message.id, 'before')}
                title="撤回此条提问及后续对话，回溯代码至发送前并回填输入框"
                className="inline-flex items-center gap-1 rounded border border-transparent px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] opacity-75 group-hover:opacity-100 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-all cursor-pointer"
              >
                <Undo2 className="h-3 w-3" />
                <span>撤回</span>
              </button>
            )}
            <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
              {formatClockTime(message.createdAt)}
            </span>
          </div>
        </div>

        <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[13.5px] leading-[1.6] text-[var(--text-primary)]">
          {hasAttachments && <AttachmentTray attachments={attachments} readonly />}
          {hasText ? (
            <div className="whitespace-pre-wrap break-words">{message.content}</div>
          ) : hasAttachments ? (
            <div className="text-[12px] text-[var(--text-muted)]">
              已发送 {attachments.length} 个附件作为构建参考
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const useAgentTimeline = isCurrentStreaming
    ? liveRunMode === 'agent' || liveRunMode === 'plan' || liveTraceSteps.length > 0
    : Boolean(
        savedRun &&
          ((savedRun.steps && savedRun.steps.length > 0) ||
            ((savedRun.mode === 'agent' || savedRun.mode === 'plan') &&
              (savedRun.stepCount > 0 || savedRun.activeSkills.length > 0))),
      );

  const showInlineApproval = Boolean(isCurrentStreaming && pendingApproval);
  const showInlineQuestion = Boolean(isCurrentStreaming && pendingQuestion);
  const completedFilesInStream = streamingChangeItems.filter((i) => i.completed).length;
  const hasTextOrFiles = Boolean(displayContent) || streamingFileOrder.length > 0 || Boolean(planSummary);
  const lastLiveStep = liveTraceSteps[liveTraceSteps.length - 1];
  const isPlanStreaming = isCurrentStreaming && liveRunMode === 'plan';
  const statusLabel = showInlineApproval
    ? '等待审批确认'
    : showInlineQuestion
      ? '等待你的回复'
      : isCurrentStreaming && liveContinuation
        ? `第 ${liveContinuation.continuationIndex + 1} 阶段续跑中`
        : streamingFileOrder.length > 0
          ? '正在编写代码'
          : isPlanStreaming
            ? planSummary
              ? '执行计划已就绪'
              : lastLiveStep
                ? '只读分析项目中'
                : '规划方案中'
            : useAgentTimeline && lastLiveStep
              ? lastLiveStep.kind === 'verify'
                ? '构建预检中'
                : lastLiveStep.kind === 'approval'
                  ? '等待审批确认'
                  : lastLiveStep.kind === 'question'
                    ? '等待需求确认'
                    : 'Agent 工具执行中'
              : reasoningText
                ? '深度思考中'
                : useAgentTimeline
                  ? 'Agent 规划中'
                  : '分析需求中';

  const handleSelectFile = (path: string, preferDiff = false) => {
    if (resultVersion) {
      void selectViewingVersion(resultVersion.id);
    }
    setSelectedFilePath(path);
    setRightTab(preferDiff && !isCurrentStreaming ? 'diff' : 'code');
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobilePane('workbench');
    }
  };

  const handleReviewAll = () => {
    if (isCurrentStreaming) {
      const target = streamingActiveFilePath ?? streamingFileOrder[streamingFileOrder.length - 1];
      if (target) setSelectedFilePath(target);
      setRightTab('code');
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        setMobilePane('workbench');
      }
      return;
    }
    if (resultVersion) {
      void selectViewingVersion(resultVersion.id);
    }
    if (completedChangeItems[0]) {
      setSelectedFilePath(completedChangeItems[0].path);
    }
    setRightTab('diff');
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobilePane('workbench');
    }
  };

  const isNoCodeCompleted =
    !isCurrentStreaming &&
    !isStageHandoff &&
    !pausedQuestion &&
    runOutcome?.stopReason !== 'awaiting_question' &&
    message.status === 'completed' &&
    !resultVersion &&
    completedChangeItems.length === 0 &&
    !planSummary &&
    savedRun?.mode !== 'plan';

  const resolvedInputTokens = savedRun?.inputTokens || message.tokenUsage?.inputTokens || 0;
  const resolvedOutputTokens = savedRun?.outputTokens || message.tokenUsage?.outputTokens || 0;
  const resolvedCachedInputTokens =
    savedRun?.cachedInputTokens || message.tokenUsage?.cachedInputTokens || 0;
  const resolvedIsByok = Boolean(savedRun?.isByok);

  const fastMetricsSummary = useMemo(() => {
    if (isCurrentStreaming || useAgentTimeline || message.status !== 'completed') return null;
    const totalTokens = resolvedInputTokens + resolvedOutputTokens;
    const durationMs = savedRun?.durationMs ?? 0;
    const durationText =
      durationMs > 0
        ? durationMs < 1000
          ? `${Math.round(durationMs)}ms`
          : `${(durationMs / 1000).toFixed(1)}s`
        : '';
    const tokenText =
      totalTokens > 0
        ? totalTokens >= 1_000_000
          ? `${(totalTokens / 1_000_000).toFixed(1)}M tok`
          : totalTokens >= 1000
            ? `${(totalTokens / 1000).toFixed(1)}k tok`
            : `${Math.round(totalTokens)} tok`
        : '';
    const primaryLabel = [durationText, tokenText].filter(Boolean).join(' · ');
    const cacheRate =
      resolvedInputTokens > 0 && resolvedCachedInputTokens > 0
        ? Math.min(100, Math.round((resolvedCachedInputTokens / resolvedInputTokens) * 100))
        : 0;
    const cacheBadge =
      resolvedCachedInputTokens > 0
        ? cacheRate > 0
          ? `缓存 ${cacheRate}%`
          : `缓存 ${resolvedCachedInputTokens >= 1000 ? `${(resolvedCachedInputTokens / 1000).toFixed(1)}k` : resolvedCachedInputTokens}`
        : '';
    if (!primaryLabel && !cacheBadge && !resolvedIsByok) return null;
    const lines: string[] = [];
    if (resolvedInputTokens > 0 || resolvedOutputTokens > 0) {
      lines.push(`输入：${resolvedInputTokens.toLocaleString()} tok`);
      lines.push(`输出：${resolvedOutputTokens.toLocaleString()} tok`);
    }
    if (resolvedCachedInputTokens > 0) {
      lines.push(
        `缓存命中：${resolvedCachedInputTokens.toLocaleString()} tok${cacheRate > 0 ? ` (${cacheRate}%)` : ''}`,
      );
    }
    if (durationText) lines.push(`耗时：${durationText}`);
    if (resolvedIsByok) lines.push('密钥来源：个人自带 Key (BYOK)');
    return { primaryLabel, cacheBadge, tooltip: lines.join('\n') };
  }, [
    isCurrentStreaming,
    useAgentTimeline,
    message.status,
    savedRun?.durationMs,
    resolvedInputTokens,
    resolvedOutputTokens,
    resolvedCachedInputTokens,
    resolvedIsByok,
  ]);

  const handleRetryGenerateCode = () => {
    if (isGenerating) return;
    const retryPrompt =
      agentMode === 'agent'
        ? '请直接按刚才的方案调用 write_file / patch_file 写入完整代码文件，并执行 verify_build 通过校验，不要仅返回文字说明。'
        : '请直接按刚才的方案立刻输出完整代码文件（必须包含 <snap_artifact> 和 <snap_file>），不要仅返回文字说明。';
    void sendPrompt(retryPrompt);
  };

  return (
    <div className="group space-y-1.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
          <span className="flex h-4 w-4 items-center justify-center rounded bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] font-mono text-[9px] font-bold">
            S
          </span>
          <span>SnapBuild</span>
          {isCurrentStreaming && (
            <span
              className={
                showInlineApproval
                  ? 'inline-flex items-center gap-1 text-[11px] text-[var(--status-warning)] font-mono tabular-nums'
                  : 'inline-flex items-center gap-1 text-[11px] text-[var(--accent-focus)] font-mono tabular-nums'
              }
            >
              <span
                className={
                  showInlineApproval
                    ? 'h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--status-warning)]'
                    : 'h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-focus)]'
                }
              />
              {statusLabel}
              {elapsedSec > 0 ? ` · ${elapsedSec}s` : ''}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {fastMetricsSummary && (
            <>
              {resolvedIsByok && (
                <span
                  title="本次生成使用个人自带 Key，不消耗站点额度"
                  className="inline-flex items-center rounded border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono text-[9.5px] font-medium leading-none text-[var(--status-success)]"
                >
                  BYOK
                </span>
              )}
              {fastMetricsSummary.primaryLabel && (
                <span
                  title={fastMetricsSummary.tooltip || undefined}
                  className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]"
                >
                  {fastMetricsSummary.primaryLabel}
                </span>
              )}
              {fastMetricsSummary.cacheBadge && (
                <span
                  title={fastMetricsSummary.tooltip || undefined}
                  className="inline-flex items-center rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none text-[var(--status-success)]"
                >
                  {fastMetricsSummary.cacheBadge}
                </span>
              )}
            </>
          )}
          {!isCurrentStreaming && !isGenerating && !isLatestMessage && (
            <button
              type="button"
              onClick={() => openRewindModal(message.id, 'after')}
              title={
                resultVersion
                  ? `回溯至此节点并同步代码至 v${resultVersion.versionNumber}（清除之后的对话与版本）`
                  : '回溯会话与代码至此节点（清除之后的对话与版本）'
              }
              className="inline-flex items-center gap-1 rounded border border-transparent px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] opacity-75 group-hover:opacity-100 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-all cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>回溯到此</span>
            </button>
          )}
          <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
            {formatClockTime(message.createdAt)}
          </span>
        </div>
      </div>

      <div className="min-w-0 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 sm:px-3.5 sm:py-3 text-[13.5px]">
        {/* Agent 多步工具轨迹时间线（Agent 模式 / 含轨迹历史消息）或经典三步进度条（快速模式） */}
        {useAgentTimeline ? (
          <AgentTraceTimeline
            isStreaming={isCurrentStreaming}
            steps={isCurrentStreaming ? liveTraceSteps : (savedRun?.steps ?? [])}
            runningCallIds={isCurrentStreaming ? liveRunningCallIds : undefined}
            activeSkills={isCurrentStreaming ? liveActiveSkills : (savedRun?.activeSkills ?? [])}
            skillsCatalog={skillsCatalog}
            reasoningText={reasoningText}
            stepIndex={isCurrentStreaming ? liveStepIndex : savedRun?.stepCount}
            maxSteps={isCurrentStreaming ? liveMaxSteps : undefined}
            elapsedSec={elapsedSec}
            runDurationMs={savedRun?.durationMs}
            runStatus={savedRun?.status}
            stopReason={!isCurrentStreaming ? runOutcome?.stopReason : undefined}
            liveContinuation={isCurrentStreaming ? liveContinuation : null}
            liveContinuationEvents={isCurrentStreaming ? liveContinuationEvents : undefined}
            inputTokens={resolvedInputTokens}
            outputTokens={resolvedOutputTokens}
            cachedInputTokens={resolvedCachedInputTokens}
            isByok={resolvedIsByok}
            versionNumber={resultVersion?.versionNumber}
            isNoCodeCompleted={isNoCodeCompleted}
            archivedTasks={archivedTasks}
            runMode={isCurrentStreaming ? liveRunMode : savedRun?.mode}
            onSelectFile={handleSelectFile}
            onRetryGenerateCode={
              isNoCodeCompleted && !isGenerating ? handleRetryGenerateCode : undefined
            }
            onPauseAndSave={
              isCurrentStreaming ? () => void pauseAndSaveContinuation() : undefined
            }
          />
        ) : (
          (isCurrentStreaming || Boolean(reasoningText) || isNoCodeCompleted) && (
            <GenerationStepsCard
              isStreaming={isCurrentStreaming}
              reasoningText={reasoningText}
              hasTextOrFiles={hasTextOrFiles}
              fileCount={isCurrentStreaming ? streamingFileOrder.length : completedChangeItems.length}
              completedFileCount={
                isCurrentStreaming ? completedFilesInStream : completedChangeItems.length
              }
              hasResultVersion={Boolean(resultVersion)}
              versionNumber={resultVersion?.versionNumber}
              elapsedSec={elapsedSec}
              isAbortedOrError={message.status === 'aborted' || message.status === 'error'}
              onRetryGenerateCode={
                isNoCodeCompleted && !isGenerating ? handleRetryGenerateCode : undefined
              }
            />
          )
        )}

        {/* 内联人工审批确认卡：直接挂载在当前运行中的 AI 消息轨迹末端 */}
        {showInlineApproval && pendingApproval && (
          <ToolApprovalCard
            approval={pendingApproval}
            submitting={submittingApprovalId === pendingApproval.approvalId}
            onDecide={respondToApproval}
          />
        )}

        {displayContent && <MarkdownText content={displayContent} />}

        {/* 内联 Agent 反问澄清卡（实时挂起态）：挂载在当前流式 AI 消息末尾 */}
        {showInlineQuestion && pendingQuestion && (
          <UserQuestionCard
            mode="live"
            question={pendingQuestion}
            submitting={submittingQuestion}
            onSubmit={(action, answers, freeformReply) =>
              void submitQuestionAnswer(action, answers, freeformReply)
            }
          />
        )}

        {/* Plan 规划模式输出的结构化执行计划卡 */}
        {planSummary && (
          <ExecutionPlanCard
            plan={planSummary}
            carriedStyleSlug={planCarriedStyleSlug}
            carriedStyleSkill={planCarriedStyleSkill}
            disabled={isGenerating}
            onExecute={() =>
              void executeApprovedPlan(planSummary, {
                sourceMessageId: message.id,
                sourceActiveSkills: savedRun?.activeSkills,
              })
            }
            onAdjust={() => requestFocusComposer()}
          />
        )}

        {/* 流式阶段：实时文件变更清单（图 2 风格） */}
        {isCurrentStreaming && streamingChangeItems.length > 0 && (
          <FileChangesCard
            items={streamingChangeItems}
            isStreaming
            defaultExpanded
            onSelectFile={(path) => handleSelectFile(path, false)}
            onReviewAll={handleReviewAll}
          />
        )}

        {/* 完成阶段：持久化可折叠文件变更清单 + 审阅入口 */}
        {!isCurrentStreaming && completedChangeItems.length > 0 && (
          <FileChangesCard
            items={completedChangeItems}
            isStreaming={false}
            defaultExpanded
            onSelectFile={(path) => handleSelectFile(path, false)}
            onReviewAll={handleReviewAll}
          />
        )}

        {message.status === 'aborted' && (
          <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11.5px] text-[var(--text-muted)]">
            {runOutcome?.stopReason === 'server_restarted' ? (
              <>
                <AlertTriangle className="h-3 w-3 text-[var(--status-warning)]" />
                <span>{message.errorMessage || '服务端重启导致本次生成中断'}</span>
              </>
            ) : (
              <>
                <Square className="h-3 w-3" />
                <span>已手动中止本次生成</span>
              </>
            )}
          </div>
        )}

        {message.status === 'error' && (
          <div className="mt-2.5 flex items-start gap-2 rounded-md border border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{message.errorMessage || '本次生成未完成'}</span>
          </div>
        )}

        {isLatestMessage &&
          !isCurrentStreaming &&
          !isGenerating &&
          (message.status === 'aborted' || message.status === 'error') &&
          (Boolean(recoverableWorkspace?.hasRecoverableWorkspace) ||
            (runOutcome?.stopReason === 'server_restarted' &&
              Boolean(resultVersion || activeVersionId) &&
              !isStageHandoff)) && (
            <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)]/35 p-3">
              <div className="flex items-start gap-2 text-[12px] text-[var(--text-primary)]">
                <HardDriveDownload className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-medium">
                    {recoverableWorkspace?.hasRecoverableWorkspace
                      ? `检测到磁盘工作区有 ${recoverableWorkspace.changedFileCount} 个未入库源码文件（共 ${recoverableWorkspace.fileCount} 个文件）`
                      : '已从工作区恢复当前版本，可基于现有代码继续完成'}
                  </div>
                  {recoverableWorkspace?.hasRecoverableWorkspace &&
                    recoverableWorkspace.sampleFiles.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {recoverableWorkspace.sampleFiles.slice(0, 5).map((f) => (
                          <span
                            key={f}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
                          >
                            {f}
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {recoverableWorkspace?.hasRecoverableWorkspace && (
                  <button
                    type="button"
                    disabled={recoveringWorkspace || isGenerating}
                    onClick={() => void recoverWorkspaceSnapshot()}
                    className="inline-flex h-7.5 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {recoveringWorkspace ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <HardDriveDownload className="h-3.5 w-3.5" />
                    )}
                    <span>从工作区恢复当前代码为版本</span>
                  </button>
                )}

                {Boolean(resultVersion || activeVersionId) && (
                  <button
                    type="button"
                    disabled={recoveringWorkspace || isGenerating}
                    onClick={() => {
                      if (resolvedRunId && runOutcome?.canContinue) {
                        void continueFromRun(resolvedRunId);
                      } else {
                        void sendPrompt('请基于当前已恢复的代码继续完成未完成的功能并通过构建验证');
                      }
                    }}
                    className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <Play className="h-3 w-3" />
                    <span>基于当前代码继续生成</span>
                  </button>
                )}
              </div>
            </div>
          )}

        {resultVersion && (
          <VersionSnapshotCard version={resultVersion} stageBadge={stageSnapshotBadge} />
        )}

        {isLatestMessage &&
          !isCurrentStreaming &&
          !isGenerating &&
          message.status === 'completed' &&
          !pausedQuestion &&
          !isStageHandoff &&
          followUpSuggestions.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {followUpSuggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void sendPrompt(suggestion)}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)]/50 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span className="truncate">{suggestion}</span>
                </button>
              ))}
            </div>
          )}

        {pausedQuestion && resolvedRunId && (
          <UserQuestionCard
            mode="paused"
            pausedQuestion={pausedQuestion}
            submitting={isGenerating}
            onSubmit={(action, answers, userHint) =>
              void resumePausedQuestion(resolvedRunId, action, answers, userHint)
            }
          />
        )}

        {isStageHandoff && runOutcome && resolvedRunId && !handoffDismissed && (
          <StageHandoffCard
            stopReason={runOutcome.stopReason}
            canContinue={runOutcome.canContinue}
            checkpointSummary={runOutcome.checkpointSummary}
            continuationCount={runOutcome.continuationCount}
            hasPreviousVersion={hasPreviousVersion}
            disabled={isGenerating}
            onContinue={(hint) => void continueFromRun(resolvedRunId, hint)}
            onRollback={() => void rollbackToPreviousVersion()}
            onOpenByok={() => openByokSettings()}
            onDismiss={() => setHandoffDismissed(true)}
          />
        )}
      </div>
    </div>
  );
});
