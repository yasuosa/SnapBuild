import type { BackendStack } from '@snapbuild/shared';
import type { GeneratedDemoFile } from './demoBackendTemplates.js';
import {
  ACCENT_PALETTES,
  serializeDemoStateComment,
  type DemoAppState,
} from './demoState.js';

export function generateVueDemoFiles(
  state: DemoAppState,
  backendStack: BackendStack,
): GeneratedDemoFile[] {
  const prefix = backendStack === 'none' ? '' : 'frontend/';
  const palette = ACCENT_PALETTES[state.accent];
  const stateComment = serializeDemoStateComment(state);

  const mockDataTs = `${stateComment}
export interface VueDemoItem {
  id: string;
  title: string;
  category: string;
  owner: string;
  status: 'todo' | 'doing' | 'done';
  metric: number;
  priceMonthly: number;
  updatedAt: string;
}

export const VUE_APP_CONFIG = {
  title: ${JSON.stringify(state.title)},
  subtitle: ${JSON.stringify(state.subtitle)},
  scenario: ${JSON.stringify(state.scenario)},
  initialDark: ${state.theme === 'dark'},
  accentHex: ${JSON.stringify(palette.hex)},
  accentName: ${JSON.stringify(palette.name)},
  revision: ${state.revision},
  backendStack: ${JSON.stringify(backendStack)},
  announcement: ${JSON.stringify(state.features.announcement)},
  enableExport: ${state.features.exportCsv},
  customNotes: ${JSON.stringify(state.customNotes)},
};

export const INITIAL_VUE_ITEMS: VueDemoItem[] = [
  {
    id: 'V-101',
    title: '核心业务指标实时聚合流',
    category: '数据分析',
    owner: '林知夏',
    status: 'done',
    metric: 94,
    priceMonthly: 99,
    updatedAt: '5 分钟前',
  },
  {
    id: 'V-102',
    title: '多端交互组件与主题变量同步',
    category: '产品体验',
    owner: '陈明远',
    status: 'doing',
    metric: 82,
    priceMonthly: 299,
    updatedAt: '18 分钟前',
  },
  {
    id: 'V-103',
    title: '企业级权限审批与审计日志',
    category: '安全合规',
    owner: '周予安',
    status: 'todo',
    metric: 68,
    priceMonthly: 899,
    updatedAt: '40 分钟前',
  },
  {
    id: 'V-104',
    title: '自动化回归测试与性能监控',
    category: '工程效率',
    owner: '许嘉禾',
    status: 'doing',
    metric: 88,
    priceMonthly: 199,
    updatedAt: '1 小时前',
  },
];

export const TREND_BARS = [
  { label: '周一', value: 62 },
  { label: '周二', value: 74 },
  { label: '周三', value: 69 },
  { label: '周四', value: 85 },
  { label: '周五', value: 93 },
  { label: '周六', value: 81 },
  { label: '周日', value: 96 },
];
`;

  const appTs = `import { computed, defineComponent, ref } from 'vue';
import {
  INITIAL_VUE_ITEMS,
  TREND_BARS,
  VUE_APP_CONFIG,
  type VueDemoItem,
} from './data/mockData';

export default defineComponent({
  name: 'App',
  setup() {
    const dark = ref(VUE_APP_CONFIG.initialDark);
    const items = ref<VueDemoItem[]>(INITIAL_VUE_ITEMS.map((item) => ({ ...item })));
    const query = ref('');
    const statusFilter = ref<'all' | 'todo' | 'doing' | 'done'>('all');
    const newTitle = ref('');
    const newCategory = ref('产品体验');
    const yearlyBilling = ref(true);
    const seats = ref(8);
    const toast = ref('');

    const showToast = (msg: string) => {
      toast.value = msg;
      setTimeout(() => {
        toast.value = '';
      }, 2200);
    };

    const filteredItems = computed(() => {
      const q = query.value.trim().toLowerCase();
      return items.value.filter((item) => {
        if (statusFilter.value !== 'all' && item.status !== statusFilter.value) return false;
        if (q && !item.title.toLowerCase().includes(q) && !item.category.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      });
    });

    const doneCount = computed(() => items.value.filter((i) => i.status === 'done').length);
    const avgScore = computed(() => {
      if (items.value.length === 0) return 0;
      return Math.round(items.value.reduce((sum, i) => sum + i.metric, 0) / items.value.length);
    });

    const addItem = () => {
      const clean = newTitle.value.trim();
      if (!clean) return;
      items.value.unshift({
        id: 'V-' + (items.value.length + 101),
        title: clean,
        category: newCategory.value,
        owner: '当前用户',
        status: 'todo',
        metric: 90,
        priceMonthly: 299,
        updatedAt: '刚刚',
      });
      newTitle.value = '';
      showToast(\`已新增「\${clean}」\`);
    };

    const cycleStatus = (id: string) => {
      const target = items.value.find((i) => i.id === id);
      if (!target) return;
      target.status = target.status === 'todo' ? 'doing' : target.status === 'doing' ? 'done' : 'todo';
      target.updatedAt = '刚刚';
    };

    const removeItem = (id: string) => {
      items.value = items.value.filter((i) => i.id !== id);
      showToast('已删除条目');
    };

    const exportSummary = () => {
      showToast(\`已汇总 \${filteredItems.value.length} 条 Vue 视图数据待导出\`);
    };

    const estimatedPrice = computed(() => {
      const unit = yearlyBilling.value ? 239 : 299;
      return unit * Math.max(1, Math.ceil(seats.value / 5));
    });

    const statusLabel = (s: VueDemoItem['status']) =>
      s === 'done' ? '已完成' : s === 'doing' ? '进行中' : '待处理';

    return {
      config: VUE_APP_CONFIG,
      bars: TREND_BARS,
      dark,
      items,
      query,
      statusFilter,
      newTitle,
      newCategory,
      yearlyBilling,
      seats,
      toast,
      filteredItems,
      doneCount,
      avgScore,
      estimatedPrice,
      addItem,
      cycleStatus,
      removeItem,
      exportSummary,
      statusLabel,
    };
  },
  template: \`
    <div :class="['min-h-screen transition-colors', dark ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900']">
      <div class="mx-auto max-w-6xl px-6 py-8 space-y-6">
        <div
          v-if="config.announcement"
          class="flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm ${palette.badge}"
        >
          <span class="font-medium">{{ config.announcement }}</span>
          <span class="text-xs opacity-75">Vue 3 · v{{ config.revision }}</span>
        </div>

        <header class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="flex items-center gap-2.5">
              <span class="inline-flex h-9 w-9 items-center justify-center rounded-xl border ${palette.badge}">
                <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M12 3l9 16H3L12 3z" />
                </svg>
              </span>
              <h1 class="text-2xl font-bold tracking-tight">{{ config.title }}</h1>
              <span class="rounded-full border px-2.5 py-0.5 text-xs font-medium ${palette.badge}">
                Vue 3 TS · v{{ config.revision }}
              </span>
            </div>
            <p :class="['mt-1.5 text-sm', dark ? 'text-zinc-400' : 'text-slate-500']">{{ config.subtitle }}</p>
            <p
              v-if="config.backendStack !== 'none'"
              :class="['mt-1.5 text-xs', dark ? 'text-emerald-400' : 'text-emerald-600']"
            >
              全栈模式：已生成 {{ config.backendStack }} 后端源码，当前预览自动启用内存降级数据
            </p>
          </div>

          <div class="flex items-center gap-2">
            <button
              v-if="config.enableExport"
              type="button"
              @click="exportSummary"
              class="rounded-xl px-3.5 py-2 text-xs font-medium transition ${palette.btn}"
            >
              导出数据
            </button>
            <button
              type="button"
              @click="dark = !dark"
              :class="['rounded-xl border px-3.5 py-2 text-xs font-medium transition', dark ? 'border-zinc-800 bg-zinc-900 hover:bg-zinc-800' : 'border-slate-200 bg-white hover:bg-slate-100']"
            >
              {{ dark ? '切换浅色' : '切换深色' }}
            </button>
          </div>
        </header>

        <section class="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div :class="['rounded-2xl border p-5', dark ? 'border-zinc-800 bg-zinc-900/80' : 'border-slate-200 bg-white shadow-sm']">
            <div :class="['text-xs', dark ? 'text-zinc-400' : 'text-slate-500']">总记录数</div>
            <div class="mt-2 text-2xl font-bold ${palette.text}">{{ items.length }}</div>
            <div :class="['mt-1 text-xs', dark ? 'text-zinc-500' : 'text-slate-400']">响应式 Composition API 实时计算</div>
          </div>
          <div :class="['rounded-2xl border p-5', dark ? 'border-zinc-800 bg-zinc-900/80' : 'border-slate-200 bg-white shadow-sm']">
            <div :class="['text-xs', dark ? 'text-zinc-400' : 'text-slate-500']">已完成交付</div>
            <div class="mt-2 text-2xl font-bold text-emerald-400">{{ doneCount }} / {{ items.length }}</div>
            <div :class="['mt-1 text-xs', dark ? 'text-zinc-500' : 'text-slate-400']">点击下方状态胶囊即可流转</div>
          </div>
          <div :class="['rounded-2xl border p-5', dark ? 'border-zinc-800 bg-zinc-900/80' : 'border-slate-200 bg-white shadow-sm']">
            <div :class="['text-xs', dark ? 'text-zinc-400' : 'text-slate-500']">综合健康评分</div>
            <div class="mt-2 text-2xl font-bold">{{ avgScore }}%</div>
            <div :class="['mt-1 text-xs', dark ? 'text-zinc-500' : 'text-slate-400']">主色调：{{ config.accentName }}</div>
          </div>
        </section>

        <section
          v-if="config.scenario === 'pricing'"
          :class="['rounded-2xl border p-5 space-y-4', dark ? 'border-zinc-800 bg-zinc-900/80' : 'border-slate-200 bg-white shadow-sm']"
        >
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 class="text-base font-semibold">弹性计费测算</h2>
              <p :class="['text-xs', dark ? 'text-zinc-400' : 'text-slate-500']">切换年付立省 20%，拖动席位滑块实时估算</p>
            </div>
            <button
              type="button"
              @click="yearlyBilling = !yearlyBilling"
              class="rounded-xl px-4 py-2 text-xs font-medium ${palette.btn}"
            >
              当前：{{ yearlyBilling ? '按年付费（8折）' : '按月付费' }}
            </button>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-4">
            <div class="w-64">
              <div class="flex justify-between text-xs mb-1">
                <span>团队人数</span>
                <span class="font-semibold">{{ seats }} 人</span>
              </div>
              <input v-model.number="seats" type="range" min="1" max="50" class="w-full" />
            </div>
            <div class="text-2xl font-bold ${palette.text}">¥{{ estimatedPrice }} / 月</div>
          </div>
        </section>

        <section
          v-else
          :class="['rounded-2xl border p-5', dark ? 'border-zinc-800 bg-zinc-900/80' : 'border-slate-200 bg-white shadow-sm']"
        >
          <div class="mb-4 flex items-center justify-between">
            <h2 class="text-base font-semibold">近 7 日活跃趋势分布</h2>
            <span :class="['text-xs', dark ? 'text-zinc-400' : 'text-slate-500']">单位：综合活跃指数</span>
          </div>
          <div class="grid grid-cols-7 items-end gap-3 h-40 pt-4">
            <div v-for="bar in bars" :key="bar.label" class="flex flex-col items-center gap-2 h-full justify-end">
              <div class="w-full max-w-[44px] rounded-t-lg transition-all" :style="{ height: bar.value + '%', backgroundColor: config.accentHex }"></div>
              <span :class="['text-xs', dark ? 'text-zinc-400' : 'text-slate-500']">{{ bar.label }}</span>
            </div>
          </div>
        </section>

        <section :class="['rounded-2xl border p-5 space-y-4', dark ? 'border-zinc-800 bg-zinc-900/80' : 'border-slate-200 bg-white shadow-sm']">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <input
              v-model="query"
              placeholder="搜索条目名称或分类..."
              :class="['w-60 rounded-xl border px-3.5 py-2 text-xs outline-none', dark ? 'border-zinc-800 bg-zinc-950 text-zinc-100' : 'border-slate-200 bg-white text-slate-900']"
            />
            <div class="flex items-center gap-1.5">
              <button
                v-for="st in ['all', 'todo', 'doing', 'done']"
                :key="st"
                type="button"
                @click="statusFilter = st"
                :class="['rounded-lg border px-2.5 py-1 text-xs font-medium', statusFilter === st ? '${palette.btn} border-transparent' : dark ? 'border-zinc-800 text-zinc-400' : 'border-slate-200 text-slate-500']"
              >
                {{ st === 'all' ? '全部' : st === 'todo' ? '待处理' : st === 'doing' ? '进行中' : '已完成' }}
              </button>
            </div>
          </div>

          <form @submit.prevent="addItem" class="flex flex-wrap items-center gap-2">
            <input
              v-model="newTitle"
              placeholder="输入新条目名称并回车创建..."
              :class="['min-w-[220px] flex-1 rounded-xl border px-3.5 py-2 text-xs outline-none', dark ? 'border-zinc-800 bg-zinc-950 text-zinc-100' : 'border-slate-200 bg-white text-slate-900']"
            />
            <select
              v-model="newCategory"
              :class="['rounded-xl border px-3 py-2 text-xs outline-none', dark ? 'border-zinc-800 bg-zinc-950 text-zinc-100' : 'border-slate-200 bg-white text-slate-900']"
            >
              <option value="产品体验">产品体验</option>
              <option value="数据分析">数据分析</option>
              <option value="安全合规">安全合规</option>
              <option value="工程效率">工程效率</option>
            </select>
            <button type="submit" class="rounded-xl px-4 py-2 text-xs font-medium ${palette.btn}">
              + 新增条目
            </button>
          </form>

          <div class="space-y-2.5">
            <div
              v-for="item in filteredItems"
              :key="item.id"
              :class="['flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3', dark ? 'border-zinc-800 bg-zinc-950/70' : 'border-slate-200 bg-slate-50/70']"
            >
              <div>
                <div class="flex items-center gap-2">
                  <span class="font-mono text-xs opacity-60">{{ item.id }}</span>
                  <span class="text-sm font-semibold">{{ item.title }}</span>
                  <span class="rounded-md border px-2 py-0.5 text-[11px] ${palette.badge}">{{ item.category }}</span>
                </div>
                <div :class="['mt-1 text-xs', dark ? 'text-zinc-400' : 'text-slate-500']">
                  负责人：{{ item.owner }} · 评分 {{ item.metric }} · {{ item.updatedAt }}
                </div>
              </div>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  @click="cycleStatus(item.id)"
                  :class="['rounded-full px-3 py-1 text-xs font-medium', item.status === 'done' ? 'bg-emerald-500/15 text-emerald-400' : item.status === 'doing' ? '${palette.badge}' : 'bg-amber-500/15 text-amber-400']"
                >
                  {{ statusLabel(item.status) }}
                </button>
                <button
                  type="button"
                  @click="removeItem(item.id)"
                  class="rounded-lg px-2 py-1 text-xs text-rose-400 hover:bg-rose-500/10"
                >
                  删除
                </button>
              </div>
            </div>
          </div>
        </section>

        <div
          v-if="toast"
          class="fixed bottom-5 right-5 rounded-xl border border-emerald-500/30 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-lg"
        >
          {{ toast }}
        </div>
      </div>
    </div>
  \`,
});
`;

  return [
    { path: `${prefix}src/data/mockData.ts`, content: mockDataTs },
    { path: `${prefix}src/App.ts`, content: appTs },
  ];
}

export function generateHtmlDemoFiles(
  state: DemoAppState,
  backendStack: BackendStack,
): GeneratedDemoFile[] {
  const prefix = backendStack === 'none' ? '' : 'frontend/';
  const palette = ACCENT_PALETTES[state.accent];
  const stateComment = serializeDemoStateComment(state);
  const isDark = state.theme === 'dark';

  const indexHtml = `<!doctype html>
<html lang="zh-CN" data-theme="${state.theme}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${state.title.replace(/</g, '&lt;')}</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <main class="container">
      ${
        state.features.announcement
          ? `<div class="announcement"><span>✨ ${state.features.announcement.replace(/</g, '&lt;')}</span><span class="badge">v${state.revision}</span></div>`
          : ''
      }
      <header class="header">
        <div>
          <div class="title-row">
            <span class="brand-dot"></span>
            <h1>${state.title.replace(/</g, '&lt;')}</h1>
            <span class="badge">HTML5 · v${state.revision}</span>
          </div>
          <p class="subtitle">${state.subtitle.replace(/</g, '&lt;')}</p>
          ${
            backendStack !== 'none'
              ? `<p class="backend-note">已配套 ${backendStack} 后端接口源码，当前沙箱自动运行本地内存交互层</p>`
              : ''
          }
        </div>
        <div class="actions">
          ${state.features.exportCsv ? `<button id="exportBtn" class="btn primary" type="button">导出数据</button>` : ''}
          <button id="themeToggle" class="btn ghost" type="button">${isDark ? '切换浅色' : '切换深色'}</button>
        </div>
      </header>

      <section class="stats-grid" id="statsGrid"></section>

      <section class="card">
        <div class="card-head">
          <h2>近 7 日活跃指标趋势</h2>
          <span class="muted">原生 HTML + CSS + JS 交互视图</span>
        </div>
        <div class="bars" id="trendBars"></div>
      </section>

      <section class="card">
        <div class="toolbar">
          <input id="searchInput" class="input" placeholder="搜索项目名称或分类..." />
          <div class="filters" id="filterGroup">
            <button data-filter="all" class="chip active" type="button">全部</button>
            <button data-filter="todo" class="chip" type="button">待处理</button>
            <button data-filter="doing" class="chip" type="button">进行中</button>
            <button data-filter="done" class="chip" type="button">已完成</button>
          </div>
        </div>

        <form id="createForm" class="create-row">
          <input id="titleInput" class="input grow" placeholder="输入新的条目名称并回车创建..." required />
          <select id="catSelect" class="input">
            <option value="核心业务">核心业务</option>
            <option value="增长分析">增长分析</option>
            <option value="系统监控">系统监控</option>
          </select>
          <button class="btn primary" type="submit">+ 新增条目</button>
        </form>

        <div id="itemList" class="item-list"></div>
      </section>
    </main>

    <div id="toast" class="toast hidden"></div>
    <script src="./app.js" defer></script>
  </body>
</html>
`;

  const stylesCss = `:root {
  --bg: #09090b;
  --surface: #121216;
  --surface-alt: #18181d;
  --border: #27272a;
  --text: #f4f4f5;
  --muted: #a1a1aa;
  --accent: ${palette.hex};
  --accent-soft: ${palette.hexSoft};
}

html[data-theme='light'] {
  --bg: #f8fafc;
  --surface: #ffffff;
  --surface-alt: #f1f5f9;
  --border: #e2e8f0;
  --text: #0f172a;
  --muted: #64748b;
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', sans-serif;
  background: var(--bg);
  color: var(--text);
  min-height: 100vh;
  transition: background 0.2s ease, color 0.2s ease;
}

.container {
  max-width: 1080px;
  margin: 0 auto;
  padding: 32px 24px 64px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.announcement {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 16px;
  border-radius: 12px;
  background: var(--accent-soft);
  border: 1px solid var(--accent);
  font-size: 13px;
  font-weight: 500;
}

.header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-dot {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 14px var(--accent);
}

h1 {
  font-size: 24px;
  font-weight: 700;
}

h2 {
  font-size: 16px;
  font-weight: 600;
}

.subtitle {
  margin-top: 6px;
  font-size: 14px;
  color: var(--muted);
}

.backend-note {
  margin-top: 6px;
  font-size: 12px;
  color: #10b981;
}

.badge {
  font-size: 12px;
  padding: 2px 10px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.actions {
  display: flex;
  gap: 8px;
}

.btn {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px 14px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.btn:hover {
  opacity: 0.92;
}

.btn.primary {
  background: var(--accent);
  border-color: transparent;
  color: #ffffff;
}

.btn.ghost {
  background: var(--surface);
  color: var(--text);
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 14px;
}

.stat-card,
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 18px;
}

.stat-label {
  font-size: 12px;
  color: var(--muted);
}

.stat-value {
  margin-top: 8px;
  font-size: 26px;
  font-weight: 700;
  color: var(--accent);
}

.stat-hint {
  margin-top: 4px;
  font-size: 12px;
  color: var(--muted);
}

.card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}

.muted {
  font-size: 12px;
  color: var(--muted);
}

.bars {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 12px;
  align-items: end;
  height: 150px;
}

.bar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  height: 100%;
}

.bar-fill {
  width: 100%;
  max-width: 42px;
  border-radius: 8px 8px 2px 2px;
  background: var(--accent);
  transition: height 0.25s ease;
}

.toolbar,
.create-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.input {
  background: var(--surface-alt);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: 10px;
  padding: 8px 12px;
  font-size: 13px;
  outline: none;
}

.grow {
  flex: 1;
  min-width: 220px;
}

.filters {
  display: flex;
  gap: 6px;
}

.chip {
  background: var(--surface-alt);
  border: 1px solid var(--border);
  color: var(--muted);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 12px;
  cursor: pointer;
}

.chip.active {
  background: var(--accent);
  border-color: transparent;
  color: #ffffff;
}

.item-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.item-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--surface-alt);
  border: 1px solid var(--border);
}

.item-meta {
  font-size: 12px;
  color: var(--muted);
  margin-top: 4px;
}

.item-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-pill {
  border: none;
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  background: var(--accent-soft);
  color: var(--accent);
}

.status-pill.done {
  background: rgba(16, 185, 129, 0.16);
  color: #10b981;
}

.danger-btn {
  border: none;
  background: transparent;
  color: #f43f5e;
  cursor: pointer;
  font-size: 12px;
}

.toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  background: #18181b;
  color: #6ee7b7;
  border: 1px solid rgba(16, 185, 129, 0.35);
  border-radius: 12px;
  padding: 10px 16px;
  font-size: 12px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3);
}

.hidden {
  display: none;
}
`;

  const appJs = `${stateComment}
(function () {
  const state = {
    filter: 'all',
    query: '',
    items: [
      { id: 'H-101', title: '企业级实时指标接入与清洗管道', category: '核心业务', status: 'done', updatedAt: '5 分钟前' },
      { id: 'H-102', title: '新版引导漏斗与转化看板配置', category: '增长分析', status: 'doing', updatedAt: '22 分钟前' },
      { id: 'H-103', title: '自动化告警与降级演练检查单', category: '系统监控', status: 'todo', updatedAt: '1 小时前' },
      { id: 'H-104', title: '季度客户留存对比数据复盘', category: '增长分析', status: 'doing', updatedAt: '2 小时前' },
    ],
    bars: [
      { label: '周一', val: 58 },
      { label: '周二', val: 72 },
      { label: '周三', val: 65 },
      { label: '周四', val: 84 },
      { label: '周五', val: 92 },
      { label: '周六', val: 79 },
      { label: '周日', val: 96 },
    ],
  };

  const statsGrid = document.getElementById('statsGrid');
  const trendBars = document.getElementById('trendBars');
  const itemList = document.getElementById('itemList');
  const searchInput = document.getElementById('searchInput');
  const filterGroup = document.getElementById('filterGroup');
  const createForm = document.getElementById('createForm');
  const titleInput = document.getElementById('titleInput');
  const catSelect = document.getElementById('catSelect');
  const themeToggle = document.getElementById('themeToggle');
  const exportBtn = document.getElementById('exportBtn');
  const toastEl = document.getElementById('toast');

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => toastEl.classList.add('hidden'), 2200);
  }

  function statusLabel(status) {
    if (status === 'done') return '已完成';
    if (status === 'doing') return '进行中';
    return '待处理';
  }

  function render() {
    const done = state.items.filter((i) => i.status === 'done').length;
    const doing = state.items.filter((i) => i.status === 'doing').length;

    if (statsGrid) {
      statsGrid.innerHTML = [
        { label: '总条目数', value: state.items.length, hint: '支持实时新增与筛选' },
        { label: '正在进行中', value: doing, hint: '点击状态按钮一键流转' },
        { label: '已完成闭环', value: done + ' / ' + state.items.length, hint: '数据状态本地即时响应' },
      ]
        .map(
          (card) =>
            '<div class="stat-card"><div class="stat-label">' +
            card.label +
            '</div><div class="stat-value">' +
            card.value +
            '</div><div class="stat-hint">' +
            card.hint +
            '</div></div>',
        )
        .join('');
    }

    if (trendBars) {
      trendBars.innerHTML = state.bars
        .map(
          (b) =>
            '<div class="bar-col"><div class="bar-fill" style="height:' +
            b.val +
            '%"></div><span class="muted">' +
            b.label +
            '</span></div>',
        )
        .join('');
    }

    const q = state.query.trim().toLowerCase();
    const visible = state.items.filter((item) => {
      if (state.filter !== 'all' && item.status !== state.filter) return false;
      if (q && !item.title.toLowerCase().includes(q) && !item.category.toLowerCase().includes(q)) return false;
      return true;
    });

    if (itemList) {
      if (visible.length === 0) {
        itemList.innerHTML = '<div class="muted" style="text-align:center;padding:24px;">暂无符合条件的条目</div>';
      } else {
        itemList.innerHTML = visible
          .map(
            (item) =>
              '<div class="item-row">' +
              '<div><strong>' +
              item.title.replace(/</g, '&lt;') +
              '</strong><div class="item-meta">' +
              item.id +
              ' · ' +
              item.category +
              ' · ' +
              item.updatedAt +
              '</div></div>' +
              '<div class="item-actions">' +
              '<button class="status-pill ' +
              (item.status === 'done' ? 'done' : '') +
              '" data-toggle="' +
              item.id +
              '" type="button">' +
              statusLabel(item.status) +
              '</button>' +
              '<button class="danger-btn" data-remove="' +
              item.id +
              '" type="button">删除</button>' +
              '</div></div>',
          )
          .join('');
      }
    }
  }

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.query = e.target.value || '';
      render();
    });
  }

  if (filterGroup) {
    filterGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-filter]');
      if (!btn) return;
      state.filter = btn.getAttribute('data-filter') || 'all';
      filterGroup.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      btn.classList.add('active');
      render();
    });
  }

  if (createForm) {
    createForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = (titleInput.value || '').trim();
      if (!title) return;
      state.items.unshift({
        id: 'H-' + (state.items.length + 101),
        title,
        category: catSelect.value || '核心业务',
        status: 'todo',
        updatedAt: '刚刚',
      });
      titleInput.value = '';
      render();
      showToast('已创建条目「' + title + '」');
    });
  }

  if (itemList) {
    itemList.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-toggle]');
      if (toggleBtn) {
        const id = toggleBtn.getAttribute('data-toggle');
        const target = state.items.find((i) => i.id === id);
        if (target) {
          target.status = target.status === 'todo' ? 'doing' : target.status === 'doing' ? 'done' : 'todo';
          target.updatedAt = '刚刚';
          render();
        }
        return;
      }
      const removeBtn = e.target.closest('[data-remove]');
      if (removeBtn) {
        const id = removeBtn.getAttribute('data-remove');
        state.items = state.items.filter((i) => i.id !== id);
        render();
        showToast('已删除条目');
      }
    });
  }

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const html = document.documentElement;
      const next = html.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      html.setAttribute('data-theme', next);
      themeToggle.textContent = next === 'dark' ? '切换浅色' : '切换深色';
    });
  }

  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      showToast('已整理 ' + state.items.length + ' 条记录供导出');
    });
  }

  render();
})();
`;

  return [
    { path: `${prefix}index.html`, content: indexHtml },
    { path: `${prefix}styles.css`, content: stylesCss },
    { path: `${prefix}app.js`, content: appJs },
  ];
}
