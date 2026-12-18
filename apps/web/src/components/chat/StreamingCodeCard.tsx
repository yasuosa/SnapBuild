import { Check, Code2, FileCode2, Loader2, Trash2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useWorkspaceStore, type StreamingFileState } from '../../stores/useWorkspaceStore';

interface StreamingCodeCardProps {
  fileOrder: string[];
  files: Record<string, StreamingFileState>;
  activeFilePath: string | null;
}

export function StreamingCodeCard({
  fileOrder,
  files,
  activeFilePath,
}: StreamingCodeCardProps) {
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);

  if (fileOrder.length === 0) {
    return (
      <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
        <span>正在规划文件结构并编写代码…</span>
      </div>
    );
  }

  const handleOpenCode = (path: string) => {
    setSelectedFilePath(path);
    setRightTab('code');
  };

  return (
    <div className="mt-2.5 overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-primary)]">
          <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-focus)]" />
          <span>正在流式写入代码</span>
        </div>
        <button
          type="button"
          onClick={() => handleOpenCode(activeFilePath ?? fileOrder[fileOrder.length - 1])}
          className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-focus)] hover:underline cursor-pointer"
        >
          <Code2 className="h-3 w-3" />
          <span>查看实时代码</span>
        </button>
      </div>

      <div className="divide-y divide-[var(--border-subtle)]">
        {fileOrder.map((path) => {
          const item = files[path];
          if (!item) return null;
          const isActive = path === activeFilePath && !item.completed;

          return (
            <button
              key={path}
              type="button"
              onClick={() => handleOpenCode(path)}
              className={cn(
                'flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer',
                isActive && 'bg-[var(--bg-subtle)]/70',
              )}
            >
              <div className="flex min-w-0 items-center gap-2">
                {item.action === 'delete' ? (
                  <Trash2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
                ) : item.completed ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                ) : (
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                )}
                <span className="truncate font-mono text-[11.5px] text-[var(--text-primary)]">
                  {path}
                </span>
              </div>

              <span className="shrink-0 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                {item.action === 'delete' ? '删除' : `${item.lineCount} 行`}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
