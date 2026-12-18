import { useEffect, useState } from 'react';
import { Loader2, RotateCcw, X } from 'lucide-react';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

export function RestoreConfirmModal() {
  const restoreTargetVersionId = useWorkspaceStore((s) => s.restoreTargetVersionId);
  const versions = useWorkspaceStore((s) => s.versions);
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const closeRestoreModal = useWorkspaceStore((s) => s.closeRestoreModal);
  const confirmRestoreVersion = useWorkspaceStore((s) => s.confirmRestoreVersion);
  const [submitting, setSubmitting] = useState(false);

  const targetVersion = restoreTargetVersionId
    ? versions.find((v) => v.id === restoreTargetVersionId) ?? null
    : null;

  useEffect(() => {
    if (!targetVersion) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        closeRestoreModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [targetVersion, submitting, closeRestoreModal]);

  if (!targetVersion || !currentSession) return null;

  const nextVersionNumber =
    Math.max(
      currentSession.latestVersionNumber,
      ...versions.map((v) => v.versionNumber),
      0,
    ) + 1;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await confirmRestoreVersion(targetVersion.id);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!submitting) closeRestoreModal();
      }}
    >
      <div
        className="w-full max-w-md rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-[var(--status-warning)]" />
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              恢复历史版本 v{targetVersion.versionNumber}
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={closeRestoreModal}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          <p>
            SnapBuild 采用<strong className="font-medium text-[var(--text-primary)]">非破坏性版本恢复</strong>机制：
          </p>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[12.5px] text-[var(--text-primary)]">
            将完整复制{' '}
            <span className="font-mono tabular-nums font-semibold">
              v{targetVersion.versionNumber}
            </span>{' '}
            的全部前后端源码，创建全新快照{' '}
            <span className="font-mono tabular-nums font-semibold text-[var(--accent-focus)]">
              v{nextVersionNumber}
            </span>{' '}
            并设为当前最新版本，原有所有历史版本都会完整保留。
          </div>
          {targetVersion.summary && (
            <p className="text-[12px] text-[var(--text-muted)]">
              目标快照摘要：{targetVersion.summary}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-5 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={closeRestoreModal}
            className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            <span>确认创建 v{nextVersionNumber}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
