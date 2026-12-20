import { useEffect, useMemo, useState } from 'react';
import { Check, FileDiff, FolderTree, Loader2, RotateCcw, X } from 'lucide-react';
import type { VersionFile } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { computeFullLineDiff, getFileBadgeInfo, type FileDiffDetail } from '../../lib/fileDiff';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

const EMPTY_BASELINE_ID = '__empty__';

export function DiffViewer() {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const revertSingleFileFromVersion = useWorkspaceStore((s) => s.revertSingleFileFromVersion);

  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );

  const defaultBaselineId = viewingVersion?.parentVersionId ?? EMPTY_BASELINE_ID;
  const [baselineId, setBaselineId] = useState<string>(defaultBaselineId);
  const [localFilesCache, setLocalFilesCache] = useState<Record<string, VersionFile[]>>({});
  const [loadingBaseline, setLoadingBaseline] = useState(false);
  const [confirmRevertPath, setConfirmRevertPath] = useState<string | null>(null);
  const [revertingPath, setRevertingPath] = useState<string | null>(null);
  const [mobileListOpen, setMobileListOpen] = useState(false);

  const isHistoryReadonly = Boolean(
    viewingVersionId && activeVersionId && viewingVersionId !== activeVersionId,
  );
  const canRevert = Boolean(viewingVersionId) && !isGenerating && !isHistoryReadonly;

  // 切换查看版本时自动回归其默认父版本基线并清理确认态
  useEffect(() => {
    setBaselineId(viewingVersion?.parentVersionId ?? EMPTY_BASELINE_ID);
    setConfirmRevertPath(null);
  }, [viewingVersion?.id, viewingVersion?.parentVersionId]);

  // 切换对比基线时关闭未完成的确认胶囊
  useEffect(() => {
    setConfirmRevertPath(null);
  }, [baselineId]);

  const baselineVersion = useMemo(
    () =>
      baselineId && baselineId !== EMPTY_BASELINE_ID
        ? versions.find((v) => v.id === baselineId) ?? null
        : null,
    [versions, baselineId],
  );

  const selectableBaselines = useMemo(
    () =>
      [...versions]
        .filter((v) => v.id !== viewingVersionId)
        .sort((a, b) => b.versionNumber - a.versionNumber),
    [versions, viewingVersionId],
  );

  const currentFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];

  const baselineFiles = useMemo<VersionFile[]>(() => {
    if (!baselineId || baselineId === EMPTY_BASELINE_ID) return [];
    return versionFilesCache[baselineId] ?? localFilesCache[baselineId] ?? [];
  }, [baselineId, versionFilesCache, localFilesCache]);

  useEffect(() => {
    let cancelled = false;
    if (!currentSession || !baselineId || baselineId === EMPTY_BASELINE_ID) {
      setLoadingBaseline(false);
      return;
    }

    if (versionFilesCache[baselineId] || localFilesCache[baselineId]) {
      setLoadingBaseline(false);
      return;
    }

    setLoadingBaseline(true);
    void api
      .getVersionDetail(currentSession.id, baselineId)
      .then((res) => {
        if (!cancelled) {
          setLocalFilesCache((prev) => ({ ...prev, [baselineId]: res.files }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLocalFilesCache((prev) => ({ ...prev, [baselineId]: [] }));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingBaseline(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentSession, baselineId, versionFilesCache, localFilesCache]);

  const baselineContentMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of baselineFiles) {
      map.set(f.path, f.content);
    }
    return map;
  }, [baselineFiles]);

  const diffs = useMemo<FileDiffDetail[]>(() => {
    const newMap = new Map<string, string>();
    for (const f of currentFiles) {
      newMap.set(f.path, f.content);
    }

    const allPaths = Array.from(new Set([...newMap.keys(), ...baselineContentMap.keys()])).sort();
    const changed: FileDiffDetail[] = [];

    for (const p of allPaths) {
      const oldContent = baselineContentMap.get(p);
      const newContent = newMap.get(p);
      if (oldContent === newContent) continue;
      changed.push(computeFullLineDiff(oldContent, newContent, p));
    }

    return changed;
  }, [baselineContentMap, currentFiles]);

  const activeDiff = useMemo(() => {
    if (diffs.length === 0) return null;
    if (selectedFilePath) {
      const hit = diffs.find((d) => d.path === selectedFilePath);
      if (hit) return hit;
    }
    return diffs[0];
  }, [diffs, selectedFilePath]);

  const totalAdded = diffs.reduce((s, d) => s + d.added, 0);
  const totalRemoved = diffs.reduce((s, d) => s + d.removed, 0);

  const handleConfirmRevert = async (path: string) => {
    if (!canRevert || revertingPath) return;
    setRevertingPath(path);
    try {
      const baselineContent = baselineContentMap.get(path);
      const ok = await revertSingleFileFromVersion(path, baselineContent);
      if (ok) {
        setConfirmRevertPath(null);
      }
    } finally {
      setRevertingPath(null);
    }
  };

  if (!viewingVersion) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center text-[var(--text-muted)]">
        <FileDiff className="h-6 w-6 opacity-60" />
        <p className="text-[13px] font-medium text-[var(--text-secondary)]">
          暂无可审阅的版本变更
        </p>
      </div>
    );
  }

  const revertDisabledTitle = isGenerating
    ? '正在生成中，暂不可撤回'
    : isHistoryReadonly
      ? '历史只读版本不可直接撤回，请先切回最新版本'
      : '将此文件还原为当前对比基线版本的内容并生成新快照';

  const sidebarContent = (
    <aside className="flex h-full w-[min(280px,82vw)] md:w-60 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[11.5px]">
        <span className="font-medium text-[var(--text-primary)]">
          {diffs.length} 个变更文件
        </span>
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11px] font-semibold">
            <span className="text-emerald-400">+{totalAdded}</span>
            <span className="text-rose-400">-{totalRemoved}</span>
          </span>
          <button
            type="button"
            onClick={() => setMobileListOpen(false)}
            aria-label="关闭变更文件列表"
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:hidden cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 紧凑「对比基线」下拉选择器 */}
      <div className="border-b border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 px-2.5 py-2 space-y-1">
        <div className="flex items-center justify-between gap-1.5">
          <label
            htmlFor="diff-baseline-select"
            className="shrink-0 text-[10.5px] font-medium text-[var(--text-muted)]"
          >
            对比基线
          </label>
          <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-secondary)]">
            → v{viewingVersion.versionNumber}
          </span>
        </div>
        <select
          id="diff-baseline-select"
          value={baselineId}
          onChange={(e) => setBaselineId(e.target.value)}
          className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] cursor-pointer"
        >
          {selectableBaselines.map((v) => {
            const isParent = v.id === viewingVersion.parentVersionId;
            const labelTitle = v.title?.trim() ? ` · ${v.title.trim().slice(0, 14)}` : '';
            return (
              <option key={v.id} value={v.id}>
                v{v.versionNumber}
                {isParent ? '（父版本）' : ''}
                {labelTitle}
              </option>
            );
          })}
          <option value={EMPTY_BASELINE_ID}>空白基线（查看全部）</option>
        </select>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]/60">
        {loadingBaseline ? (
          <div className="flex items-center justify-center gap-1.5 px-3 py-8 text-[11.5px] text-[var(--text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
            <span>加载基线文件…</span>
          </div>
        ) : diffs.length === 0 ? (
          <div className="px-3 py-8 text-center text-[11.5px] text-[var(--text-muted)]">
            与所选基线无差异
          </div>
        ) : (
          diffs.map((item) => {
            const badge = getFileBadgeInfo(item.path);
            const selected = activeDiff?.path === item.path;
            const isConfirming = confirmRevertPath === item.path;
            const isReverting = revertingPath === item.path;
            return (
              <div
                key={item.path}
                className={cn(
                  'group transition-colors',
                  selected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]',
                )}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setSelectedFilePath(item.path);
                    setMobileListOpen(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedFilePath(item.path);
                      setMobileListOpen(false);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-1.5 px-3 py-2 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className={cn('font-mono text-[10px] font-bold', badge.colorClass)}>
                        {badge.tag}
                      </span>
                      <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                        {badge.fileName}
                      </span>
                    </div>
                    {badge.dirPath && (
                      <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                        /{badge.dirPath}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <span className="flex items-center gap-1 font-mono tabular-nums text-[11px]">
                      <span className="text-emerald-400">+{item.added}</span>
                      <span className="text-rose-400">-{item.removed}</span>
                    </span>

                    {!isConfirming && (
                      <button
                        type="button"
                        disabled={!canRevert || Boolean(revertingPath)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedFilePath(item.path);
                          setConfirmRevertPath(item.path);
                        }}
                        title={revertDisabledTitle}
                        className={cn(
                          'ml-0.5 flex h-5 w-5 items-center justify-center rounded border border-transparent text-[var(--text-muted)] transition-all',
                          canRevert
                            ? 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer'
                            : 'opacity-35 sm:opacity-0 sm:group-hover:opacity-35 cursor-not-allowed',
                        )}
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* 行内二次确认胶囊 */}
                {isConfirming && (
                  <div className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/90 px-3 py-1.5 text-[11px]">
                    <span className="truncate font-medium text-[var(--status-warning)]">
                      确认撤回？
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={isReverting}
                        onClick={() => void handleConfirmRevert(item.path)}
                        className="inline-flex h-5 items-center gap-0.5 rounded bg-[var(--status-warning)] px-1.5 text-[10.5px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        {isReverting ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : (
                          <Check className="h-2.5 w-2.5" />
                        )}
                        <span>确认</span>
                      </button>
                      <button
                        type="button"
                        disabled={isReverting}
                        onClick={() => setConfirmRevertPath(null)}
                        className="inline-flex h-5 items-center rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)]">
      {/* 桌面端固定左侧变更文件列表 */}
      <div className="hidden md:flex h-full shrink-0">{sidebarContent}</div>

      {/* 移动端滑出变更文件与基线抽屉 */}
      {mobileListOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/50 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileListOpen(false)}
        >
          <div className="h-full shadow-2xl" onClick={(e) => e.stopPropagation()}>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* 右侧逐行 Diff 代码区 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {loadingBaseline ? (
          <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
            <span>正在计算与所选基线版本的文件差异…</span>
          </div>
        ) : !activeDiff ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[var(--text-muted)]">
            <FileDiff className="h-6 w-6 opacity-60" />
            <p className="text-[13px] font-medium text-[var(--text-secondary)]">
              当前版本相对所选基线无代码行差异
            </p>
            <p className="text-[12px]">
              {baselineVersion
                ? `基准版本：v${baselineVersion.versionNumber} → 当前查看：v${viewingVersion.versionNumber}`
                : `当前查看：v${viewingVersion.versionNumber}`}
            </p>
            <button
              type="button"
              onClick={() => setMobileListOpen(true)}
              className="mt-1 inline-flex md:hidden h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] cursor-pointer"
            >
              <FolderTree className="h-3.5 w-3.5" />
              <span>切换对比基线</span>
            </button>
          </div>
        ) : (
          <>
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 sm:px-3.5">
              <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => setMobileListOpen(true)}
                  title="切换变更文件与对比基线"
                  className="flex md:hidden h-6 shrink-0 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer"
                >
                  <FolderTree className="h-3 w-3" />
                  <span className="font-mono tabular-nums">{diffs.length}</span>
                </button>
                <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                  {activeDiff.path}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[11px] font-semibold">
                  <span className="text-emerald-400">+{activeDiff.added}</span>
                  <span className="text-rose-400">-{activeDiff.removed}</span>
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {confirmRevertPath === activeDiff.path ? (
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] pl-2.5 pr-1 py-0.5 text-[11px]">
                    <span className="font-medium text-[var(--status-warning)]">
                      {baselineContentMap.has(activeDiff.path)
                        ? '确认撤回？'
                        : '确认移除此新增文件？'}
                    </span>
                    <button
                      type="button"
                      disabled={revertingPath === activeDiff.path}
                      onClick={() => void handleConfirmRevert(activeDiff.path)}
                      className="inline-flex h-5 items-center gap-0.5 rounded-full bg-[var(--status-warning)] px-2 text-[10.5px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {revertingPath === activeDiff.path ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : (
                        <Check className="h-2.5 w-2.5" />
                      )}
                      <span>确认</span>
                    </button>
                    <button
                      type="button"
                      disabled={revertingPath === activeDiff.path}
                      onClick={() => setConfirmRevertPath(null)}
                      className="inline-flex h-5 items-center gap-0.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      <X className="h-2.5 w-2.5" />
                      <span>取消</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={!canRevert || Boolean(revertingPath)}
                    onClick={() => setConfirmRevertPath(activeDiff.path)}
                    title={revertDisabledTitle}
                    className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span className="hidden sm:inline">撤回此文件</span>
                    <span className="sm:hidden">撤回</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-auto font-mono text-[12.5px] leading-[1.6]">
              {activeDiff.lines.map((line, idx) => (
                <div
                  key={idx}
                  className={cn(
                    'flex min-w-max border-l-2',
                    line.type === 'add' &&
                      'border-emerald-500/80 bg-emerald-500/12 text-[var(--text-primary)]',
                    line.type === 'remove' &&
                      'border-rose-500/80 bg-rose-500/12 text-[var(--text-secondary)]',
                    line.type === 'context' &&
                      'border-transparent text-[var(--text-secondary)]',
                  )}
                >
                  <span className="w-11 shrink-0 select-none px-2 text-right tabular-nums text-[11px] text-[var(--text-muted)] opacity-70">
                    {line.oldLine ?? ''}
                  </span>
                  <span className="w-11 shrink-0 select-none border-r border-[var(--border-subtle)] px-2 text-right tabular-nums text-[11px] text-[var(--text-muted)] opacity-70">
                    {line.newLine ?? ''}
                  </span>
                  <span
                    className={cn(
                      'w-6 shrink-0 select-none text-center font-bold',
                      line.type === 'add' && 'text-emerald-400',
                      line.type === 'remove' && 'text-rose-400',
                      line.type === 'context' && 'text-transparent',
                    )}
                  >
                    {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                  </span>
                  <pre className="pr-6 whitespace-pre">{line.text || ' '}</pre>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
