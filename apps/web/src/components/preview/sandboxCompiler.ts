import type * as esbuild from 'esbuild-wasm';
import {
  getDefaultEntryFile,
  SANDBOX_VENDOR_PACKAGES,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import { getEsbuild } from './esbuildClient';
import { injectLoopGuard } from './loopGuard';

export { SANDBOX_VENDOR_PACKAGES };

const VENDOR_SET = new Set<string>(SANDBOX_VENDOR_PACKAGES);

export interface SandboxVirtualFile {
  path: string;
  content: string;
}

export interface SandboxCompileInput {
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  files: SandboxVirtualFile[];
  renderToken: string;
  theme?: 'dark' | 'light';
}

export interface SandboxCompileResult {
  srcdoc: string;
  warnings: string[];
}

function normalizePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function dirname(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function joinPath(baseDir: string, relativePath: string): string {
  const parts = (baseDir ? `${baseDir}/${relativePath}` : relativePath).split('/');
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

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

const VIRTUAL_ASSET_URL_RE =
  /\/__snap_asset__\/([a-zA-Z0-9_-]+)\/([0-9a-f]{32}\.[a-z0-9]{2,6})/gi;

/**
 * 将代码/HTML/CSS 中的虚拟图片素材路径 /__snap_asset__/<id>/<sig>.<ext>
 * 重写为带宿主绝对源的签名资源端点，确保无 Cookie 的隔离 srcdoc iframe 与公开分享页都能加载真实上传原图。
 */
function rewriteVirtualAssetUrls(source: string, origin: string): string {
  if (!source.includes('/__snap_asset__/')) {
    return source;
  }
  const safeOrigin = origin && origin !== 'null' ? origin.replace(/\/+$/, '') : '';
  return source.replace(VIRTUAL_ASSET_URL_RE, `${safeOrigin}/api/public/assets/$1/$2`);
}

function sanitizeUserCss(css: string): { plainCss: string; tailwindCss: string } {
  // 剔除需要外网或本地包解析的 @import 与旧版 @tailwind 指令，防止 @tailwindcss/browser 报错
  const cleaned = css
    .replace(/@import\s+(?:url\([^)]*\)|["'][^"']+["'])[^;]*;?/gi, '')
    .replace(/@tailwind\s+(?:base|components|utilities)\s*;?/gi, '')
    .trim();

  if (!cleaned) {
    return { plainCss: '', tailwindCss: '' };
  }

  if (/@apply\b|@theme\b|@utility\b|@variant\b/.test(cleaned)) {
    return { plainCss: '', tailwindCss: cleaned };
  }
  return { plainCss: cleaned, tailwindCss: '' };
}

function buildCspContent(origin: string, allowEval: boolean): string {
  const scriptSrc = allowEval
    ? `'unsafe-inline' 'unsafe-eval' ${origin}/sandbox/`
    : `'unsafe-inline' ${origin}/sandbox/`;

  return [
    `default-src 'none'`,
    `script-src ${scriptSrc}`,
    `style-src 'unsafe-inline'`,
    `img-src * data: blob:`,
    `font-src data: ${origin}/sandbox/`,
    `connect-src 'none'`,
  ].join('; ');
}

/**
 * 注入到隔离 iframe 内的通信桥与错误捕获脚本。
 * 每帧携带随机 renderToken，宿主严格校验 event.source 与 renderToken 后才采信。
 */
function buildBridgeScript(renderToken: string, hostOrigin: string): string {
  const safeOrigin = hostOrigin && hostOrigin !== 'null' ? hostOrigin : '*';
  return `
(function() {
  var TOKEN = ${JSON.stringify(renderToken)};
  var TARGET_ORIGIN = ${JSON.stringify(safeOrigin)};
  var consoleCount = 0;

  function post(type, payload) {
    try {
      window.parent.postMessage({
        source: 'snapbuild-sandbox',
        renderToken: TOKEN,
        type: type,
        payload: payload
      }, TARGET_ORIGIN);
    } catch (_) {}
  }

  function formatError(err, fallbackMsg) {
    if (!err) return { message: fallbackMsg || '未知运行时错误', stack: '' };
    if (typeof err === 'string') return { message: err, stack: '' };
    return {
      message: String(err.message || fallbackMsg || '未知运行时错误'),
      stack: err.stack ? String(err.stack) : ''
    };
  }

  window.__SNAP_REPORT_READY__ = function() {
    post('ready', { timestamp: Date.now() });
  };

  window.__SNAP_REPORT_ERROR__ = function(err) {
    post('runtime_error', formatError(err));
  };

  window.addEventListener('error', function(event) {
    if (event.error) {
      post('runtime_error', formatError(event.error, event.message));
    } else {
      var loc = event.filename ? (' (' + event.filename + ':' + event.lineno + ':' + event.colno + ')') : '';
      post('runtime_error', {
        message: String(event.message || '脚本执行异常') + loc,
        stack: ''
      });
    }
  });

  window.addEventListener('unhandledrejection', function(event) {
    post('runtime_error', formatError(event.reason, '未处理的 Promise 异常'));
  });

  ['log', 'warn', 'error'].forEach(function(level) {
    var orig = console[level];
    if (typeof orig !== 'function') return;
    console[level] = function() {
      try {
        if (consoleCount < 80) {
          consoleCount++;
          var args = Array.prototype.slice.call(arguments, 0, 5).map(function(arg) {
            if (typeof arg === 'string') return arg.slice(0, 300);
            try { return JSON.stringify(arg).slice(0, 300); } catch (_) { return String(arg).slice(0, 300); }
          });
          post('console', { level: level, args: args });
        }
      } catch (_) {}
      return orig.apply(console, arguments);
    };
  });
})();
`.trim();
}

function buildFrontendFileMap(files: SandboxVirtualFile[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!normalized || normalized.startsWith('backend/')) continue;
    map.set(normalized, file.content);
  }
  return map;
}

function detectFrontendRoot(
  fileMap: Map<string, string>,
  entryFile: string,
  backendStack: BackendStack,
): string {
  const normalizedEntry = normalizePath(entryFile);
  if (normalizedEntry.startsWith('frontend/')) return 'frontend/';
  if (backendStack !== 'none') {
    for (const key of fileMap.keys()) {
      if (key.startsWith('frontend/')) return 'frontend/';
    }
  }
  return '';
}

function resolveVirtualPath(
  fileMap: Map<string, string>,
  candidateBase: string,
): string | null {
  const normalized = normalizePath(candidateBase);
  if (fileMap.has(normalized)) return normalized;

  const extensions = [
    '.tsx',
    '.ts',
    '.jsx',
    '.js',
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
    if (fileMap.has(withExt)) return withExt;
  }

  return null;
}

function resolveEntryPath(
  fileMap: Map<string, string>,
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  entryFile: string,
): string | null {
  const candidates = [
    normalizePath(entryFile),
    normalizePath(getDefaultEntryFile(frontendStack, backendStack)),
  ];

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
    );
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    const hit = resolveVirtualPath(fileMap, candidate);
    if (hit) return hit;
  }

  // 兜底：返回第一个符合语言栈的前端文件
  for (const key of fileMap.keys()) {
    if (frontendStack === 'html' && key.endsWith('.html')) return key;
    if (frontendStack !== 'html' && /\.(tsx|ts|jsx|js|vue)$/i.test(key)) return key;
  }

  return null;
}

/**
 * 轻量 .vue 单文件组件切片器兜底：提取 <template> / <script> / <style>，
 * 支持 Options/Composition API 的 export default 以及常见的 <script setup> 顶层绑定暴露。
 */
function transformVueSfc(
  source: string,
  filePath: string,
  collectedCss: Map<string, string>,
): { code: string; loader: esbuild.Loader } {
  const templateMatch = /<template[^>]*>([\s\S]*?)<\/template>/i.exec(source);
  const scriptMatch = /<script([^>]*)>([\s\S]*?)<\/script>/i.exec(source);
  const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;

  let styleIdx = 0;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = styleRegex.exec(source)) !== null) {
    const css = styleMatch[1]?.trim();
    if (css) {
      collectedCss.set(`${filePath}#style-${styleIdx++}`, css);
    }
  }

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

  // 标准 <script>：重写 export default 以附加 template 属性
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

function compileHtmlStack(
  fileMap: Map<string, string>,
  entryPath: string,
  origin: string,
  renderToken: string,
  theme: 'dark' | 'light',
): SandboxCompileResult {
  const warnings: string[] = [];
  const rawHtml = fileMap.get(entryPath) ?? '';
  const entryDir = dirname(entryPath);
  const tailwindUrl = `${origin}/sandbox/tailwindcss-browser.js`;
  const csp = buildCspContent(origin, false);
  const bridgeScript = buildBridgeScript(renderToken, origin);

  let html = rawHtml;

  // 移除可能触发 CSP 报错的外网 CDN 脚本（如 cdn.tailwindcss.com）
  html = html.replace(
    /<script[^>]+src=["']https?:\/\/cdn\.tailwindcss\.com[^"']*["'][^>]*>\s*<\/script>/gi,
    '',
  );

  // 内联相对路径样式表 <link rel="stylesheet" href="...">
  html = html.replace(
    /<link\b([^>]*?)href=["']([^"']+)["']([^>]*?)>/gi,
    (full, before: string, href: string, after: string) => {
      const combinedAttrs = `${before} ${after}`;
      if (!/rel=["']stylesheet["']/i.test(combinedAttrs)) return full;
      if (/^(?:https?:|data:|\/\/)/i.test(href)) return full;
      const targetPath = joinPath(entryDir, href);
      const cssContent = fileMap.get(targetPath);
      if (cssContent === undefined) {
        warnings.push(`未找到本地样式文件：${href}`);
        return full;
      }
      const { plainCss, tailwindCss } = sanitizeUserCss(cssContent);
      const tags: string[] = [];
      if (plainCss) tags.push(`<style>${escapeInlineStyle(plainCss)}</style>`);
      if (tailwindCss) {
        tags.push(`<style type="text/tailwindcss">${escapeInlineStyle(tailwindCss)}</style>`);
      }
      return tags.join('\n');
    },
  );

  // 先为页面原本的无 src 内联 JS 脚本注入死循环保护（跳过 JSON/模板等非可执行类型）
  html = html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (full, attrs: string, body: string) => {
      if (/\bsrc\s*=/i.test(attrs)) return full;
      const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const scriptType = typeMatch?.[1]?.trim().toLowerCase() ?? '';
      if (
        scriptType &&
        scriptType !== 'text/javascript' &&
        scriptType !== 'application/javascript' &&
        scriptType !== 'module'
      ) {
        return full;
      }
      if (!body.trim()) return full;
      const guarded = injectLoopGuard(body);
      return `<script${attrs}>${escapeInlineScript(guarded)}</script>`;
    },
  );

  // 内联相对路径脚本 <script src="..."></script>，保留 defer 执行时机并注入死循环保护
  html = html.replace(
    /<script\b([^>]*?)src=["']([^"']+)["']([^>]*?)>\s*<\/script>/gi,
    (full, before: string, src: string, after: string) => {
      if (/^(?:https?:|data:|\/\/)/i.test(src)) return full;
      const targetPath = joinPath(entryDir, src);
      const jsContent = fileMap.get(targetPath);
      if (jsContent === undefined) {
        warnings.push(`未找到本地脚本文件：${src}`);
        return full;
      }
      const combinedAttrs = `${before} ${after}`;
      const isModule = /\btype\s*=\s*["']module["']/i.test(combinedAttrs);
      const hasDefer = /\bdefer\b/i.test(combinedAttrs);
      const guarded = injectLoopGuard(jsContent);
      const wrapped =
        hasDefer && !isModule
          ? `window.addEventListener('DOMContentLoaded', function() {\n${guarded}\n});`
          : guarded;
      return `<script${isModule ? ' type="module"' : ''}>${escapeInlineScript(wrapped)}</script>`;
    },
  );

  // 若用户存在未显式引用的同目录 styles.css / style.css，自动兜底注入
  const headInject = [
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    `<script>${escapeInlineScript(bridgeScript)}</script>`,
    `<script src="${tailwindUrl}"></script>`,
  ].join('\n');

  const readyScript = `<script>
(function() {
  function fireReady() { if (window.__SNAP_REPORT_READY__) window.__SNAP_REPORT_READY__(); }
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    requestAnimationFrame(fireReady);
  } else {
    window.addEventListener('DOMContentLoaded', function() { requestAnimationFrame(fireReady); });
  }
})();
</script>`;

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (tag) => `${tag}\n${headInject}`);
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(/<html[^>]*>/i, (tag) => `${tag}\n<head>\n${headInject}\n</head>`);
  } else {
    html = `<!doctype html>
<html lang="zh-CN" class="${theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${headInject}
</head>
<body>
${html}
</body>
</html>`;
  }

  if (/<\/body>/i.test(html)) {
    html = html.replace(/<\/body>/i, `${readyScript}\n</body>`);
  } else {
    html = `${html}\n${readyScript}`;
  }

  return { srcdoc: rewriteVirtualAssetUrls(html, origin), warnings };
}

function getLoaderFromPath(filePath: string): esbuild.Loader {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts')) return 'ts';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.json')) return 'json';
  return 'js';
}

function buildReactBootstrapSource(entryFilePath: string): string {
  return `
import React from 'react';
import { createRoot } from 'react-dom/client';
import * as UserModule from ${JSON.stringify(entryFilePath)};

const UserApp =
  UserModule.default ||
  UserModule.App ||
  Object.values(UserModule).find((v) => typeof v === 'function');

class SnapErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    if (typeof window.__SNAP_REPORT_ERROR__ === 'function') {
      window.__SNAP_REPORT_ERROR__(error);
    }
  }
  render() {
    if (this.state.error) {
      return React.createElement(
        'div',
        {
          style: {
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            color: '#ef4444',
            fontSize: '13px',
          },
        },
        '组件渲染发生异常，请查看右侧诊断面板。'
      );
    }
    return this.props.children;
  }
}

if (!UserApp) {
  throw new Error('未在入口文件 ${entryFilePath} 中找到默认导出的 React 组件');
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('沙箱挂载容器 #root 不存在');
}

const root = createRoot(container);
root.render(
  React.createElement(
    SnapErrorBoundary,
    null,
    React.createElement(UserApp)
  )
);

requestAnimationFrame(() => {
  if (typeof window.__SNAP_REPORT_READY__ === 'function') {
    window.__SNAP_REPORT_READY__();
  }
});
`.trim();
}

function buildVueBootstrapSource(entryFilePath: string): string {
  return `
import { createApp } from 'vue';
import * as UserModule from ${JSON.stringify(entryFilePath)};

const UserApp =
  UserModule.default ||
  UserModule.App ||
  Object.values(UserModule).find((v) => v && (typeof v === 'object' || typeof v === 'function'));

if (!UserApp) {
  throw new Error('未在入口文件 ${entryFilePath} 中找到默认导出的 Vue 组件');
}

const app = createApp(UserApp);
app.config.errorHandler = (err) => {
  if (typeof window.__SNAP_REPORT_ERROR__ === 'function') {
    window.__SNAP_REPORT_ERROR__(err);
  }
};

const container = document.getElementById('root');
if (!container) {
  throw new Error('沙箱挂载容器 #root 不存在');
}

app.mount(container);

requestAnimationFrame(() => {
  if (typeof window.__SNAP_REPORT_READY__ === 'function') {
    window.__SNAP_REPORT_READY__();
  }
});
`.trim();
}

function formatEsbuildError(err: unknown): Error {
  if (err && typeof err === 'object' && 'errors' in err) {
    const buildFailure = err as esbuild.BuildFailure;
    if (Array.isArray(buildFailure.errors) && buildFailure.errors.length > 0) {
      const first = buildFailure.errors[0];
      const loc = first.location
        ? `${first.location.file}:${first.location.line}:${first.location.column}`
        : '';
      const summary = loc ? `${first.text} (${loc})` : first.text;
      const details = buildFailure.errors
        .map((item) => {
          const itemLoc = item.location
            ? `[${item.location.file}:${item.location.line}:${item.location.column}] `
            : '';
          const linePreview = item.location?.lineText ? `\n  > ${item.location.lineText}` : '';
          return `${itemLoc}${item.text}${linePreview}`;
        })
        .join('\n\n');
      const error = new Error(summary);
      error.stack = details;
      return error;
    }
  }
  return err instanceof Error ? err : new Error(String(err));
}

export async function compileSandboxHtml(
  input: SandboxCompileInput,
): Promise<SandboxCompileResult> {
  const { frontendStack, backendStack, entryFile, files, renderToken, theme = 'dark' } = input;
  const origin = window.location.origin;
  const fileMap = buildFrontendFileMap(files);

  if (fileMap.size === 0) {
    throw new Error('当前版本没有可供预览的前端文件');
  }

  const resolvedEntry = resolveEntryPath(fileMap, frontendStack, backendStack, entryFile);
  if (!resolvedEntry) {
    throw new Error(`未找到可执行的入口文件（期望：${entryFile}）`);
  }

  if (frontendStack === 'html') {
    return compileHtmlStack(fileMap, resolvedEntry, origin, renderToken, theme);
  }

  const esbuildApi = await getEsbuild();
  const frontendRoot = detectFrontendRoot(fileMap, resolvedEntry, backendStack);
  const collectedCss = new Map<string, string>();
  const warnings: string[] = [];

  const virtualEntryId = frontendStack === 'vue-ts' ? 'snap-entry:main.ts' : 'snap-entry:main.tsx';
  const bootstrapCode =
    frontendStack === 'vue-ts'
      ? buildVueBootstrapSource(`./${resolvedEntry}`)
      : buildReactBootstrapSource(`./${resolvedEntry}`);

  const virtualFsPlugin: esbuild.Plugin = {
    name: 'snap-virtual-fs',
    setup(build) {
      // 1. 虚拟引导入口
      build.onResolve({ filter: /^snap-entry:/ }, (args) => ({
        path: args.path,
        namespace: 'snap-entry',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-entry' }, () => ({
        contents: bootstrapCode,
        loader: frontendStack === 'vue-ts' ? 'ts' : 'tsx',
        resolveDir: '/',
      }));

      // 2. 路由全部模块引用：白名单包 / 相对路径 / @/ 别名 / 拒绝未知第三方包
      build.onResolve({ filter: /.*/ }, (args) => {
        const specifier = args.path;

        // 白名单离线包
        if (VENDOR_SET.has(specifier)) {
          return {
            path: specifier,
            namespace: 'snap-vendor',
          };
        }

        // 相对路径或根路径
        if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
          const baseDir =
            args.namespace === 'snap-entry' || !args.importer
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
                text: `无法在虚拟文件系统中找到模块 "${specifier}"（查找路径：${candidate}）`,
              },
            ],
          };
        }

        // @/ 别名映射当前前端根 src/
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

        // 未知第三方依赖：严禁发起外网请求，立即报错并列出白名单便于一键 AI 修复
        return {
          errors: [
            {
              text: `离线沙箱不支持外部依赖包 "${specifier}"。当前内置白名单仅包含：${SANDBOX_VENDOR_PACKAGES.join(', ')}。请移除该依赖或点击「交给 AI 一键修复」。`,
            },
          ],
        };
      });

      // 3. 白名单包从 window.__SNAP_VENDOR__ 同步加载
      build.onLoad({ filter: /.*/, namespace: 'snap-vendor' }, (args) => {
        if (args.path === 'clsx') {
          return {
            contents: `
const m = window.__SNAP_VENDOR__["clsx"];
const fn = (m && (m.clsx || m.default)) || m;
module.exports = fn;
module.exports.clsx = fn;
module.exports.default = fn;
`,
            loader: 'js',
          };
        }

        return {
          contents: `module.exports = window.__SNAP_VENDOR__[${JSON.stringify(args.path)}];`,
          loader: 'js',
        };
      });

      // 4. 加载虚拟文件系统源码：CSS 收集，TS/JSX/Vue 转换并注入死循环保护
      build.onLoad({ filter: /.*/, namespace: 'snap-vfs' }, async (args) => {
        const filePath = args.path;
        const source = fileMap.get(filePath);
        if (source === undefined) {
          return {
            errors: [{ text: `虚拟文件不存在：${filePath}` }],
          };
        }

        if (filePath.toLowerCase().endsWith('.css')) {
          collectedCss.set(filePath, source);
          return {
            contents: '',
            loader: 'js',
          };
        }

        if (filePath.toLowerCase().endsWith('.json')) {
          return {
            contents: source,
            loader: 'json',
          };
        }

        let codeToTransform = source;
        let loader: esbuild.Loader = getLoaderFromPath(filePath);

        if (filePath.toLowerCase().endsWith('.vue')) {
          const sfc = transformVueSfc(source, filePath, collectedCss);
          codeToTransform = sfc.code;
          loader = sfc.loader;
        }

        // 先用 esbuild.transform 剥离 TS 类型与 JSX，再交给 acorn 注入循环计数器
        const transformed = await esbuildApi.transform(codeToTransform, {
          loader,
          jsx: 'automatic',
          target: 'es2022',
          format: 'esm',
          sourcefile: filePath,
        });

        const guardedCode = injectLoopGuard(transformed.code);

        return {
          contents: guardedCode,
          loader: 'js',
          resolveDir: `/${dirname(filePath)}`,
        };
      });
    },
  };

  let bundledCode = '';
  try {
    const result = await esbuildApi.build({
      entryPoints: [virtualEntryId],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      jsx: 'automatic',
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      plugins: [virtualFsPlugin],
    });

    if (result.warnings.length > 0) {
      for (const w of result.warnings) {
        warnings.push(w.text);
      }
    }

    bundledCode = result.outputFiles?.[0]?.text ?? '';
  } catch (err) {
    throw formatEsbuildError(err);
  }

  // 兜底收集前端根目录下可能未显式 import 的主样式文件
  for (const fallbackCssPath of [
    `${frontendRoot}src/index.css`,
    `${frontendRoot}src/styles.css`,
    `${frontendRoot}src/App.css`,
  ]) {
    const normalizedCss = normalizePath(fallbackCssPath);
    if (fileMap.has(normalizedCss) && !collectedCss.has(normalizedCss)) {
      collectedCss.set(normalizedCss, fileMap.get(normalizedCss)!);
    }
  }

  const plainStyles: string[] = [];
  const tailwindStyles: string[] = [];
  for (const cssContent of collectedCss.values()) {
    const { plainCss, tailwindCss } = sanitizeUserCss(cssContent);
    if (plainCss) plainStyles.push(plainCss);
    if (tailwindCss) tailwindStyles.push(tailwindCss);
  }

  // 隔离 srcdoc iframe origin 为 null，必须使用宿主绝对地址加载离线静态资源与签名上传图片素材
  const vendorUrl = `${origin}/sandbox/vendor.js`;
  const tailwindUrl = `${origin}/sandbox/tailwindcss-browser.js`;
  const csp = buildCspContent(origin, frontendStack === 'vue-ts');
  const bridgeScript = buildBridgeScript(renderToken, origin);
  const resolvedPlainCss = rewriteVirtualAssetUrls(plainStyles.join('\n\n'), origin);
  const resolvedTailwindCss = rewriteVirtualAssetUrls(tailwindStyles.join('\n\n'), origin);
  const resolvedBundledCode = rewriteVirtualAssetUrls(bundledCode, origin);

  const srcdoc = `<!doctype html>
<html lang="zh-CN" class="${theme}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <style>
    html, body, #root { margin: 0; padding: 0; min-height: 100%; }
  </style>
  ${resolvedPlainCss ? `<style>${escapeInlineStyle(resolvedPlainCss)}</style>` : ''}
  ${
    resolvedTailwindCss
      ? `<style type="text/tailwindcss">${escapeInlineStyle(resolvedTailwindCss)}</style>`
      : ''
  }
  <script>${escapeInlineScript(bridgeScript)}</script>
  <script src="${tailwindUrl}"></script>
  <script src="${vendorUrl}"></script>
</head>
<body>
  <div id="root"></div>
  <script>${escapeInlineScript(resolvedBundledCode)}</script>
</body>
</html>`;

  return { srcdoc, warnings };
}
