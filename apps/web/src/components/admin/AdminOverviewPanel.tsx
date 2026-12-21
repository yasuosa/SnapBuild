import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowRight,
  Cpu,
  Database,
  FolderArchive,
  Globe,
  HardDrive,
  Layers,
  Loader2,
  Puzzle,
  RefreshCw,
  TrendingUp,
  UserCircle2,
  Users,
  Zap,
} from 'lucide-react';
import type {
  AdminDailyTrendPoint,
  AdminOverviewResponse,
  ProviderSettingsItem,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { formatBytes } from '../../lib/attachmentFiles';
import { cn } from '../../lib/cn';
import { formatDateTime, formatNumberCompact, formatSuccessRate } from './adminFormat';

export type AdminOverviewNavTab =
  | 'overview'
  | 'shares'
  | 'users'
  | 'models'
  | 'extensions'
  | 'audit'
  | 'settings';

interface AdminOverviewPanelProps {
  onUnauthorized: () => void;
  onNavigateTab: (tab: AdminOverviewNavTab) => void;
  onReportedCountChange?: (count: number) => void;
}

type SeriesKey = 'runs' | 'shares' | 'shareViews';

const SERIES_META: Array<{
  key: SeriesKey;
  label: string;
  color: string;
}> = [
  { key: 'runs', label: '每日生成数', color: '#3B82F6' },
  { key: 'shares', label: '新建分享数', color: '#22C55E' },
  { key: 'shareViews', label: '分享访问量', color: '#F59E0B' },
];

function TrendChart({ points }: { points: AdminDailyTrendPoint[] }) {
  const [visibleSeries, setVisibleSeries] = useState<Record<SeriesKey, boolean>>({
    runs: true,
    shares: true,
    shareViews: true,
  });
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const activeKeys = useMemo(
    () => SERIES_META.filter((s) => visibleSeries[s.key]),
    [visibleSeries],
  );

  const width = 680;
  const height = 220;
  const pad = { top: 18, right: 20, bottom: 32, left: 42 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxVal = useMemo(() => {
    let max = 0;
    for (const pt of points) {
      for (const s of activeKeys) {
        max = Math.max(max, pt[s.key] || 0);
      }
    }
    if (max <= 4) return 4;
    const magnitude = Math.pow(10, Math.floor(Math.log10(max)));
    return Math.ceil(max / magnitude) * magnitude;
  }, [points, activeKeys]);

  const yTicks = useMemo(() => {
    return [0, 0.25, 0.5, 0.75, 1].map((ratio) => Math.round(maxVal * ratio));
  }, [maxVal]);

  const getX = (idx: number) => {
    if (points.length <= 1) return pad.left + plotW / 2;
    return pad.left + (idx / (points.length - 1)) * plotW;
  };

  const getY = (val: number) => {
    if (maxVal <= 0) return pad.top + plotH;
    return pad.top + plotH - (Math.max(0, val) / maxVal) * plotH;
  };

  const toggleSeries = (key: SeriesKey) => {
    setVisibleSeries((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.runs && !next.shares && !next.shareViews) {
        return prev;
      }
      return next;
    });
  };

  if (points.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center text-[12.5px] text-[var(--text-muted)]">
        暂无近 7 日统计数据
      </div>
    );
  }

  const hoveredPoint = hoverIndex !== null ? points[hoverIndex] : null;

  return (
    <div className="space-y-3">
      {/* 图例与切换胶囊 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {SERIES_META.map((series) => {
            const on = visibleSeries[series.key];
            return (
              <button
                key={series.key}
                type="button"
                onClick={() => toggleSeries(series.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11.5px] transition-colors cursor-pointer',
                  on
                    ? 'border-[var(--border-default)] bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-transparent text-[var(--text-muted)] opacity-55 hover:opacity-80',
                )}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: series.color }}
                />
                <span>{series.label}</span>
              </button>
            );
          })}
        </div>

        {hoveredPoint ? (
          <div className="flex flex-wrap items-center gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11.5px] font-mono tabular-nums">
            <span className="font-semibold text-[var(--text-primary)]">{hoveredPoint.date}</span>
            <span style={{ color: '#3B82F6' }}>生成 {hoveredPoint.runs}</span>
            <span style={{ color: '#22C55E' }}>分享 {hoveredPoint.shares}</span>
            <span style={{ color: '#F59E0B' }}>访问 {hoveredPoint.shareViews}</span>
          </div>
        ) : (
          <span className="text-[11px] text-[var(--text-muted)]">悬停数据点查看每日明细</span>
        )}
      </div>

      {/* 响应式 SVG 折线图 */}
      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-56 w-full min-w-[460px] select-none"
          onMouseLeave={() => setHoverIndex(null)}
        >
          {/* 水平网格线与 Y 轴刻度 */}
          {yTicks.map((tick, idx) => {
            const y = getY(tick);
            return (
              <g key={`y-${idx}`}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={width - pad.right}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeDasharray={idx === 0 ? undefined : '3 3'}
                />
                <text
                  x={pad.left - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--text-muted)"
                  className="font-mono"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* 悬停垂线 */}
          {hoverIndex !== null && (
            <line
              x1={getX(hoverIndex)}
              y1={pad.top}
              x2={getX(hoverIndex)}
              y2={pad.top + plotH}
              stroke="var(--border-strong)"
              strokeDasharray="2 2"
            />
          )}

          {/* 折线与渐变填充 */}
          {activeKeys.map((series) => {
            const pathD = points
              .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getY(pt[series.key])}`)
              .join(' ');
            const areaD = `${pathD} L ${getX(points.length - 1)} ${pad.top + plotH} L ${getX(0)} ${pad.top + plotH} Z`;
            return (
              <g key={series.key}>
                <path d={areaD} fill={series.color} fillOpacity={0.07} />
                <path
                  d={pathD}
                  fill="none"
                  stroke={series.color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {points.map((pt, i) => {
                  const active = hoverIndex === i;
                  return (
                    <circle
                      key={`${series.key}-${pt.date}`}
                      cx={getX(i)}
                      cy={getY(pt[series.key])}
                      r={active ? 4.5 : 2.8}
                      fill="var(--bg-surface)"
                      stroke={series.color}
                      strokeWidth={active ? 2.4 : 1.8}
                    />
                  );
                })}
              </g>
            );
          })}

          {/* X 轴日期标签 */}
          {points.map((pt, i) => {
            const shortDate = pt.date.length >= 10 ? pt.date.slice(5) : pt.date;
            return (
              <text
                key={`x-${pt.date}`}
                x={getX(i)}
                y={height - 10}
                textAnchor="middle"
                fontSize="10.5"
                fill={hoverIndex === i ? 'var(--text-primary)' : 'var(--text-muted)'}
                fontWeight={hoverIndex === i ? 600 : 400}
                className="font-mono"
              >
                {shortDate}
              </text>
            );
          })}

          {/* 透明交互热区列，确保鼠标轻松触发任意日期 */}
          {points.map((pt, i) => {
            const stepW = points.length > 1 ? plotW / (points.length - 1) : plotW;
            const rectX = Math.max(pad.left, getX(i) - stepW / 2);
            const rectW = Math.min(width - pad.right - rectX, stepW);
            return (
              <rect
                key={`hit-${pt.date}`}
                x={rectX}
                y={pad.top}
                width={Math.max(12, rectW)}
                height={plotH}
                fill="transparent"
                className="cursor-crosshair"
                onMouseEnter={() => setHoverIndex(i)}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function AdminOverviewPanel({
  onUnauthorized,
  onNavigateTab,
  onReportedCountChange,
}: AdminOverviewPanelProps) {
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [activeProvider, setActiveProvider] = useState<ProviderSettingsItem | null>(null);
  const [providerChecked, setProviderChecked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overviewRes, providersRes] = await Promise.all([
        api.getAdminOverview(),
        api.listProviders().catch((provErr: unknown) => {
          if (provErr instanceof ApiClientError && provErr.status === 401) {
            throw provErr;
          }
          return null;
        }),
      ]);
      setData(overviewRes);
      onReportedCountChange?.(overviewRes.totals.reportedShares);
      if (providersRes) {
        const matched =
          providersRes.providers.find(
            (p) => p.meta.id === providersRes.activeProviderId || p.isActive,
          ) ?? null;
        setActiveProvider(matched);
        setProviderChecked(true);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : '加载运营概览失败');
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized, onReportedCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="flex h-64 items-center justify-center gap-2 text-[13px] text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
        <span>正在汇总全站运行指标…</span>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] p-5 text-[13px] text-[var(--status-danger)] space-y-3">
        <div className="flex items-center gap-2 font-medium">
          <AlertCircle className="h-4 w-4" />
          <span>{error}</span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>重试</span>
        </button>
      </div>
    );
  }

  if (!data) return null;

  const { totals, storage, trend7d, siteConfig } = data;
  const totalUsers = totals.totalUsers ?? 0;
  const activeUsers = totals.activeUsers ?? 0;
  const bannedUsers = totals.bannedUsers ?? 0;
  const tokensToday = totals.tokensToday ?? 0;
  const cachedTokensToday = totals.cachedTokensToday ?? 0;
  const cacheHitRate =
    tokensToday > 0 && cachedTokensToday > 0
      ? Math.min(100, (cachedTokensToday / tokensToday) * 100)
      : 0;
  const cacheHitRateLabel =
    cacheHitRate === 0 || cacheHitRate === 100
      ? `${cacheHitRate.toFixed(0)}%`
      : `${cacheHitRate.toFixed(1)}%`;
  const avatarsBytes = storage.avatarsBytes ?? 0;
  const sumStorageBytes =
    storage.dbBytes + storage.attachmentsBytes + storage.backupsBytes + avatarsBytes;
  const totalStorageBytes = Math.max(1, sumStorageBytes);
  const dbPct = (storage.dbBytes / totalStorageBytes) * 100;
  const attPct = (storage.attachmentsBytes / totalStorageBytes) * 100;
  const bakPct = (storage.backupsBytes / totalStorageBytes) * 100;
  const avatarsPct = (avatarsBytes / totalStorageBytes) * 100;

  const needsModelSetup =
    providerChecked &&
    (!activeProvider ||
      activeProvider.meta.id === 'demo' ||
      (activeProvider.meta.requiresApiKey && !activeProvider.isConfigured));

  return (
    <div className="space-y-5">
      {/* 顶部工具行 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">全站运营概览</h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            服务端时间：<span className="font-mono tabular-nums">{formatDateTime(data.serverTime)}</span>
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          <span>刷新指标</span>
        </button>
      </div>

      {/* 平台激活模型未配置或处于 Demo 时的轻量快捷提示卡 */}
      {needsModelSetup && (
        <button
          type="button"
          onClick={() => onNavigateTab('models')}
          className="group flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)]/75 px-4 py-3 text-left transition-colors hover:border-[var(--status-warning)]/65 cursor-pointer"
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--status-warning)]/35 bg-[var(--bg-surface)] text-[var(--status-warning)]">
              {activeProvider?.meta.id === 'demo' ? (
                <Cpu className="h-3.5 w-3.5" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5" />
              )}
            </div>
            <div className="space-y-0.5">
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                {activeProvider?.meta.id === 'demo'
                  ? '平台当前默认模型为「内置演示模式 (Demo)」'
                  : '平台当前激活的托管模型尚未配置 API Key'}
              </div>
              <p className="text-[11.5px] text-[var(--text-secondary)]">
                {activeProvider?.meta.id === 'demo'
                  ? '配置真实全站托管模型 API（如 DeepSeek / OpenAI / Claude / Gemini）后，全站用户即可开箱体验完整 AI 代码生成。'
                  : `当前默认提供方「${activeProvider?.meta.name ?? '未选定'}」缺少有效密钥，请前往模型配置中心完成填写与连通性测试。`}
              </p>
            </div>
          </div>

          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--action-primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--action-primary-fg)] group-hover:bg-[var(--action-primary-hover)] transition-colors">
            <span>前往配置模型 API</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </button>
      )}

      {/* 6 列核心 KPI 卡片（3 × 2 匀称网格） */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {/* 卡片 1：注册用户与状态（点击直达用户管理） */}
        <button
          type="button"
          onClick={() => onNavigateTab('users')}
          className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-left space-y-2.5 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/25 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span>注册用户</span>
            <Users className="h-4 w-4 text-[var(--accent-focus)]" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono tabular-nums text-[24px] font-semibold text-[var(--text-primary)]">
                {formatNumberCompact(totalUsers)}
              </span>
              <span className="text-[12px] text-[var(--text-muted)]">人</span>
            </div>
            {bannedUsers > 0 ? (
              <span className="rounded-full border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-[var(--status-danger)]">
                {formatNumberCompact(bannedUsers)} 封禁
              </span>
            ) : (
              <span className="rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-[var(--status-success)]">
                {formatNumberCompact(activeUsers)} 正常
              </span>
            )}
          </div>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11.5px] text-[var(--text-muted)]">
            <span className="font-mono tabular-nums">
              正常 {formatNumberCompact(activeUsers)} · 封禁 {formatNumberCompact(bannedUsers)}
            </span>
            <span className="font-medium text-[var(--text-secondary)] group-hover:text-[var(--accent-focus)]">
              管理 →
            </span>
          </div>
        </button>

        {/* 卡片 2：会话与版本 */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span>会话与代码快照</span>
            <Layers className="h-4 w-4 text-[var(--text-muted)]" />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="font-mono tabular-nums text-[24px] font-semibold text-[var(--text-primary)]">
              {formatNumberCompact(totals.sessions)}
            </span>
            <span className="text-[12px] text-[var(--text-muted)]">会话</span>
          </div>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11.5px] text-[var(--text-muted)]">
            <span>累计生成版本</span>
            <span className="font-mono tabular-nums font-medium text-[var(--text-secondary)]">
              {formatNumberCompact(totals.versions)} 个快照
            </span>
          </div>
        </div>

        {/* 卡片 3：任务运行与成功率 */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span>生成任务与成功率</span>
            <Activity className="h-4 w-4 text-[var(--accent-focus)]" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono tabular-nums text-[24px] font-semibold text-[var(--text-primary)]">
                {formatNumberCompact(totals.runsToday)}
              </span>
              <span className="text-[12px] text-[var(--text-muted)]">今日</span>
            </div>
            <span
              title="累计生成任务成功率"
              className="rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-[var(--status-success)]"
            >
              成功 {formatSuccessRate(totals.runSuccessRate)}
            </span>
          </div>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11.5px] text-[var(--text-muted)]">
            <span>累计运行任务</span>
            <button
              type="button"
              onClick={() => onNavigateTab('audit')}
              className="font-mono tabular-nums font-medium text-[var(--text-secondary)] hover:text-[var(--accent-focus)] cursor-pointer"
            >
              {formatNumberCompact(totals.runs)} 次 →
            </button>
          </div>
        </div>

        {/* 卡片 4：今日 Token 消耗与 Prompt Caching 缓存命中 */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span>今日 Token 与缓存</span>
            <Zap className="h-4 w-4 text-[var(--status-success)]" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div
              className="flex items-baseline gap-1.5"
              title={`今日总计消耗 ${tokensToday.toLocaleString()} Tokens`}
            >
              <span className="font-mono tabular-nums text-[24px] font-semibold text-[var(--text-primary)]">
                {formatNumberCompact(tokensToday)}
              </span>
              <span className="text-[12px] text-[var(--text-muted)]">Tok</span>
            </div>
            {cachedTokensToday > 0 ? (
              <span
                title={`Prompt Caching 今日命中 ${cachedTokensToday.toLocaleString()} Tokens，命中率 ${cacheHitRateLabel}`}
                className="rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-[var(--status-success)]"
              >
                命中 {cacheHitRateLabel}
              </span>
            ) : (
              <span
                title="今日暂无 Prompt Caching 缓存命中记录"
                className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]"
              >
                命中 0%
              </span>
            )}
          </div>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11.5px] text-[var(--text-muted)]">
            <span
              className="font-mono tabular-nums"
              title={`今日 Prompt Caching 命中 ${cachedTokensToday.toLocaleString()} Tokens`}
            >
              缓存命中{' '}
              <strong className="font-medium text-[var(--text-secondary)]">
                {formatNumberCompact(cachedTokensToday)}
              </strong>
            </span>
            <button
              type="button"
              onClick={() => onNavigateTab('audit')}
              className="font-medium text-[var(--text-secondary)] hover:text-[var(--accent-focus)] cursor-pointer"
            >
              明细 →
            </button>
          </div>
        </div>

        {/* 卡片 5：分享、举报与访问 */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span>公开分享与审核</span>
            <Globe className="h-4 w-4 text-[var(--text-muted)]" />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono tabular-nums text-[24px] font-semibold text-[var(--text-primary)]">
                {formatNumberCompact(totals.activeShares)}
              </span>
              <span className="text-[12px] text-[var(--text-muted)]">活跃</span>
            </div>
            {totals.reportedShares > 0 ? (
              <button
                type="button"
                onClick={() => onNavigateTab('shares')}
                className="rounded-full border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-[var(--status-danger)] hover:opacity-85 cursor-pointer"
              >
                {totals.reportedShares} 待审举报
              </button>
            ) : (
              <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                0 举报
              </span>
            )}
          </div>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11.5px] text-[var(--text-muted)]">
            <span>访问 {formatNumberCompact(totals.totalShareViews)}</span>
            <span>Fork {formatNumberCompact(totals.totalShareForks)}</span>
          </div>
        </div>

        {/* 卡片 6：扩展生态与附件（点击直达能力与扩展中心） */}
        <button
          type="button"
          onClick={() => onNavigateTab('extensions')}
          className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-left space-y-2.5 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/25 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span>能力生态与附件</span>
            <Puzzle className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent-focus)] transition-colors" />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="font-mono tabular-nums text-[24px] font-semibold text-[var(--text-primary)]">
              {totals.enabledSkills + totals.enabledMcpServers + totals.installedPlugins}
            </span>
            <span className="text-[12px] text-[var(--text-muted)]">已启扩展</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-2 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
            <span>Skill {totals.enabledSkills}</span>
            <span>MCP {totals.enabledMcpServers}</span>
            <span>插件 {totals.installedPlugins}</span>
            <span>附件 {totals.attachmentsCount}</span>
          </div>
        </button>
      </div>

      {/* 下半部：7 日趋势图 + 磁盘与存储状态 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className="lg:col-span-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-[var(--accent-focus)]" />
              <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                近 7 日活跃趋势
              </h3>
            </div>
            <span className="text-[11.5px] text-[var(--text-muted)]">
              生成任务 / 新建分享 / 分享访问量
            </span>
          </div>

          <TrendChart points={trend7d} />
        </section>

        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-[var(--text-secondary)]" />
                <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  磁盘与存储占用
                </h3>
              </div>
              <span className="font-mono tabular-nums text-[12px] font-medium text-[var(--text-primary)]">
                {formatBytes(sumStorageBytes)}
              </span>
            </div>

            {/* 占比堆叠条 */}
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              <div
                style={{ width: `${Math.max(dbPct, storage.dbBytes > 0 ? 4 : 0)}%` }}
                className="bg-[#3B82F6] transition-all"
                title={`SQLite 数据库：${formatBytes(storage.dbBytes)}`}
              />
              <div
                style={{ width: `${Math.max(attPct, storage.attachmentsBytes > 0 ? 4 : 0)}%` }}
                className="bg-[#22C55E] transition-all"
                title={`附件目录：${formatBytes(storage.attachmentsBytes)}`}
              />
              <div
                style={{ width: `${Math.max(avatarsPct, avatarsBytes > 0 ? 4 : 0)}%` }}
                className="bg-[#8B5CF6] transition-all"
                title={`用户头像目录：${formatBytes(avatarsBytes)}`}
              />
              <div
                style={{ width: `${Math.max(bakPct, storage.backupsBytes > 0 ? 4 : 0)}%` }}
                className="bg-[#F59E0B] transition-all"
                title={`备份目录：${formatBytes(storage.backupsBytes)}`}
              />
            </div>

            <div className="space-y-2.5 text-[12.5px]">
              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                <span className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <Database className="h-3.5 w-3.5 text-[#3B82F6]" />
                  <span>SQLite 数据库</span>
                </span>
                <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                  {formatBytes(storage.dbBytes)}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                <span className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <FolderArchive className="h-3.5 w-3.5 text-[#22C55E]" />
                  <span>多模态附件目录</span>
                </span>
                <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                  {formatBytes(storage.attachmentsBytes)}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                <span className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <UserCircle2 className="h-3.5 w-3.5 text-[#8B5CF6]" />
                  <span>用户头像目录</span>
                </span>
                <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                  {formatBytes(avatarsBytes)}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                <span className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <Archive className="h-3.5 w-3.5 text-[#F59E0B]" />
                  <span>热备份目录（{storage.backupCount} 份）</span>
                </span>
                <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                  {formatBytes(storage.backupsBytes)}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigateTab('settings')}
            className="flex h-8.5 w-full items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            前往管理热备份与运维策略 →
          </button>
        </section>
      </div>

      {/* 当前生效的运维配置速览条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-[12px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[var(--text-secondary)]">
          <span>
            工作台准入：
            <strong
              className={cn(
                'font-medium',
                siteConfig.requireLogin
                  ? 'text-[var(--accent-focus)]'
                  : 'text-[var(--text-primary)]',
              )}
            >
              {siteConfig.requireLogin ? '需登录' : '开放访客'}
            </strong>
          </span>
          <span>
            全站公告：
            <strong className="font-medium text-[var(--text-primary)]">
              {siteConfig.announcement.enabled ? '已开启' : '未开启'}
            </strong>
          </span>
          <span>
            新建分享：
            <strong
              className={cn(
                'font-medium',
                siteConfig.allowPublicShares
                  ? 'text-[var(--status-success)]'
                  : 'text-[var(--status-warning)]',
              )}
            >
              {siteConfig.allowPublicShares ? '允许' : '已暂停'}
            </strong>
          </span>
          <span>
            本地 STDIO MCP：
            <strong
              className={cn(
                'font-medium',
                siteConfig.allowStdioMcp
                  ? 'text-[var(--status-success)]'
                  : 'text-[var(--status-warning)]',
              )}
            >
              {siteConfig.allowStdioMcp ? '允许' : '已受限'}
            </strong>
          </span>
          <span>
            Agent 最大步数：
            <strong className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
              {siteConfig.maxAgentSteps}
            </strong>
          </span>
          <span>
            生成限流：
            <strong className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
              {siteConfig.generateRateLimitPerMin === 0
                ? '不限'
                : `${siteConfig.generateRateLimitPerMin} 次/分`}
            </strong>
          </span>
          <span>
            默认日额度：
            <strong className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
              {(siteConfig.defaultDailyRunLimit ?? 0) === 0
                ? '不限次'
                : `${siteConfig.defaultDailyRunLimit} 次/日`}
              {(siteConfig.defaultDailyTokenLimit ?? 0) > 0
                ? ` · ${formatNumberCompact(siteConfig.defaultDailyTokenLimit)} Tok`
                : ''}
            </strong>
          </span>
          <span>
            个人 BYOK：
            <strong
              className={cn(
                'font-medium',
                siteConfig.allowUserByok
                  ? 'text-[var(--status-success)]'
                  : 'text-[var(--text-muted)]',
              )}
            >
              {siteConfig.allowUserByok ? '允许' : '关闭'}
            </strong>
          </span>
          <span>
            定时热备：
            <strong
              className={cn(
                'font-mono tabular-nums font-medium',
                siteConfig.autoBackupEnabled
                  ? 'text-[var(--status-success)]'
                  : 'text-[var(--text-muted)]',
              )}
            >
              {siteConfig.autoBackupEnabled
                ? `每 ${siteConfig.autoBackupIntervalHours}h`
                : '关闭'}
            </strong>
          </span>
        </div>

        <button
          type="button"
          onClick={() => onNavigateTab('settings')}
          className="text-[11.5px] font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
        >
          调整配置
        </button>
      </div>
    </div>
  );
}
