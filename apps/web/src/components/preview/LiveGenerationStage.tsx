import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  Check,
  CheckCircle2,
  Circle,
  Eye,
  FileCode2,
  Loader2,
  Trash2,
} from 'lucide-react';
import { getLanguageFromPath } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { computeLineStats, getFileBadgeInfo } from '../../lib/fileDiff';
import { highlightCodeToLines } from '../../lib/highlight';
import { useStreamStore } from '../../stores/useStreamStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

interface LiveGenerationStageProps {
  hasPreviousPreview: boolean;
  previewToggleLabel?: string;
  onShowPreviousPreview?: () => void;
}

export function LiveGenerationStage({
  hasPreviousPreview,
  previewToggleLabel,
  onShowPreviousPreview,
}: LiveGenerationStageProps) {
  const streamingStartedAt = useStreamStore((s) => s.streamingStartedAt);
  const streamingReasoning = useStreamStore((s) => s.streamingReasoning);
  const streamingText = useStreamStore((s) => s.streamingText);
  const streamingFiles = useStreamStore((s) => s.streamingFiles);
  const streamingFileOrder = useStreamStore((s) => s.streamingFileOrder);
  const streamingActiveFilePath = useStreamStore((s) => s.streamingActiveFilePath);
  const streamingBaseFiles = useStreamStore((s) => s.streamingBaseFiles);
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const liveStepIndex = useStreamStore((s) => s.liveStepIndex);
  const liveMaxSteps = useStreamStore((s) => s.liveMaxSteps);
  const liveTraceSteps = useStreamStore((s) => s.liveTraceSteps);
  const liveRunningCallIds = useStreamStore((s) => s.liveRunningCallIds);
  const liveActiveSkills = useStreamStore((s) => s.liveActiveSkills);
  const liveRunMode = useStreamStore((s) => s.liveRunMode);
  const skillsCatalog = useWorkspaceStore((s) => s.skills);

  const [manualFilePath, setManualFilePath] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [autoFollow, setAutoFollow] = useState(true);
  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const reasoningScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!streamingStartedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () =>
      setElapsedSec(Math.max(0, Math.floor((Date.now() - streamingStartedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [streamingStartedAt]);

  // 切换到新文件开始写入时自动跟随（除非用户刚点选了其它文件）
  useEffect(() => {
    if (streamingActiveFilePath && !manualFilePath) {
      setAutoFollow(true);
    }
  }, [streamingActiveFilePath, manualFilePath]);

  useEffect(() => {
    if (streamingFileOrder.length === 0) {
      setManualFilePath(null);
    }
  }, [streamingFileOrder.length]);

  const viewingPath = useMemo(() => {
    if (manualFilePath && streamingFiles[manualFilePath]) {
      return manualFilePath;
    }
    if (streamingActiveFilePath && streamingFiles[streamingActiveFilePath]) {
      return streamingActiveFilePath;
    }
    return streamingFileOrder[streamingFileOrder.length - 1] ?? null;
  }, [manualFilePath, streamingActiveFilePath, streamingFiles, streamingFileOrder]);

  const viewingFile = viewingPath ? streamingFiles[viewingPath] : null;

  const fileRows = useMemo(() => {
    return streamingFileOrder.map((path) => {
      const f = streamingFiles[path];
      const stats = computeLineStats(streamingBaseFiles[path], f?.content ?? '', f?.action ?? 'upsert');
      return {
        path,
        action: f?.action ?? 'upsert',
        completed: Boolean(f?.completed),
        isActive: path === streamingActiveFilePath && !f?.completed,
        added: stats.added,
        removed: stats.removed,
      };
    });
  }, [streamingFileOrder, streamingFiles, streamingBaseFiles, streamingActiveFilePath]);

  const totalAdded = fileRows.reduce((s, r) => s + r.added, 0);
  const totalRemoved = fileRows.reduce((s, r) => s + r.removed, 0);
  const completedCount = fileRows.filter((r) => r.completed).length;

  const highlightedLines = useMemo(() => {
    if (!viewingFile || !viewingPath) return [];
    const lang = getLanguageFromPath(viewingPath);
    return highlightCodeToLines(viewingFile.content, lang);
  }, [viewingFile, viewingPath]);

  // 自动跟底滚动实时代码与思考流
  useEffect(() => {
    if (autoFollow && codeScrollRef.current) {
      codeScrollRef.current.scrollTop = codeScrollRef.current.scrollHeight;
    }
  }, [viewingFile?.content, autoFollow]);

  useEffect(() => {
    if (reasoningScrollRef.current) {
      reasoningScrollRef.current.scrollTop = reasoningScrollRef.current.scrollHeight;
    }
  }, [streamingReasoning]);

  const hasStartedWriting = streamingFileOrder.length > 0;
  const hasOutputText = Boolean(streamingText.trim());
  const hasVerifyStep = useMemo(
    () => liveTraceSteps.some((st) => st.kind === 'verify' || st.toolName === 'verify_build'),
    [liveTraceSteps],
  );
  const step1Done = hasStartedWriting || hasOutputText || liveTraceSteps.length > 0;
  const step2Running = hasStartedWriting || hasOutputText || liveStepIndex > 1;
  const step2Done =
    hasStartedWriting && completedCount === fileRows.length && (hasVerifyStep || liveRunMode === 'fast');
  const waitingNextFile = hasStartedWriting && completedCount === fileRows.length && !hasVerifyStep && liveRunMode === 'agent';

  const skillNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const sk of skillsCatalog) {
      map.set(sk.slug, sk.name);
    }
    return map;
  }, [skillsCatalog]);

  const activeRunningSteps = useMemo(
    () => liveTraceSteps.filter((st) => Boolean(st.callId && liveRunningCallIds[st.callId])),
    [liveTraceSteps, liveRunningCallIds],
  );
  const recentSteps = useMemo(() => liveTraceSteps.slice(-6), [liveTraceSteps]);
  const latestProseLine = useMemo(() => {
    const lines = streamingText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return lines[lines.length - 1] ?? '';
  }, [streamingText]);

  const formatStepTarget = (st: (typeof liveTraceSteps)[number]): string => {
    const args = st.argsPreview ?? {};
    const pathVal =
      typeof args.path === 'string' && args.path.trim()
        ? args.path.trim()
        : typeof args.filePath === 'string' && args.filePath.trim()
          ? args.filePath.trim()
          : '';
    if (pathVal) return pathVal;
    const slugVal = typeof args.slug === 'string' && args.slug.trim() ? args.slug.trim() : '';
    if (slugVal) return skillNameMap.get(slugVal) ?? slugVal;
    const queryVal = typeof args.query === 'string' && args.query.trim() ? args.query.trim() : '';
    if (queryVal) return queryVal;
    return st.resultSummary ? st.resultSummary.split('\n')[0] : st.toolName;
  };

  const preWriteTitle = (() => {
    const roundPrefix =
      liveRunMode === 'agent' && liveStepIndex > 0
        ? `第 ${liveStepIndex}${liveMaxSteps > 0 ? `/${liveMaxSteps}` : ''} 轮 · `
        : '';
    if (activeRunningSteps.length > 0) {
      const currentTool = activeRunningSteps[activeRunningSteps.length - 1];
      return `${roundPrefix}正在执行 ${currentTool.toolName}（${formatStepTarget(currentTool)}）…`;
    }
    if (streamingReasoning) {
      return `${roundPrefix}模型正在深度思考并规划代码结构…`;
    }
    if (liveTraceSteps.length > 0 || hasOutputText || liveStepIndex > 1) {
      return `${roundPrefix}模型正在结合上下文生成代码文件…`;
    }
    return '正在连接模型并分析需求…';
  })();

  const handleCodeScroll = () => {
    const el = codeScrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setAutoFollow(nearBottom);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* 顶部横向实时步骤进度条 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 sm:px-4 py-2">
        <div className="flex items-center gap-2 sm:gap-3 text-[11px] sm:text-[12px]">
          <span className="inline-flex items-center gap-1.5">
            {step1Done ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-success)]" />
            ) : (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
            )}
            <span className={step1Done ? 'text-[var(--text-secondary)]' : 'font-medium text-[var(--text-primary)]'}>
              1. 方案规划
            </span>
          </span>

          <span className="text-[var(--border-strong)]">/</span>

          <span className="inline-flex items-center gap-1.5">
            {step2Done ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-success)]" />
            ) : step2Running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
            ) : (
              <Circle className="h-3.5 w-3.5 text-[var(--text-disabled)]" />
            )}
            <span
              className={
                step2Running && !step2Done
                  ? 'font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'
              }
            >
              2. 实时写码{fileRows.length > 0 ? ` (${completedCount}/${fileRows.length})` : ''}
            </span>
          </span>

          <span className="text-[var(--border-strong)]">/</span>

          <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
            {step2Done ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
            ) : (
              <Circle className="h-3.5 w-3.5 text-[var(--text-disabled)]" />
            )}
            <span>3. 沙箱渲染</span>
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          {fileRows.length > 0 && (
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11.5px] font-semibold">
              <span className="text-emerald-400">+{totalAdded}</span>
              <span className="text-rose-400">-{totalRemoved}</span>
            </span>
          )}
          {liveRunMode === 'agent' && liveStepIndex > 0 && (
            <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
              第 {liveStepIndex}
              {liveMaxSteps > 0 ? `/${liveMaxSteps}` : ''} 轮
            </span>
          )}
          <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
            {elapsedSec}s
          </span>
          {hasPreviousPreview && onShowPreviousPreview && (
            <button
              type="button"
              onClick={onShowPreviousPreview}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Eye className="h-3 w-3" />
              <span>{previewToggleLabel || '看上一版预览'}</span>
            </button>
          )}
        </div>
      </div>

      {/* 主体区：写码开始后双栏实时直播代码，思考阶段展示实时规划画布 */}
      {hasStartedWriting && viewingPath && viewingFile ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* 左侧：实时变更文件清单（类似图 2） */}
          <aside className="hidden w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 lg:flex">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[11.5px]">
              <span className="font-medium text-[var(--text-primary)]">
                {fileRows.length} 个文件变更
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11px] font-semibold">
                <span className="text-emerald-400">+{totalAdded}</span>
                <span className="text-rose-400">-{totalRemoved}</span>
              </span>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]/60">
              {fileRows.map((row) => {
                const badge = getFileBadgeInfo(row.path);
                const selected = row.path === viewingPath;
                return (
                  <button
                    key={row.path}
                    type="button"
                    onClick={() => {
                      setManualFilePath(row.path);
                      setAutoFollow(true);
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer',
                      selected && 'bg-[var(--accent-soft)]',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex w-8 shrink-0 items-center justify-center rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[9.5px] font-bold',
                          badge.colorClass,
                        )}
                      >
                        {badge.tag}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                          {badge.fileName}
                        </div>
                        {badge.dirPath && (
                          <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                            /{badge.dirPath}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[11px]">
                      {row.action === 'delete' ? (
                        <span className="inline-flex items-center gap-0.5 text-rose-400">
                          <Trash2 className="h-3 w-3" />-{row.removed}
                        </span>
                      ) : (
                        <>
                          <span className="text-emerald-400">+{row.added}</span>
                          <span className="text-rose-400">-{row.removed}</span>
                        </>
                      )}
                      {row.completed ? (
                        <Check className="h-3 w-3 text-[var(--status-success)]" />
                      ) : row.isActive ? (
                        <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-focus)]" />
                      ) : null}
                    </div>
                  </button>
                );
              })}

              {waitingNextFile && (
                <div className="flex items-center gap-2 px-3 py-2.5 text-[11.5px] text-[var(--text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />
                  <span className="truncate">模型正在继续编写下一个文件…</span>
                </div>
              )}
            </div>
          </aside>

          {/* 右侧：实时流式高亮源码直播 */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* 窄屏横向文件切换胶囊栏 */}
            {fileRows.length > 1 && (
              <div className="flex lg:hidden shrink-0 items-center gap-1.5 overflow-x-auto no-scrollbar border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-1.5">
                {fileRows.map((row) => {
                  const badge = getFileBadgeInfo(row.path);
                  const selected = row.path === viewingPath;
                  return (
                    <button
                      key={row.path}
                      type="button"
                      onClick={() => {
                        setManualFilePath(row.path);
                        setAutoFollow(true);
                      }}
                      className={cn(
                        'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 font-mono text-[11px] transition-colors cursor-pointer',
                        selected
                          ? 'border-[var(--accent-focus)]/50 bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                      )}
                    >
                      <span>{badge.fileName}</span>
                      {row.completed ? (
                        <Check className="h-2.5 w-2.5 text-[var(--status-success)]" />
                      ) : row.isActive ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin text-[var(--accent-focus)]" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-3.5">
              <div className="flex min-w-0 items-center gap-2">
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                  {viewingPath}
                </span>
                {!viewingFile.completed && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-focus)]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-focus)]" />
                    写入中
                  </span>
                )}
              </div>

              <span className="shrink-0 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                {viewingFile.lineCount} 行
                <span className="hidden sm:inline"> · 写完自动切回交互预览</span>
              </span>
            </div>

            <div
              ref={codeScrollRef}
              onScroll={handleCodeScroll}
              className="flex-1 overflow-auto bg-[var(--bg-canvas)] py-3 font-mono text-[12.5px] leading-[1.65]"
            >
              {highlightedLines.map((htmlLine, idx) => {
                const isLast = idx === highlightedLines.length - 1;
                return (
                  <div key={idx} className="flex min-w-max hover:bg-[var(--bg-hover)]/40">
                    <span className="w-12 shrink-0 select-none pr-3 text-right tabular-nums text-[11px] text-[var(--text-muted)] opacity-60">
                      {idx + 1}
                    </span>
                    <span className="pr-6 whitespace-pre">
                      <span dangerouslySetInnerHTML={{ __html: htmlLine || '&nbsp;' }} />
                      {isLast && !viewingFile.completed && (
                        <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-[var(--accent-focus)] align-middle" />
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* 思考规划阶段：居中结构化工作台卡片，彻底告别空白转圈 */
        <div className="flex flex-1 items-center justify-center overflow-auto p-6">
          <div className="w-full max-w-xl rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 shadow-lg space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--accent-focus)]">
                  <Brain className="h-4.5 w-4.5 animate-pulse" />
                </div>
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    {preWriteTitle}
                  </h3>
                  <p className="text-[12px] text-[var(--text-muted)]">
                    目标栈：{currentSession?.frontendStack ?? 'react-ts'}
                    {currentSession && currentSession.backendStack !== 'none'
                      ? ` + ${currentSession.backendStack}`
                      : '（纯前端离线沙箱）'}
                    {' · 开始写入首个文件后此处自动切换逐行源码直播'}
                  </p>
                </div>
              </div>
            </div>

            {liveActiveSkills.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)]">已加载技能：</span>
                {liveActiveSkills.map((slug) => (
                  <span
                    key={slug}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                  >
                    <span>✦</span>
                    <span>{skillNameMap.get(slug) ?? slug}</span>
                  </span>
                ))}
              </div>
            )}

            {recentSteps.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
                  <span>实时执行步骤</span>
                  <span className="font-mono tabular-nums">
                    已完成 {liveTraceSteps.length - activeRunningSteps.length} / {liveTraceSteps.length} 步
                  </span>
                </div>
                <div className="divide-y divide-[var(--border-subtle)]/60">
                  {recentSteps.map((st) => {
                    const isRunning = Boolean(st.callId && liveRunningCallIds[st.callId]);
                    return (
                      <div
                        key={st.id}
                        className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11.5px]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {isRunning ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent-focus)]" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--status-success)]" />
                          )}
                          <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                            {st.toolName}
                          </span>
                          <span className="truncate font-mono text-[11.5px] text-[var(--text-primary)]">
                            {formatStepTarget(st)}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                          {isRunning
                            ? '进行中…'
                            : st.durationMs > 0
                              ? `${st.durationMs}ms`
                              : '完成'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {latestProseLine && !streamingReasoning && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {latestProseLine}
              </div>
            )}

            {streamingReasoning ? (
              <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
                  <span>实时推理过程</span>
                  <span className="font-mono tabular-nums">
                    已输出 {streamingReasoning.length.toLocaleString()} 字
                  </span>
                </div>
                <div
                  ref={reasoningScrollRef}
                  className="max-h-52 overflow-y-auto px-3.5 py-3 text-[12.5px] leading-[1.65] text-[var(--text-secondary)] whitespace-pre-wrap break-words"
                >
                  {streamingReasoning}
                </div>
              </div>
            ) : recentSteps.length === 0 && !latestProseLine ? (
              <div className="rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)]/70 px-4 py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                正在等待上游模型返回首个流式数据块…
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
