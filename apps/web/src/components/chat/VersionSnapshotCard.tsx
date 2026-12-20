import { ArrowUpRight, CheckCircle2, Layers } from 'lucide-react';
import type { Version, VersionSource } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

const SOURCE_LABELS: Record<VersionSource, string> = {
  ai: 'AI 生成',
  restore: '历史恢复',
  manual: '手动编辑',
};

interface VersionSnapshotCardProps {
  version: Version;
  stageBadge?: {
    label: string;
    tone: 'warning' | 'danger';
  } | null;
}

export function VersionSnapshotCard({ version, stageBadge }: VersionSnapshotCardProps) {
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const selectViewingVersion = useWorkspaceStore((s) => s.selectViewingVersion);
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const setMobilePane = useWorkspaceStore((s) => s.setMobilePane);

  const isViewing = viewingVersionId === version.id;
  const isLatest = activeVersionId === version.id;

  const handleClick = () => {
    void selectViewingVersion(version.id);
    setRightTab('preview');
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobilePane('workbench');
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className={cn(
        'group mt-2.5 flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-all cursor-pointer',
        isViewing
          ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/50'
          : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/60',
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[12px] font-semibold text-[var(--text-primary)]">
            <Layers className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            v{version.versionNumber}
          </span>
          <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {SOURCE_LABELS[version.source]}
          </span>
          {stageBadge ? (
            <span
              className={cn(
                'rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none',
                stageBadge.tone === 'danger'
                  ? 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                  : 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
              )}
            >
              {stageBadge.label}
            </span>
          ) : (
            isLatest && (
              <span className="rounded bg-[var(--status-success)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                最新
              </span>
            )
          )}
          {isViewing && (
            <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--accent-focus)]">
              <CheckCircle2 className="h-3 w-3" />
              当前预览
            </span>
          )}
        </div>
        <p className="truncate text-[12px] text-[var(--text-secondary)]">
          {version.summary || version.title || `快照 v${version.versionNumber}`}
        </p>
      </div>

      <ArrowUpRight
        className={cn(
          'h-4 w-4 shrink-0 transition-transform',
          isViewing
            ? 'text-[var(--accent-focus)]'
            : 'text-[var(--text-muted)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--text-primary)]',
        )}
      />
    </button>
  );
}
