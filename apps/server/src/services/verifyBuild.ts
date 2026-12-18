import * as esbuild from 'esbuild';
import {
  SANDBOX_VENDOR_PACKAGES,
  getDefaultEntryFile,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';

const VENDOR_SET = new Set<string>(SANDBOX_VENDOR_PACKAGES);

const IGNORED_EXTENSIONS = new Set([
  '.py',
  '.go',
  '.mod',
  '.md',
  '.txt',
  '.toml',
  '.yaml',
  '.yml',
]);

export interface VerifyBuildInput {
  files: Map<string, string> | Array<{ path: string; content: string }>;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile?: string | null;
}

export interface VerifyBuildResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  entryFile: string;
  durationMs: number;
}

function normalizePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function dirname(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function joinPath(baseDir: string, relativePath: string): string {
  const cleanRel = relativePath.split(/[?#]/)[0] ?? '';
  const parts = (baseDir ? `${baseDir}/${cleanRel}` : cleanRel).split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function shouldIgnoreForFrontendBuild(normalizedPath: string): boolean {
  if (!normalizedPath || normalizedPath.startsWith('backend/')) {
    return true;
  }
  const lower = normalizedPath.toLowerCase();
  const baseName = lower.slice(lower.lastIndexOf('/') + 1);
  if (baseName === '.env.example') {
    return true;
  }
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx > 0) {
    const ext = baseName.slice(dotIdx);
    if (IGNORED_EXTENSIONS.has(ext)) {
      return true;
    }
  }
  return false;
}

function buildFrontendFileMap(
  inputFiles: Map<string, string> | Array<{ path: string; content: string }>,
): Map<string, string> {
  const map = new Map<string, string>();
  const entries =
    inputFiles instanceof Map
      ? Array.from(inputFiles.entries())
      : inputFiles.map((f) => [f.path, f.content] as const);

  for (const [rawPath, content] of entries) {
    const normalized = normalizePath(rawPath);
    if (shouldIgnoreForFrontendBuild(normalized)) {
      continue;
    }
    map.set(normalized, content);
  }
  return map;
}

function detectFrontendRoot(
  fileMap: Map<string, string>,
  entryFile: string,
  backendStack: BackendStack,
): string {
  const normalizedEntry = normalizePath(entryFile);
  if (normalizedEntry.startsWith('frontend/')) {
    return 'frontend/';
  }
  if (backendStack !== 'none') {
    for (const key of fileMap.keys()) {
      if (key.startsWith('frontend/')) {
        return 'frontend/';
      }
    }
  }
  return '';
}

function resolveVirtualPath(fileMap: Map<string, string>, candidateBase: string): string | null {
  const normalized = normalizePath(candidateBase);
  if (fileMap.has(normalized)) {
    return normalized;
  }

  const extensions = [
    '.tsx',
    '.ts',
    '.jsx',
    '.js',
    '.mjs',
    '.vue',
    '.css',
    '.json',
    '/index.tsx',
    '/index.ts',
    '/index.jsx',
    '/index.js',
    '/index.vue',
  ];

  for (const ext of extensions) {
    const withExt = `${normalized}${ext}`;
    if (fileMap.has(withExt)) {
      return withExt;
    }
  }
  return null;
}

function resolveEntryPath(
  fileMap: Map<string, string>,
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  requestedEntry?: string | null,
): string | null {
  const candidates: string[] = [];
  if (requestedEntry && requestedEntry.trim()) {
    candidates.push(normalizePath(requestedEntry));
  }
  candidates.push(normalizePath(getDefaultEntryFile(frontendStack, backendStack)));

  if (frontendStack === 'html') {
    candidates.push('index.html', 'frontend/index.html');
  } else if (frontendStack === 'vue-ts') {
    candidates.push(
      'src/App.ts',
      'frontend/src/App.ts',
      'src/App.vue',
      'frontend/src/App.vue',
      'src/main.ts',
      'frontend/src/main.ts',
    );
  } else {
    candidates.push(
      'src/App.tsx',
      'frontend/src/App.tsx',
      'src/App.jsx',
      'frontend/src/App.jsx',
      'src/main.tsx',
      'frontend/src/main.tsx',
      'src/main.jsx',
      'frontend/src/main.jsx',
    );
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    const hit = resolveVirtualPath(fileMap, candidate);
    if (hit) {
      return hit;
    }
  }

  for (const key of fileMap.keys()) {
    if (frontendStack === 'html' && key.toLowerCase().endsWith('.html')) {
      return key;
    }
    if (frontendStack !== 'html' && /\.(tsx|ts|jsx|js|mjs|vue)$/i.test(key)) {
      return key;
    }
  }

  return null;
}

function getLoaderFromPath(filePath: string): esbuild.Loader {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts')) return 'ts';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.json')) return 'json';
  return 'js';
}

/**
 * 轻量 .vue 单文件组件切片容错：与前端离线沙箱保持同源解析逻辑，避免合法 Vue SFC 误报。
 */
function transformVueSfc(
  source: string,
  filePath: string,
): { code: string; loader: esbuild.Loader } {
  const templateMatch = /<template[^>]*>([\s\S]*?)<\/template>/i.exec(source);
  const scriptMatch = /<script([^>]*)>([\s\S]*?)<\/script>/i.exec(source);
  const templateHtml = templateMatch?.[1]?.trim() ?? '';

  if (!scriptMatch) {
    return {
      code: `export default { template: ${JSON.stringify(templateHtml)} };`,
      loader: 'js',
    };
  }

  const attrs = scriptMatch[1] ?? '';
  const scriptBody = scriptMatch[2] ?? '';
  const isTs = /\blang\s*=\s*["']ts["']/i.test(attrs) || filePath.endsWith('.ts');
  const isSetup = /\bsetup\b/i.test(attrs);
  const loader: esbuild.Loader = isTs ? 'ts' : 'js';

  if (isSetup) {
    const lines = scriptBody.split('\n');
    const importLines: string[] = [];
    const bodyLines: string[] = [];

    for (const line of lines) {
      if (/^\s*import\s+/.test(line)) {
        importLines.push(line);
      } else {
        bodyLines.push(line);
      }
    }

    const setupBody = bodyLines.join('\n');
    const bindings = new Set<string>();
    const declRegex =
      /(?:^|\n)\s*(?:const|let|var|function|async\s+function)\s+([A-Za-z_$][\w$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = declRegex.exec(setupBody)) !== null) {
      if (m[1]) bindings.add(m[1]);
    }
    const destructRegex = /(?:^|\n)\s*(?:const|let|var)\s*\{([^}]+)\}\s*=/g;
    while ((m = destructRegex.exec(setupBody)) !== null) {
      const inner = m[1] ?? '';
      for (const item of inner.split(',')) {
        const clean = item.split(':').pop()?.split('=')[0]?.trim();
        if (clean && /^[A-Za-z_$][\w$]*$/.test(clean)) {
          bindings.add(clean);
        }
      }
    }

    const returnObj = Array.from(bindings).join(', ');
    const code = [
      ...importLines,
      `export default {`,
      `  template: ${JSON.stringify(templateHtml)},`,
      `  setup() {`,
      setupBody,
      `    return { ${returnObj} };`,
      `  }`,
      `};`,
    ].join('\n');
    return { code, loader };
  }

  if (/\bexport\s+default\b/.test(scriptBody)) {
    const rewritten = scriptBody.replace(/\bexport\s+default\b/, 'const __snap_sfc_raw__ =');
    const code = [
      rewritten,
      `const __snap_sfc__ = (typeof __snap_sfc_raw__ === 'object' && __snap_sfc_raw__ !== null) ? __snap_sfc_raw__ : {};`,
      templateHtml ? `__snap_sfc__.template = ${JSON.stringify(templateHtml)};` : '',
      `export default __snap_sfc__;`,
    ].join('\n');
    return { code, loader };
  }

  return {
    code: `${scriptBody}\nexport default { template: ${JSON.stringify(templateHtml)} };`,
    loader,
  };
}

function formatEsbuildMessage(msg: esbuild.Message): string {
  const loc = msg.location
    ? `[${msg.location.file}:${msg.location.line}:${msg.location.column}] `
    : '';
  const preview = msg.location?.lineText ? ` | ${msg.location.lineText.trim().slice(0, 120)}` : '';
  return `${loc}${msg.text}${preview}`;
}

async function verifyHtmlStack(
  fileMap: Map<string, string>,
  entryPath: string,
  startTime: number,
): Promise<VerifyBuildResult> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const rawHtml = fileMap.get(entryPath) ?? '';
  if (!rawHtml.trim()) {
    errors.push(`入口 HTML 文件 ${entryPath} 内容为空`);
  }

  const entryDir = dirname(entryPath);

  // 1. 校验相对路径 <link rel="stylesheet" href="...">
  const linkRegex = /<link\b([^>]*?)href=["']([^"']+)["']([^>]*?)>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(rawHtml)) !== null) {
    const attrs = `${linkMatch[1] ?? ''} ${linkMatch[3] ?? ''}`;
    const href = (linkMatch[2] ?? '').trim();
    if (!/rel=["']stylesheet["']/i.test(attrs)) continue;
    if (!href || /^(?:https?:|data:|\/\/|#)/i.test(href)) continue;
    const targetPath = joinPath(entryDir, href);
    if (!fileMap.has(targetPath)) {
      errors.push(`${entryPath} 引用的样式文件不存在：${href}（期望路径：${targetPath}）`);
    }
  }

  // 2. 校验相对路径 <script src="...">
  const scriptSrcRegex = /<script\b([^>]*?)src=["']([^"']+)["']([^>]*?)>/gi;
  let scriptSrcMatch: RegExpExecArray | null;
  while ((scriptSrcMatch = scriptSrcRegex.exec(rawHtml)) !== null) {
    const src = (scriptSrcMatch[2] ?? '').trim();
    if (!src || /^(?:https?:|data:|\/\/)/i.test(src)) continue;
    const targetPath = joinPath(entryDir, src);
    if (!fileMap.has(targetPath)) {
      errors.push(`${entryPath} 引用的脚本文件不存在：${src}（期望路径：${targetPath}）`);
    }
  }

  // 3. 对入口 HTML 内的可执行内联 <script> 做语法预检
  const inlineScriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let inlineIdx = 0;
  let inlineMatch: RegExpExecArray | null;
  while ((inlineMatch = inlineScriptRegex.exec(rawHtml)) !== null) {
    const attrs = inlineMatch[1] ?? '';
    const body = inlineMatch[2] ?? '';
    if (/\bsrc\s*=/i.test(attrs) || !body.trim()) continue;
    const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const scriptType = typeMatch?.[1]?.trim().toLowerCase() ?? '';
    if (
      scriptType &&
      scriptType !== 'text/javascript' &&
      scriptType !== 'application/javascript' &&
      scriptType !== 'module'
    ) {
      continue;
    }
    inlineIdx += 1;
    try {
      const res = await esbuild.transform(body, {
        loader: 'js',
        target: 'es2022',
        sourcefile: `${entryPath}#inline-script-${inlineIdx}.js`,
      });
      for (const w of res.warnings) {
        warnings.push(formatEsbuildMessage(w));
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'errors' in err) {
        const failure = err as esbuild.TransformFailure;
        for (const e of failure.errors) {
          errors.push(formatEsbuildMessage(e));
        }
      } else {
        errors.push(`${entryPath} 内联脚本语法错误：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // 4. 对所有前端 .js / .mjs 文件执行 esbuild.transform 语法检查
  for (const [filePath, content] of fileMap.entries()) {
    if (!/\.(?:js|mjs)$/i.test(filePath)) {
      continue;
    }
    try {
      const res = await esbuild.transform(content, {
        loader: 'js',
        target: 'es2022',
        sourcefile: filePath,
      });
      for (const w of res.warnings) {
        warnings.push(formatEsbuildMessage(w));
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'errors' in err) {
        const failure = err as esbuild.TransformFailure;
        for (const e of failure.errors) {
          errors.push(formatEsbuildMessage(e));
        }
      } else {
        errors.push(`${filePath} 语法错误：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    entryFile: entryPath,
    durationMs: Date.now() - startTime,
  };
}

/**
 * 服务端零磁盘写入 esbuild 预检：对齐离线沙箱白名单与模块解析规则，提前拦截语法/导入错误。
 */
export async function verifyBuild(input: VerifyBuildInput): Promise<VerifyBuildResult> {
  const startTime = Date.now();
  const fileMap = buildFrontendFileMap(input.files);

  if (fileMap.size === 0) {
    return {
      ok: false,
      errors: ['工作区中没有任何可供前端编译预览的文件'],
      warnings: [],
      entryFile: '',
      durationMs: Date.now() - startTime,
    };
  }

  const resolvedEntry = resolveEntryPath(
    fileMap,
    input.frontendStack,
    input.backendStack,
    input.entryFile,
  );

  if (!resolvedEntry) {
    const expected = input.entryFile || getDefaultEntryFile(input.frontendStack, input.backendStack);
    return {
      ok: false,
      errors: [`未找到可执行的前端入口文件（期望：${expected}）`],
      warnings: [],
      entryFile: '',
      durationMs: Date.now() - startTime,
    };
  }

  if (input.frontendStack === 'html') {
    return verifyHtmlStack(fileMap, resolvedEntry, startTime);
  }

  const frontendRoot = detectFrontendRoot(fileMap, resolvedEntry, input.backendStack);
  const warnings: string[] = [];
  const virtualEntryId =
    input.frontendStack === 'vue-ts' ? 'snap-verify:entry.ts' : 'snap-verify:entry.tsx';

  // 通过动态对象拷贝读取导出，避免仅写 default 导出时 esbuild 发出静态属性缺失噪声告警
  const bootstrapSource =
    input.frontendStack === 'vue-ts'
      ? `import { createApp } from 'vue';
import * as UserModule from ${JSON.stringify(`./${resolvedEntry}`)};
const mod = Object.assign({}, UserModule) as Record<string, unknown>;
const App = mod['default'] || mod['App'] || Object.values(mod)[0];
if (App) createApp(App as never);`
      : `import React from 'react';
import { createRoot } from 'react-dom/client';
import * as UserModule from ${JSON.stringify(`./${resolvedEntry}`)};
const mod = Object.assign({}, UserModule) as Record<string, unknown>;
const App = mod['default'] || mod['App'] || Object.values(mod)[0];
if (App && typeof document !== 'undefined') {
  createRoot(document.createElement('div')).render(React.createElement(App as never));
}`;

  const virtualFsPlugin: esbuild.Plugin = {
    name: 'snap-server-verify-vfs',
    setup(build) {
      build.onResolve({ filter: /^snap-verify:/ }, (args) => ({
        path: args.path,
        namespace: 'snap-verify-entry',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-verify-entry' }, () => ({
        contents: bootstrapSource,
        loader: input.frontendStack === 'vue-ts' ? 'ts' : 'tsx',
        resolveDir: '/',
      }));

      build.onResolve({ filter: /.*/ }, (args) => {
        const specifier = args.path;

        if (VENDOR_SET.has(specifier)) {
          return {
            path: specifier,
            namespace: 'snap-vendor',
          };
        }

        if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
          const baseDir =
            args.namespace === 'snap-verify-entry' || !args.importer
              ? ''
              : dirname(normalizePath(args.importer));
          const candidate = specifier.startsWith('/')
            ? normalizePath(specifier)
            : joinPath(baseDir, specifier);
          const resolved = resolveVirtualPath(fileMap, candidate);
          if (resolved) {
            return {
              path: resolved,
              namespace: 'snap-vfs',
            };
          }
          return {
            errors: [
              {
                text: `无法在虚拟工作区中找到模块 "${specifier}"（查找路径：${candidate}）`,
              },
            ],
          };
        }

        if (specifier.startsWith('@/')) {
          const subPath = specifier.slice(2);
          const primaryCandidate = `${frontendRoot}src/${subPath}`;
          const resolved =
            resolveVirtualPath(fileMap, primaryCandidate) ??
            resolveVirtualPath(fileMap, `src/${subPath}`) ??
            resolveVirtualPath(fileMap, `${frontendRoot}${subPath}`);
          if (resolved) {
            return {
              path: resolved,
              namespace: 'snap-vfs',
            };
          }
          return {
            errors: [
              {
                text: `无法解析别名路径 "${specifier}"（已尝试 ${primaryCandidate}）`,
              },
            ],
          };
        }

        return {
          errors: [
            {
              text: `离线沙箱不支持外部依赖包 "${specifier}"。允许的白名单依赖仅包含：${SANDBOX_VENDOR_PACKAGES.join(', ')}`,
            },
          ],
        };
      });

      // 使用 CommonJS stub 兼容默认导出与任意具名导入，避免白名单依赖误报导出错误
      build.onLoad({ filter: /.*/, namespace: 'snap-vendor' }, (args) => ({
        contents: `module.exports = globalThis.__SNAP_VENDOR__?.[${JSON.stringify(args.path)}] ?? {};`,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-vfs' }, (args) => {
        const filePath = args.path;
        const source = fileMap.get(filePath);
        if (source === undefined) {
          return {
            errors: [{ text: `虚拟文件不存在：${filePath}` }],
          };
        }

        const lower = filePath.toLowerCase();
        if (lower.endsWith('.css')) {
          return { contents: '', loader: 'js' };
        }
        if (lower.endsWith('.json')) {
          return { contents: source, loader: 'json' };
        }

        if (lower.endsWith('.vue')) {
          const sfc = transformVueSfc(source, filePath);
          return {
            contents: sfc.code,
            loader: sfc.loader,
            resolveDir: `/${dirname(filePath)}`,
          };
        }

        return {
          contents: source,
          loader: getLoaderFromPath(filePath),
          resolveDir: `/${dirname(filePath)}`,
        };
      });
    },
  };

  try {
    const result = await esbuild.build({
      entryPoints: [virtualEntryId],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      jsx: 'automatic',
      logLevel: 'silent',
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      plugins: [virtualFsPlugin],
    });

    for (const w of result.warnings) {
      warnings.push(formatEsbuildMessage(w));
    }

    return {
      ok: true,
      errors: [],
      warnings,
      entryFile: resolvedEntry,
      durationMs: Date.now() - startTime,
    };
  } catch (err) {
    const errors: string[] = [];
    if (err && typeof err === 'object' && 'errors' in err) {
      const failure = err as esbuild.BuildFailure;
      for (const item of failure.errors) {
        errors.push(formatEsbuildMessage(item));
      }
      for (const w of failure.warnings ?? []) {
        warnings.push(formatEsbuildMessage(w));
      }
    } else {
      errors.push(err instanceof Error ? err.message : String(err));
    }

    return {
      ok: false,
      errors: errors.length > 0 ? errors : ['esbuild 编译预检失败'],
      warnings,
      entryFile: resolvedEntry,
      durationMs: Date.now() - startTime,
    };
  }
}

export async function stopVerifyBuildService(): Promise<void> {
  try {
    await esbuild.stop();
  } catch {
    // 兼容未启动子进程或重复停止的场景
  }
}
