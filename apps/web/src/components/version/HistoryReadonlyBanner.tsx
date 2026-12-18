import { ArrowRight, History, RotateCcw } from 'lucide-react';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

export function HistoryReadonlyBanner() {
  const versions = useWorkspaceStore((s) => s.versions);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const returnToLatestVersion = useWorkspaceStore((s) => s.returnToLatestVersion);
  const openRestoreModal = useWorkspaceStore((s) => s.openRestoreModal);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);

  if (!activeVersionId || !viewingVersionId || viewingVersionId === activeVersionId) {
    return null;
  }

  const viewingVersion = versions.find((v) => v.id === viewingVersionId);
  const activeVersion = versions.find((v) => v.id === activeVersionId);
  if (!viewingVersion || !activeVersion) return null;

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-[var(--status-warning-soft)] px-4 py-2 text-[12px]">
      <div className="flex items-center gap-2 text-[var(--text-primary)]">
        <History className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
        <span>
          正在只读预览历史版本{' '}
          <strong className="font-mono tabular-nums font-semibold">
            v{viewingVersion.versionNumber}
          </strong>
          <span className="text-[var(--text-secondary)]">
            （最新为 <span className="font-mono tabular-nums">v{activeVersion.versionNumber}</span>）
          </span>
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void returnToLatestVersion()}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          <span>返回最新</span>
          <ArrowRight className="h-3 w-3" />
        </button>

        <button
          type="button"
          disabled={isGenerating}
          onClick={() => openRestoreModal(viewingVersion.id)}
          className="inline-flex items-center gap-1 rounded-md bg-[var(--action-primary-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" />
          <span>恢复此版本</span>
        </button>
      </div>
    </div>
  );
}
