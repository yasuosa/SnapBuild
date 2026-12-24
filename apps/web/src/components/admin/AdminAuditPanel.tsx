import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  KeyRound,
  Loader2,
  RefreshCw,
  ScrollText,
  Search,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import type {
  AdminAuditLogItem,
  AdminRunItem,
  AgentMode,
  AgentStopReason,
  GenerationRunStatus,
  RunStepsResponse,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { AgentTraceTimeline } from '../chat/AgentTraceTimeline';
import { formatDateTime, formatDurationMs, formatShortDateTime, truncateHash } from './adminFormat';

interface AdminAuditPanelProps {
  onUnauthorized: () => void;
}

const RUNS_PAGE_SIZE = 15;
const AUDIT_PAGE_SIZE = 20;

const RUN_STATUS_OPTIONS: Array<{ id: '' | GenerationRunStatus; label: string }> = [
  { id: '', label: '全部状态' },
  { id: 'completed', label: '已完成' },
  { id: 'running', label: '运行中' },
  { id: 'error', label: '失败' },
  { id: 'aborted', label: '已中止' },
];

const RUN_MODE_OPTIONS: Array<{ id: '' | AgentMode; label: string }> = [
  { id: '', label: '全部模式' },
  { id: 'agent', label: 'Agent' },
  { id: 'fast', label: '快速' },
];

const ACTOR_TYPE_OPTIONS: Array<{ id: '' | 'admin' | 'system' | 'user'; label: string }> = [
  { id: '', label: '全部操作者' },
  { id: 'admin', label: '管理员' },
  { id: 'system', label: '系统' },
  { id: 'user', label: '用户' },
];

function RunStatusBadge({ status }: { status: GenerationRunStatus }) {
  const map: Record<GenerationRunStatus, { label: string; cls: string }> = {
    completed: {
      label: '已完成',
      cls: 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]',
    },
    running: {
      label: '运行中',
      cls: 'border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] text-[var(--accent-focus)]',
    },
    aborted: {
      label: '已中止',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    error: {
      label: '失败',
      cls: 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
    },
  };
  const cfg = map[status];
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
        cfg.cls,
      )}
    >
      {cfg.label}
    </span>
  );
}

function RunStopReasonBadge({
  stopReason,
  runStatus,
}: {
  stopReason?: AgentStopReason;
  runStatus: GenerationRunStatus;
}) {
  if (!stopReason || stopReason === 'completed') return null;
  // 避免与主状态徽标重复渲染相同语义
  if (stopReason === 'aborted' && runStatus === 'aborted') return null;
  if (stopReason === 'error' && runStatus === 'error') return null;

  const map: Record<
    Exclude<AgentStopReason, 'completed'>,
    { label: string; title: string; cls: string }
  > = {
    awaiting_question: {
      label: '待回复',
      title: 'Agent 反问等待超时后已暂停，等待用户回复继续',
      cls: 'border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] text-[var(--accent-focus)]',
    },
    max_steps: {
      label: '触顶',
      title: '达到单次任务步数上限',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    max_duration: {
      label: '超时触顶',
      title: '达到单次任务总耗时上限',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    stuck_loop: {
      label: '停滞熔断',
      title: '检测到重复编译报错或连续无进展停滞并自动止损',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    verify_failed: {
      label: '预检失败',
      title: '编译预检未通过，已暂停等待修复',
      cls: 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
    },
    quota_exhausted: {
      label: '额度耗尽',
      title: '站点每日 Token 额度不足，已保存阶段进度',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    server_restarted: {
      label: '服务重启中断',
      title: '服务端意外重启或 OOM 中断，启动时已自动清理残留运行态',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    aborted: {
      label: '已中止',
      title: '任务已被手动中止',
      cls: 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
    },
    error: {
      label: '异常结束',
      title: '任务执行异常终止',
      cls: 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
    },
  };

  const cfg = map[stopReason];
  return (
    <span
      title={cfg.title}
      className={cn(
        'inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none',
        cfg.cls,
      )}
    >
      {cfg.label}
    </span>
  );
}

function RunContinuationBadge({ count }: { count?: number }) {
  if (!count || count <= 0) return null;
  return (
    <span
      title={`本次长任务触发了 ${count} 次有界自动续跑`}
      className="inline-flex shrink-0 items-center rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none text-[var(--accent-focus)]"
    >
      续跑×{count}
    </span>
  );
}

function ActorTypeBadge({ actorType }: { actorType: AdminAuditLogItem['actorType'] }) {
  const map: Record<AdminAuditLogItem['actorType'], { label: string; cls: string }> = {
    admin: {
      label: 'admin',
      cls: 'border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] text-[var(--accent-focus)]',
    },
    system: {
      label: 'system',
      cls: 'border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    user: {
      label: 'user',
      cls: 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
    },
  };
  const cfg = map[actorType];
  return (
    <span
      className={cn(
        'inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none',
        cfg.cls,
      )}
    >
      {cfg.label}
    </span>
  );
}

function computeCacheHitPct(cachedTokens: number, inputTokens: number): number | null {
  if (cachedTokens <= 0 || inputTokens <= 0) return null;
  return Math.min(100, Math.round((cachedTokens / inputTokens) * 1000) / 10);
}

function ByokBadge() {
  return (
    <span
      title="本次运行使用用户个人加密 BYOK Key，不扣减站点每日额度"
      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none text-[var(--accent-focus)]"
    >
      <KeyRound className="h-2.5 w-2.5" />
      <span>自带 Key</span>
    </span>
  );
}

function summarizeDetailJson(detail: Record<string, unknown>): string {
  const keys = Object.keys(detail || {});
  if (keys.length === 0) return '{}';
  try {
    const raw = JSON.stringify(detail);
    return raw.length > 96 ? `${raw.slice(0, 96)}…` : raw;
  } catch {
    return '{…}';
  }
}

interface RunReplayDrawerProps {
  run: AdminRunItem;
  onClose: () => void;
  onUnauthorized: () => void;
}

function RunReplayDrawer({ run, onClose, onUnauthorized }: RunReplayDrawerProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunStepsResponse | null>(null);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void api
      .getAdminRunSteps(run.id)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : '加载任务执行步骤失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [run.id, onUnauthorized]);

  const activeRun = detail?.run;
  const steps = detail?.steps ?? [];
  const drawerCachedTokens = run.cachedInputTokens ?? 0;
  const drawerCacheHitPct = computeCacheHitPct(drawerCachedTokens, run.inputTokens);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]">
      <div className="flex-1" onClick={onClose} />
      <aside className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
        {/* 顶栏 */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                {run.sessionTitle || '未命名会话'}
              </h3>
              <RunStatusBadge status={run.status} />
              <RunStopReasonBadge
                stopReason={activeRun?.stopReason ?? run.stopReason}
                runStatus={activeRun?.status ?? run.status}
              />
              <RunContinuationBadge count={activeRun?.continuationCount ?? run.continuationCount} />
            </div>
            <div className="font-mono text-[11px] text-[var(--text-muted)]">
              Run: {run.id} · Session: {run.sessionId}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭任务回放抽屉"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* 元数据卡片 */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">执行模式</div>
              <div className="mt-1 flex items-center gap-1 text-[12.5px] font-medium text-[var(--text-primary)]">
                {run.mode === 'agent' ? (
                  <Bot className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                ) : (
                  <Zap className="h-3.5 w-3.5 text-[var(--status-warning)]" />
                )}
                <span>{run.mode === 'agent' ? 'Agent' : '快速'}</span>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
              <div className="flex items-center justify-between gap-1 text-[10.5px] text-[var(--text-muted)]">
                <span>模型</span>
                {run.isByok && <ByokBadge />}
              </div>
              <div className="mt-1 truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                {run.modelName || run.providerId}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">耗时</div>
              <div className="mt-1 flex items-center gap-1 font-mono tabular-nums text-[12px] font-medium text-[var(--text-primary)]">
                <Clock className="h-3 w-3 text-[var(--text-muted)]" />
                <span>{formatDurationMs(run.durationMs)}</span>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">Token (入 / 出)</div>
              <div className="mt-1 font-mono tabular-nums text-[11.5px] font-medium text-[var(--text-primary)]">
                {run.inputTokens.toLocaleString()} / {run.outputTokens.toLocaleString()}
              </div>
              {drawerCachedTokens > 0 && (
                <div className="mt-0.5 font-mono tabular-nums text-[10.5px] text-[var(--status-success)]">
                  缓存 {drawerCachedTokens.toLocaleString()}
                  {drawerCacheHitPct !== null ? ` (${drawerCacheHitPct}%)` : ''}
                </div>
              )}
            </div>
          </div>

          {run.errorMessage && (
            <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2.5 text-[12px] text-[var(--status-danger)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 space-y-0.5">
                {run.errorCode && (
                  <div className="font-mono text-[11px] font-semibold">{run.errorCode}</div>
                )}
                <div className="break-words">{run.errorMessage}</div>
              </div>
            </div>
          )}

          {/* 完整工具 / Skill / MCP / 审批时间线回放 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-medium text-[var(--text-secondary)]">
                步骤与工具调用轨迹回放（只读）
              </span>
              <span className="font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                {formatDateTime(run.createdAt)}
              </span>
            </div>

            {loading ? (
              <div className="flex h-36 items-center justify-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[12.5px] text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
                <span>正在加载任务步骤轨迹…</span>
              </div>
            ) : error ? (
              <div className="rounded-lg border border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] p-3 text-[12px] text-[var(--status-danger)]">
                {error}
              </div>
            ) : steps.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-8 text-center text-[12px] text-[var(--text-muted)]">
                本次运行未记录工具调用步骤（例如纯文本回复或快速直出模式）
              </div>
            ) : (
              <AgentTraceTimeline
                isStreaming={false}
                steps={steps}
                activeSkills={activeRun?.activeSkills ?? []}
                skillsCatalog={[]}
                reasoningText=""
                stepIndex={activeRun?.stepCount ?? run.stepCount}
                runDurationMs={activeRun?.durationMs ?? run.durationMs}
                runStatus={activeRun?.status ?? run.status}
                stopReason={activeRun?.stopReason ?? run.stopReason}
                defaultCollapsed={false}
              />
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}

export function AdminAuditPanel({ onUnauthorized }: AdminAuditPanelProps) {
  const [activeTab, setActiveTab] = useState<'runs' | 'audit'>('runs');

  // 运行记录状态
  const [runStatusFilter, setRunStatusFilter] = useState<'' | GenerationRunStatus>('');
  const [runModeFilter, setRunModeFilter] = useState<'' | AgentMode>('');
  const [runsPage, setRunsPage] = useState(1);
  const [runs, setRuns] = useState<AdminRunItem[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsLoading, setRunsLoading] = useState(true);
  const [selectedRun, setSelectedRun] = useState<AdminRunItem | null>(null);

  // 审计日志状态
  const [actorTypeFilter, setActorTypeFilter] = useState<'' | 'admin' | 'system' | 'user'>('');
  const [actionInput, setActionInput] = useState('');
  const [debouncedAction, setDebouncedAction] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [expandedAuditIds, setExpandedAuditIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedAction(actionInput.trim());
      setAuditPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [actionInput]);

  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      const res = await api.listAdminRuns({
        ...(runStatusFilter ? { status: runStatusFilter } : {}),
        ...(runModeFilter ? { mode: runModeFilter } : {}),
        page: runsPage,
        pageSize: RUNS_PAGE_SIZE,
      });
      setRuns(res.items);
      setRunsTotal(res.total);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('加载运行记录失败', err instanceof Error ? err.message : undefined);
    } finally {
      setRunsLoading(false);
    }
  }, [runStatusFilter, runModeFilter, runsPage, onUnauthorized]);

  const loadAuditLogs = useCallback(async () => {
    setAuditLoading(true);
    try {
      const res = await api.listAdminAuditLogs({
        ...(actorTypeFilter ? { actorType: actorTypeFilter } : {}),
        ...(debouncedAction ? { action: debouncedAction } : {}),
        page: auditPage,
        pageSize: AUDIT_PAGE_SIZE,
      });
      setAuditLogs(res.items);
      setAuditTotal(res.total);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('加载审计日志失败', err instanceof Error ? err.message : undefined);
    } finally {
      setAuditLoading(false);
    }
  }, [actorTypeFilter, debouncedAction, auditPage, onUnauthorized]);

  useEffect(() => {
    if (activeTab === 'runs') {
      void loadRuns();
    } else {
      void loadAuditLogs();
    }
  }, [activeTab, loadRuns, loadAuditLogs]);

  const runsTotalPages = Math.max(1, Math.ceil(runsTotal / RUNS_PAGE_SIZE));
  const auditTotalPages = Math.max(1, Math.ceil(auditTotal / AUDIT_PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">运行任务与运维审计</h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            追溯每一次 Agent 生成轨迹与后台运维敏感操作记录
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('runs')}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors cursor-pointer',
                activeTab === 'runs'
                  ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>生成任务运行记录</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors cursor-pointer',
                activeTab === 'audit'
                  ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>运维操作审计日志</span>
            </button>
          </div>

          <button
            type="button"
            disabled={activeTab === 'runs' ? runsLoading : auditLoading}
            onClick={() => {
              if (activeTab === 'runs') void loadRuns();
              else void loadAuditLogs();
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={cn(
                'h-3.5 w-3.5',
                (activeTab === 'runs' ? runsLoading : auditLoading) && 'animate-spin',
              )}
            />
            <span>刷新</span>
          </button>
        </div>
      </div>

      {activeTab === 'runs' ? (
        <>
          {/* 运行记录筛选栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {RUN_STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id || 'all-status'}
                  type="button"
                  onClick={() => {
                    setRunStatusFilter(opt.id);
                    setRunsPage(1);
                  }}
                  className={cn(
                    'h-7 rounded-md border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                    runStatusFilter === opt.id
                      ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {RUN_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id || 'all-mode'}
                  type="button"
                  onClick={() => {
                    setRunModeFilter(opt.id);
                    setRunsPage(1);
                  }}
                  className={cn(
                    'h-7 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                    runModeFilter === opt.id
                      ? 'border-[var(--accent-focus)]/50 bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 运行记录表 */}
          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[11px] font-medium text-[var(--text-muted)]">
                    <th className="px-4 py-2.5">会话与运行 ID</th>
                    <th className="px-3 py-2.5">模式</th>
                    <th className="px-3 py-2.5">模型</th>
                    <th className="px-3 py-2.5">状态</th>
                    <th className="px-3 py-2.5 text-right">步数 / 工具</th>
                    <th className="px-3 py-2.5 text-right">Token (入/出 · 缓存)</th>
                    <th className="px-3 py-2.5 text-right">耗时</th>
                    <th className="px-4 py-2.5 text-right">时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {runsLoading && runs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>正在加载运行记录…</span>
                        </span>
                      </td>
                    </tr>
                  ) : runs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-12 text-center text-[var(--text-muted)]">
                        暂无匹配的生成任务运行记录
                      </td>
                    </tr>
                  ) : (
                    runs.map((run) => {
                      const cachedTokens = run.cachedInputTokens ?? 0;
                      const cacheHitPct = computeCacheHitPct(cachedTokens, run.inputTokens);
                      return (
                        <tr
                          key={run.id}
                          onClick={() => setSelectedRun(run)}
                          title="点击查看完整工具调用与审批步骤回放"
                          className="cursor-pointer hover:bg-[var(--bg-hover)]/55 transition-colors"
                        >
                          <td className="max-w-[240px] px-4 py-3">
                            <div className="truncate font-medium text-[var(--text-primary)]">
                              {run.sessionTitle || '未命名会话'}
                            </div>
                            <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                              {truncateHash(run.id, 10, 6)}
                            </div>
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                              {run.mode === 'agent' ? (
                                <Bot className="h-3 w-3 text-[var(--accent-focus)]" />
                              ) : (
                                <Zap className="h-3 w-3 text-[var(--status-warning)]" />
                              )}
                              <span>{run.mode === 'agent' ? 'Agent' : '快速'}</span>
                            </span>
                          </td>

                          <td className="max-w-[200px] px-3 py-3">
                            <div className="flex items-center gap-1 truncate font-mono text-[11.5px] text-[var(--text-primary)]">
                              <Cpu className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                              <span className="truncate">{run.modelName || run.providerId}</span>
                            </div>
                            {(run.modelName || run.isByok) && (
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                {run.modelName && (
                                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                    {run.providerId}
                                  </span>
                                )}
                                {run.isByok && <ByokBadge />}
                              </div>
                            )}
                          </td>

                          <td className="max-w-[220px] px-3 py-3">
                            <div className="flex flex-wrap items-center gap-1">
                              <RunStatusBadge status={run.status} />
                              <RunStopReasonBadge
                                stopReason={run.stopReason}
                                runStatus={run.status}
                              />
                              <RunContinuationBadge count={run.continuationCount} />
                            </div>
                            {run.errorMessage && (
                              <div
                                title={run.errorMessage}
                                className="mt-1 truncate text-[11px] text-[var(--status-danger)]"
                              >
                                {run.errorMessage}
                              </div>
                            )}
                          </td>

                          <td className="px-3 py-3 text-right font-mono tabular-nums text-[11.5px] text-[var(--text-secondary)] whitespace-nowrap">
                            {run.stepCount} / {run.toolCallCount}
                          </td>

                          <td className="px-3 py-3 text-right font-mono tabular-nums text-[11.5px] text-[var(--text-secondary)] whitespace-nowrap">
                            <div>
                              {run.inputTokens.toLocaleString()} / {run.outputTokens.toLocaleString()}
                            </div>
                            {cachedTokens > 0 && (
                              <div className="mt-1 flex items-center justify-end">
                                <span
                                  title={`Prompt Caching 命中 ${cachedTokens.toLocaleString()} 输入 Token${cacheHitPct !== null ? `（占输入 Token 的 ${cacheHitPct}%）` : ''}`}
                                  className="inline-flex items-center gap-1 rounded border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none text-[var(--status-success)]"
                                >
                                  <span>缓存 {cachedTokens.toLocaleString()}</span>
                                  {cacheHitPct !== null && <span>{cacheHitPct}%</span>}
                                </span>
                              </div>
                            )}
                          </td>

                          <td className="px-3 py-3 text-right font-mono tabular-nums text-[11.5px] text-[var(--text-secondary)] whitespace-nowrap">
                            {formatDurationMs(run.durationMs)}
                          </td>

                          <td
                            className="px-4 py-3 text-right font-mono tabular-nums text-[11.5px] text-[var(--text-muted)] whitespace-nowrap"
                            title={formatDateTime(run.createdAt)}
                          >
                            {formatShortDateTime(run.createdAt)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {runsTotal > RUNS_PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-2.5 text-[12px] text-[var(--text-secondary)]">
                <span className="font-mono tabular-nums">
                  第 {runsPage} / {runsTotalPages} 页 · 共 {runsTotal} 条
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={runsPage <= 1 || runsLoading}
                    onClick={() => setRunsPage((p) => Math.max(1, p - 1))}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>上一页</span>
                  </button>
                  <button
                    type="button"
                    disabled={runsPage >= runsTotalPages || runsLoading}
                    onClick={() => setRunsPage((p) => Math.min(runsTotalPages, p + 1))}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  >
                    <span>下一页</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {selectedRun && (
            <RunReplayDrawer
              run={selectedRun}
              onClose={() => setSelectedRun(null)}
              onUnauthorized={onUnauthorized}
            />
          )}
        </>
      ) : (
        <>
          {/* 审计日志筛选栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {ACTOR_TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.id || 'all-actor'}
                  type="button"
                  onClick={() => {
                    setActorTypeFilter(opt.id);
                    setAuditPage(1);
                  }}
                  className={cn(
                    'h-7 rounded-md border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                    actorTypeFilter === opt.id
                      ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={actionInput}
                onChange={(e) => setActionInput(e.target.value)}
                placeholder="按动作名筛选（如 share.update）…"
                className="h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
              {actionInput && (
                <button
                  type="button"
                  onClick={() => setActionInput('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* 审计日志表 */}
          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[11px] font-medium text-[var(--text-muted)]">
                    <th className="px-4 py-2.5">时间</th>
                    <th className="px-3 py-2.5">操作者</th>
                    <th className="px-3 py-2.5">动作</th>
                    <th className="px-3 py-2.5">操作目标</th>
                    <th className="px-3 py-2.5">详情摘要（点击展开 JSON）</th>
                    <th className="px-4 py-2.5 text-right">IP 哈希</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {auditLoading && auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-12 text-center text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>正在加载审计日志…</span>
                        </span>
                      </td>
                    </tr>
                  ) : auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-12 text-center text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1.5">
                          <ScrollText className="h-4 w-4" />
                          <span>暂无匹配的审计日志记录</span>
                        </span>
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => {
                      const expanded = Boolean(expandedAuditIds[log.id]);
                      return (
                        <tr
                          key={log.id}
                          onClick={() =>
                            setExpandedAuditIds((prev) => ({ ...prev, [log.id]: !prev[log.id] }))
                          }
                          className="cursor-pointer hover:bg-[var(--bg-hover)]/45 transition-colors align-top"
                        >
                          <td
                            className="px-4 py-3 font-mono tabular-nums text-[11.5px] text-[var(--text-muted)] whitespace-nowrap"
                            title={formatDateTime(log.createdAt)}
                          >
                            {formatShortDateTime(log.createdAt)}
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <ActorTypeBadge actorType={log.actorType} />
                              <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                                {log.actorId}
                              </span>
                            </div>
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <code className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
                              {log.action}
                            </code>
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap font-mono text-[11px] text-[var(--text-secondary)]">
                            {log.targetType ? (
                              <span>
                                {log.targetType}
                                {log.targetId ? `:${truncateHash(log.targetId, 8, 4)}` : ''}
                              </span>
                            ) : (
                              <span className="text-[var(--text-muted)]">—</span>
                            )}
                          </td>

                          <td className="max-w-[360px] px-3 py-3">
                            <div className="flex items-start gap-1.5">
                              <ChevronDown
                                className={cn(
                                  'mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform',
                                  !expanded && '-rotate-90',
                                )}
                              />
                              {expanded ? (
                                <pre className="max-h-48 w-full overflow-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-all">
                                  {JSON.stringify(log.detail ?? {}, null, 2)}
                                </pre>
                              ) : (
                                <span className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                                  {summarizeDetailJson(log.detail)}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3 text-right font-mono text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                            {truncateHash(log.ipHash, 6, 4)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {auditTotal > AUDIT_PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-2.5 text-[12px] text-[var(--text-secondary)]">
                <span className="font-mono tabular-nums">
                  第 {auditPage} / {auditTotalPages} 页 · 共 {auditTotal} 条
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={auditPage <= 1 || auditLoading}
                    onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>上一页</span>
                  </button>
                  <button
                    type="button"
                    disabled={auditPage >= auditTotalPages || auditLoading}
                    onClick={() => setAuditPage((p) => Math.min(auditTotalPages, p + 1))}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  >
                    <span>下一页</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
