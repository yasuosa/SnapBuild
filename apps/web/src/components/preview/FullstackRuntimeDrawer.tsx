import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import type {
  BackendStack,
  FullstackRuntimeStatus,
  RuntimeCapabilitiesResponse,
  RuntimeStatusResponse,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';

interface FullstackRuntimeDrawerProps {
  sessionId: string;
  versionId: string;
  backendStack: BackendStack;
  enabledBySite: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRuntimeProxyChange: (proxyBaseUrl: string | null) => void;
  onRuntimeStatusChange?: (status: FullstackRuntimeStatus) => void;
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function FullstackRuntimeDrawer({
  sessionId,
  versionId,
  backendStack,
  enabledBySite,
  open,
  onOpenChange,
  onRuntimeProxyChange,
  onRuntimeStatusChange,
}: FullstackRuntimeDrawerProps) {
  const [capabilities, setCapabilities] = useState<RuntimeCapabilitiesResponse | null>(null);
  const [runtimeState, setRuntimeState] = useState<RuntimeStatusResponse | null>(null);
  const [busyAction, setBusyAction] = useState<'start' | 'stop' | null>(null);
  const [activeTab, setActiveTab] = useState<'logs' | 'traces'>('logs');

  const status: FullstackRuntimeStatus = runtimeState?.status ?? 'stopped';

  const syncStatus = useCallback(async () => {
    try {
      const next = await api.getRuntimeStatus(sessionId);
      setRuntimeState(next);
      onRuntimeStatusChange?.(next.status);
      onRuntimeProxyChange(
        next.status === 'running' && next.proxyBasePath
          ? `${window.location.origin}${next.proxyBasePath}`
          : null,
      );
    } catch {
      // 未登录或临时网络异常时静默保留上次状态
    }
  }, [onRuntimeProxyChange, onRuntimeStatusChange, sessionId]);

  useEffect(() => {
    let cancelled = false;
    void api
      .getRuntimeCapabilities()
      .then((res) => {
        if (!cancelled) setCapabilities(res);
      })
      .catch(() => {});
    void syncStatus();
    return () => {
      cancelled = true;
    };
  }, [sessionId, syncStatus]);

  useEffect(() => {
    if (status !== 'starting' && status !== 'running') {
      return;
    }
    const timer = window.setInterval(() => {
      void syncStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [status, syncStatus]);

  const handleStart = async () => {
    if (busyAction) return;
    if (!enabledBySite) {
      toast.warning('当前站点管理员未开启 L2 全栈实时运行态');
      return;
    }
    setBusyAction('start');
    onOpenChange(true);
    try {
      const res = await api.startRuntime(sessionId, { versionId });
      setRuntimeState(res);
      onRuntimeStatusChange?.(res.status);
      onRuntimeProxyChange(
        res.status === 'running' && res.proxyBasePath
          ? `${window.location.origin}${res.proxyBasePath}`
          : null,
      );
      if (res.status === 'running') {
        toast.success('全栈后端运行态已就绪，预览沙箱已切换为实时 API 联调');
      } else if (res.status === 'error') {
        toast.error('全栈后端启动失败', res.errorMessage ?? '请查看运行日志');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动全栈后端失败';
      toast.error('启动失败', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
    if (busyAction) return;
    setBusyAction('stop');
    try {
      const next = await api.stopRuntime(sessionId);
      setRuntimeState(next);
      onRuntimeStatusChange?.('stopped');
      onRuntimeProxyChange(null);
      toast.info('已停止全栈后端运行态，预览已切回 L1 离线模式');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '停止后端失败';
      toast.error('停止失败', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const stackLabel =
    backendStack === 'node-ts'
      ? 'Node.js / TS'
      : backendStack === 'python-fastapi'
        ? 'Python FastAPI'
        : backendStack === 'go-gin'
          ? 'Go Gin'
          : backendStack;

  const providerLabel =
    runtimeState?.providerKind === 'docker'
      ? 'Docker 隔离'
      : runtimeState?.providerKind === 'local'
        ? '本机受控进程'
        : capabilities?.dockerAvailable
          ? 'Docker 就绪'
          : '本机进程模式';

  const statusBadge = (() => {
    if (status === 'running') {
      return {
        label: '后端运行中',
        dot: 'bg-emerald-500 animate-pulse',
        cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
      };
    }
    if (status === 'starting' || busyAction === 'start') {
      return {
        label: '启动中…',
        dot: 'bg-amber-500 animate-pulse',
        cls: 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400',
      };
    }
    if (status === 'error') {
      return {
        label: '启动失败',
        dot: 'bg-rose-500',
        cls: 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400',
      };
    }
    return {
      label: '未启动（Mock 预览）',
      dot: 'bg-[var(--text-muted)]',
      cls: 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
    };
  })();

  const logs = runtimeState?.logs ?? [];
  const traces = runtimeState?.traces ?? [];

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[12px]">
      {/* 顶栏控制条 */}
      <div className="flex h-9 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenChange(!open)}
            className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)] hover:text-[var(--accent-focus)] transition-colors cursor-pointer"
          >
            <Server className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            <span>L2 全栈后端</span>
            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
              {stackLabel}
            </span>
          </button>

          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
              statusBadge.cls,
            )}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', statusBadge.dot)} />
            <span>{statusBadge.label}</span>
          </span>

          <span className="hidden md:inline text-[10.5px] text-[var(--text-muted)]">
            {providerLabel}
          </span>

          {status === 'running' && runtimeState?.proxyBasePath && (
            <span className="hidden lg:inline max-w-[220px] truncate rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
              {runtimeState.proxyBasePath}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {status === 'running' || status === 'starting' ? (
            <>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleStart()}
                title="使用当前查看版本重启后端"
                className="inline-flex h-6.5 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45 cursor-pointer"
              >
                <RefreshCw className={cn('h-3 w-3', busyAction === 'start' && 'animate-spin')} />
                <span className="hidden sm:inline">重启</span>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleStop()}
                className="inline-flex h-6.5 items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 text-[11px] font-medium text-rose-600 hover:bg-rose-500/15 dark:text-rose-400 disabled:opacity-45 cursor-pointer"
              >
                {busyAction === 'stop' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Square className="h-3 w-3" />
                )}
                <span>停止</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busyAction !== null || !enabledBySite}
              onClick={() => void handleStart()}
              className="inline-flex h-6.5 items-center gap-1 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 cursor-pointer"
            >
              {busyAction === 'start' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Play className="h-3 w-3" />
              )}
              <span>启动真实后端</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onOpenChange(!open)}
            aria-label={open ? '折叠全栈运行面板' : '展开全栈运行面板'}
            className="flex h-6.5 w-6.5 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* 展开详情区：日志 + API 请求追踪 */}
      {open && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveTab('logs')}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                  activeTab === 'logs'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Terminal className="h-3 w-3" />
                <span>后端日志 ({logs.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('traces')}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                  activeTab === 'traces'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Activity className="h-3 w-3" />
                <span>API 追踪 ({traces.length})</span>
              </button>
            </div>
            <span className="text-[10.5px] text-[var(--text-muted)]">
              闲置 15 分钟自动回收 · 仅本机回环受控代理
            </span>
          </div>

          {runtimeState?.errorMessage && (
            <div className="flex items-start gap-2 border-b border-rose-500/20 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-600 dark:text-rose-400">
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-all">{runtimeState.errorMessage}</span>
            </div>
          )}

          <div className="h-40 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed">
            {activeTab === 'logs' ? (
              logs.length === 0 ? (
                <div className="flex h-full items-center justify-center text-[var(--text-muted)] font-sans text-[11.5px]">
                  {status === 'stopped'
                    ? '点击「启动真实后端」拉起本版本后端代码，预览页将自动切到真实 API 联调。'
                    : '暂无输出日志…'}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {logs.map((line, idx) => (
                    <div key={`${line.ts}-${idx}`} className="flex gap-2 break-all">
                      <span className="shrink-0 text-[var(--text-muted)]">
                        {formatTimeShort(line.ts)}
                      </span>
                      <span
                        className={cn(
                          line.stream === 'stderr'
                            ? 'text-rose-500 dark:text-rose-400'
                            : line.stream === 'system'
                              ? 'text-[var(--accent-focus)]'
                              : 'text-[var(--text-primary)]',
                        )}
                      >
                        {line.text}
                      </span>
                    </div>
                  ))}
                </div>
              )
            ) : traces.length === 0 ? (
              <div className="flex h-full items-center justify-center text-[var(--text-muted)] font-sans text-[11.5px]">
                尚未捕获到经由预览沙箱发出的后端 API 请求。
              </div>
            ) : (
              <div className="space-y-1">
                {traces.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                        {t.method}
                      </span>
                      <span className="truncate text-[var(--text-primary)]">{t.path}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 tabular-nums">
                      <span
                        className={cn(
                          'font-semibold',
                          t.status >= 200 && t.status < 300
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : t.status >= 400
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400',
                        )}
                      >
                        {t.status}
                      </span>
                      <span className="text-[var(--text-muted)]">{t.durationMs}ms</span>
                      <span className="text-[var(--text-muted)]">{formatTimeShort(t.ts)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
