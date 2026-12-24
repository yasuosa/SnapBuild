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

export interface DynamicPackageEntry {
  specifier: string;
  packageName: string;
  resolvedVersion: string;
  bundleKey: string;
  jsUrl: string;
  cssUrl: string | null;
  isCssOnly: boolean;
  externalSecondaryDeps: SandboxSecondaryPackage[];
  cached: boolean;
}

export interface ResolvePackagesRequest {
  specifiers: string[];
}

export interface ResolvePackagesResponse {
  packages: Record<string, DynamicPackageEntry>;
  errors?: Record<string, string>;
}

export interface ParsedNpmSpecifier {
  specifier: string;
  packageName: string;
  subpath: string;
  isCssOnly: boolean;
  isJson: boolean;
}

// 明确禁止在浏览器沙箱动态安装的 Node 内置模块与服务端/原生二进制包
const BLOCKED_DYNAMIC_PACKAGES = new Set<string>([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'diagnostics_channel',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'sqlite',
  'stream',
  'string_decoder',
  'sys',
  'timers',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
  // 服务端框架、数据库驱动、本地编译与原生二进制包
  'better-sqlite3',
  'sqlite3',
  'pg',
  'mysql',
  'mysql2',
  'mongodb',
  'mongoose',
  'redis',
  'ioredis',
  'prisma',
  '@prisma/client',
  'sharp',
  'canvas',
  'puppeteer',
  'playwright',
  'playwright-core',
  'esbuild',
  'webpack',
  'vite',
  'rollup',
  'typescript',
  'express',
  'koa',
  'fastify',
  'hono',
  'next',
  'nuxt',
  'electron',
  'node-gyp',
  'fsevents',
  'chokidar',
  'nodemon',
  'tsx',
  'ts-node',
  'dotenv',
  'bcrypt',
  'argon2',
  'jsonwebtoken',
  'nodemailer',
  'multer',
  'aws-sdk',
  '@aws-sdk/client-s3',
]);

const UNSCOPED_PKG_RE = /^[a-z0-9][a-z0-9._-]{0,100}$/;
const SCOPED_PKG_RE = /^@[a-z0-9][a-z0-9._-]{0,60}\/[a-z0-9][a-z0-9._-]{0,100}$/;
const SUBPATH_SEGMENT_RE = /^[A-Za-z0-9@._+-]+$/;

export type ParseNpmSpecifierResult =
  | { ok: true; parsed: ParsedNpmSpecifier }
  | { ok: false; reason: string };

/**
 * 严格校验并拆解浏览器端裸 npm 模块标识（支持作用域包与子路径，如 `three/examples/jsm/controls/OrbitControls`、`@xyflow/react/dist/style.css`）。
 * 拒绝路径穿越、URL、Node 内置模块与服务端原生二进制包。
 */
export function parseNpmPackageSpecifier(raw: string): ParseNpmSpecifierResult {
  const specifier = raw.trim();
  if (!specifier || specifier.length > 180) {
    return { ok: false, reason: '依赖包标识为空或超出长度限制' };
  }
  if (/[\s\\?#\0]/.test(specifier) || specifier.includes('..')) {
    return { ok: false, reason: `依赖标识 "${specifier}" 包含非法字符或路径穿越` };
  }
  if (
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('@/') ||
    specifier.startsWith('node:') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier)
  ) {
    return { ok: false, reason: `依赖标识 "${specifier}" 不是合法的浏览器端 npm 包名` };
  }

  const parts = specifier.split('/');
  let packageName = '';
  let subpathParts: string[] = [];

  if (specifier.startsWith('@')) {
    if (parts.length < 2) {
      return { ok: false, reason: `作用域包标识 "${specifier}" 不完整` };
    }
    packageName = `${parts[0]}/${parts[1]}`;
    subpathParts = parts.slice(2);
    if (!SCOPED_PKG_RE.test(packageName)) {
      return { ok: false, reason: `作用域包名 "${packageName}" 不符合 npm 命名规范` };
    }
  } else {
    packageName = parts[0];
    subpathParts = parts.slice(1);
    if (!UNSCOPED_PKG_RE.test(packageName)) {
      return { ok: false, reason: `包名 "${packageName}" 不符合 npm 命名规范` };
    }
  }

  if (subpathParts.length > 8) {
    return { ok: false, reason: `子路径层级过深："${specifier}"` };
  }
  for (const seg of subpathParts) {
    if (!seg || seg === '.' || seg === '..' || !SUBPATH_SEGMENT_RE.test(seg)) {
      return { ok: false, reason: `子路径包含非法片段 "${seg}"` };
    }
  }

  if (BLOCKED_DYNAMIC_PACKAGES.has(packageName)) {
    return {
      ok: false,
      reason: `包 "${packageName}" 属于 Node 内置或服务端原生依赖，无法在浏览器沙箱中运行，请改用浏览器原生 API 或纯前端库`,
    };
  }

  const subpath = subpathParts.join('/');
  const lower = specifier.toLowerCase();
  return {
    ok: true,
    parsed: {
      specifier,
      packageName,
      subpath,
      isCssOnly: lower.endsWith('.css'),
      isJson: lower.endsWith('.json'),
    },
  };
}

const BARE_IMPORT_PATTERNS: RegExp[] = [
  /(?:^|[\s;{}()])import\s+['"]([^'"\r\n]+)['"]/gm,
  /(?:^|[\s;{}()])(?:import|export)\s+[^;'"]*\bfrom\s+['"]([^'"\r\n]+)['"]/gm,
  /\bimport\s*\(\s*['"]([^'"\r\n]+)['"]\s*\)/g,
];

function stripCodeCommentsLight(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, '$1 ');
}

const TOOLING_CONFIG_FILE_RE =
  /(?:^|\/)(?:vite|vitest|tailwind|postcss|eslint|prettier|webpack|rollup|babel|next|nuxt|jest)\.config\.[^/]+$/i;

/**
 * 从虚拟工作区前端源码中快速预扫描全部裸 npm 模块标识（自动跳过相对路径、@/ 别名、构建工具配置与注释）。
 */
export function extractBareImportSpecifiers(
  files: Map<string, string> | Array<{ path: string; content: string }>,
): string[] {
  const seen = new Set<string>();
  const entries =
    files instanceof Map
      ? Array.from(files.entries())
      : files.map((f) => [f.path, f.content] as const);

  for (const [rawPath, content] of entries) {
    const cleanPath = rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
    if (!cleanPath || cleanPath.startsWith('backend/')) continue;
    if (TOOLING_CONFIG_FILE_RE.test(cleanPath) || cleanPath.endsWith('.d.ts')) continue;
    if (!/\.(?:tsx|ts|jsx|js|mjs|vue)$/i.test(cleanPath)) continue;
    if (!content) continue;

    const cleaned = stripCodeCommentsLight(content);
    for (const pattern of BARE_IMPORT_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(cleaned)) !== null) {
        const spec = (match[1] ?? '').trim();
        if (
          !spec ||
          spec.startsWith('.') ||
          spec.startsWith('/') ||
          spec.startsWith('@/') ||
          spec.startsWith('http://') ||
          spec.startsWith('https://') ||
          spec.startsWith('data:')
        ) {
          continue;
        }
        seen.add(spec);
      }
    }
  }

  return Array.from(seen).sort();
}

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
