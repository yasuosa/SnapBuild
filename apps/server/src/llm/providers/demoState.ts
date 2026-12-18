import type { LLMBaseFile } from '../plugin.js';

export type DemoScenario = 'dashboard' | 'kanban' | 'pricing' | 'workspace';
export type DemoTheme = 'dark' | 'light';
export type DemoAccent = 'indigo' | 'emerald' | 'sky' | 'amber' | 'rose';

export interface DemoAppState {
  scenario: DemoScenario;
  title: string;
  subtitle: string;
  theme: DemoTheme;
  accent: DemoAccent;
  revision: number;
  features: {
    searchBar: boolean;
    exportCsv: boolean;
    quickCreate: boolean;
    liveChart: boolean;
    announcement: string | null;
  };
  customNotes: string[];
}

export interface AccentPalette {
  name: string;
  hex: string;
  hexSoft: string;
  btn: string;
  badge: string;
  ring: string;
  text: string;
  barFill: string;
}

export const ACCENT_PALETTES: Record<DemoAccent, AccentPalette> = {
  indigo: {
    name: '靛紫',
    hex: '#6366f1',
    hexSoft: 'rgba(99, 102, 241, 0.16)',
    btn: 'bg-indigo-600 hover:bg-indigo-500 text-white',
    badge: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
    ring: 'focus:ring-indigo-500',
    text: 'text-indigo-400',
    barFill: '#6366f1',
  },
  emerald: {
    name: '翠绿',
    hex: '#10b981',
    hexSoft: 'rgba(16, 185, 129, 0.16)',
    btn: 'bg-emerald-600 hover:bg-emerald-500 text-white',
    badge: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    ring: 'focus:ring-emerald-500',
    text: 'text-emerald-400',
    barFill: '#10b981',
  },
  sky: {
    name: '天蓝',
    hex: '#0ea5e9',
    hexSoft: 'rgba(14, 165, 233, 0.16)',
    btn: 'bg-sky-600 hover:bg-sky-500 text-white',
    badge: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
    ring: 'focus:ring-sky-500',
    text: 'text-sky-400',
    barFill: '#0ea5e9',
  },
  amber: {
    name: '琥珀',
    hex: '#f59e0b',
    hexSoft: 'rgba(245, 158, 11, 0.16)',
    btn: 'bg-amber-500 hover:bg-amber-400 text-zinc-950',
    badge: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    ring: 'focus:ring-amber-500',
    text: 'text-amber-400',
    barFill: '#f59e0b',
  },
  rose: {
    name: '玫红',
    hex: '#f43f5e',
    hexSoft: 'rgba(244, 63, 94, 0.16)',
    btn: 'bg-rose-600 hover:bg-rose-500 text-white',
    badge: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    ring: 'focus:ring-rose-500',
    text: 'text-rose-400',
    barFill: '#f43f5e',
  },
};

const STATE_MARKER_RE = /\/\*\s*@snap-demo-state\s+(\{[\s\S]*?\})\s*\*\//;

export function serializeDemoStateComment(state: DemoAppState): string {
  // 防止 JSON 内意外出现闭合注释序列
  const safeJson = JSON.stringify(state).replace(/\*\//g, '* /');
  return `/* @snap-demo-state ${safeJson} */`;
}

export function extractDemoStateFromFiles(files: LLMBaseFile[]): DemoAppState | null {
  for (const file of files) {
    const match = file.content.match(STATE_MARKER_RE);
    if (!match) {
      continue;
    }
    try {
      const parsed = JSON.parse(match[1]) as DemoAppState;
      if (parsed && parsed.scenario && parsed.theme && parsed.accent) {
        return parsed;
      }
    } catch {
      // 忽略损坏的状态注释
    }
  }
  return null;
}

export function detectScenario(prompt: string): DemoScenario {
  if (/(任务|待办|工单|排期|日程|清单|协作|todo|task|kanban|sprint|issue)/i.test(prompt)) {
    return 'kanban';
  }
  if (/(数据|仪表盘|看板|统计|报表|监控|营收|分析|销售|大屏|dashboard|analytics|metric|chart|kpi|monitor)/i.test(prompt)) {
    return 'dashboard';
  }
  if (/(定价|套餐|订阅|官网|落地页|营销|价格|产品介绍|saas|pricing|landing|hero|plan)/i.test(prompt)) {
    return 'pricing';
  }
  return 'workspace';
}

export function detectTheme(prompt: string): DemoTheme | null {
  if (/(浅色|亮色|白底|白色主题|白天模式|明亮|light\s*mode|light\s*theme|\blight\b)/i.test(prompt)) {
    return 'light';
  }
  if (/(深色|暗色|暗黑|夜间|黑夜|dark\s*mode|dark\s*theme|\bdark\b)/i.test(prompt)) {
    return 'dark';
  }
  return null;
}

export function detectAccent(prompt: string): DemoAccent | null {
  if (/(翠绿|绿色|薄荷绿|青绿|emerald|green)/i.test(prompt)) {
    return 'emerald';
  }
  if (/(天蓝|蓝色|海蓝|科技蓝|sky|blue)/i.test(prompt)) {
    return 'sky';
  }
  if (/(琥珀|橙色|金色|暖色|黄色|amber|orange|gold)/i.test(prompt)) {
    return 'amber';
  }
  if (/(玫红|红色|粉色|珊瑚红|rose|pink|red)/i.test(prompt)) {
    return 'rose';
  }
  if (/(靛紫|紫色|蓝紫|indigo|purple|violet)/i.test(prompt)) {
    return 'indigo';
  }
  return null;
}

function cleanShortTitle(prompt: string, fallback: string): string {
  const cleaned = prompt
    .replace(/^(请帮我|帮我|请|做一个|创建一个|生成一个|设计一个|开发一个|写一个|build\s+a\s+|create\s+a\s+|make\s+a\s+)/i, '')
    .replace(/[。！!？?]+$/g, '')
    .trim();
  if (!cleaned) {
    return fallback;
  }
  return cleaned.length > 22 ? `${cleaned.slice(0, 22)}...` : cleaned;
}

function extractExplicitRename(prompt: string): string | null {
  const match = prompt.match(/(?:标题|名称|名字)(?:改成|改为|修改为|换成|叫)[「“"'：:\s]*([^「」“”"'\n，。！!]{2,26})/);
  if (match && match[1]) {
    return match[1].trim();
  }
  return null;
}

export function buildInitialDemoState(prompt: string): DemoAppState {
  const scenario = detectScenario(prompt);
  const theme = detectTheme(prompt) ?? 'dark';
  const accent = detectAccent(prompt) ?? (scenario === 'kanban' ? 'sky' : scenario === 'pricing' ? 'emerald' : 'indigo');

  const defaultTitles: Record<DemoScenario, { title: string; subtitle: string }> = {
    dashboard: {
      title: 'PulseMetrics 实时数据看板',
      subtitle: '多维业务指标监控、营收趋势图表与异常事件明细',
    },
    kanban: {
      title: 'FlowSprint 敏捷任务看板',
      subtitle: '可视化迭代排期、优先级筛选与团队交付进度追踪',
    },
    pricing: {
      title: 'CloudNova SaaS 产品与定价',
      subtitle: '面向高成长研发团队的弹性云工作流与透明计费方案',
    },
    workspace: {
      title: cleanShortTitle(prompt, 'SnapSpace 智能协作工作台'),
      subtitle: `围绕「${cleanShortTitle(prompt, '自定义应用需求')}」构建的交互式应用原型`,
    },
  };

  const explicitTitle = extractExplicitRename(prompt);
  const baseMeta = defaultTitles[scenario];

  return {
    scenario,
    title: explicitTitle ?? (scenario === 'workspace' ? baseMeta.title : cleanShortTitle(prompt, baseMeta.title)),
    subtitle: baseMeta.subtitle,
    theme,
    accent,
    revision: 1,
    features: {
      searchBar: true,
      exportCsv: scenario === 'dashboard' || /(导出|csv|下载|export)/i.test(prompt),
      quickCreate: true,
      liveChart: scenario === 'dashboard' || /(图表|趋势|统计|chart|kpi)/i.test(prompt),
      announcement: /(公告|横幅|通知条|banner)/i.test(prompt) ? cleanShortTitle(prompt, '欢迎体验最新功能更新') : null,
    },
    customNotes: [],
  };
}

export function evolveDemoState(
  prev: DemoAppState,
  prompt: string,
  errorContext?: { message: string; stack?: string },
): { nextState: DemoAppState; changeBullets: string[] } {
  const next: DemoAppState = {
    ...prev,
    revision: prev.revision + 1,
    features: { ...prev.features },
    customNotes: [...prev.customNotes],
  };
  const changes: string[] = [];

  if (errorContext) {
    changes.push(`已针对报错「${errorContext.message.slice(0, 60)}」完成代码校验与安全修复`);
  }

  const nextTheme = detectTheme(prompt);
  if (nextTheme && nextTheme !== prev.theme) {
    next.theme = nextTheme;
    changes.push(`主题外观已切换为${nextTheme === 'light' ? '清爽浅色模式' : '沉浸深色模式'}`);
  } else if (/(切换主题|换个主题|toggle theme)/i.test(prompt)) {
    next.theme = prev.theme === 'dark' ? 'light' : 'dark';
    changes.push(`主题外观已切换为${next.theme === 'light' ? '浅色模式' : '深色模式'}`);
  }

  const nextAccent = detectAccent(prompt);
  if (nextAccent && nextAccent !== prev.accent) {
    next.accent = nextAccent;
    changes.push(`品牌主色已更新为${ACCENT_PALETTES[nextAccent].name}色系`);
  }

  const rename = extractExplicitRename(prompt);
  if (rename) {
    next.title = rename;
    changes.push(`应用主标题已更新为「${rename}」`);
  }

  if (/(改成|换成|切换为|改为).*(看板|仪表盘|dashboard)/i.test(prompt) && !/任务/.test(prompt)) {
    next.scenario = 'dashboard';
    changes.push('界面视图已切换为实时数据仪表盘布局');
  } else if (/(改成|换成|切换为|改为).*(任务|待办|kanban|todo)/i.test(prompt)) {
    next.scenario = 'kanban';
    changes.push('界面视图已切换为敏捷任务看板布局');
  } else if (/(改成|换成|切换为|改为).*(定价|落地页|官网|pricing|saas)/i.test(prompt)) {
    next.scenario = 'pricing';
    changes.push('界面视图已切换为 SaaS 定价与落地页布局');
  }

  if (/(搜索|筛选|过滤|search|filter)/i.test(prompt)) {
    next.features.searchBar = true;
    changes.push('强化了实时关键词搜索与多维状态筛选条');
  }

  if (/(导出|下载|csv|json|export)/i.test(prompt)) {
    next.features.exportCsv = true;
    changes.push('新增一键导出数据（CSV/JSON 预览）操作入口');
  }

  if (/(新增|添加|创建|表单|弹窗|add|create)/i.test(prompt)) {
    next.features.quickCreate = true;
    changes.push('增强了快速新建条目表单与即时列表同步');
  }

  if (/(图表|统计|趋势|指标|kpi|chart)/i.test(prompt)) {
    next.features.liveChart = true;
    changes.push('补充了可视化统计指标卡与交互趋势图表区块');
  }

  if (/(公告|横幅|提示|banner|notice)/i.test(prompt)) {
    const noticeText = cleanShortTitle(prompt, '版本已更新，支持实时交互与数据联动');
    next.features.announcement = noticeText;
    changes.push(`在顶部新增公告提示条：「${noticeText}」`);
  }

  const trimmedPrompt = prompt.trim();
  if (changes.length === 0 && trimmedPrompt) {
    const note = cleanShortTitle(trimmedPrompt, trimmedPrompt.slice(0, 28));
    next.customNotes = [note, ...next.customNotes.filter((n) => n !== note)].slice(0, 3);
    next.features.announcement = `第 ${next.revision} 轮迭代增强：${note}`;
    changes.push(`根据新需求「${note}」新增交互功能面板并同步更新视图状态`);
  } else if (trimmedPrompt && !errorContext) {
    const note = cleanShortTitle(trimmedPrompt, trimmedPrompt.slice(0, 24));
    next.customNotes = [note, ...next.customNotes.filter((n) => n !== note)].slice(0, 3);
  }

  return { nextState: next, changeBullets: changes };
}

export function escapeForJsString(str: string): string {
  return JSON.stringify(str);
}
