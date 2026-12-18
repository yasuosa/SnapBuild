import { useEffect, useMemo, useState } from 'react';
import { FileDiff, Loader2 } from 'lucide-react';
import type { VersionFile } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { computeFullLineDiff, getFileBadgeInfo, type FileDiffDetail } from '../../lib/fileDiff';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

export function DiffViewer() {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);

  const [parentFiles, setParentFiles] = useState<VersionFile[] | null>(null);
  const [loadingParent, setLoadingParent] = useState(false);

  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );
  const parentVersion = useMemo(
    () =>
      viewingVersion?.parentVersionId
        ? versions.find((v) => v.id === viewingVersion.parentVersionId) ?? null
        : null,
    [versions, viewingVersion],
  );
  const currentFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];

  useEffect(() => {
    let cancelled = false;
    if (!currentSession || !viewingVersion?.parentVersionId) {
      setParentFiles([]);
      setLoadingParent(false);
      return;
    }

    const parentId = viewingVersion.parentVersionId;
    const cached = versionFilesCache[parentId];
    if (cached) {
      setParentFiles(cached);
      setLoadingParent(false);
      return;
    }

    setLoadingParent(true);
    void api
      .getVersionDetail(currentSession.id, parentId)
      .then((res) => {
        if (!cancelled) {
          setParentFiles(res.files);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setParentFiles([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingParent(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentSession, viewingVersion?.parentVersionId, versionFilesCache]);

  const diffs = useMemo<FileDiffDetail[]>(() => {
    const oldMap = new Map<string, string>();
    for (const f of parentFiles ?? []) {
      oldMap.set(f.path, f.content);
    }
    const newMap = new Map<string, string>();
    for (const f of currentFiles) {
      newMap.set(f.path, f.content);
    }

    const allPaths = Array.from(new Set([...newMap.keys(), ...oldMap.keys()])).sort();
    const changed: FileDiffDetail[] = [];

    for (const p of allPaths) {
      const oldContent = oldMap.get(p);
      const newContent = newMap.get(p);
      if (oldContent === newContent) continue;
      changed.push(computeFullLineDiff(oldContent, newContent, p));
    }

    return changed;
  }, [parentFiles, currentFiles]);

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

  if (loadingParent) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
        <span>正在计算与上一版本的文件差异…</span>
      </div>
    );
  }

  if (!viewingVersion || diffs.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[var(--text-muted)]">
        <FileDiff className="h-6 w-6 opacity-60" />
        <p className="text-[13px] font-medium text-[var(--text-secondary)]">
          {viewingVersion ? '当前版本相对基准版本无代码行差异' : '暂无可审阅的版本变更'}
        </p>
        {parentVersion && (
          <p className="text-[12px]">基准版本：v{parentVersion.versionNumber}</p>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-[var(--bg-canvas)]">
      {/* 左侧变更文件列表 */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[11.5px]">
          <span className="font-medium text-[var(--text-primary)]">
            {diffs.length} 个变更文件
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11px] font-semibold">
            <span className="text-emerald-400">+{totalAdded}</span>
            <span className="text-rose-400">-{totalRemoved}</span>
          </span>
        </div>

        <div className="px-3 py-1.5 text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]/70">
          {parentVersion
            ? `对比 v${parentVersion.versionNumber} → v${viewingVersion.versionNumber}`
            : `初始版本 v${viewingVersion.versionNumber}（全部新增）`}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]/60">
          {diffs.map((item) => {
            const badge = getFileBadgeInfo(item.path);
            const selected = activeDiff?.path === item.path;
            return (
              <button
                key={item.path}
                type="button"
                onClick={() => setSelectedFilePath(item.path)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer',
                  selected && 'bg-[var(--accent-soft)]',
                )}
              >
                <div className="min-w-0">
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

                <div className="flex shrink-0 items-center gap-1 font-mono tabular-nums text-[11px]">
                  <span className="text-emerald-400">+{item.added}</span>
                  <span className="text-rose-400">-{item.removed}</span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* 右侧逐行 Diff 代码区 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {activeDiff && (
          <>
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5">
              <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                {activeDiff.path}
              </span>
              <span className="inline-flex items-center gap-2 font-mono tabular-nums text-[11.5px] font-semibold">
                <span className="text-emerald-400">+{activeDiff.added}</span>
                <span className="text-rose-400">-{activeDiff.removed}</span>
              </span>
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
