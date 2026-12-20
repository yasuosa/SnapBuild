import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import type { VersionSource } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { formatRelativeTime } from '../../lib/time';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

const SOURCE_LABELS: Record<VersionSource, string> = {
  ai: 'AI 生成',
  restore: '历史恢复',
  manual: '手动编辑',
};

export function VersionDropdown() {
  const versions = useWorkspaceStore((s) => s.versions);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const selectViewingVersion = useWorkspaceStore((s) => s.selectViewingVersion);
  const setMobilePane = useWorkspaceStore((s) => s.setMobilePane);
  const openRestoreModal = useWorkspaceStore((s) => s.openRestoreModal);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);

  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  if (versions.length === 0) return null;

  const currentIdx = versions.findIndex((v) => v.id === viewingVersionId);
  const resolvedIdx = currentIdx >= 0 ? currentIdx : versions.length - 1;
  const currentVersion = versions[resolvedIdx];
  const isLatest = currentVersion.id === activeVersionId;
  const canPrev = resolvedIdx > 0;
  const canNext = resolvedIdx < versions.length - 1;

  const sortedDesc = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);

  return (
    <div ref={containerRef} className="relative flex items-center">
      <div
        className={cn(
          'flex items-center rounded-md border bg-[var(--bg-elevated)] text-[12px]',
          isLatest ? 'border-[var(--border-default)]' : 'border-amber-500/45 bg-[var(--status-warning-soft)]',
        )}
      >
        <button
          type="button"
          disabled={!canPrev}
          onClick={() => {
            if (canPrev) void selectViewingVersion(versions[resolvedIdx - 1].id);
          }}
          title="上一个版本"
          className="hidden sm:flex h-7 w-7 items-center justify-center border-r border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:hover:bg-transparent transition-colors cursor-pointer"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="flex h-7 items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]/70 transition-colors cursor-pointer"
        >
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              isLatest ? 'bg-[var(--status-success)]' : 'bg-[var(--status-warning)]',
            )}
          />
          <span className="font-mono tabular-nums font-semibold">
            v{currentVersion.versionNumber}
          </span>
          <span
            className={cn(
              'hidden sm:inline text-[11px]',
              isLatest ? 'text-[var(--text-secondary)]' : 'text-[var(--status-warning)] font-medium',
            )}
          >
            · {isLatest ? '最新' : '历史预览'}
          </span>
          <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
        </button>

        <button
          type="button"
          disabled={!canNext}
          onClick={() => {
            if (canNext) void selectViewingVersion(versions[resolvedIdx + 1].id);
          }}
          title="下一个版本"
          className="hidden sm:flex h-7 w-7 items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:hover:bg-transparent transition-colors cursor-pointer"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 版本时间轴下拉列表 */}
      {open && (
        <div className="fixed inset-x-3 top-14 z-50 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden sm:absolute sm:inset-x-auto sm:left-1/2 sm:top-full sm:mt-1.5 sm:w-80 sm:-translate-x-1/2">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
              版本时间轴
            </span>
            <span className="font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
              共 {versions.length} 个快照
            </span>
          </div>

          <div className="max-h-80 overflow-y-auto p-1.5 space-y-1">
            {sortedDesc.map((v) => {
              const viewing = v.id === currentVersion.id;
              const latest = v.id === activeVersionId;
              return (
                <div
                  key={v.id}
                  onClick={() => {
                    void selectViewingVersion(v.id);
                    setOpen(false);
                    if (typeof window !== 'undefined' && window.innerWidth < 768) {
                      setMobilePane('workbench');
                    }
                  }}
                  className={cn(
                    'group flex items-start justify-between gap-2 rounded-lg px-2.5 py-2 transition-colors cursor-pointer',
                    viewing
                      ? 'bg-[var(--bg-subtle)] border border-[var(--border-default)]'
                      : 'border border-transparent hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono tabular-nums text-[12px] font-semibold text-[var(--text-primary)]">
                        v{v.versionNumber}
                      </span>
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {SOURCE_LABELS[v.source]}
                      </span>
                      {latest && (
                        <span className="rounded bg-[var(--status-success)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                          最新
                        </span>
                      )}
                      <span className="ml-auto font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                        {formatRelativeTime(v.createdAt)}
                      </span>
                    </div>
                    <p className="truncate text-[12px] text-[var(--text-secondary)]">
                      {v.summary || v.title || `版本 v${v.versionNumber}`}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1 pt-0.5">
                    {!latest && (
                      <button
                        type="button"
                        disabled={isGenerating}
                        title="非破坏性恢复到此版本"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpen(false);
                          openRestoreModal(v.id);
                        }}
                        className="rounded p-1 text-[var(--text-muted)] opacity-100 sm:opacity-0 sm:group-hover:opacity-100 hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] transition-all cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {viewing && <Check className="h-3.5 w-3.5 text-[var(--accent-focus)]" />}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
