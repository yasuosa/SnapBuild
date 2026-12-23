export type FrontendStack = 'react-ts' | 'react-js' | 'vue-ts' | 'html';
export type BackendStack = 'none' | 'node-ts' | 'python-fastapi' | 'go-gin';

// 前后端同源白名单：前端离线沙箱与后端 verify_build 共用，防止白名单漂移
export const SANDBOX_VENDOR_PACKAGES = [
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  'lucide-react',
  'recharts',
  'clsx',
  'tailwind-merge',
  'class-variance-authority',
  'vue',
  'framer-motion',
  'date-fns',
  'zod',
  '@tanstack/react-table',
  'canvas-confetti',
  'embla-carousel-react',
  'sonner',
  'cmdk',
  'vaul',
  '@number-flow/react',
  '@formkit/auto-animate',
  '@formkit/auto-animate/react',
  '@formkit/auto-animate/vue',
] as const;

// 二级按需懒加载沙箱扩展包（独立打包于 /sandbox/ext/<pkg>.js，仅当用户源码实际 import 时按需注入，零膨胀首屏 vendor.js）
export const SANDBOX_SECONDARY_PACKAGES = [
  'echarts',
  'd3',
  'three',
  'leaflet',
] as const;

export type SandboxSecondaryPackage = (typeof SANDBOX_SECONDARY_PACKAGES)[number];

// 内置 26 个标准 shadcn/ui（Radix UI + Tailwind v4）组件模块标识，前后端沙箱与 ZIP 导出共用同一清单
export const SANDBOX_UI_KIT_COMPONENTS = [
  'accordion',
  'avatar',
  'badge',
  'button',
  'card',
  'checkbox',
  'command',
  'dialog',
  'drawer',
  'dropdown-menu',
  'input',
  'label',
  'popover',
  'progress',
  'scroll-area',
  'select',
  'separator',
  'sheet',
  'skeleton',
  'slider',
  'sonner',
  'switch',
  'table',
  'tabs',
  'textarea',
  'tooltip',
] as const;

export type SandboxUiKitComponent = (typeof SANDBOX_UI_KIT_COMPONENTS)[number];

// 内置 14 个开源 MIT 动效与质感组件（Magic UI / Motion Primitives / Cult UI），经 @/components/motion/* 零配置导入
export const SANDBOX_MOTION_COMPONENTS = [
  'animated-background',
  'bento-grid',
  'blur-fade',
  'border-beam',
  'dock',
  'dot-pattern',
  'grid-pattern',
  'magic-card',
  'marquee',
  'number-ticker',
  'shimmer-button',
  'text-effect',
  'texture-card',
  'tilt',
] as const;

export type SandboxMotionComponent = (typeof SANDBOX_MOTION_COMPONENTS)[number];

export const SANDBOX_UI_KIT_UTILS_KEY = 'lib/utils' as const;

const SANDBOX_UI_KIT_COMPONENT_SET = new Set<string>(SANDBOX_UI_KIT_COMPONENTS);
const SANDBOX_MOTION_COMPONENT_SET = new Set<string>(SANDBOX_MOTION_COMPONENTS);

/**
 * 将 `@/components/ui/<name>`、`@/components/motion/<name>` 或 `@/lib/utils` 归一化为内置 UI Kit 模块键（工作区同名文件始终优先生效）。
 * 未命中内置模块时返回 null。
 */
export function resolveBuiltinUiKitImport(specifier: string): string | null {
  const trimmed = specifier.trim();
  if (!trimmed.startsWith('@/')) {
    return null;
  }
  const withoutAlias = trimmed.slice(2).replace(/\.(tsx|ts|jsx|js)$/, '');
  if (withoutAlias === SANDBOX_UI_KIT_UTILS_KEY) {
    return SANDBOX_UI_KIT_UTILS_KEY;
  }
  if (withoutAlias.startsWith('components/ui/')) {
    const slug = withoutAlias.slice('components/ui/'.length);
    if (SANDBOX_UI_KIT_COMPONENT_SET.has(slug)) {
      return `components/ui/${slug}`;
    }
  }
  if (withoutAlias.startsWith('components/motion/')) {
    const slug = withoutAlias.slice('components/motion/'.length);
    if (SANDBOX_MOTION_COMPONENT_SET.has(slug)) {
      return `components/motion/${slug}`;
    }
  }
  return null;
}

export interface StackOption<T extends string> {
  id: T;
  label: string;
  shortLabel: string;
  description: string;
  defaultEntryFile: string;
}

export const FRONTEND_STACKS: StackOption<FrontendStack>[] = [
  {
    id: 'react-ts',
    label: 'React + TypeScript',
    shortLabel: 'React TS',
    description: '现代 React 19 + TypeScript + Tailwind CSS，生态最稳',
    defaultEntryFile: 'src/App.tsx',
  },
  {
    id: 'react-js',
    label: 'React + JavaScript',
    shortLabel: 'React JS',
    description: '轻量 React 19 + JSX + Tailwind CSS，直观易读',
    defaultEntryFile: 'src/App.jsx',
  },
  {
    id: 'vue-ts',
    label: 'Vue 3 + TypeScript',
    shortLabel: 'Vue 3 TS',
    description: 'Vue 3 Composition API + TypeScript + Tailwind CSS',
    defaultEntryFile: 'src/App.ts',
  },
  {
    id: 'html',
    label: 'HTML / CSS / JS',
    shortLabel: 'HTML',
    description: '零框架原生网页，支持 Tailwind CSS 与独立单页导出',
    defaultEntryFile: 'index.html',
  },
];

export const BACKEND_STACKS: StackOption<BackendStack>[] = [
  {
    id: 'none',
    label: '无后端（纯前端）',
    shortLabel: '纯前端',
    description: '仅生成浏览器内可交互界面与本地状态',
    defaultEntryFile: '',
  },
  {
    id: 'node-ts',
    label: 'Node.js + TypeScript (Hono)',
    shortLabel: 'Node TS',
    description: '同步产出 Hono REST 接口源码与类型定义，前端内置降级数据层',
    defaultEntryFile: 'backend/src/index.ts',
  },
  {
    id: 'python-fastapi',
    label: 'Python (FastAPI)',
    shortLabel: 'FastAPI',
    description: '同步产出 FastAPI + Pydantic 后端源码与依赖清单',
    defaultEntryFile: 'backend/main.py',
  },
  {
    id: 'go-gin',
    label: 'Go (Gin)',
    shortLabel: 'Go Gin',
    description: '同步产出 Go Gin 路由、模型与 go.mod 工程文件',
    defaultEntryFile: 'backend/main.go',
  },
];

export function isFrontendStack(value: unknown): value is FrontendStack {
  return FRONTEND_STACKS.some((item) => item.id === value);
}

export function isBackendStack(value: unknown): value is BackendStack {
  return BACKEND_STACKS.some((item) => item.id === value);
}

export function getFrontendStackOption(id: FrontendStack): StackOption<FrontendStack> {
  return FRONTEND_STACKS.find((item) => item.id === id) ?? FRONTEND_STACKS[0];
}

export function getBackendStackOption(id: BackendStack): StackOption<BackendStack> {
  return BACKEND_STACKS.find((item) => item.id === id) ?? BACKEND_STACKS[0];
}

// 全栈模式下前端文件统一放入 frontend/ 目录，避免与 backend/ 冲突
export function getDefaultEntryFile(
  frontendStack: FrontendStack,
  backendStack: BackendStack,
): string {
  const base = getFrontendStackOption(frontendStack).defaultEntryFile;
  return backendStack === 'none' ? base : `frontend/${base}`;
}

export function getLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts')) return 'ts';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'js';
  if (lower.endsWith('.vue')) return 'vue';
  if (lower.endsWith('.html')) return 'html';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.toml')) return 'toml';
  return 'plaintext';
}
