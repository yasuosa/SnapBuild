import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  Loader2,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { WorkspaceSandboxStatusResponse } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useWorkspaceStore, type SandboxConsoleEntry } from '../../stores/useWorkspaceStore';

type LogFilter = 'all' | 'log' | 'warn' | 'error';
type DrawerTab = 'console' | 'server' | 'terminal';

interface TerminalHistoryEntry {
  id: string;
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  ts: number;
}

function formatLogTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

interface SandboxConsoleDrawerProps {
  sessionId?: string | null;
  sandboxStatus?: WorkspaceSandboxStatusResponse | null;
  onRefreshSandboxStatus?: () => void;
}

export function SandboxConsoleDrawer({
  sessionId = null,
  sandboxStatus = null,
  onRefreshSandboxStatus,
}: SandboxConsoleDrawerProps) {
  const consoleLogs = useWorkspaceStore((s) => s.consoleLogs);
  const visualHealth = useWorkspaceStore((s) => s.visualHealth);
  const clearConsoleLogs = useWorkspaceStore((s) => s.clearConsoleLogs);
  const autoHealEnabled = useWorkspaceStore((s) => s.autoHealEnabled);
  const setAutoHealEnabled = useWorkspaceStore((s) => s.setAutoHealEnabled);
  const fixPreviewError = useWorkspaceStore((s) => s.fixPreviewError);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);

  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<DrawerTab>('console');
  const [filter, setFilter] = useState<LogFilter>('all');
  const [height, setHeight] = useState(200);
  const [cmdInput, setCmdInput] = useState('');
  const [runningCmd, setRunningCmd] = useState(false);
  const [terminalHistory, setTerminalHistory] = useState<TerminalHistoryEntry[]>([]);
  const dragStateRef = useRef<{ startY: number; startH: number } | null>(null);

  const serverLogs = sandboxStatus?.logs ?? [];

  const healthIssues = useMemo<string[]>(() => {
    if (!visualHealth) return [];
    const list: string[] = [];
    if (visualHealth.isEmptyRoot) {
      list.push('页面根节点 #root 渲染高度为 0（疑似白屏）');
    }
    if (visualHealth.hasHorizontalOverflow) {
      list.push(`水平溢出 +${visualHealth.horizontalOverflowPx}px（视口宽 ${visualHealth.viewportWidth}px）`);
    }
    if (visualHealth.brokenImages.length > 0) {
      const sample = visualHealth.brokenImages
        .slice(0, 2)
        .map((img) => img.src)
        .join(', ');
      list.push(`${visualHealth.brokenImages.length} 张图片加载失败（${sample}）`);
    }
    if (visualHealth.cspViolationCount > 0) {
      list.push(
        `拦截 ${visualHealth.cspViolationCount} 次 CSP 外链请求（${visualHealth.cspViolations[0] || 'policy'}）`,
      );
    }
    return list;
  }, [visualHealth]);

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
      setHeight(Math.max(120, Math.min(360, dragStateRef.current.startH + dy)));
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

  const handleFixVisualHealth = () => {
    if (isGenerating || healthIssues.length === 0) return;
    const recentLines = consoleLogs
      .slice(-12)
      .map((l) => `[${l.level.toUpperCase()}] ${l.args.join(' ')}`);
    const primaryMsg = `视觉健康巡检发现以下问题，请定向排查并修复：\n- ${healthIssues.join('\n- ')}`;
    void fixPreviewError({
      message: primaryMsg,
      consoleLogs: recentLines,
    });
  };

  const handleRunTerminalCommand = async (e: FormEvent) => {
    e.preventDefault();
    const cmd = cmdInput.trim();
    if (!cmd || !sessionId || runningCmd) return;
    setRunningCmd(true);
    setCmdInput('');
    try {
      const res = await api.execWorkspaceSandboxCommand(sessionId, { command: cmd });
      setTerminalHistory((prev) => [
        ...prev.slice(-30),
        {
          id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          command: cmd,
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
          durationMs: res.durationMs,
          ts: Date.now(),
        },
      ]);
      onRefreshSandboxStatus?.();
    } catch (err) {
      setTerminalHistory((prev) => [
        ...prev.slice(-30),
        {
          id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          command: cmd,
          exitCode: 1,
          stdout: '',
          stderr: err instanceof Error ? err.message : String(err),
          durationMs: 0,
          ts: Date.now(),
        },
      ]);
    } finally {
      setRunningCmd(false);
    }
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

      {/* 极薄底栏：Console / Server Logs / Terminal 切换 */}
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
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
          </button>

          {sessionId && (
            <div className="flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
              {(
                [
                  { id: 'console', label: '浏览器', count: consoleLogs.length },
                  { id: 'server', label: '服务日志', count: serverLogs.length },
                  { id: 'terminal', label: 'Terminal', count: terminalHistory.length },
                ] as Array<{ id: DrawerTab; label: string; count: number }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    if (!open) setOpen(true);
                  }}
                  className={cn(
                    'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer',
                    open && activeTab === tab.id
                      ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {tab.id === 'server' && <Server className="h-2.5 w-2.5" />}
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <span className="font-mono text-[9.5px] opacity-70">{tab.count}</span>
                  )}
                </button>
              ))}
            </div>
          )}

          {open && activeTab === 'console' && (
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

          {open && activeTab === 'console' && consoleLogs.length > 0 && (
            <button
              type="button"
              onClick={clearConsoleLogs}
              title="清空控制台"
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
          {open && activeTab === 'terminal' && terminalHistory.length > 0 && (
            <button
              type="button"
              onClick={() => setTerminalHistory([])}
              title="清空终端输出"
              className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* 展开面板内容 */}
      {open && activeTab === 'console' && (
        <div
          style={{ height }}
          className="overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-mono text-[11.5px] select-text"
        >
          {healthIssues.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-[var(--status-warning-soft)]/70 px-3 py-1.5 font-sans text-[11px] text-[var(--text-primary)]">
              <div className="flex min-w-0 flex-1 items-start gap-1.5">
                <Activity className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
                <span className="min-w-0 flex-1 leading-snug text-[var(--text-secondary)]">
                  <strong className="font-medium text-[var(--text-primary)]">视觉健康巡检：</strong>
                  {healthIssues.join(' · ')}
                </span>
              </div>
              <button
                type="button"
                disabled={isGenerating}
                onClick={handleFixVisualHealth}
                className="inline-flex h-5.5 shrink-0 items-center gap-1 rounded bg-[var(--accent-soft)] px-2 text-[10.5px] font-medium text-[var(--accent-focus)] hover:brightness-110 disabled:opacity-40 transition-all cursor-pointer"
              >
                <Sparkles className="h-2.5 w-2.5" />
                <span>AI 修复视觉问题</span>
              </button>
            </div>
          )}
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

      {open && activeTab === 'server' && (
        <div
          style={{ height }}
          className="overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-mono text-[11.5px] select-text"
        >
          {serverLogs.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[11.5px] text-[var(--text-muted)]">
              {sandboxStatus?.status === 'starting'
                ? '正在启动 Vite / 后端工作区沙箱…'
                : '暂无 Vite / 后端运行日志'}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/40">
              {serverLogs.map((log, idx) => (
                <div
                  key={`${log.ts}-${idx}`}
                  className={cn(
                    'flex items-start gap-2 px-3 py-1 leading-relaxed',
                    log.stream === 'stderr'
                      ? 'text-red-400'
                      : log.stream === 'system'
                        ? 'text-sky-400'
                        : 'text-[var(--text-secondary)]',
                  )}
                >
                  <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums pt-0.5">
                    {formatLogTime(log.ts)}
                  </span>
                  <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1 text-[9.5px] uppercase text-[var(--text-muted)]">
                    {log.source}
                  </span>
                  <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{log.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {open && activeTab === 'terminal' && (
        <div
          style={{ height }}
          className="flex flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-mono text-[11.5px] select-text"
        >
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
            {terminalHistory.length === 0 ? (
              <div className="text-[11px] text-[var(--text-muted)]">
                工作区交互终端已就绪（支持 npm install、npx tsc --noEmit、npm run build 等命令）。
              </div>
            ) : (
              terminalHistory.map((item) => (
                <div key={item.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[var(--text-primary)]">
                    <span className="font-semibold">$ {item.command}</span>
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                        item.exitCode === 0
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-red-500/15 text-red-400',
                      )}
                    >
                      exit {item.exitCode} · {item.durationMs}ms
                    </span>
                  </div>
                  {item.stdout && (
                    <pre className="whitespace-pre-wrap break-all text-[11px] text-[var(--text-secondary)]">
                      {item.stdout}
                    </pre>
                  )}
                  {item.stderr && (
                    <pre className="whitespace-pre-wrap break-all text-[11px] text-red-400">
                      {item.stderr}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
          <form
            onSubmit={(e) => void handleRunTerminalCommand(e)}
            className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5"
          >
            <span className="text-emerald-400 font-semibold">$</span>
            <input
              type="text"
              value={cmdInput}
              disabled={!sessionId || runningCmd}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="输入工作区命令，如 npm install three 或 npx tsc --noEmit"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            />
            <button
              type="submit"
              disabled={!sessionId || runningCmd || !cmdInput.trim()}
              className="inline-flex h-5.5 items-center gap-1 rounded bg-[var(--bg-subtle)] px-2 text-[10.5px] font-sans text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            >
              {runningCmd ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <CornerDownLeft className="h-3 w-3" />
              )}
              <span>执行</span>
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
