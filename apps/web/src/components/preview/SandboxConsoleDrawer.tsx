import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  Database,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  WorkspaceEnvEntry,
  WorkspaceSandboxStatusResponse,
  WorkspaceSqliteDbInfo,
  WorkspaceSqliteTablePreview,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore, type SandboxConsoleEntry } from '../../stores/useWorkspaceStore';

type LogFilter = 'all' | 'log' | 'warn' | 'error';
type DrawerTab = 'console' | 'server' | 'terminal' | 'env' | 'db';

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
  const [envEntries, setEnvEntries] = useState<WorkspaceEnvEntry[]>([]);
  const [envLoading, setEnvLoading] = useState(false);
  const [envSaving, setEnvSaving] = useState(false);
  const [dbList, setDbList] = useState<WorkspaceSqliteDbInfo[]>([]);
  const [dbLoading, setDbLoading] = useState(false);
  const [selectedDbTarget, setSelectedDbTarget] = useState<{ file: string; table: string } | null>(
    null,
  );
  const [tablePreview, setTablePreview] = useState<WorkspaceSqliteTablePreview | null>(null);
  const [tableLoading, setTableLoading] = useState(false);
  const dragStateRef = useRef<{ startY: number; startH: number } | null>(null);

  const loadWorkspaceEnv = useCallback(async () => {
    if (!sessionId) return;
    setEnvLoading(true);
    try {
      const res = await api.getWorkspaceEnv(sessionId);
      setEnvEntries(res.entries);
    } catch (err) {
      toast.error('读取工作区环境变量失败', err instanceof Error ? err.message : undefined);
    } finally {
      setEnvLoading(false);
    }
  }, [sessionId]);

  const handleSaveEnv = async () => {
    if (!sessionId || envSaving) return;
    const cleaned = envEntries
      .map((item) => ({ key: item.key.trim().toUpperCase(), value: item.value }))
      .filter((item) => item.key.length > 0);
    setEnvSaving(true);
    try {
      const res = await api.updateWorkspaceEnv(sessionId, cleaned);
      setEnvEntries(res.entries);
      toast.success('环境变量已保存到当前会话工作区', '重启预览沙箱后生效，导出 ZIP/GitHub 时不会包含');
    } catch (err) {
      toast.error('保存环境变量失败', err instanceof Error ? err.message : undefined);
    } finally {
      setEnvSaving(false);
    }
  };

  const loadWorkspaceDatabases = useCallback(async () => {
    if (!sessionId) return;
    setDbLoading(true);
    try {
      const res = await api.listWorkspaceDatabases(sessionId);
      setDbList(res.databases);
      if (res.databases.length > 0 && res.databases[0].tables.length > 0) {
        const firstFile = res.databases[0].relativePath;
        const firstTable = res.databases[0].tables[0].name;
        setSelectedDbTarget((prev) => prev ?? { file: firstFile, table: firstTable });
      } else {
        setSelectedDbTarget(null);
        setTablePreview(null);
      }
    } catch (err) {
      toast.error('扫描工作区 SQLite 数据库失败', err instanceof Error ? err.message : undefined);
    } finally {
      setDbLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!open || !sessionId) return;
    if (activeTab === 'env') {
      void loadWorkspaceEnv();
    } else if (activeTab === 'db') {
      void loadWorkspaceDatabases();
    }
  }, [open, activeTab, sessionId, loadWorkspaceEnv, loadWorkspaceDatabases]);

  useEffect(() => {
    if (!open || activeTab !== 'db' || !sessionId || !selectedDbTarget) return;
    let cancelled = false;
    setTableLoading(true);
    void api
      .queryWorkspaceDatabaseTable(sessionId, selectedDbTarget.file, selectedDbTarget.table, 50)
      .then((res) => {
        if (!cancelled) setTablePreview(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setTablePreview(null);
          toast.error('读取数据表失败', err instanceof Error ? err.message : undefined);
        }
      })
      .finally(() => {
        if (!cancelled) setTableLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeTab, sessionId, selectedDbTarget]);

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
                  { id: 'env', label: '环境变量', count: envEntries.length },
                  { id: 'db', label: '数据库', count: dbList.length },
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
                  {tab.id === 'env' && <KeyRound className="h-2.5 w-2.5" />}
                  {tab.id === 'db' && <Database className="h-2.5 w-2.5" />}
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

      {open && activeTab === 'env' && (
        <div
          style={{ height }}
          className="flex flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11.5px] select-text"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">
              私有 <code className="font-mono">.env</code> 自动注入后端进程，严禁随 ZIP / GitHub 导出
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEnvEntries((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>新增变量</span>
              </button>
              <button
                type="button"
                disabled={envSaving}
                onClick={() => void handleSaveEnv()}
                className="inline-flex h-6 items-center gap-1 rounded bg-[var(--action-primary-bg)] px-2.5 text-[10.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
              >
                {envSaving ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Save className="h-3 w-3" />
                )}
                <span>保存</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {envLoading ? (
              <div className="flex h-full items-center justify-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>读取中…</span>
              </div>
            ) : envEntries.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[11.5px] text-[var(--text-muted)]">
                尚未配置会话环境变量，点击右上角「新增变量」添加 API_KEY、DATABASE_URL 等配置
              </div>
            ) : (
              envEntries.map((entry, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={entry.key}
                    onChange={(e) =>
                      setEnvEntries((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, key: e.target.value } : row)),
                      )
                    }
                    placeholder="VARIABLE_NAME"
                    spellCheck={false}
                    className="h-7 w-44 shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                  <span className="font-mono text-[var(--text-muted)]">=</span>
                  <input
                    type="text"
                    value={entry.value}
                    onChange={(e) =>
                      setEnvEntries((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row)),
                      )
                    }
                    placeholder="变量值"
                    spellCheck={false}
                    className="h-7 min-w-0 flex-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                  <button
                    type="button"
                    onClick={() => setEnvEntries((prev) => prev.filter((_, i) => i !== idx))}
                    title="移除该变量"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {open && activeTab === 'db' && (
        <div
          style={{ height }}
          className="flex flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11.5px] select-text"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">
              只读检视工作区内的 SQLite 数据库（<code className="font-mono">.db / .sqlite</code>，每表预览前 50 行）
            </span>
            <button
              type="button"
              disabled={dbLoading}
              onClick={() => void loadWorkspaceDatabases()}
              className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={cn('h-3 w-3', dbLoading && 'animate-spin')} />
              <span>重新扫描</span>
            </button>
          </div>

          {dbLoading ? (
            <div className="flex flex-1 items-center justify-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>正在扫描工作区 SQLite 文件…</span>
            </div>
          ) : dbList.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-[11.5px] text-[var(--text-muted)]">
              当前工作区暂未检测到 SQLite 数据库文件（后端生成并写入 .db / .sqlite 后可在此查看）
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <aside className="w-48 shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-1.5 space-y-2">
                {dbList.map((dbItem) => (
                  <div key={dbItem.relativePath} className="space-y-0.5">
                    <div
                      title={dbItem.relativePath}
                      className="truncate px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-secondary)]"
                    >
                      {dbItem.relativePath}
                    </div>
                    {dbItem.tables.length === 0 ? (
                      <div className="px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                        无数据表
                      </div>
                    ) : (
                      dbItem.tables.map((tb) => {
                        const active =
                          selectedDbTarget?.file === dbItem.relativePath &&
                          selectedDbTarget?.table === tb.name;
                        return (
                          <button
                            key={tb.name}
                            type="button"
                            onClick={() =>
                              setSelectedDbTarget({ file: dbItem.relativePath, table: tb.name })
                            }
                            className={cn(
                              'flex w-full items-center justify-between gap-1 rounded px-2 py-1 text-left font-mono text-[11px] transition-colors cursor-pointer',
                              active
                                ? 'bg-[var(--accent-soft)] text-[var(--accent-focus)] font-medium'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                            )}
                          >
                            <span className="truncate">{tb.name}</span>
                            <span className="shrink-0 text-[10px] opacity-70 tabular-nums">
                              {tb.rowCount}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                ))}
              </aside>

              <div className="flex-1 overflow-auto">
                {tableLoading ? (
                  <div className="flex h-full items-center justify-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>加载数据表…</span>
                  </div>
                ) : !tablePreview ? (
                  <div className="flex h-full items-center justify-center text-[11.5px] text-[var(--text-muted)]">
                    请从左侧选择要查看的数据表
                  </div>
                ) : tablePreview.columns.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-[11.5px] text-[var(--text-muted)]">
                    数据表为空
                  </div>
                ) : (
                  <table className="w-full border-collapse text-left font-mono text-[11px]">
                    <thead className="sticky top-0 bg-[var(--bg-surface)]">
                      <tr className="border-b border-[var(--border-subtle)] text-[10.5px] text-[var(--text-muted)]">
                        {tablePreview.columns.map((col) => (
                          <th key={col} className="whitespace-nowrap px-2.5 py-1.5 font-medium">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]/50">
                      {tablePreview.rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={tablePreview.columns.length}
                            className="px-3 py-6 text-center text-[var(--text-muted)]"
                          >
                            暂无记录（共 0 行）
                          </td>
                        </tr>
                      ) : (
                        tablePreview.rows.map((row, rIdx) => (
                          <tr key={rIdx} className="hover:bg-[var(--bg-hover)]/40">
                            {tablePreview.columns.map((col) => {
                              const val = row[col];
                              const text =
                                val === null || val === undefined
                                  ? 'NULL'
                                  : typeof val === 'object'
                                    ? JSON.stringify(val)
                                    : String(val);
                              return (
                                <td
                                  key={col}
                                  title={text}
                                  className="max-w-[240px] truncate px-2.5 py-1 text-[var(--text-secondary)]"
                                >
                                  {text}
                                </td>
                              );
                            })}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
