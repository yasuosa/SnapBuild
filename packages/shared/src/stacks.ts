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
  'vue',
  'framer-motion',
  'date-fns',
  'zod',
] as const;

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
