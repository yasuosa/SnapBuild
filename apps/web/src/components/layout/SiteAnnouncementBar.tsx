import { AlertTriangle, Info, X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

export function SiteAnnouncementBar() {
  const siteConfig = useWorkspaceStore((s) => s.siteConfig);
  const dismissedAnnouncementText = useWorkspaceStore((s) => s.dismissedAnnouncementText);
  const dismissAnnouncement = useWorkspaceStore((s) => s.dismissAnnouncement);

  const announcement = siteConfig?.announcement;
  if (!announcement || !announcement.enabled) return null;

  const text = announcement.text.trim();
  if (!text || dismissedAnnouncementText === announcement.text) return null;

  const isWarning = announcement.type === 'warning';

  return (
    <div
      role="status"
      className={cn(
        'flex min-h-8 shrink-0 items-center justify-between gap-3 border-b px-3.5 py-1 text-[12px] select-none',
        isWarning
          ? 'border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
          : 'border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] text-[var(--text-primary)]',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
        {isWarning ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
        ) : (
          <Info className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
        )}
        <span className="truncate font-medium leading-snug">{text}</span>
      </div>

      <button
        type="button"
        onClick={dismissAnnouncement}
        aria-label="关闭全站公告"
        title="关闭公告"
        className={cn(
          'flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors cursor-pointer',
          isWarning
            ? 'text-[var(--status-warning)] hover:bg-[var(--status-warning)]/15'
            : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
