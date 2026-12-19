import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, History, Square, User } from 'lucide-react';
import type { Message, Version } from '@snapbuild/shared';
import { computeLineStats, type FileDiffSummary } from '../../lib/fileDiff';
import { MarkdownText } from '../../lib/markdown';
import { formatClockTime } from '../../lib/time';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { AgentTraceTimeline } from './AgentTraceTimeline';
import { AttachmentTray } from './AttachmentTray';
import { FileChangesCard } from './FileChangesCard';
import { GenerationStepsCard } from './GenerationStepsCard';
import { ToolApprovalCard } from './ToolApprovalCard';
import { VersionSnapshotCard } from './VersionSnapshotCard';

interface ChatMessageItemProps {
  message: Message;
  versions: Version[];
}

export function ChatMessageItem({ message, versions }: ChatMessageItemProps) {
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const streamingMessageId = useWorkspaceStore((s) => s.streamingMessageId);
  const streamingStartedAt = useWorkspaceStore((s) => s.streamingStartedAt);
  const streamingFiles = useWorkspaceStore((s) => s.streamingFiles);
  const streamingFileOrder = useWorkspaceStore((s) => s.streamingFileOrder);
  const streamingActiveFilePath = useWorkspaceStore((s) => s.streamingActiveFilePath);
  const streamingBaseFiles = useWorkspaceStore((s) => s.streamingBaseFiles);
  const reasoningText = useWorkspaceStore((s) => s.reasoningByMessage[message.id] ?? '');
  const savedFileChanges = useWorkspaceStore((s) => s.fileChangesByMessage[message.id]);
  const savedRun = useWorkspaceStore((s) => s.runsByMessageId[message.id]);
  const liveTraceSteps = useWorkspaceStore((s) => s.liveTraceSteps);
  const liveRunningCallIds = useWorkspaceStore((s) => s.liveRunningCallIds);
  const liveStepIndex = useWorkspaceStore((s) => s.liveStepIndex);
  const liveMaxSteps = useWorkspaceStore((s) => s.liveMaxSteps);
  const liveActiveSkills = useWorkspaceStore((s) => s.liveActiveSkills);
  const liveRunMode = useWorkspaceStore((s) => s.liveRunMode);
  const agentMode = useWorkspaceStore((s) => s.agentMode);
  const skillsCatalog = useWorkspaceStore((s) => s.skills);
  const pendingApproval = useWorkspaceStore((s) => s.pendingApproval);
  const submittingApprovalId = useWorkspaceStore((s) => s.submittingApprovalId);
  const respondToApproval = useWorkspaceStore((s) => s.respondToApproval);
  const ensureRunSteps = useWorkspaceStore((s) => s.ensureRunSteps);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);
  const selectViewingVersion = useWorkspaceStore((s) => s.selectViewingVersion);
  const sendPrompt = useWorkspaceStore((s) => s.sendPrompt);

  const isCurrentStreaming = isGenerating && streamingMessageId === message.id;
  const [elapsedSec, setElapsedSec] = useState(0);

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

  // 系统恢复事件：渲染为居中克制的事件分隔线
  if (message.role === 'system') {
    return (
      <div className="my-3 flex items-center gap-3 px-1">
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
          <History className="h-3 w-3 text-[var(--status-warning)]" />
          <span>{message.content}</span>
          <span className="font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
            {formatClockTime(message.createdAt)}
          </span>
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
      <div className="space-y-1.5">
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
          <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
            {formatClockTime(message.createdAt)}
          </span>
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
    ? liveRunMode === 'agent' || liveTraceSteps.length > 0
    : Boolean(
        savedRun &&
          ((savedRun.steps && savedRun.steps.length > 0) ||
            (savedRun.mode === 'agent' &&
              (savedRun.stepCount > 0 || savedRun.activeSkills.length > 0))),
      );

  const showInlineApproval = Boolean(isCurrentStreaming && pendingApproval);
  const completedFilesInStream = streamingChangeItems.filter((i) => i.completed).length;
  const hasTextOrFiles = Boolean(message.content) || streamingFileOrder.length > 0;
  const lastLiveStep = liveTraceSteps[liveTraceSteps.length - 1];
  const statusLabel = showInlineApproval
    ? '等待审批确认'
    : streamingFileOrder.length > 0
      ? '正在编写代码'
      : useAgentTimeline && lastLiveStep
        ? lastLiveStep.kind === 'verify'
          ? '构建预检中'
          : lastLiveStep.kind === 'approval'
            ? '等待审批确认'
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
  };

  const handleReviewAll = () => {
    if (isCurrentStreaming) {
      const target = streamingActiveFilePath ?? streamingFileOrder[streamingFileOrder.length - 1];
      if (target) setSelectedFilePath(target);
      setRightTab('code');
      return;
    }
    if (resultVersion) {
      void selectViewingVersion(resultVersion.id);
    }
    if (completedChangeItems[0]) {
      setSelectedFilePath(completedChangeItems[0].path);
    }
    setRightTab('diff');
  };

  const isNoCodeCompleted =
    !isCurrentStreaming &&
    message.status === 'completed' &&
    !resultVersion &&
    completedChangeItems.length === 0;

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
    <div className="space-y-1.5">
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
          <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
            {formatClockTime(message.createdAt)}
          </span>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-[13.5px]">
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
            inputTokens={resolvedInputTokens}
            outputTokens={resolvedOutputTokens}
            cachedInputTokens={resolvedCachedInputTokens}
            isByok={resolvedIsByok}
            versionNumber={resultVersion?.versionNumber}
            isNoCodeCompleted={isNoCodeCompleted}
            onSelectFile={handleSelectFile}
            onRetryGenerateCode={
              isNoCodeCompleted && !isGenerating ? handleRetryGenerateCode : undefined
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

        {message.content && <MarkdownText content={message.content} />}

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
            <Square className="h-3 w-3" />
            <span>已手动中止本次生成</span>
          </div>
        )}

        {message.status === 'error' && (
          <div className="mt-2.5 flex items-start gap-2 rounded-md border border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{message.errorMessage || '本次生成未完成'}</span>
          </div>
        )}

        {resultVersion && <VersionSnapshotCard version={resultVersion} />}
      </div>
    </div>
  );
}
