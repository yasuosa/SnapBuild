import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractBareImportSpecifiers,
  parseNpmPackageSpecifier,
  resolveBuiltinUiKitImport,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import { getCachedPackageVersion } from './dynamicPackageService.js';

export interface ExportScaffoldFile {
  path: string;
  content: string | Buffer;
}

const OPTIONAL_PACKAGE_VERSIONS: Record<string, string> = {
  'lucide-react': '^0.511.0',
  recharts: '^3.11.3',
  echarts: '^6.1.0',
  d3: '^7.9.2',
  three: '^0.188.0',
  leaflet: '^1.9.4',
  clsx: '^2.1.1',
  'tailwind-merge': '^3.3.0',
  'class-variance-authority': '^0.7.1',
  'framer-motion': '^12.6.0',
  'date-fns': '^4.1.0',
  zod: '^3.25.76',
  '@tanstack/react-table': '^8.21.3',
  'canvas-confetti': '^1.9.4',
  'embla-carousel-react': '^8.6.0',
  sonner: '^2.0.8',
  cmdk: '^1.1.1',
  vaul: '^1.1.2',
  '@number-flow/react': '^0.6.2',
  '@formkit/auto-animate': '^0.11.0',
  '@radix-ui/react-accordion': '^1.3.6',
  '@radix-ui/react-avatar': '^1.3.5',
  '@radix-ui/react-checkbox': '^1.4.6',
  '@radix-ui/react-dialog': '^1.3.6',
  '@radix-ui/react-dropdown-menu': '^2.3.1',
  '@radix-ui/react-label': '^2.1.21',
  '@radix-ui/react-popover': '^1.4.1',
  '@radix-ui/react-progress': '^1.2.5',
  '@radix-ui/react-scroll-area': '^1.4.5',
  '@radix-ui/react-select': '^2.5.1',
  '@radix-ui/react-separator': '^1.2.4',
  '@radix-ui/react-slider': '^1.7.1',
  '@radix-ui/react-slot': '^1.5.4',
  '@radix-ui/react-switch': '^1.4.6',
  '@radix-ui/react-tabs': '^1.2.6',
  '@radix-ui/react-tooltip': '^1.5.1',
};

const DEFAULT_REACT_INDEX_CSS = `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

:root {
  --background: #ffffff;
  --foreground: #09090b;
  --card: #ffffff;
  --card-foreground: #09090b;
  --popover: #ffffff;
  --popover-foreground: #09090b;
  --primary: #18181b;
  --primary-foreground: #fafafa;
  --secondary: #f4f4f5;
  --secondary-foreground: #18181b;
  --muted: #f4f4f5;
  --muted-foreground: #71717a;
  --accent: #f4f4f5;
  --accent-foreground: #18181b;
  --destructive: #ef4444;
  --destructive-foreground: #fafafa;
  --border: #e4e4e7;
  --input: #e4e4e7;
  --ring: #18181b;
  --radius: 0.625rem;
}

.dark {
  --background: #09090b;
  --foreground: #fafafa;
  --card: #111113;
  --card-foreground: #fafafa;
  --popover: #111113;
  --popover-foreground: #fafafa;
  --primary: #fafafa;
  --primary-foreground: #09090b;
  --secondary: #27272a;
  --secondary-foreground: #fafafa;
  --muted: #1f1f23;
  --muted-foreground: #a1a1aa;
  --accent: #27272a;
  --accent-foreground: #fafafa;
  --destructive: #dc2626;
  --destructive-foreground: #fafafa;
  --border: #27272a;
  --input: #27272a;
  --ring: #d4d4d8;
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
  --animate-marquee: marquee var(--duration, 40s) infinite linear;
  --animate-marquee-vertical: marquee-vertical var(--duration, 40s) linear infinite;
  --animate-shimmer-slide: shimmer-slide var(--speed, 3s) ease-in-out infinite alternate;
  --animate-spin-around: spin-around calc(var(--speed, 3s) * 2) infinite linear;
}

@keyframes marquee {
  from { transform: translateX(0); }
  to { transform: translateX(calc(-100% - var(--gap, 1rem))); }
}

@keyframes marquee-vertical {
  from { transform: translateY(0); }
  to { transform: translateY(calc(-100% - var(--gap, 1rem))); }
}

@keyframes shimmer-slide {
  to { transform: translate(calc(100cqw - 100%), 0); }
}

@keyframes spin-around {
  0% { transform: translateZ(0) rotate(0); }
  15%, 35% { transform: translateZ(0) rotate(90deg); }
  65%, 85% { transform: translateZ(0) rotate(270deg); }
  100% { transform: translateZ(0) rotate(360deg); }
}

@layer base {
  body {
    background-color: var(--background);
    color: var(--foreground);
  }
}
`;

const ALIAS_IMPORT_RE =
  /(?:import\s+[\s\S]*?\s+from\s+|import\s+|export\s+[\s\S]*?\s+from\s+|import\s*\(\s*)['"](@\/(?:components\/(?:ui|motion)\/[a-z0-9-]+|lib\/utils)(?:\.(?:tsx|ts|jsx|js))?)['"]/gi;

let cachedUiKitSrcRoot: string | null | undefined;

/**
 * 兼容开发模式（apps/server/src）与生产编译产物（apps/server/dist）的 packages/sandbox-ui-kit/src 定位。
 */
function findUiKitSourceRoot(): string | null {
  if (cachedUiKitSrcRoot !== undefined) {
    return cachedUiKitSrcRoot;
  }
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  let cursor = currentDir;
  for (let depth = 0; depth < 8; depth++) {
    const candidate = path.join(cursor, 'packages', 'sandbox-ui-kit', 'src');
    if (fs.existsSync(path.join(candidate, 'lib', 'utils.ts'))) {
      cachedUiKitSrcRoot = candidate;
      return candidate;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  cachedUiKitSrcRoot = null;
  return null;
}

function readUiKitSourceFile(uiKitRoot: string, key: string): { relPath: string; content: string } | null {
  if (key === 'lib/utils') {
    const srcPath = path.join(uiKitRoot, 'lib', 'utils.ts');
    if (!fs.existsSync(srcPath)) return null;
    return {
      relPath: 'src/lib/utils.ts',
      content: fs.readFileSync(srcPath, 'utf8'),
    };
  }
  if (key.startsWith('components/ui/')) {
    const slug = key.slice('components/ui/'.length);
    if (!/^[a-z0-9-]+$/.test(slug)) return null;
    const srcPath = path.join(uiKitRoot, 'components', 'ui', `${slug}.tsx`);
    if (!fs.existsSync(srcPath)) return null;
    return {
      relPath: `src/components/ui/${slug}.tsx`,
      content: fs.readFileSync(srcPath, 'utf8'),
    };
  }
  if (key.startsWith('components/motion/')) {
    const slug = key.slice('components/motion/'.length);
    if (!/^[a-z0-9-]+$/.test(slug)) return null;
    const srcPath = path.join(uiKitRoot, 'components', 'motion', `${slug}.tsx`);
    if (!fs.existsSync(srcPath)) return null;
    return {
      relPath: `src/components/motion/${slug}.tsx`,
      content: fs.readFileSync(srcPath, 'utf8'),
    };
  }
  return null;
}

function extractBuiltinUiKitKeysFromSource(source: string): string[] {
  const keys: string[] = [];
  ALIAS_IMPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ALIAS_IMPORT_RE.exec(source)) !== null) {
    const spec = match[1];
    if (!spec) continue;
    const key = resolveBuiltinUiKitImport(spec);
    if (key) {
      keys.push(key);
    }
  }
  return keys;
}

function hasWorkspaceFileForUiKitKey(
  normalizedPaths: Set<string>,
  prefix: string,
  key: string,
): boolean {
  const exts = ['.tsx', '.ts', '.jsx', '.js'];
  for (const ext of exts) {
    if (
      normalizedPaths.has(`${prefix}src/${key}${ext}`) ||
      normalizedPaths.has(`src/${key}${ext}`)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 递归物化导出工程引用到但尚未自定义的内置 shadcn/ui 组件与 @/lib/utils 源码，
 * 确保解压后无需任何 SnapBuild 私有运行时即可独立完成 Vite 构建。
 */
const BUNDLED_TEXTURE_REF_RE =
  /\/(?:sandbox\/)?textures\/(earth-day\.jpg|earth-night\.jpg|earth-clouds\.png|earth-topology\.png|earth-water\.png|moon\.jpg)/gi;

function findSandboxTexturesRoot(): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  let cursor = currentDir;
  for (let depth = 0; depth < 8; depth++) {
    const publicDir = path.join(cursor, 'apps', 'web', 'public', 'sandbox', 'textures');
    if (fs.existsSync(path.join(publicDir, 'earth-day.jpg'))) {
      return publicDir;
    }
    const distDir = path.join(cursor, 'apps', 'web', 'dist', 'sandbox', 'textures');
    if (fs.existsSync(path.join(distDir, 'earth-day.jpg'))) {
      return distDir;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

/**
 * 自动将工作区引用的 `/sandbox/textures/*` 或 `/textures/*` 内置行星贴图物化到导出工程 `public/textures/*`，
 * 并重写源码引用为标准 `/textures/<file>`，确保导出 ZIP / GitHub 仓库完全独立离线运行。
 */
function materializeBundledTextures(
  files: ExportScaffoldFile[],
  normalizedPaths: Set<string>,
  prefix: string,
): { rewrittenFiles: ExportScaffoldFile[]; addedTextures: ExportScaffoldFile[] } {
  const texturesRoot = findSandboxTexturesRoot();
  if (!texturesRoot) {
    return { rewrittenFiles: files, addedTextures: [] };
  }

  const referenced = new Set<string>();
  const rewrittenFiles = files.map((file) => {
    if (typeof file.content !== 'string' || !file.content.includes('textures/')) {
      return file;
    }
    BUNDLED_TEXTURE_REF_RE.lastIndex = 0;
    const nextContent = file.content.replace(BUNDLED_TEXTURE_REF_RE, (_m, fileName: string) => {
      const lowerName = fileName.toLowerCase();
      referenced.add(lowerName);
      return `/textures/${lowerName}`;
    });
    return nextContent === file.content ? file : { ...file, content: nextContent };
  });

  const addedTextures: ExportScaffoldFile[] = [];
  for (const texName of referenced) {
    const srcPath = path.join(texturesRoot, texName);
    const outPath = `${prefix}public/textures/${texName}`;
    if (!normalizedPaths.has(outPath) && fs.existsSync(srcPath)) {
      normalizedPaths.add(outPath);
      addedTextures.push({
        path: outPath,
        content: fs.readFileSync(srcPath),
      });
    }
  }

  return { rewrittenFiles, addedTextures };
}

function materializeBuiltinUiKitFiles(
  files: ExportScaffoldFile[],
  normalizedPaths: Set<string>,
  prefix: string,
): ExportScaffoldFile[] {
  const uiKitRoot = findUiKitSourceRoot();
  if (!uiKitRoot) {
    return [];
  }

  const queue: string[] = [];
  const seenKeys = new Set<string>();

  for (const file of files) {
    if (typeof file.content !== 'string') continue;
    const lower = file.path.toLowerCase();
    if (!/\.(?:tsx|ts|jsx|js|mjs)$/i.test(lower)) continue;
    for (const key of extractBuiltinUiKitKeysFromSource(file.content)) {
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        queue.push(key);
      }
    }
  }

  const materialized: ExportScaffoldFile[] = [];
  while (queue.length > 0) {
    const key = queue.shift()!;
    if (hasWorkspaceFileForUiKitKey(normalizedPaths, prefix, key)) {
      continue;
    }
    const loaded = readUiKitSourceFile(uiKitRoot, key);
    if (!loaded) {
      continue;
    }
    const fullPath = `${prefix}${loaded.relPath}`;
    if (!normalizedPaths.has(fullPath)) {
      normalizedPaths.add(fullPath);
      materialized.push({ path: fullPath, content: loaded.content });
    }
    for (const transitiveKey of extractBuiltinUiKitKeysFromSource(loaded.content)) {
      if (!seenKeys.has(transitiveKey)) {
        seenKeys.add(transitiveKey);
        queue.push(transitiveKey);
      }
    }
  }

  return materialized;
}

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
}

function detectUsedOptionalPackages(files: ExportScaffoldFile[]): Record<string, string> {
  const textFiles = files
    .filter((f): f is { path: string; content: string } => typeof f.content === 'string');
  const combinedSource = textFiles.map((f) => f.content).join('\n');
  const deps: Record<string, string> = {};
  for (const [pkg, ver] of Object.entries(OPTIONAL_PACKAGE_VERSIONS)) {
    const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const importRe = new RegExp(`['"]${escaped}(?:/[^'"]*)?['"]`);
    if (importRe.test(combinedSource)) {
      deps[pkg] = ver;
    }
  }

  // 自动补齐全部动态安装的第三方浏览器端 npm 依赖及其缓存版本，确保导出工程一键 npm install 可跑
  const corePackages = new Set(['react', 'react-dom', 'vue']);
  for (const spec of extractBareImportSpecifiers(textFiles)) {
    const checked = parseNpmPackageSpecifier(spec);
    if (!checked.ok) continue;
    const pkgName = checked.parsed.packageName;
    if (corePackages.has(pkgName) || deps[pkgName]) continue;
    const presetVer = OPTIONAL_PACKAGE_VERSIONS[pkgName];
    if (presetVer) {
      deps[pkgName] = presetVer;
      continue;
    }
    const cachedVer = getCachedPackageVersion(pkgName);
    deps[pkgName] = cachedVer && /^\d+\.\d+\.\d+/.test(cachedVer) ? `^${cachedVer}` : 'latest';
  }
  return deps;
}

function toSafePackageName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'snapbuild-app';
}

function resolveImportTargetFromMain(entryRelPath: string): string {
  const normalized = normalizeRelPath(entryRelPath);
  const stripped = normalized.replace(/\.(tsx|ts|jsx|js)$/, '');
  if (stripped.startsWith('src/')) {
    return `./${stripped.slice('src/'.length)}`;
  }
  // main 入口固定位于 src/main.*，根目录入口文件需回退一级目录引用
  return `../${stripped}`;
}

/**
 * 为导出的 ZIP 工程自动补齐缺失的内置 UI Kit 源码与 Vite 脚手架配置，使解压后可直接 `npm install && npm run dev` 运行。
 * 绝不覆盖用户或 AI 已生成的文件。
 */
export function augmentExportFilesWithScaffold(params: {
  files: ExportScaffoldFile[];
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  title?: string;
}): ExportScaffoldFile[] {
  const { files, frontendStack, backendStack, entryFile, title = 'SnapBuild App' } = params;
  if (frontendStack === 'html') {
    return files;
  }

  const normalizedPaths = new Set(files.map((f) => normalizeRelPath(f.path)));
  const hasFrontendPrefix =
    backendStack !== 'none' ||
    normalizeRelPath(entryFile).startsWith('frontend/') ||
    Array.from(normalizedPaths).some((p) => p.startsWith('frontend/'));
  const prefix = hasFrontendPrefix ? 'frontend/' : '';

  const added: ExportScaffoldFile[] = [];
  const { rewrittenFiles, addedTextures } = materializeBundledTextures(
    files,
    normalizedPaths,
    prefix,
  );
  added.push(...addedTextures);
  const addIfMissing = (relPath: string, content: string) => {
    const fullPath = `${prefix}${relPath}`;
    if (!normalizedPaths.has(fullPath)) {
      normalizedPaths.add(fullPath);
      added.push({ path: fullPath, content });
    }
  };

  if (frontendStack === 'react-ts' || frontendStack === 'react-js') {
    const materializedUiKit = materializeBuiltinUiKitFiles(rewrittenFiles, normalizedPaths, prefix);
    added.push(...materializedUiKit);
  }

  // 同时扫描工作区源码与刚物化的内置 UI Kit 源码，自动补全 @radix-ui/* / cmdk / sonner 等全部依赖
  const optionalDeps = detectUsedOptionalPackages([...rewrittenFiles, ...added]);
  const pkgName = toSafePackageName(title);
  const safeTitle =
    title.replace(/[\r\n]+/g, ' ').replace(/[<>&"]/g, '').trim() || 'SnapBuild App';

  const normalizedEntry = normalizeRelPath(entryFile);
  const entryWithoutPrefix =
    prefix && normalizedEntry.startsWith(prefix)
      ? normalizedEntry.slice(prefix.length)
      : normalizedEntry;

  if (frontendStack === 'react-ts' || frontendStack === 'react-js') {
    const isTs = frontendStack === 'react-ts';
    const mainFile = isTs ? 'src/main.tsx' : 'src/main.jsx';
    const viteConfigFile = isTs ? 'vite.config.ts' : 'vite.config.js';

    const packageJson = {
      name: pkgName,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        ...(isTs ? { typecheck: 'tsc --noEmit' } : {}),
        preview: 'vite preview',
      },
      dependencies: {
        react: '^19.1.0',
        'react-dom': '^19.1.0',
        ...optionalDeps,
      },
      devDependencies: {
        '@tailwindcss/vite': '^4.1.4',
        '@vitejs/plugin-react': '^4.4.1',
        tailwindcss: '^4.1.4',
        vite: '^6.3.5',
        ...(isTs
          ? {
              '@types/react': '^19.1.2',
              '@types/react-dom': '^19.1.2',
              ...(optionalDeps['canvas-confetti'] ? { '@types/canvas-confetti': '^1.9.0' } : {}),
              ...(optionalDeps.d3 ? { '@types/d3': '^7.4.3' } : {}),
              ...(optionalDeps.three ? { '@types/three': '^0.175.0' } : {}),
              ...(optionalDeps.leaflet ? { '@types/leaflet': '^1.9.16' } : {}),
              typescript: '^5.8.3',
            }
          : {}),
      },
    };
    addIfMissing('package.json', `${JSON.stringify(packageJson, null, 2)}\n`);

    addIfMissing(
      viteConfigFile,
      `import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
`,
    );

    if (isTs) {
      addIfMissing(
        'tsconfig.json',
        `${JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              useDefineForClassFields: true,
              lib: ['ES2022', 'DOM', 'DOM.Iterable'],
              module: 'ESNext',
              skipLibCheck: true,
              moduleResolution: 'bundler',
              allowImportingTsExtensions: true,
              isolatedModules: true,
              moduleDetection: 'force',
              noEmit: true,
              jsx: 'react-jsx',
              strict: true,
              baseUrl: '.',
              paths: {
                '@/*': ['./src/*'],
              },
            },
            include: ['src'],
          },
          null,
          2,
        )}\n`,
      );
    }

    addIfMissing(
      'index.html',
      `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/${mainFile}"></script>
  </body>
</html>
`,
    );

    const cssImportPath = normalizedPaths.has(`${prefix}src/index.css`)
      ? './index.css'
      : normalizedPaths.has(`${prefix}src/styles.css`)
        ? './styles.css'
        : normalizedPaths.has(`${prefix}src/App.css`)
          ? './App.css'
          : './index.css';

    if (cssImportPath === './index.css') {
      addIfMissing('src/index.css', DEFAULT_REACT_INDEX_CSS);
    }

    const appImport = resolveImportTargetFromMain(
      entryWithoutPrefix || (isTs ? 'src/App.tsx' : 'src/App.jsx'),
    );
    const rootExpr = isTs ? `document.getElementById('root')!` : `document.getElementById('root')`;
    addIfMissing(
      mainFile,
      `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '${cssImportPath}';
import App from '${appImport}';

createRoot(${rootExpr}).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`,
    );
  } else if (frontendStack === 'vue-ts') {
    const packageJson = {
      name: pkgName,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        preview: 'vite preview',
      },
      dependencies: {
        vue: '^3.5.13',
        ...optionalDeps,
      },
      devDependencies: {
        '@tailwindcss/vite': '^4.1.4',
        '@vitejs/plugin-vue': '^5.2.3',
        tailwindcss: '^4.1.4',
        typescript: '^5.8.3',
        vite: '^6.3.5',
      },
    };
    addIfMissing('package.json', `${JSON.stringify(packageJson, null, 2)}\n`);

    addIfMissing(
      'vite.config.ts',
      `import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      vue: 'vue/dist/vue.esm-bundler.js',
    },
  },
});
`,
    );

    addIfMissing(
      'tsconfig.json',
      `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            useDefineForClassFields: true,
            lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            module: 'ESNext',
            skipLibCheck: true,
            moduleResolution: 'bundler',
            allowImportingTsExtensions: true,
            isolatedModules: true,
            moduleDetection: 'force',
            noEmit: true,
            jsx: 'preserve',
            strict: true,
            baseUrl: '.',
            paths: {
              '@/*': ['./src/*'],
            },
          },
          include: ['src'],
        },
        null,
        2,
      )}\n`,
    );

    addIfMissing(
      'index.html',
      `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
    );

    const cssImportPath = normalizedPaths.has(`${prefix}src/index.css`)
      ? './index.css'
      : normalizedPaths.has(`${prefix}src/styles.css`)
        ? './styles.css'
        : './index.css';
    if (cssImportPath === './index.css') {
      addIfMissing('src/index.css', `@import "tailwindcss";\n`);
    }

    const appTarget = resolveImportTargetFromMain(entryWithoutPrefix || 'src/App.ts');
    addIfMissing(
      'src/main.ts',
      `import { createApp } from 'vue';
import '${cssImportPath}';
import App from '${appTarget}';

createApp(App).mount('#root');
`,
    );
  }

  const addRootIfMissing = (relPath: string, content: string) => {
    if (!normalizedPaths.has(relPath)) {
      normalizedPaths.add(relPath);
      added.push({ path: relPath, content });
    }
  };

  // 自动补齐生产可用的 Docker / Compose 部署配置（绝不覆盖用户已有文件）
  addRootIfMissing(
    '.dockerignore',
    `node_modules
dist
.git
.env
.env.*
*.log
__pycache__
.venv
`,
  );

  if (backendStack === 'none') {
    const feWorkDir = prefix ? prefix.replace(/\/+$/, '') : '.';
    addRootIfMissing(
      'Dockerfile',
      `# Multi-stage production build generated by SnapBuild
FROM node:22-alpine AS builder
WORKDIR /app
COPY ${feWorkDir}/package*.json ./
RUN npm install
COPY ${feWorkDir} ./
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`,
    );
  } else {
    // 全栈项目：生成前端静态构建 Dockerfile（frontend/Dockerfile）、后端运行 Dockerfile（backend/Dockerfile）与根 docker-compose.yml
    addRootIfMissing(
      'frontend/Dockerfile',
      `FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`,
    );

    if (backendStack === 'node-ts') {
      addRootIfMissing(
        'backend/Dockerfile',
        `FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
ENV PORT=3001
EXPOSE 3001
CMD ["npm", "run", "start"]
`,
      );
    } else if (backendStack === 'python-fastapi') {
      addRootIfMissing(
        'backend/Dockerfile',
        `FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port \${PORT:-8000}"]
`,
      );
    } else if (backendStack === 'go-gin') {
      addRootIfMissing(
        'backend/Dockerfile',
        `FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /app/server .

FROM alpine:3.20
WORKDIR /app
COPY --from=builder /app/server /app/server
ENV PORT=8080
EXPOSE 8080
CMD ["/app/server"]
`,
      );
    }

    const backendPort =
      backendStack === 'python-fastapi' ? 8000 : backendStack === 'go-gin' ? 8080 : 3001;
    addRootIfMissing(
      'docker-compose.yml',
      `services:
  backend:
    build:
      context: ./backend
    ports:
      - "${backendPort}:${backendPort}"
    environment:
      - PORT=${backendPort}
    restart: unless-stopped

  frontend:
    build:
      context: ./frontend
    ports:
      - "8080:80"
    depends_on:
      - backend
    restart: unless-stopped
`,
    );
  }

  if (!normalizedPaths.has('README.md')) {
    const startDirHint = prefix ? `cd frontend && ` : '';
    const dockerHint =
      backendStack === 'none'
        ? `## Docker 部署

\`\`\`bash
docker build -t ${pkgName} .
docker run -p 8080:80 ${pkgName}
\`\`\``
        : `## Docker Compose 一键启动（前后端全栈）

\`\`\`bash
docker compose up --build
\`\`\``;
    normalizedPaths.add('README.md');
    added.push({
      path: 'README.md',
      content: `# ${safeTitle}

由 SnapBuild 导出并自动补齐可运行 Vite 脚手架、内置 shadcn/ui 组件源码及 Docker 部署配置。

## 本地运行

\`\`\`bash
${startDirHint}npm install
npm run dev
\`\`\`

${dockerHint}
`,
    });
  }

  return [...rewrittenFiles, ...added];
}
