import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileDiff,
  Loader2,
  Trash2,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { getFileBadgeInfo, type FileDiffSummary } from '../../lib/fileDiff';

interface FileChangesCardProps {
  items: FileDiffSummary[];
  isStreaming?: boolean;
  defaultExpanded?: boolean;
  onSelectFile: (path: string) => void;
  onReviewAll?: () => void;
  className?: string;
}

export function FileChangesCard({
  items,
  isStreaming = false,
  defaultExpanded = true,
  onSelectFile,
  onReviewAll,
  className,
}: FileChangesCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (items.length === 0) return null;

  const totalAdded = items.reduce((sum, item) => sum + item.added, 0);
  const totalRemoved = items.reduce((sum, item) => sum + item.removed, 0);

  return (
    <div
      className={cn(
        'mt-2.5 overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]',
        className,
      )}
    >
      {/* 顶栏汇总：与 IDE 变更审阅卡片一致 */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 items-center gap-2 text-left text-[12px] font-medium text-[var(--text-primary)] hover:opacity-90 cursor-pointer"
        >
          {isStreaming ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />
          ) : null}
          <span className="whitespace-nowrap">
            {items.length} 个文件变更
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11.5px] font-semibold">
            <span className="text-emerald-400">+{totalAdded}</span>
            <span className="text-rose-400">-{totalRemoved}</span>
          </span>
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
        </button>

        {onReviewAll && (
          <button
            type="button"
            onClick={onReviewAll}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <FileDiff className="h-3 w-3" />
            <span>{isStreaming ? '查看代码' : '审阅'}</span>
          </button>
        )}
      </div>

      {/* 文件变更列表 */}
      {expanded && (
        <div className="divide-y divide-[var(--border-subtle)]/70">
          {items.map((item) => {
            const badge = getFileBadgeInfo(item.path);
            const active = Boolean(item.isActive && !item.completed);

            return (
              <button
                key={item.path}
                type="button"
                onClick={() => onSelectFile(item.path)}
                className={cn(
                  'group flex w-full items-center justify-between gap-2.5 px-3 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]/80 cursor-pointer',
                  active && 'bg-[var(--accent-soft)]/50',
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {/* 语言微标 */}
                  <span
                    className={cn(
                      'inline-flex w-8 shrink-0 items-center justify-center rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[9.5px] font-bold tracking-tight',
                      badge.colorClass,
                    )}
                  >
                    {badge.tag}
                  </span>

                  {/* 文件名 + 目录路径 */}
                  <div className="flex min-w-0 items-baseline gap-1.5 truncate">
                    <span
                      className={cn(
                        'shrink-0 font-mono text-[12px] font-medium text-[var(--text-primary)]',
                        item.action === 'delete' && 'line-through text-[var(--text-muted)]',
                      )}
                    >
                      {badge.fileName}
                    </span>
                    {badge.dirPath && (
                      <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                        /{badge.dirPath}
                      </span>
                    )}
                  </div>
                </div>

                {/* 右侧增删行数与实时状态 */}
                <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums text-[11.5px]">
                  {item.action === 'delete' ? (
                    <span className="inline-flex items-center gap-1 text-rose-400">
                      <Trash2 className="h-3 w-3" />
                      -{item.removed}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="text-emerald-400">+{item.added}</span>
                      <span className="text-rose-400">-{item.removed}</span>
                    </span>
                  )}

                  {isStreaming && (
                    <span className="flex w-3.5 items-center justify-center">
                      {item.completed ? (
                        <Check className="h-3 w-3 text-[var(--status-success)]" />
                      ) : active ? (
                        <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-focus)]" />
                      ) : null}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
