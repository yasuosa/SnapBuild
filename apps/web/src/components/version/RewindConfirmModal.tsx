import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, History, Loader2, Undo2, X } from 'lucide-react';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

export function RewindConfirmModal() {
  const rewindTarget = useWorkspaceStore((s) => s.rewindTarget);
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const messages = useWorkspaceStore((s) => s.messages);
  const versions = useWorkspaceStore((s) => s.versions);
  const draftFiles = useWorkspaceStore((s) => s.draftFiles);
  const draftDeletedPaths = useWorkspaceStore((s) => s.draftDeletedPaths);
  const closeRewindModal = useWorkspaceStore((s) => s.closeRewindModal);
  const confirmRewindSession = useWorkspaceStore((s) => s.confirmRewindSession);
  const [submitting, setSubmitting] = useState(false);

  const preview = useMemo(() => {
    if (!rewindTarget) return null;
    const targetIndex = messages.findIndex((m) => m.id === rewindTarget.messageId);
    if (targetIndex < 0) return null;
    const targetMessage = messages[targetIndex];
    const mode = rewindTarget.mode ?? (targetMessage.role === 'user' ? 'before' : 'after');
    const cutoffIndex = mode === 'before' ? targetIndex : targetIndex + 1;
    const removedMessages = messages.slice(cutoffIndex);
    const removedMsgIds = new Set(removedMessages.map((m) => m.id));
    const removedResultVerIds = new Set(
      removedMessages
        .map((m) => m.resultVersionId)
        .filter((id): id is string => Boolean(id)),
    );

    let minRemovedVersionNumber: number | null = null;
    for (const v of versions) {
      const triggeredByRemoved = Boolean(
        v.triggerMessageId && removedMsgIds.has(v.triggerMessageId),
      );
      if (removedResultVerIds.has(v.id) || triggeredByRemoved) {
        if (minRemovedVersionNumber === null || v.versionNumber < minRemovedVersionNumber) {
          minRemovedVersionNumber = v.versionNumber;
        }
      }
    }

    const removedVersions =
      minRemovedVersionNumber === null
        ? []
        : versions.filter((v) => v.versionNumber >= minRemovedVersionNumber);
    const removedVerIds = new Set(removedVersions.map((v) => v.id));
    const remainingVersions = versions
      .filter((v) => !removedVerIds.has(v.id))
      .sort((a, b) => b.versionNumber - a.versionNumber);
    const targetRollbackVersion = remainingVersions[0] ?? null;

    return {
      targetMessage,
      mode,
      removedMessagesCount: removedMessages.length,
      removedVersions,
      targetRollbackVersion,
    };
  }, [rewindTarget, messages, versions]);

  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        closeRewindModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview, submitting, closeRewindModal]);

  if (!preview || !currentSession) return null;

  const isUserRewind = preview.mode === 'before' && preview.targetMessage.role === 'user';
  const hasUnsavedDrafts =
    Object.keys(draftFiles).length > 0 || draftDeletedPaths.length > 0;
  const promptSnippet = isUserRewind
    ? preview.targetMessage.content.trim().slice(0, 120)
    : '';

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await confirmRewindSession();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!submitting) closeRewindModal();
      }}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            {isUserRewind ? (
              <Undo2 className="h-4 w-4 text-[var(--status-warning)]" />
            ) : (
              <History className="h-4 w-4 text-[var(--status-warning)]" />
            )}
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              {isUserRewind ? '撤回对话并回溯代码' : '回溯会话与代码至此节点'}
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={closeRewindModal}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[12.5px] text-[var(--text-primary)]">
            <p>
              将清除{' '}
              <strong className="font-mono tabular-nums font-semibold text-[var(--status-warning)]">
                {preview.removedMessagesCount}
              </strong>{' '}
              条对话记录
              {preview.removedVersions.length > 0 ? (
                <>
                  与{' '}
                  <strong className="font-mono tabular-nums font-semibold text-[var(--status-warning)]">
                    {preview.removedVersions.length}
                  </strong>{' '}
                  个后续代码版本（
                  {preview.removedVersions
                    .slice()
                    .sort((a, b) => a.versionNumber - b.versionNumber)
                    .map((v) => `v${v.versionNumber}`)
                    .join('、')}
                  ）
                </>
              ) : (
                '（当前代码版本保持不变）'
              )}
              。
            </p>
            <p>
              工作区代码将同步回溯至：
              {preview.targetRollbackVersion ? (
                <strong className="ml-1 font-mono tabular-nums font-semibold text-[var(--accent-focus)]">
                  v{preview.targetRollbackVersion.versionNumber}
                </strong>
              ) : (
                <strong className="ml-1 font-semibold text-[var(--text-primary)]">
                  初始空工作区
                </strong>
              )}
              。
            </p>
          </div>

          {isUserRewind && promptSnippet && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 py-2 text-[12px] text-[var(--text-secondary)]">
              <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                原提问将自动回填至输入框，方便直接修改重发：
              </div>
              <div className="line-clamp-3 break-words text-[var(--text-primary)]">
                {promptSnippet}
                {preview.targetMessage.content.trim().length > 120 ? '…' : ''}
              </div>
            </div>
          )}

          {hasUnsavedDrafts && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-[var(--status-warning-soft)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
              <span>代码编辑器中存在未保存的本地草稿，回溯后这些未保存修改将被清空。</span>
            </div>
          )}

          <p className="text-[11.5px] text-[var(--text-muted)]">
            此操作仅影响当前会话的对话流与工作区版本，已公开发布的分享链接使用独立快照，不受影响。
          </p>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-5 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={closeRewindModal}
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
            ) : isUserRewind ? (
              <Undo2 className="h-3.5 w-3.5" />
            ) : (
              <History className="h-3.5 w-3.5" />
            )}
            <span>{isUserRewind ? '确认撤回并回溯' : '确认回溯到此节点'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
