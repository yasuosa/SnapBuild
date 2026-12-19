import type { BackendStack, FrontendStack } from '@snapbuild/shared';

export interface ExportScaffoldFile {
  path: string;
  content: string | Buffer;
}

const OPTIONAL_PACKAGE_VERSIONS: Record<string, string> = {
  'lucide-react': '^0.511.0',
  recharts: '^3.11.3',
  clsx: '^2.1.1',
  'tailwind-merge': '^3.3.0',
  'framer-motion': '^12.6.0',
  'date-fns': '^4.1.0',
  zod: '^3.24.4',
};

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
}

function detectUsedOptionalPackages(files: ExportScaffoldFile[]): Record<string, string> {
  const combinedSource = files
    .map((f) => (typeof f.content === 'string' ? f.content : ''))
    .join('\n');
  const deps: Record<string, string> = {};
  for (const [pkg, ver] of Object.entries(OPTIONAL_PACKAGE_VERSIONS)) {
    const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const importRe = new RegExp(`['"]${escaped}(?:/[^'"]*)?['"]`);
    if (importRe.test(combinedSource)) {
      deps[pkg] = ver;
    }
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
 * 为导出的 ZIP 工程自动补齐缺失的 Vite 脚手架配置，使解压后可直接 `npm install && npm run dev` 运行。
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
  const addIfMissing = (relPath: string, content: string) => {
    const fullPath = `${prefix}${relPath}`;
    if (!normalizedPaths.has(fullPath)) {
      normalizedPaths.add(fullPath);
      added.push({ path: fullPath, content });
    }
  };

  const optionalDeps = detectUsedOptionalPackages(files);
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
      addIfMissing('src/index.css', `@import "tailwindcss";\n`);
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

  if (!normalizedPaths.has('README.md')) {
    const startDirHint = prefix ? `cd frontend && ` : '';
    normalizedPaths.add('README.md');
    added.push({
      path: 'README.md',
      content: `# ${safeTitle}

由 SnapBuild 导出并自动补齐可运行 Vite 脚手架。

## 本地运行

\`\`\`bash
${startDirHint}npm install
npm run dev
\`\`\`
`,
    });
  }

  return [...files, ...added];
}
