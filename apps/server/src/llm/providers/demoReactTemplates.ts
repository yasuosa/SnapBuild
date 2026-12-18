import type { BackendStack } from '@snapbuild/shared';
import type { GeneratedDemoFile } from './demoBackendTemplates.js';
import {
  ACCENT_PALETTES,
  serializeDemoStateComment,
  type DemoAppState,
} from './demoState.js';

function getThemeClasses(theme: 'dark' | 'light') {
  if (theme === 'light') {
    return {
      pageBg: 'bg-slate-50 text-slate-900',
      surface: 'bg-white border-slate-200/90 shadow-sm',
      surfaceMuted: 'bg-slate-100/80 border-slate-200',
      border: 'border-slate-200',
      textMuted: 'text-slate-500',
      textSub: 'text-slate-600',
      inputBg: 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400',
      hoverBg: 'hover:bg-slate-100',
      gridStroke: '#e2e8f0',
      tickFill: '#64748b',
      tooltipBg: '#ffffff',
      tooltipBorder: '#e2e8f0',
      tooltipText: '#0f172a',
    };
  }
  return {
    pageBg: 'bg-zinc-950 text-zinc-100',
    surface: 'bg-zinc-900/80 border-zinc-800/90',
    surfaceMuted: 'bg-zinc-900/40 border-zinc-800/70',
    border: 'border-zinc-800',
    textMuted: 'text-zinc-400',
    textSub: 'text-zinc-300',
    inputBg: 'bg-zinc-950 border-zinc-800 text-zinc-100 placeholder:text-zinc-500',
    hoverBg: 'hover:bg-zinc-800/70',
    gridStroke: '#27272a',
    tickFill: '#a1a1aa',
    tooltipBg: '#18181b',
    tooltipBorder: '#3f3f46',
    tooltipText: '#f4f4f5',
  };
}

function buildStatCardFile(isTs: boolean, prefix: string): GeneratedDemoFile {
  const ext = isTs ? 'tsx' : 'jsx';
  const content = isTs
    ? `import React from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';

export interface StatCardProps {
  label: string;
  value: string;
  delta: string;
  positive?: boolean;
  hint?: string;
  dark: boolean;
  accentTextClass: string;
}

export function StatCard({
  label,
  value,
  delta,
  positive = true,
  hint,
  dark,
  accentTextClass,
}: StatCardProps) {
  return (
    <div
      className={\`rounded-2xl border p-5 transition-all \${
        dark
          ? 'bg-zinc-900/80 border-zinc-800/90 hover:border-zinc-700'
          : 'bg-white border-slate-200/90 shadow-sm hover:border-slate-300'
      }\`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={\`text-xs font-medium tracking-wide \${dark ? 'text-zinc-400' : 'text-slate-500'}\`}>
          {label}
        </span>
        <span
          className={\`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium \${
            positive
              ? 'bg-emerald-500/15 text-emerald-400'
              : 'bg-rose-500/15 text-rose-400'
          }\`}
        >
          {positive ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
          {delta}
        </span>
      </div>
      <div className={\`mt-3 text-2xl font-semibold tracking-tight \${accentTextClass}\`}>{value}</div>
      {hint ? (
        <p className={\`mt-1.5 text-xs \${dark ? 'text-zinc-500' : 'text-slate-400'}\`}>{hint}</p>
      ) : null}
    </div>
  );
}
`
    : `import React from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';

export function StatCard({
  label,
  value,
  delta,
  positive = true,
  hint,
  dark,
  accentTextClass,
}) {
  return (
    <div
      className={\`rounded-2xl border p-5 transition-all \${
        dark
          ? 'bg-zinc-900/80 border-zinc-800/90 hover:border-zinc-700'
          : 'bg-white border-slate-200/90 shadow-sm hover:border-slate-300'
      }\`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={\`text-xs font-medium tracking-wide \${dark ? 'text-zinc-400' : 'text-slate-500'}\`}>
          {label}
        </span>
        <span
          className={\`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium \${
            positive
              ? 'bg-emerald-500/15 text-emerald-400'
              : 'bg-rose-500/15 text-rose-400'
          }\`}
        >
          {positive ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
          {delta}
        </span>
      </div>
      <div className={\`mt-3 text-2xl font-semibold tracking-tight \${accentTextClass}\`}>{value}</div>
      {hint ? (
        <p className={\`mt-1.5 text-xs \${dark ? 'text-zinc-500' : 'text-slate-400'}\`}>{hint}</p>
      ) : null}
    </div>
  );
}
`;

  return {
    path: `${prefix}src/components/StatCard.${ext}`,
    content,
  };
}

function buildMockDataFile(
  state: DemoAppState,
  backendStack: BackendStack,
  isTs: boolean,
  prefix: string,
): GeneratedDemoFile {
  const ext = isTs ? 'ts' : 'js';
  const stateComment = serializeDemoStateComment(state);

  const typeBlock = isTs
    ? `export interface ChartPoint {
  label: string;
  revenue: number;
  users: number;
  conversion: number;
}

export interface ActivityRecord {
  id: string;
  title: string;
  owner: string;
  category: string;
  status: 'active' | 'pending' | 'done';
  amount: string;
  updatedAt: string;
}

export interface KanbanTask {
  id: string;
  title: string;
  tag: string;
  assignee: string;
  priority: '高' | '中' | '低';
  column: 'todo' | 'doing' | 'done';
  estimate: string;
}

export interface PricingTier {
  id: string;
  name: string;
  tagline: string;
  monthly: number;
  yearly: number;
  highlight?: boolean;
  features: string[];
}
`
    : '';

  const content = `${stateComment}
${typeBlock}
export const APP_CONFIG = {
  title: ${JSON.stringify(state.title)},
  subtitle: ${JSON.stringify(state.subtitle)},
  scenario: ${JSON.stringify(state.scenario)},
  initialDark: ${state.theme === 'dark'},
  accent: ${JSON.stringify(state.accent)},
  revision: ${state.revision},
  backendStack: ${JSON.stringify(backendStack)},
  announcement: ${JSON.stringify(state.features.announcement)},
  enableExport: ${state.features.exportCsv},
  enableChart: ${state.features.liveChart},
  customNotes: ${JSON.stringify(state.customNotes)},
};

export const CHART_SERIES${isTs ? ': Record<string, ChartPoint[]>' : ''} = {
  '7d': [
    { label: '周一', revenue: 42800, users: 1240, conversion: 4.2 },
    { label: '周二', revenue: 51200, users: 1490, conversion: 4.6 },
    { label: '周三', revenue: 48600, users: 1380, conversion: 4.4 },
    { label: '周四', revenue: 63400, users: 1760, conversion: 5.1 },
    { label: '周五', revenue: 71900, users: 1980, conversion: 5.4 },
    { label: '周六', revenue: 68200, users: 1850, conversion: 5.0 },
    { label: '周日', revenue: 79500, users: 2140, conversion: 5.8 },
  ],
  '30d': [
    { label: '第1周', revenue: 286000, users: 8420, conversion: 4.3 },
    { label: '第2周', revenue: 334000, users: 9650, conversion: 4.8 },
    { label: '第3周', revenue: 379000, users: 10840, conversion: 5.2 },
    { label: '第4周', revenue: 446000, users: 12580, conversion: 5.7 },
  ],
  '90d': [
    { label: '10月', revenue: 1120000, users: 31200, conversion: 4.5 },
    { label: '11月', revenue: 1380000, users: 38900, conversion: 5.1 },
    { label: '12月', revenue: 1690000, users: 46700, conversion: 5.9 },
  ],
};

export const INITIAL_RECORDS${isTs ? ': ActivityRecord[]' : ''} = [
  {
    id: 'REC-101',
    title: '企业版年度订阅自动续费',
    owner: '林知夏',
    category: '营收转化',
    status: 'done',
    amount: '¥ 48,000',
    updatedAt: '5 分钟前',
  },
  {
    id: 'REC-102',
    title: '华东集群边缘节点延迟优化',
    owner: '陈明远',
    category: '系统监控',
    status: 'active',
    amount: 'P99 42ms',
    updatedAt: '18 分钟前',
  },
  {
    id: 'REC-103',
    title: '新客引导漏斗 A/B 实验分组',
    owner: '周予安',
    category: '增长分析',
    status: 'active',
    amount: '+18.4%',
    updatedAt: '42 分钟前',
  },
  {
    id: 'REC-104',
    title: '大客户私有化审计报表导出',
    owner: '许嘉禾',
    category: '客户成功',
    status: 'pending',
    amount: '待复核',
    updatedAt: '1 小时前',
  },
  {
    id: 'REC-105',
    title: '支付网关峰值流量压测验收',
    owner: '陆景行',
    category: '核心链路',
    status: 'done',
    amount: '99.98%',
    updatedAt: '3 小时前',
  },
];

export const INITIAL_TASKS${isTs ? ': KanbanTask[]' : ''} = [
  {
    id: 'TSK-201',
    title: '完成流式输出协议容错解析与单测验证',
    tag: 'AI 引擎',
    assignee: '陈明远',
    priority: '高',
    column: 'doing',
    estimate: '4h',
  },
  {
    id: 'TSK-202',
    title: '上线离线沙箱编译与错误定位修复按钮',
    tag: '前端体验',
    assignee: '林知夏',
    priority: '高',
    column: 'doing',
    estimate: '5h',
  },
  {
    id: 'TSK-203',
    title: '设计多版本差异对比与一键回退交互',
    tag: '产品设计',
    assignee: '周予安',
    priority: '中',
    column: 'todo',
    estimate: '3h',
  },
  {
    id: 'TSK-204',
    title: '补充团队协作权限与导出 ZIP 归档说明',
    tag: '工程规范',
    assignee: '许嘉禾',
    priority: '低',
    column: 'todo',
    estimate: '2h',
  },
  {
    id: 'TSK-205',
    title: '建立 SQLite WAL 持久化与事务回滚基线',
    tag: '后端架构',
    assignee: '陆景行',
    priority: '高',
    column: 'done',
    estimate: '4h',
  },
];

export const PRICING_TIERS${isTs ? ': PricingTier[]' : ''} = [
  {
    id: 'starter',
    name: 'Starter 启航版',
    tagline: '适合独立开发者与快速原型验证',
    monthly: 99,
    yearly: 79,
    features: [
      '最多 3 位团队成员协同',
      '每月 50,000 次 API / 自动化额度',
      '内置 30 天版本快照与一键回退',
      '标准社区工单支持',
    ],
  },
  {
    id: 'pro',
    name: 'Pro 专业版',
    tagline: '高成长研发团队的主力效率方案',
    monthly: 299,
    yearly: 239,
    highlight: true,
    features: [
      '不限项目数与自定义技术栈模板',
      '每月 500,000 次高并发推理额度',
      '专属多环境预览链接与审计日志',
      '7×12 小时优先技术响应 SLA',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise 企业版',
    tagline: '面向中大型组织的私有化与安全合规',
    monthly: 899,
    yearly: 719,
    features: [
      '支持私有化部署与自研模型插件接入',
      'SSO 单点登录、RBAC 细粒度权限控制',
      '数据零留存加密合规与专属客户架构师',
      '99.99% 可用性协议与定制化交付',
    ],
  },
];
`;

  return {
    path: `${prefix}src/data/mockData.${ext}`,
    content,
  };
}

function buildDashboardApp(state: DemoAppState, isTs: boolean, backendStack: BackendStack): string {
  const palette = ACCENT_PALETTES[state.accent];
  const fullstackBadge =
    backendStack !== 'none'
      ? `import { API_BASE_URL, BACKEND_STACK } from './lib/apiClient';`
      : '';

  return `import React, { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Download,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { StatCard } from './components/StatCard';
import { APP_CONFIG, CHART_SERIES, INITIAL_RECORDS${isTs ? ', type ActivityRecord' : ''} } from './data/mockData';
${fullstackBadge}

export default function App() {
  const [dark, setDark] = useState(APP_CONFIG.initialDark);
  const [range, setRange] = useState${isTs ? "<'7d' | '30d' | '90d'>" : ''}('7d');
  const [chartType, setChartType] = useState${isTs ? "<'area' | 'bar'>" : ''}('area');
  const [records, setRecords] = useState${isTs ? '<ActivityRecord[]>' : ''}(INITIAL_RECORDS);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState${isTs ? "<'all' | 'active' | 'pending' | 'done'>" : ''}('all');
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('增长分析');
  const [toast, setToast] = useState${isTs ? '<string | null>' : ''}(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const showToast = (msg${isTs ? ': string' : ''}) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2400);
  };

  const chartData = useMemo(() => {
    const base = CHART_SERIES[range] || CHART_SERIES['7d'];
    if (refreshTick === 0) return base;
    return base.map((pt, idx) => ({
      ...pt,
      revenue: Math.round(pt.revenue * (1 + ((refreshTick + idx) % 3) * 0.03)),
      users: Math.round(pt.users * (1 + ((refreshTick + idx) % 2) * 0.04)),
    }));
  }, [range, refreshTick]);

  const filteredRecords = useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (q && !item.title.toLowerCase().includes(q) && !item.owner.toLowerCase().includes(q) && !item.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [records, query, statusFilter]);

  const totalRevenue = useMemo(
    () => chartData.reduce((acc, item) => acc + item.revenue, 0),
    [chartData],
  );
  const totalUsers = useMemo(
    () => chartData.reduce((acc, item) => acc + item.users, 0),
    [chartData],
  );
  const avgConv = useMemo(
    () => (chartData.reduce((acc, item) => acc + item.conversion, 0) / chartData.length).toFixed(2),
    [chartData],
  );

  const handleAddRecord = (e${isTs ? ': React.FormEvent' : ''}) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const item${isTs ? ': ActivityRecord' : ''} = {
      id: 'REC-' + (records.length + 101),
      title: newTitle.trim(),
      owner: '当前管理员',
      category: newCategory,
      status: 'active',
      amount: '实时写入',
      updatedAt: '刚刚',
    };
    setRecords((prev) => [item, ...prev]);
    setNewTitle('');
    showToast(\`已新增监控记录「\${item.title}」\`);
  };

  const handleToggleStatus = (id${isTs ? ': string' : ''}) => {
    setRecords((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const nextStatus = item.status === 'active' ? 'done' : item.status === 'pending' ? 'active' : 'pending';
        return { ...item, status: nextStatus, updatedAt: '刚刚' };
      }),
    );
  };

  const handleDelete = (id${isTs ? ': string' : ''}) => {
    setRecords((prev) => prev.filter((item) => item.id !== id));
    showToast('已移除该条业务明细');
  };

  const handleExport = () => {
    const csvLines = [
      'ID,标题,负责人,分类,状态,指标',
      ...filteredRecords.map((r) => \`\${r.id},\${r.title},\${r.owner},\${r.category},\${r.status},\${r.amount}\`),
    ].join('\\n');
    showToast(\`已整理 \${filteredRecords.length} 条记录为 CSV（\${csvLines.length} 字符）\`);
  };

  const surface = dark ? 'bg-zinc-900/80 border-zinc-800/90' : 'bg-white border-slate-200/90 shadow-sm';
  const mutedText = dark ? 'text-zinc-400' : 'text-slate-500';
  const inputCls = dark
    ? 'bg-zinc-950 border-zinc-800 text-zinc-100 placeholder:text-zinc-500'
    : 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400';

  return (
    <div className={\`min-h-screen transition-colors \${dark ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'}\`}>
      <div className="mx-auto max-w-6xl px-6 py-8 space-y-6">
        {APP_CONFIG.announcement ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border ${palette.badge} px-4 py-2.5 text-sm">
            <div className="flex items-center gap-2 font-medium">
              <Sparkles className="h-4 w-4 shrink-0" />
              <span>{APP_CONFIG.announcement}</span>
            </div>
            <span className="text-xs opacity-75">v{APP_CONFIG.revision}</span>
          </div>
        ) : null}

        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border ${palette.badge}">
                <BarChart3 className="h-5 w-5" />
              </span>
              <h1 className="text-2xl font-bold tracking-tight">{APP_CONFIG.title}</h1>
              <span className="rounded-full border px-2.5 py-0.5 text-xs font-medium ${palette.badge}">
                迭代 v{APP_CONFIG.revision}
              </span>
            </div>
            <p className={\`mt-1.5 text-sm \${mutedText}\`}>{APP_CONFIG.subtitle}</p>
            ${
              backendStack !== 'none'
                ? `<div className={\`mt-2 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs \${surface} \${mutedText}\`}>
              <Server className="h-3.5 w-3.5 text-emerald-400" />
              <span>后端栈：{BACKEND_STACK}（{API_BASE_URL}，当前沙箱自动启用本地数据降级）</span>
            </div>`
                : ''
            }
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setRefreshTick((t) => t + 1);
                showToast('已拉取最新实时统计快照');
              }}
              className={\`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition \${surface} \${dark ? 'hover:bg-zinc-800' : 'hover:bg-slate-100'}\`}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新指标
            </button>
            {APP_CONFIG.enableExport ? (
              <button
                type="button"
                onClick={handleExport}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition ${palette.btn}"
              >
                <Download className="h-3.5 w-3.5" />
                导出 CSV
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className={\`inline-flex h-9 w-9 items-center justify-center rounded-xl border transition \${surface} \${dark ? 'hover:bg-zinc-800' : 'hover:bg-slate-100'}\`}
              title="切换深浅主题"
            >
              {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-slate-600" />}
            </button>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="周期总营收 (CNY)"
            value={\`¥ \${totalRevenue.toLocaleString()}\`}
            delta="+14.8%"
            positive
            hint="较上一统计窗口净增"
            dark={dark}
            accentTextClass="${palette.text}"
          />
          <StatCard
            label="活跃触达用户"
            value={totalUsers.toLocaleString()}
            delta="+9.2%"
            positive
            hint="全端去重活跃账号"
            dark={dark}
            accentTextClass={dark ? 'text-zinc-100' : 'text-slate-900'}
          />
          <StatCard
            label="平均付费转化率"
            value={\`\${avgConv}%\`}
            delta="+0.6%"
            positive
            hint="核心漏斗自然转化"
            dark={dark}
            accentTextClass={dark ? 'text-zinc-100' : 'text-slate-900'}
          />
          <StatCard
            label="进行中告警与事项"
            value={String(records.filter((r) => r.status !== 'done').length)}
            delta="-2 项"
            positive
            hint={\`共 \${records.length} 条业务跟踪明细\`}
            dark={dark}
            accentTextClass={dark ? 'text-zinc-100' : 'text-slate-900'}
          />
        </section>

        <section className={\`rounded-2xl border p-5 \${surface}\`}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">营收与用户增长趋势</h2>
              <p className={\`text-xs \${mutedText}\`}>支持按时间窗口与图表类型实时切换分析</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className={\`inline-flex rounded-xl border p-0.5 \${dark ? 'border-zinc-800 bg-zinc-950' : 'border-slate-200 bg-slate-100'}\`}>
                {(['7d', '30d', '90d']${isTs ? ' as const' : ''}).map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setRange(item)}
                    className={\`rounded-lg px-3 py-1 text-xs font-medium transition \${
                      range === item
                        ? '${palette.btn}'
                        : mutedText
                    }\`}
                  >
                    {item === '7d' ? '近 7 天' : item === '30d' ? '近 30 天' : '近 90 天'}
                  </button>
                ))}
              </div>
              <div className={\`inline-flex rounded-xl border p-0.5 \${dark ? 'border-zinc-800 bg-zinc-950' : 'border-slate-200 bg-slate-100'}\`}>
                <button
                  type="button"
                  onClick={() => setChartType('area')}
                  className={\`rounded-lg px-2.5 py-1 text-xs font-medium \${chartType === 'area' ? '${palette.btn}' : mutedText}\`}
                >
                  面积图
                </button>
                <button
                  type="button"
                  onClick={() => setChartType('bar')}
                  className={\`rounded-lg px-2.5 py-1 text-xs font-medium \${chartType === 'bar' ? '${palette.btn}' : mutedText}\`}
                >
                  柱状图
                </button>
              </div>
            </div>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              {chartType === 'area' ? (
                <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="revGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="${palette.hex}" stopOpacity={0.45} />
                      <stop offset="95%" stopColor="${palette.hex}" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={dark ? '#27272a' : '#e2e8f0'} />
                  <XAxis dataKey="label" stroke={dark ? '#a1a1aa' : '#64748b'} fontSize={12} />
                  <YAxis stroke={dark ? '#a1a1aa' : '#64748b'} fontSize={12} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: dark ? '#18181b' : '#ffffff',
                      borderColor: dark ? '#3f3f46' : '#e2e8f0',
                      borderRadius: '12px',
                      color: dark ? '#f4f4f5' : '#0f172a',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="revenue"
                    name="营收 (CNY)"
                    stroke="${palette.hex}"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#revGradient)"
                  />
                </AreaChart>
              ) : (
                <BarChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={dark ? '#27272a' : '#e2e8f0'} />
                  <XAxis dataKey="label" stroke={dark ? '#a1a1aa' : '#64748b'} fontSize={12} />
                  <YAxis stroke={dark ? '#a1a1aa' : '#64748b'} fontSize={12} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: dark ? '#18181b' : '#ffffff',
                      borderColor: dark ? '#3f3f46' : '#e2e8f0',
                      borderRadius: '12px',
                      color: dark ? '#f4f4f5' : '#0f172a',
                    }}
                  />
                  <Bar dataKey="revenue" name="营收 (CNY)" fill="${palette.barFill}" radius={[8, 8, 0, 0]} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </section>

        <section className={\`rounded-2xl border p-5 space-y-4 \${surface}\`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 ${palette.text}" />
              <h2 className="text-base font-semibold">实时业务明细与操作台</h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className={\`pointer-events-none absolute left-3 top-2.5 h-4 w-4 \${mutedText}\`} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索标题、负责人或分类..."
                  className={\`w-56 rounded-xl border py-2 pl-9 pr-3 text-xs outline-none focus:ring-2 ${palette.ring} \${inputCls}\`}
                />
              </div>
              {(['all', 'active', 'pending', 'done']${isTs ? ' as const' : ''}).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={\`rounded-xl border px-3 py-1.5 text-xs font-medium transition \${
                    statusFilter === st
                      ? '${palette.btn} border-transparent'
                      : \`\${surface} \${mutedText}\`
                  }\`}
                >
                  {st === 'all' ? '全部' : st === 'active' ? '运行中' : st === 'pending' ? '待复核' : '已完成'}
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleAddRecord} className="flex flex-wrap items-center gap-2">
            <input
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="输入新的业务事件或指标备注..."
              className={\`min-w-[220px] flex-1 rounded-xl border px-3.5 py-2 text-xs outline-none focus:ring-2 ${palette.ring} \${inputCls}\`}
            />
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              className={\`rounded-xl border px-3 py-2 text-xs outline-none \${inputCls}\`}
            >
              <option value="增长分析">增长分析</option>
              <option value="营收转化">营收转化</option>
              <option value="系统监控">系统监控</option>
              <option value="客户成功">客户成功</option>
            </select>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium transition ${palette.btn}"
            >
              <Plus className="h-3.5 w-3.5" />
              新增记录
            </button>
          </form>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className={\`border-b text-xs \${dark ? 'border-zinc-800 text-zinc-400' : 'border-slate-200 text-slate-500'}\`}>
                  <th className="py-2.5 pr-4 font-medium">编号</th>
                  <th className="py-2.5 pr-4 font-medium">业务事件</th>
                  <th className="py-2.5 pr-4 font-medium">分类</th>
                  <th className="py-2.5 pr-4 font-medium">负责人</th>
                  <th className="py-2.5 pr-4 font-medium">核心指标</th>
                  <th className="py-2.5 pr-4 font-medium">状态（点击切换）</th>
                  <th className="py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className={\`divide-y \${dark ? 'divide-zinc-800/70' : 'divide-slate-100'}\`}>
                {filteredRecords.map((item) => (
                  <tr key={item.id} className={\`transition \${dark ? 'hover:bg-zinc-800/40' : 'hover:bg-slate-50'}\`}>
                    <td className={\`py-3 pr-4 font-mono text-xs \${mutedText}\`}>{item.id}</td>
                    <td className="py-3 pr-4 font-medium">{item.title}</td>
                    <td className={\`py-3 pr-4 text-xs \${mutedText}\`}>{item.category}</td>
                    <td className="py-3 pr-4 text-xs">{item.owner}</td>
                    <td className="py-3 pr-4 font-mono text-xs font-semibold">${'{item.amount}'}</td>
                    <td className="py-3 pr-4">
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(item.id)}
                        className={\`rounded-full px-2.5 py-0.5 text-xs font-medium transition \${
                          item.status === 'done'
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : item.status === 'active'
                              ? '${palette.badge}'
                              : 'bg-amber-500/15 text-amber-400'
                        }\`}
                      >
                        {item.status === 'done' ? '已完成' : item.status === 'active' ? '运行中' : '待复核'}
                      </button>
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleDelete(item.id)}
                        className={\`rounded-lg p-1.5 transition \${dark ? 'text-zinc-500 hover:bg-zinc-800 hover:text-rose-400' : 'text-slate-400 hover:bg-slate-100 hover:text-rose-500'}\`}
                        title="删除记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {toast ? (
          <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-emerald-500/30 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-lg">
            {toast}
          </div>
        ) : null}
      </div>
    </div>
  );
}
`;
}

function buildKanbanApp(state: DemoAppState, isTs: boolean, backendStack: BackendStack): string {
  const palette = ACCENT_PALETTES[state.accent];
  const fullstackImport =
    backendStack !== 'none'
      ? `import { API_BASE_URL, BACKEND_STACK } from './lib/apiClient';`
      : '';

  return `import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  FolderKanban,
  Moon,
  Plus,
  Search,
  Server,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { StatCard } from './components/StatCard';
import { APP_CONFIG, INITIAL_TASKS${isTs ? ', type KanbanTask' : ''} } from './data/mockData';
${fullstackImport}

const COLUMNS${isTs ? ": Array<{ id: KanbanTask['column']; label: string; dot: string }>" : ''} = [
  { id: 'todo', label: '待处理', dot: 'bg-amber-400' },
  { id: 'doing', label: '进行中', dot: 'bg-sky-400' },
  { id: 'done', label: '已完成', dot: 'bg-emerald-400' },
];

export default function App() {
  const [dark, setDark] = useState(APP_CONFIG.initialDark);
  const [tasks, setTasks] = useState${isTs ? '<KanbanTask[]>' : ''}(INITIAL_TASKS);
  const [query, setQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState${isTs ? "<'全部' | '高' | '中' | '低'>" : ''}('全部');
  const [title, setTitle] = useState('');
  const [tag, setTag] = useState('产品迭代');
  const [priority, setPriority] = useState${isTs ? "<'高' | '中' | '低'>" : ''}('中');
  const [toast, setToast] = useState${isTs ? '<string | null>' : ''}(null);

  const showToast = (msg${isTs ? ': string' : ''}) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2200);
  };

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((t) => {
      if (priorityFilter !== '全部' && t.priority !== priorityFilter) return false;
      if (q && !t.title.toLowerCase().includes(q) && !t.tag.toLowerCase().includes(q) && !t.assignee.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [tasks, query, priorityFilter]);

  const doneCount = tasks.filter((t) => t.column === 'done').length;
  const progressPct = tasks.length > 0 ? Math.round((doneCount / tasks.length) * 100) : 0;

  const handleCreate = (e${isTs ? ': React.FormEvent' : ''}) => {
    e.preventDefault();
    if (!title.trim()) return;
    const created${isTs ? ': KanbanTask' : ''} = {
      id: 'TSK-' + (tasks.length + 201),
      title: title.trim(),
      tag: tag.trim() || '迭代任务',
      assignee: '当前成员',
      priority,
      column: 'todo',
      estimate: '2h',
    };
    setTasks((prev) => [created, ...prev]);
    setTitle('');
    showToast(\`已创建任务「\${created.title}」\`);
  };

  const moveTask = (id${isTs ? ': string' : ''}, target${isTs ? ": KanbanTask['column']" : ''}) => {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, column: target } : t)));
  };

  const removeTask = (id${isTs ? ': string' : ''}) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    showToast('已删除任务卡片');
  };

  const surface = dark ? 'bg-zinc-900/80 border-zinc-800/90' : 'bg-white border-slate-200/90 shadow-sm';
  const mutedText = dark ? 'text-zinc-400' : 'text-slate-500';
  const inputCls = dark
    ? 'bg-zinc-950 border-zinc-800 text-zinc-100 placeholder:text-zinc-500'
    : 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400';

  return (
    <div className={\`min-h-screen transition-colors \${dark ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'}\`}>
      <div className="mx-auto max-w-6xl px-6 py-8 space-y-6">
        {APP_CONFIG.announcement ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border ${palette.badge} px-4 py-2.5 text-sm">
            <div className="flex items-center gap-2 font-medium">
              <Sparkles className="h-4 w-4 shrink-0" />
              <span>{APP_CONFIG.announcement}</span>
            </div>
            <span className="text-xs opacity-75">v{APP_CONFIG.revision}</span>
          </div>
        ) : null}

        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border ${palette.badge}">
                <FolderKanban className="h-5 w-5" />
              </span>
              <h1 className="text-2xl font-bold tracking-tight">{APP_CONFIG.title}</h1>
              <span className="rounded-full border px-2.5 py-0.5 text-xs font-medium ${palette.badge}">
                完成度 {progressPct}%
              </span>
            </div>
            <p className={\`mt-1.5 text-sm \${mutedText}\`}>{APP_CONFIG.subtitle}</p>
            ${
              backendStack !== 'none'
                ? `<div className={\`mt-2 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs \${surface} \${mutedText}\`}>
              <Server className="h-3.5 w-3.5 text-emerald-400" />
              <span>已配套 {BACKEND_STACK} 后端服务（{API_BASE_URL}，离线沙箱自动使用本地状态）</span>
            </div>`
                : ''
            }
          </div>

          <div className="flex items-center gap-2">
            {APP_CONFIG.enableExport ? (
              <button
                type="button"
                onClick={() => showToast(\`已导出当前 \${filteredTasks.length} 条任务清单\`)}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium ${palette.btn}"
              >
                <Download className="h-3.5 w-3.5" />
                导出清单
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className={\`inline-flex h-9 w-9 items-center justify-center rounded-xl border \${surface}\`}
              title="切换深浅主题"
            >
              {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-slate-600" />}
            </button>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard
            label="全部迭代任务"
            value={String(tasks.length)}
            delta="Sprint 12"
            positive
            hint="覆盖研发、设计与验收"
            dark={dark}
            accentTextClass="${palette.text}"
          />
          <StatCard
            label="正在推进"
            value={String(tasks.filter((t) => t.column === 'doing').length)}
            delta="高优聚焦"
            positive
            hint="建议单人并行不超过 2 项"
            dark={dark}
            accentTextClass={dark ? 'text-zinc-100' : 'text-slate-900'}
          />
          <StatCard
            label="已交付完成"
            value={\`\${doneCount} / \${tasks.length}\`}
            delta={\`\${progressPct}%\`}
            positive
            hint="进度条随卡片流转实时更新"
            dark={dark}
            accentTextClass="text-emerald-400"
          />
        </section>

        <section className={\`rounded-2xl border p-4 space-y-3 \${surface}\`}>
          <form onSubmit={handleCreate} className="flex flex-wrap items-center gap-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="快速添加新任务标题，按回车创建..."
              className={\`min-w-[220px] flex-1 rounded-xl border px-3.5 py-2 text-xs outline-none focus:ring-2 ${palette.ring} \${inputCls}\`}
            />
            <input
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              placeholder="模块标签"
              className={\`w-28 rounded-xl border px-3 py-2 text-xs outline-none \${inputCls}\`}
            />
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value${isTs ? " as '高' | '中' | '低'" : ''})}
              className={\`rounded-xl border px-3 py-2 text-xs outline-none \${inputCls}\`}
            >
              <option value="高">高优先级</option>
              <option value="中">中优先级</option>
              <option value="低">低优先级</option>
            </select>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium ${palette.btn}"
            >
              <Plus className="h-3.5 w-3.5" />
              新建任务
            </button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="relative">
              <Search className={\`pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 \${mutedText}\`} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选任务、标签或负责人..."
                className={\`w-60 rounded-xl border py-2 pl-8 pr-3 text-xs outline-none \${inputCls}\`}
              />
            </div>
            <div className="flex items-center gap-1.5">
              {(['全部', '高', '中', '低']${isTs ? ' as const' : ''}).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriorityFilter(p)}
                  className={\`rounded-lg border px-2.5 py-1 text-xs font-medium \${
                    priorityFilter === p ? '${palette.btn} border-transparent' : \`\${surface} \${mutedText}\`
                  }\`}
                >
                  {p === '全部' ? '全部优先级' : \`\${p}优\`}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {COLUMNS.map((col) => {
            const colTasks = filteredTasks.filter((t) => t.column === col.id);
            return (
              <div key={col.id} className={\`rounded-2xl border p-4 space-y-3 \${surface}\`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={\`h-2.5 w-2.5 rounded-full \${col.dot}\`} />
                    <h2 className="text-sm font-semibold">{col.label}</h2>
                  </div>
                  <span className={\`rounded-full px-2 py-0.5 text-xs \${dark ? 'bg-zinc-800 text-zinc-300' : 'bg-slate-100 text-slate-600'}\`}>
                    {colTasks.length}
                  </span>
                </div>

                <div className="space-y-3">
                  {colTasks.map((task) => (
                    <div
                      key={task.id}
                      className={\`rounded-xl border p-3.5 space-y-2.5 transition \${
                        dark ? 'border-zinc-800 bg-zinc-950/80 hover:border-zinc-700' : 'border-slate-200 bg-slate-50/70 hover:border-slate-300'
                      }\`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="rounded-md border px-2 py-0.5 text-[11px] font-medium ${palette.badge}">
                          {task.tag}
                        </span>
                        <span
                          className={\`rounded-md px-1.5 py-0.5 text-[11px] font-medium \${
                            task.priority === '高'
                              ? 'bg-rose-500/15 text-rose-400'
                              : task.priority === '中'
                                ? 'bg-amber-500/15 text-amber-400'
                                : 'bg-zinc-500/15 text-zinc-400'
                          }\`}
                        >
                          {task.priority}优
                        </span>
                      </div>

                      <p className="text-sm font-medium leading-snug">{task.title}</p>

                      <div className={\`flex items-center justify-between text-xs \${mutedText}\`}>
                        <span>{task.assignee}</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {task.estimate}
                        </span>
                      </div>

                      <div className={\`flex items-center justify-between border-t pt-2.5 \${dark ? 'border-zinc-800' : 'border-slate-200'}\`}>
                        <div className="flex items-center gap-1">
                          {col.id !== 'todo' ? (
                            <button
                              type="button"
                              onClick={() => moveTask(task.id, col.id === 'done' ? 'doing' : 'todo')}
                              className={\`rounded-lg px-2 py-1 text-[11px] \${dark ? 'bg-zinc-800 hover:bg-zinc-700' : 'bg-slate-200/80 hover:bg-slate-200'}\`}
                            >
                              ← 回退
                            </button>
                          ) : null}
                          {col.id !== 'done' ? (
                            <button
                              type="button"
                              onClick={() => moveTask(task.id, col.id === 'todo' ? 'doing' : 'done')}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium ${palette.btn}"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              {col.id === 'todo' ? '开始' : '完成'}
                            </button>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeTask(task.id)}
                          className="rounded-lg p-1 text-zinc-500 hover:text-rose-400"
                          title="删除任务"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                  {colTasks.length === 0 ? (
                    <div className={\`rounded-xl border border-dashed py-8 text-center text-xs \${dark ? 'border-zinc-800 text-zinc-500' : 'border-slate-200 text-slate-400'}\`}>
                      暂无匹配任务
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </section>

        {toast ? (
          <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-emerald-500/30 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-lg">
            {toast}
          </div>
        ) : null}
      </div>
    </div>
  );
}
`;
}

function buildPricingApp(state: DemoAppState, isTs: boolean, backendStack: BackendStack): string {
  const palette = ACCENT_PALETTES[state.accent];
  const fullstackImport =
    backendStack !== 'none'
      ? `import { API_BASE_URL, BACKEND_STACK } from './lib/apiClient';`
      : '';

  return `import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  Moon,
  Server,
  Shield,
  Sparkles,
  Sun,
  Users,
  Zap,
} from 'lucide-react';
import { APP_CONFIG, PRICING_TIERS } from './data/mockData';
${fullstackImport}

const FAQS = [
  {
    q: '是否支持随时无缝升降配与按日折算？',
    a: '支持。所有套餐均可随时在线升级或切换计费周期，系统将自动按剩余天数抵扣差额，零停机迁移。',
  },
  {
    q: '团队数据与自定义模型密钥如何保障安全？',
    a: '密钥全程采用 AES-256-GCM 本地/服务端加密存储，永不回传前端明文，企业版另支持私有化部署。',
  },
  {
    q: '免费试用期结束后会发生什么？',
    a: '14 天全功能试用结束后，您的项目历史与版本快照将完整保留，可按需选择套餐或导出完整源码。',
  },
];

export default function App() {
  const [dark, setDark] = useState(APP_CONFIG.initialDark);
  const [yearly, setYearly] = useState(true);
  const [seats, setSeats] = useState(8);
  const [selectedTier, setSelectedTier] = useState('pro');
  const [openFaq, setOpenFaq] = useState${isTs ? '<number | null>' : ''}(0);
  const [confirmedMsg, setConfirmedMsg] = useState${isTs ? '<string | null>' : ''}(null);

  const surface = dark ? 'bg-zinc-900/80 border-zinc-800/90' : 'bg-white border-slate-200/90 shadow-sm';
  const mutedText = dark ? 'text-zinc-400' : 'text-slate-500';
  const activePlan = PRICING_TIERS.find((t) => t.id === selectedTier) || PRICING_TIERS[1];
  const unitPrice = yearly ? activePlan.yearly : activePlan.monthly;
  const estimatedTotal = unitPrice * Math.max(1, Math.ceil(seats / 5));

  return (
    <div className={\`min-h-screen transition-colors \${dark ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'}\`}>
      <div className="mx-auto max-w-6xl px-6 py-10 space-y-12">
        {APP_CONFIG.announcement ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border ${palette.badge} px-4 py-2 text-xs font-medium">
            <Sparkles className="h-3.5 w-3.5" />
            <span>{APP_CONFIG.announcement}</span>
          </div>
        ) : null}

        <header className="relative text-center space-y-5">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${palette.badge}">
              <Zap className="h-3.5 w-3.5" />
              透明弹性计费 · v{APP_CONFIG.revision}
            </span>
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className={\`inline-flex h-9 w-9 items-center justify-center rounded-xl border \${surface}\`}
              title="切换深浅主题"
            >
              {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-slate-600" />}
            </button>
          </div>

          <h1 className="mx-auto max-w-3xl text-4xl font-bold tracking-tight sm:text-5xl">
            {APP_CONFIG.title}
          </h1>
          <p className={\`mx-auto max-w-2xl text-base \${mutedText}\`}>{APP_CONFIG.subtitle}</p>

          ${
            backendStack !== 'none'
              ? `<div className="flex justify-center">
            <span className={\`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs \${surface} \${mutedText}\`}>
              <Server className="h-3.5 w-3.5 text-emerald-400" />
              全栈订阅服务已就绪（{BACKEND_STACK} · {API_BASE_URL}）
            </span>
          </div>`
              : ''
          }

          <div className="flex items-center justify-center gap-3 pt-2">
            <span className={\`text-sm font-medium \${!yearly ? '' : mutedText}\`}>按月付费</span>
            <button
              type="button"
              onClick={() => setYearly((y) => !y)}
              className={\`relative h-7 w-14 rounded-full transition \${yearly ? '${palette.btn.split(' ')[0]}' : dark ? 'bg-zinc-700' : 'bg-slate-300'}\`}
            >
              <span
                className={\`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all \${yearly ? 'left-8' : 'left-1'}\`}
              />
            </button>
            <span className={\`text-sm font-medium \${yearly ? '' : mutedText}\`}>
              按年付费
              <span className="ml-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-400">
                立省 20%
              </span>
            </span>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {PRICING_TIERS.map((tier) => {
            const price = yearly ? tier.yearly : tier.monthly;
            const isSelected = selectedTier === tier.id;
            return (
              <div
                key={tier.id}
                onClick={() => setSelectedTier(tier.id)}
                className={\`cursor-pointer rounded-2xl border p-6 flex flex-col justify-between transition-all \${
                  isSelected
                    ? 'ring-2 ${palette.ring.replace('focus:', '')} ' + surface
                    : surface
                }\`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">{tier.name}</h2>
                    {tier.highlight ? (
                      <span className="rounded-full border px-2.5 py-0.5 text-xs font-medium ${palette.badge}">
                        最受欢迎
                      </span>
                    ) : null}
                  </div>
                  <p className={\`mt-1.5 text-xs \${mutedText}\`}>{tier.tagline}</p>

                  <div className="mt-6 flex items-baseline gap-1">
                    <span className="text-4xl font-bold tracking-tight">¥{price}</span>
                    <span className={\`text-xs \${mutedText}\`}>/ 月起</span>
                  </div>

                  <ul className="mt-6 space-y-2.5 text-sm">
                    {tier.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        <span className={dark ? 'text-zinc-300' : 'text-slate-700'}>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedTier(tier.id);
                    setConfirmedMsg(\`已选择「\${tier.name}」（\${yearly ? '年付' : '月付'} ¥\${price}/月），14 天免费试用已激活！\`);
                  }}
                  className={\`mt-8 w-full rounded-xl py-2.5 text-sm font-semibold transition \${
                    tier.highlight || isSelected
                      ? '${palette.btn}'
                      : dark
                        ? 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                  }\`}
                >
                  立即开启 14 天试用
                </button>
              </div>
            );
          })}
        </section>

        <section className={\`rounded-2xl border p-6 \${surface}\`}>
          <div className="flex flex-wrap items-center justify-between gap-6">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 ${palette.text}" />
                <h3 className="text-base font-semibold">实时团队规模费用估算器</h3>
              </div>
              <p className={\`text-xs \${mutedText}\`}>拖动滑块预估当前选中方案（{activePlan.name}）的月度成本</p>
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <div className="w-56">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className={mutedText}>团队席位</span>
                  <span className="font-semibold">{seats} 人</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={50}
                  value={seats}
                  onChange={(e) => setSeats(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
              <div className="text-right">
                <div className={\`text-xs \${mutedText}\`}>预计月度费用</div>
                <div className="text-2xl font-bold ${palette.text}">¥{estimatedTotal.toLocaleString()} / 月</div>
              </div>
            </div>
          </div>

          {confirmedMsg ? (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-400">
              <Shield className="h-4 w-4 shrink-0" />
              <span>{confirmedMsg}</span>
            </div>
          ) : null}
        </section>

        <section className="mx-auto max-w-3xl space-y-3">
          <h3 className="text-center text-lg font-semibold">常见问题</h3>
          {FAQS.map((item, idx) => (
            <div key={item.q} className={\`rounded-xl border \${surface}\`}>
              <button
                type="button"
                onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                className="flex w-full items-center justify-between px-5 py-4 text-left text-sm font-medium"
              >
                <span>{item.q}</span>
                <ChevronDown className={\`h-4 w-4 transition-transform \${openFaq === idx ? 'rotate-180' : ''}\`} />
              </button>
              {openFaq === idx ? (
                <div className={\`px-5 pb-4 text-xs leading-relaxed \${mutedText}\`}>{item.a}</div>
              ) : null}
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
`;
}

function buildWorkspaceApp(state: DemoAppState, isTs: boolean, backendStack: BackendStack): string {
  const palette = ACCENT_PALETTES[state.accent];
  const fullstackImport =
    backendStack !== 'none'
      ? `import { API_BASE_URL, BACKEND_STACK } from './lib/apiClient';`
      : '';

  return `import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Layers,
  Moon,
  Plus,
  Search,
  Server,
  Sparkles,
  Star,
  Sun,
  Trash2,
} from 'lucide-react';
import { StatCard } from './components/StatCard';
import { APP_CONFIG, INITIAL_RECORDS${isTs ? ', type ActivityRecord' : ''} } from './data/mockData';
${fullstackImport}

export default function App() {
  const [dark, setDark] = useState(APP_CONFIG.initialDark);
  const [items, setItems] = useState${isTs ? '<Array<ActivityRecord & { starred?: boolean }>>' : ''}(
    INITIAL_RECORDS.map((r, i) => ({ ...r, starred: i < 2 })),
  );
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('全部');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCat, setDraftCat] = useState('核心功能');
  const [toast, setToast] = useState${isTs ? '<string | null>' : ''}(null);

  const showToast = (msg${isTs ? ': string' : ''}) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2200);
  };

  const categories = useMemo(
    () => ['全部', ...Array.from(new Set(items.map((i) => i.category)))],
    [items],
  );

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (category !== '全部' && item.category !== category) return false;
      if (q && !item.title.toLowerCase().includes(q) && !item.category.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, query, category]);

  const handleAdd = (e${isTs ? ': React.FormEvent' : ''}) => {
    e.preventDefault();
    if (!draftTitle.trim()) return;
    const nextItem = {
      id: 'ITEM-' + (items.length + 101),
      title: draftTitle.trim(),
      owner: '当前用户',
      category: draftCat,
      status: 'active'${isTs ? ' as const' : ''},
      amount: '已同步',
      updatedAt: '刚刚',
      starred: true,
    };
    setItems((prev) => [nextItem, ...prev]);
    setDraftTitle('');
    showToast(\`已添加「\${nextItem.title}」\`);
  };

  const toggleStar = (id${isTs ? ': string' : ''}) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, starred: !it.starred } : it)));
  };

  const toggleDone = (id${isTs ? ': string' : ''}) => {
    setItems((prev) =>
      prev.map((it) =>
        it.id === id ? { ...it, status: it.status === 'done' ? 'active' : 'done', updatedAt: '刚刚' } : it,
      ),
    );
  };

  const surface = dark ? 'bg-zinc-900/80 border-zinc-800/90' : 'bg-white border-slate-200/90 shadow-sm';
  const mutedText = dark ? 'text-zinc-400' : 'text-slate-500';
  const inputCls = dark
    ? 'bg-zinc-950 border-zinc-800 text-zinc-100 placeholder:text-zinc-500'
    : 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400';

  return (
    <div className={\`min-h-screen transition-colors \${dark ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900'}\`}>
      <div className="mx-auto max-w-6xl px-6 py-8 space-y-6">
        {APP_CONFIG.announcement ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border ${palette.badge} px-4 py-2.5 text-sm">
            <div className="flex items-center gap-2 font-medium">
              <Sparkles className="h-4 w-4 shrink-0" />
              <span>{APP_CONFIG.announcement}</span>
            </div>
            <span className="text-xs opacity-75">v{APP_CONFIG.revision}</span>
          </div>
        ) : null}

        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border ${palette.badge}">
                <Layers className="h-5 w-5" />
              </span>
              <h1 className="text-2xl font-bold tracking-tight">{APP_CONFIG.title}</h1>
              <span className="rounded-full border px-2.5 py-0.5 text-xs font-medium ${palette.badge}">
                v{APP_CONFIG.revision}
              </span>
            </div>
            <p className={\`mt-1.5 text-sm \${mutedText}\`}>{APP_CONFIG.subtitle}</p>
            ${
              backendStack !== 'none'
                ? `<div className={\`mt-2 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs \${surface} \${mutedText}\`}>
              <Server className="h-3.5 w-3.5 text-emerald-400" />
              <span>已生成 {BACKEND_STACK} 后端源码（{API_BASE_URL}），沙箱内自动使用本地交互数据</span>
            </div>`
                : ''
            }
          </div>

          <div className="flex items-center gap-2">
            {APP_CONFIG.enableExport ? (
              <button
                type="button"
                onClick={() => showToast(\`已导出 \${visibleItems.length} 条工作区数据\`)}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium ${palette.btn}"
              >
                <Download className="h-3.5 w-3.5" />
                导出数据
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className={\`inline-flex h-9 w-9 items-center justify-center rounded-xl border \${surface}\`}
              title="切换深浅主题"
            >
              {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-slate-600" />}
            </button>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard
            label="当前条目总数"
            value={String(items.length)}
            delta="实时联动"
            positive
            hint="支持新增、收藏与状态切换"
            dark={dark}
            accentTextClass="${palette.text}"
          />
          <StatCard
            label="已收藏置顶"
            value={String(items.filter((i) => i.starred).length)}
            delta="高频关注"
            positive
            hint="点击卡片星标随时管理"
            dark={dark}
            accentTextClass="text-amber-400"
          />
          <StatCard
            label="已完成归档"
            value={String(items.filter((i) => i.status === 'done').length)}
            delta="闭环率高"
            positive
            hint="所有变更即时反映在界面"
            dark={dark}
            accentTextClass="text-emerald-400"
          />
        </section>

        <section className={\`rounded-2xl border p-5 space-y-4 \${surface}\`}>
          <form onSubmit={handleAdd} className="flex flex-wrap items-center gap-2">
            <input
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder="输入新条目名称，立即添加到工作台..."
              className={\`min-w-[220px] flex-1 rounded-xl border px-3.5 py-2 text-xs outline-none focus:ring-2 ${palette.ring} \${inputCls}\`}
            />
            <input
              value={draftCat}
              onChange={(e) => setDraftCat(e.target.value)}
              placeholder="分类标签"
              className={\`w-32 rounded-xl border px-3 py-2 text-xs outline-none \${inputCls}\`}
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium ${palette.btn}"
            >
              <Plus className="h-3.5 w-3.5" />
              添加条目
            </button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative">
              <Search className={\`pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 \${mutedText}\`} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="快速搜索工作区..."
                className={\`w-60 rounded-xl border py-2 pl-8 pr-3 text-xs outline-none \${inputCls}\`}
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={\`rounded-lg border px-2.5 py-1 text-xs font-medium \${
                    category === cat ? '${palette.btn} border-transparent' : \`\${surface} \${mutedText}\`
                  }\`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {visibleItems.map((item) => (
              <div
                key={item.id}
                className={\`rounded-xl border p-4 flex flex-col justify-between gap-3 transition \${
                  dark ? 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700' : 'border-slate-200 bg-slate-50/70 hover:border-slate-300'
                }\`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md border px-2 py-0.5 text-[11px] font-medium ${palette.badge}">
                      {item.category}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleStar(item.id)}
                      className="rounded-md p-1 transition hover:scale-110"
                      title="收藏"
                    >
                      <Star
                        className={\`h-4 w-4 \${item.starred ? 'fill-amber-400 text-amber-400' : mutedText}\`}
                      />
                    </button>
                  </div>
                  <h3 className={\`text-sm font-semibold \${item.status === 'done' ? 'line-through opacity-60' : ''}\`}>
                    {item.title}
                  </h3>
                  <p className={\`text-xs \${mutedText}\`}>
                    负责人：{item.owner} · {item.updatedAt}
                  </p>
                </div>

                <div className={\`flex items-center justify-between border-t pt-2.5 \${dark ? 'border-zinc-800' : 'border-slate-200'}\`}>
                  <button
                    type="button"
                    onClick={() => toggleDone(item.id)}
                    className={\`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium \${
                      item.status === 'done'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : '${palette.btn}'
                    }\`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {item.status === 'done' ? '已完成' : '标记完成'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setItems((prev) => prev.filter((x) => x.id !== item.id));
                      showToast('已删除条目');
                    }}
                    className="rounded-lg p-1 text-zinc-500 hover:text-rose-400"
                    title="删除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {APP_CONFIG.customNotes.length > 0 ? (
          <section className={\`rounded-2xl border p-4 \${surface}\`}>
            <h3 className="text-xs font-semibold uppercase tracking-wider ${palette.text}">最近迭代记录</h3>
            <ul className={\`mt-2 space-y-1 text-xs \${mutedText}\`}>
              {APP_CONFIG.customNotes.map((note, idx) => (
                <li key={idx}>• {note}</li>
              ))}
            </ul>
          </section>
        ) : null}

        {toast ? (
          <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-emerald-500/30 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-lg">
            {toast}
          </div>
        ) : null}
      </div>
    </div>
  );
}
`;
}

export function generateReactDemoFiles(
  state: DemoAppState,
  frontendStack: 'react-ts' | 'react-js',
  backendStack: BackendStack,
): GeneratedDemoFile[] {
  const isTs = frontendStack === 'react-ts';
  const prefix = backendStack === 'none' ? '' : 'frontend/';
  const appExt = isTs ? 'tsx' : 'jsx';

  let appContent: string;
  if (state.scenario === 'dashboard') {
    appContent = buildDashboardApp(state, isTs, backendStack);
  } else if (state.scenario === 'kanban') {
    appContent = buildKanbanApp(state, isTs, backendStack);
  } else if (state.scenario === 'pricing') {
    appContent = buildPricingApp(state, isTs, backendStack);
  } else {
    appContent = buildWorkspaceApp(state, isTs, backendStack);
  }

  // 验证 getThemeClasses 在未来扩展可用，避免未使用警告
  void getThemeClasses;

  return [
    buildMockDataFile(state, backendStack, isTs, prefix),
    buildStatCardFile(isTs, prefix),
    {
      path: `${prefix}src/App.${appExt}`,
      content: appContent,
    },
  ];
}
