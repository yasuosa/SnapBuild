import { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { useWorkspaceStore, type SandboxConsoleEntry } from '../../stores/useWorkspaceStore';

type LogFilter = 'all' | 'log' | 'warn' | 'error';

function formatLogTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function SandboxConsoleDrawer() {
  const consoleLogs = useWorkspaceStore((s) => s.consoleLogs);
  const clearConsoleLogs = useWorkspaceStore((s) => s.clearConsoleLogs);
  const autoHealEnabled = useWorkspaceStore((s) => s.autoHealEnabled);
  const setAutoHealEnabled = useWorkspaceStore((s) => s.setAutoHealEnabled);
  const fixPreviewError = useWorkspaceStore((s) => s.fixPreviewError);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [height, setHeight] = useState(176);
  const dragStateRef = useRef<{ startY: number; startH: number } | null>(null);

  const errorCount = useMemo(
    () => consoleLogs.filter((l) => l.level === 'error').length,
    [consoleLogs],
  );
  const warnCount = useMemo(
    () => consoleLogs.filter((l) => l.level === 'warn').length,
    [consoleLogs],
  );
  const filtered = useMemo(() => {
    if (filter === 'all') return consoleLogs;
    return consoleLogs.filter((l) => l.level === filter);
  }, [consoleLogs, filter]);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragStateRef.current = { startY: e.clientY, startH: height };
    const onMove = (ev: PointerEvent) => {
      if (!dragStateRef.current) return;
      const dy = dragStateRef.current.startY - ev.clientY;
      setHeight(Math.max(120, Math.min(320, dragStateRef.current.startH + dy)));
    };
    const onUp = () => {
      dragStateRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleFixEntry = (entry?: SandboxConsoleEntry) => {
    if (isGenerating) return;
    const recentLines = consoleLogs
      .slice(-12)
      .map((l) => `[${l.level.toUpperCase()}] ${l.args.join(' ')}`);
    const primaryMsg = entry
      ? entry.args.join(' ')
      : consoleLogs
          .filter((l) => l.level === 'error')
          .slice(-3)
          .map((l) => l.args.join(' '))
          .join('\n') || '预览控制台出现运行时错误';
    void fixPreviewError({
      message: primaryMsg,
      consoleLogs: recentLines,
    });
  };

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] select-none">
      {open && (
        <div
          onPointerDown={handleResizePointerDown}
          title="拖拽调整控制台高度"
          className="h-1 w-full cursor-row-resize bg-transparent hover:bg-[var(--accent-focus)]/40 transition-colors"
        />
      )}

      {/* 极薄底栏（收起 h-7，展开同位操作头） */}
      <div className="flex h-7 items-center justify-between gap-2 px-2.5 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Terminal className="h-3 w-3" />
            <span>Console</span>
            {errorCount > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-red-400">
                <AlertCircle className="h-2.5 w-2.5" />
                {errorCount}
              </span>
            )}
            {warnCount > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-400">
                <AlertTriangle className="h-2.5 w-2.5" />
                {warnCount}
              </span>
            )}
            {errorCount === 0 && warnCount === 0 && consoleLogs.length > 0 && (
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                {consoleLogs.length}
              </span>
            )}
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
          </button>

          {open && (
            <div className="hidden sm:flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'log', label: '日志' },
                  { id: 'warn', label: '警告' },
                  { id: 'error', label: '错误' },
                ] as Array<{ id: LogFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer',
                    filter === tab.id
                      ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {errorCount > 0 && (
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => handleFixEntry()}
              className="inline-flex h-5 items-center gap-1 rounded bg-[var(--accent-soft)] px-1.5 text-[10.5px] font-medium text-[var(--accent-focus)] hover:brightness-110 disabled:opacity-40 transition-all cursor-pointer"
            >
              <Sparkles className="h-2.5 w-2.5" />
              <span>交给 AI 修复</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setAutoHealEnabled(!autoHealEnabled)}
            title="开启后，AI 生成的新版本在首渲 3 秒内若发生运行时崩溃，将自动触发一次 AI 修复"
            className={cn(
              'inline-flex h-5 items-center gap-1 rounded border px-1.5 text-[10.5px] transition-colors cursor-pointer',
              autoHealEnabled
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]',
            )}
          >
            <Wrench className="h-2.5 w-2.5" />
            <span>首渲自愈</span>
          </button>

          {open && consoleLogs.length > 0 && (
            <button
              type="button"
              onClick={clearConsoleLogs}
              title="清空控制台"
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* 展开日志列表 */}
      {open && (
        <div
          style={{ height }}
          className="overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-mono text-[11.5px] select-text"
        >
          {filtered.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[11.5px] text-[var(--text-muted)]">
              暂无控制台输出
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/50">
              {filtered.map((entry) => (
                <div
                  key={entry.id}
                  className={cn(
                    'group flex items-start gap-2 px-3 py-1.5 leading-relaxed',
                    entry.level === 'error'
                      ? 'bg-red-500/[0.06] text-red-400'
                      : entry.level === 'warn'
                        ? 'bg-amber-500/[0.05] text-amber-400'
                        : 'text-[var(--text-secondary)]',
                  )}
                >
                  <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums pt-0.5">
                    {formatLogTime(entry.timestamp)}
                  </span>
                  <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">
                    {entry.args.join(' ')}
                  </span>
                  {entry.level === 'error' && !isGenerating && (
                    <button
                      type="button"
                      onClick={() => handleFixEntry(entry)}
                      className="shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-sans font-medium text-red-300 hover:bg-red-500/20 transition-opacity cursor-pointer"
                    >
                      AI 修复
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
