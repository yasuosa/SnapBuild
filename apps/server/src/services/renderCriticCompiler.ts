import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import {
  SANDBOX_SECONDARY_PACKAGES,
  SANDBOX_VENDOR_PACKAGES,
  getDefaultEntryFile,
  resolveBuiltinUiKitImport,
  transformVueSfc,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import { resolveProjectRoot } from '../utils/paths.js';

const VENDOR_SET = new Set<string>(SANDBOX_VENDOR_PACKAGES);
const SECONDARY_SET = new Set<string>(SANDBOX_SECONDARY_PACKAGES);

const LATIN_UNICODE_RANGE =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

const BUNDLED_LATIN_FONTS: Array<{
  file: string;
  weight: string;
  style: 'normal' | 'italic';
  families: string[];
}> = [
  {
    file: 'plus-jakarta-sans.woff2',
    weight: '200 800',
    style: 'normal',
    families: [
      'Plus Jakarta Sans',
      'Inter',
      'DM Sans',
      'Manrope',
      'Geist',
      'Geist Sans',
      'Satoshi',
      'General Sans',
      'Outfit',
      'Poppins',
      'Montserrat',
      'Figtree',
      'Work Sans',
      'IBM Plex Sans',
      'Public Sans',
      'Lato',
      'Nunito',
      'Open Sans',
      'Roboto',
      'Source Sans 3',
      'Cabinet Grotesk',
    ],
  },
  {
    file: 'space-grotesk.woff2',
    weight: '300 700',
    style: 'normal',
    families: [
      'Space Grotesk',
      'Syne',
      'Archivo',
      'Bricolage Grotesque',
      'Chakra Petch',
      'Orbitron',
      'Bebas Neue',
      'Oswald',
      'Unbounded',
      'Clash Display',
      'Sora',
    ],
  },
  {
    file: 'instrument-serif.woff2',
    weight: '400',
    style: 'normal',
    families: [
      'Instrument Serif',
      'Cormorant Garamond',
      'Cormorant',
      'Bodoni Moda',
      'DM Serif Display',
      'Fraunces',
    ],
  },
  {
    file: 'instrument-serif-italic.woff2',
    weight: '400',
    style: 'italic',
    families: [
      'Instrument Serif',
      'Cormorant Garamond',
      'Cormorant',
      'Bodoni Moda',
      'DM Serif Display',
      'Fraunces',
    ],
  },
  {
    file: 'playfair-display.woff2',
    weight: '400 900',
    style: 'normal',
    families: [
      'Playfair Display',
      'Newsreader',
      'Lora',
      'Merriweather',
      'Libre Baskerville',
      'Source Serif 4',
      'Crimson Pro',
      'EB Garamond',
      'Spectral',
      'Bitter',
    ],
  },
  {
    file: 'playfair-display-italic.woff2',
    weight: '400 900',
    style: 'italic',
    families: [
      'Playfair Display',
      'Newsreader',
      'Lora',
      'Merriweather',
      'Libre Baskerville',
      'Source Serif 4',
      'Crimson Pro',
      'EB Garamond',
      'Spectral',
      'Bitter',
    ],
  },
  {
    file: 'jetbrains-mono.woff2',
    weight: '100 800',
    style: 'normal',
    families: [
      'JetBrains Mono',
      'Fira Code',
      'Geist Mono',
      'IBM Plex Mono',
      'Space Mono',
      'Source Code Pro',
      'Roboto Mono',
      'Cascadia Code',
      'Inconsolata',
      'SF Mono',
    ],
  },
];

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

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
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
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

export function resolveSandboxStaticDir(): string | null {
  const root = resolveProjectRoot();
  const candidates = [
    path.join(root, 'apps', 'web', 'dist', 'sandbox'),
    path.join(root, 'apps', 'web', 'public', 'sandbox'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'vendor.js'))) {
      return dir;
    }
  }
  return null;
}

function buildFontFacesCss(origin: string, enableCjkFonts: boolean): string {
  const safeOrigin = origin.replace(/\/+$/, '');
  const base = `${safeOrigin}/sandbox/fonts`;
  const rules: string[] = [];
  for (const group of BUNDLED_LATIN_FONTS) {
    const url = `${base}/${group.file}`;
    for (const family of group.families) {
      rules.push(
        `@font-face{font-family:"${family}";font-style:${group.style};font-weight:${group.weight};font-display:swap;src:url("${url}") format("woff2");unicode-range:${LATIN_UNICODE_RANGE};}`,
      );
    }
  }
  if (enableCjkFonts) {
    const sandboxDir = resolveSandboxStaticDir();
    if (sandboxDir) {
      const facesPath = path.join(sandboxDir, 'fonts', 'cjk', 'faces.css');
      if (fs.existsSync(facesPath)) {
        try {
          const tpl = fs.readFileSync(facesPath, 'utf8');
          rules.push(tpl.replaceAll('__SNAP_ORIGIN__', safeOrigin));
        } catch {
          // 忽略 CJK 样式模板读取失败，退回拉丁+系统字体
        }
      }
    }
  }
  return rules.join('\n');
}

function buildBaseStyleCss(theme: 'dark' | 'light'): string {
  return `@layer base {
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

  html, body, #root {
    margin: 0;
    padding: 0;
    min-height: 100%;
  }

  html {
    color-scheme: ${theme};
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }

  body {
    font-family: var(--font-sans, "Plus Jakarta Sans", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif);
    background-color: var(--background);
    color: var(--foreground);
  }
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
}`;
}

function buildTailwindConfigCss(): string {
  return `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --font-sans: "Plus Jakarta Sans", "Inter", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --font-serif: "Playfair Display", "Instrument Serif", "Noto Serif SC", "Songti SC", "STSong", Georgia, serif;
  --font-display: "Space Grotesk", "Plus Jakarta Sans", "Noto Sans SC", "PingFang SC", sans-serif;
  --font-editorial: "Instrument Serif", "Playfair Display", "Noto Serif SC", "Songti SC", Georgia, serif;
  --font-mono: "JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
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
}`;
}

const VIRTUAL_ASSET_URL_RE =
  /\/__snap_asset__\/([a-zA-Z0-9_-]+)\/([0-9a-f]{32}\.[a-z0-9]{2,6})/gi;
const PLACEHOLDER_SVG_URL_RE = /(['"(=\s]|^)(\/placeholder\.svg(?:\?[^"'\s)<>\\]*)?)/gi;

function buildPlaceholderDataUri(rawUrl: string, theme: 'dark' | 'light'): string {
  let width = 800;
  let height = 500;
  let label = 'Visual Preview';
  try {
    const parsed = new URL(rawUrl, 'https://placeholder.local');
    const w = Number(parsed.searchParams.get('width') ?? parsed.searchParams.get('w'));
    const h = Number(parsed.searchParams.get('height') ?? parsed.searchParams.get('h'));
    if (Number.isFinite(w) && w >= 40 && w <= 2400) width = Math.round(w);
    if (Number.isFinite(h) && h >= 40 && h <= 2400) height = Math.round(h);
    const rawLabel =
      parsed.searchParams.get('query') ??
      parsed.searchParams.get('label') ??
      parsed.searchParams.get('text') ??
      '';
    if (rawLabel.trim()) {
      label = rawLabel.trim().slice(0, 40).replace(/[<>&"']/g, '');
    }
  } catch {
    // 忽略解析异常，使用默认占位图尺寸
  }
  const bg1 = theme === 'dark' ? '#18181b' : '#f4f4f5';
  const bg2 = theme === 'dark' ? '#09090b' : '#e4e4e7';
  const fg = theme === 'dark' ? '#a1a1aa' : '#52525b';
  const stroke = theme === 'dark' ? '#27272a' : '#d4d4d8';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><rect x="1" y="1" width="${width - 2}" height="${height - 2}" fill="none" stroke="${stroke}" stroke-width="1"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="${fg}" font-family="sans-serif" font-size="${Math.max(14, Math.min(28, Math.round(width / 24)))}">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function rewriteSandboxAssetUrls(source: string, origin: string, theme: 'dark' | 'light'): string {
  const safeOrigin = origin.replace(/\/+$/, '');
  let out = source.includes('/__snap_asset__/')
    ? source.replace(VIRTUAL_ASSET_URL_RE, `${safeOrigin}/api/public/assets/$1/$2`)
    : source;
  if (out.includes('/placeholder.svg')) {
    out = out.replace(PLACEHOLDER_SVG_URL_RE, (_m, prefix: string, url: string) => {
      return `${prefix}${buildPlaceholderDataUri(url, theme)}`;
    });
  }
  return out;
}

function buildCspContent(origin: string, allowEval: boolean): string {
  const scriptSrc = allowEval
    ? `'unsafe-inline' 'unsafe-eval' ${origin}/sandbox/`
    : `'unsafe-inline' ${origin}/sandbox/`;
  return [
    `default-src 'none'`,
    `script-src ${scriptSrc}`,
    `style-src 'unsafe-inline' ${origin}/sandbox/`,
    `img-src * data: blob:`,
    `font-src data: ${origin}/sandbox/`,
    `connect-src 'none'`,
  ].join('; ');
}

function splitTopLevelCss(css: string): string[] {
  const statements: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        const stmt = css.slice(start, i + 1).trim();
        if (stmt) statements.push(stmt);
        start = i + 1;
      }
    } else if (ch === ';' && depth === 0) {
      const stmt = css.slice(start, i + 1).trim();
      if (stmt) statements.push(stmt);
      start = i + 1;
    }
  }
  const tail = css.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

function sanitizeUserCss(css: string): { plainCss: string; tailwindCss: string } {
  const cleaned = css
    .replace(/@import\s+(?:url\([^)]*\)|["'][^"']+["'])[^;]*;?/gi, '')
    .replace(/@tailwind\s+(?:base|components|utilities)\s*;?/gi, '')
    .trim();
  if (!cleaned) return { plainCss: '', tailwindCss: '' };

  const tailwindRe = /@(?:apply|theme|utility|variant|custom-variant)\b/i;
  const resetSelRe = /^(?:html|body|\*|:root|h[1-6]|p|a|ul|ol|li|button|input|textarea|select)\b/i;
  const plainParts: string[] = [];
  const baseLayerRules: string[] = [];
  const tailwindParts: string[] = [];

  for (const stmt of splitTopLevelCss(cleaned)) {
    if (tailwindRe.test(stmt)) {
      tailwindParts.push(stmt);
      continue;
    }
    if (stmt.startsWith('@')) {
      plainParts.push(stmt);
      continue;
    }
    const brace = stmt.indexOf('{');
    if (brace > 0) {
      const prelude = stmt.slice(0, brace).trim();
      if (prelude.split(',').every((s) => resetSelRe.test(s.trim()))) {
        baseLayerRules.push(stmt);
        continue;
      }
    }
    plainParts.push(stmt);
  }
  if (baseLayerRules.length > 0) {
    plainParts.unshift(`@layer base {\n${baseLayerRules.join('\n')}\n}`);
  }
  return {
    plainCss: plainParts.join('\n\n').trim(),
    tailwindCss: tailwindParts.join('\n\n').trim(),
  };
}

function buildCriticObserverScript(): string {
  return `
(function() {
  window.__SNAP_SANDBOX__ = true;
  window.__SNAP_CRITIC_ERRORS__ = [];
  window.__SNAP_CRITIC_CSP__ = [];
  window.__SNAP_CRITIC_READY__ = false;

  window.addEventListener('error', function(e) {
    var msg = (e && e.error && e.error.message) || (e && e.message) || 'Runtime error';
    window.__SNAP_CRITIC_ERRORS__.push(String(msg).slice(0, 260));
  });
  window.addEventListener('unhandledrejection', function(e) {
    var reason = e && e.reason;
    var msg = (reason && reason.message) || String(reason || 'Unhandled rejection');
    window.__SNAP_CRITIC_ERRORS__.push(String(msg).slice(0, 260));
  });
  document.addEventListener('securitypolicyviolation', function(e) {
    var detail = (e.violatedDirective || 'csp') + ': ' + (e.blockedURI || 'inline');
    window.__SNAP_CRITIC_CSP__.push(detail.slice(0, 200));
  });

  window.__SNAP_REPORT_READY__ = function() {
    window.__SNAP_CRITIC_READY__ = true;
  };
  window.__SNAP_REPORT_ERROR__ = function(err) {
    var msg = (err && err.message) || String(err || 'Render error');
    window.__SNAP_CRITIC_ERRORS__.push(String(msg).slice(0, 260));
  };
})();
`.trim();
}

function resolveVirtualPath(fileMap: Map<string, string>, candidateBase: string): string | null {
  const normalized = normalizePath(candidateBase);
  if (fileMap.has(normalized)) return normalized;
  for (const ext of [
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
  ]) {
    if (fileMap.has(`${normalized}${ext}`)) return `${normalized}${ext}`;
  }
  return null;
}

function getLoader(filePath: string): esbuild.Loader {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts')) return 'ts';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.json')) return 'json';
  return 'js';
}

export interface CompileCriticSrcdocInput {
  files: Map<string, string>;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile?: string | null;
  origin: string;
  theme?: 'dark' | 'light';
  enableCjkFonts?: boolean;
}

/**
 * 服务端零落盘编译 Render Critic 专用 srcdoc：与前端沙箱共享白名单、内置 26 UI Kit、
 * Tailwind v4 配置与离线字体，确保服务端无头截图与用户浏览器预览 100% 同源一致。
 */
export async function compileCriticSrcdoc(
  input: CompileCriticSrcdocInput,
): Promise<{ srcdoc: string; entryFile: string; detectedTheme: 'dark' | 'light' }> {
  const fileMap = new Map<string, string>();
  for (const [rawPath, content] of input.files.entries()) {
    const clean = normalizePath(rawPath);
    if (!clean || clean.startsWith('backend/')) continue;
    const dot = clean.lastIndexOf('.');
    if (dot > 0 && IGNORED_EXTENSIONS.has(clean.slice(dot).toLowerCase())) continue;
    fileMap.set(clean, content);
  }

  const candidates = [
    input.entryFile ? normalizePath(input.entryFile) : '',
    normalizePath(getDefaultEntryFile(input.frontendStack, input.backendStack)),
    input.frontendStack === 'html' ? 'index.html' : 'src/App.tsx',
    'frontend/src/App.tsx',
    'src/App.jsx',
    'src/App.ts',
    'src/App.vue',
    'frontend/index.html',
  ].filter(Boolean);

  let resolvedEntry = '';
  for (const cand of candidates) {
    const hit = resolveVirtualPath(fileMap, cand);
    if (hit) {
      resolvedEntry = hit;
      break;
    }
  }
  if (!resolvedEntry) {
    throw new Error('Render Critic 未找到有效前端入口文件');
  }

  // 根据源码自动推断页面默认主题倾向，避免亮色作品被强套暗底或反之
  const allCodeText = Array.from(fileMap.values()).join('\n');
  const detectedTheme: 'dark' | 'light' =
    input.theme ??
    (/\bbg-(?:white|stone-50|zinc-50|slate-50|neutral-50|cream|\[#f[0-9a-f]{5}\])\b/i.test(
      allCodeText,
    ) && !/\bclassName=["'][^"']*\bdark\b/.test(allCodeText)
      ? 'light'
      : 'dark');

  const origin = input.origin.replace(/\/+$/, '');
  const enableCjkFonts = input.enableCjkFonts ?? true;
  const fontFacesCss = buildFontFacesCss(origin, enableCjkFonts);
  const baseStyleCss = buildBaseStyleCss(detectedTheme);
  const tailwindConfigCss = buildTailwindConfigCss();
  const observerScript = buildCriticObserverScript();
  const tailwindUrl = `${origin}/sandbox/tailwindcss-browser.js`;

  if (input.frontendStack === 'html') {
    let html = fileMap.get(resolvedEntry) ?? '';
    html = html
      .replace(/<script[^>]+src=["']https?:\/\/cdn\.tailwindcss\.com[^"']*["'][^>]*>\s*<\/script>/gi, '')
      .replace(/<link\b[^>]+href=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*["'][^>]*>/gi, '');

    const csp = buildCspContent(origin, false);
    const headInject = [
      `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
      `<style data-snap-layers>@layer theme, base, components, utilities;</style>`,
      `<style data-snap-fonts>${escapeInlineStyle(fontFacesCss)}</style>`,
      `<style data-snap-base>${escapeInlineStyle(baseStyleCss)}</style>`,
      `<style type="text/tailwindcss">${escapeInlineStyle(tailwindConfigCss)}</style>`,
      `<script>${escapeInlineScript(observerScript)}</script>`,
      `<script src="${tailwindUrl}"></script>`,
    ].join('\n');

    const readyScript = `<script>requestAnimationFrame(function(){ if(window.__SNAP_REPORT_READY__) window.__SNAP_REPORT_READY__(); });</script>`;
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (tag) => `${tag}\n${headInject}`);
    } else {
      html = `<!doctype html><html lang="zh-CN" class="${detectedTheme}"><head>${headInject}</head><body>${html}</body></html>`;
    }
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${readyScript}\n</body>`);
    } else {
      html = `${html}\n${readyScript}`;
    }
    return {
      srcdoc: rewriteSandboxAssetUrls(html, origin, detectedTheme),
      entryFile: resolvedEntry,
      detectedTheme,
    };
  }

  const frontendRoot = resolvedEntry.startsWith('frontend/') ? 'frontend/' : '';
  const isReactStack = input.frontendStack === 'react-ts' || input.frontendStack === 'react-js';
  let usedBuiltinUiKit = false;
  const usedSecondaryPackages = new Set<string>();
  const collectedCss = new Map<string, string>();
  const virtualEntryId =
    input.frontendStack === 'vue-ts' ? 'snap-critic:main.ts' : 'snap-critic:main.tsx';

  const bootstrapCode =
    input.frontendStack === 'vue-ts'
      ? `import { createApp } from 'vue';
import * as UserModule from ${JSON.stringify(`./${resolvedEntry}`)};
const mod = Object.assign({}, UserModule);
const App = mod['default'] || mod['App'] || Object.values(mod)[0];
const app = createApp(App);
app.config.errorHandler = (err) => window.__SNAP_REPORT_ERROR__?.(err);
app.mount(document.getElementById('root'));
requestAnimationFrame(() => window.__SNAP_REPORT_READY__?.());`
      : `import React from 'react';
import { createRoot } from 'react-dom/client';
import * as UserModule from ${JSON.stringify(`./${resolvedEntry}`)};
const mod = Object.assign({}, UserModule);
const UserApp = mod['default'] || mod['App'] || Object.values(mod).find((v) => typeof v === 'function');
class CriticBoundary extends React.Component {
  constructor(p){ super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err){ return { err }; }
  componentDidCatch(err){ window.__SNAP_REPORT_ERROR__?.(err); }
  render(){ return this.state.err ? null : this.props.children; }
}
createRoot(document.getElementById('root')).render(
  React.createElement(CriticBoundary, null, React.createElement(UserApp))
);
requestAnimationFrame(() => window.__SNAP_REPORT_READY__?.());`;

  const plugin: esbuild.Plugin = {
    name: 'snap-critic-vfs',
    setup(build) {
      build.onResolve({ filter: /^snap-critic:/ }, (args) => ({
        path: args.path,
        namespace: 'snap-critic-entry',
      }));
      build.onLoad({ filter: /.*/, namespace: 'snap-critic-entry' }, () => ({
        contents: bootstrapCode,
        loader: input.frontendStack === 'vue-ts' ? 'ts' : 'tsx',
        resolveDir: '/',
      }));

      build.onResolve({ filter: /.*/ }, (args) => {
        const spec = args.path;
        if (VENDOR_SET.has(spec)) {
          return { path: spec, namespace: 'snap-vendor' };
        }
        if (SECONDARY_SET.has(spec)) {
          usedSecondaryPackages.add(spec);
          return { path: spec, namespace: 'snap-ext' };
        }
        if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
          const baseDir =
            args.namespace === 'snap-critic-entry' || !args.importer
              ? ''
              : dirname(normalizePath(args.importer));
          const cand = spec.startsWith('/') ? normalizePath(spec) : joinPath(baseDir, spec);
          const hit = resolveVirtualPath(fileMap, cand);
          if (hit) return { path: hit, namespace: 'snap-vfs' };
          return { errors: [{ text: `未找到模块 ${spec}` }] };
        }
        if (spec.startsWith('@/')) {
          const sub = spec.slice(2);
          const hit =
            resolveVirtualPath(fileMap, `${frontendRoot}src/${sub}`) ??
            resolveVirtualPath(fileMap, `src/${sub}`) ??
            resolveVirtualPath(fileMap, `${frontendRoot}${sub}`);
          if (hit) return { path: hit, namespace: 'snap-vfs' };
          if (isReactStack) {
            const uiKey = resolveBuiltinUiKitImport(spec);
            if (uiKey) {
              usedBuiltinUiKit = true;
              return { path: uiKey, namespace: 'snap-ui-kit' };
            }
          }
          return { errors: [{ text: `无法解析别名 ${spec}` }] };
        }
        return { errors: [{ text: `不支持外部依赖 ${spec}` }] };
      });

      build.onLoad({ filter: /.*/, namespace: 'snap-vendor' }, (args) => {
        if (args.path === 'clsx') {
          return {
            contents: `const m = window.__SNAP_VENDOR__["clsx"]; const fn = (m && (m.clsx || m.default)) || m; module.exports = fn; module.exports.clsx = fn; module.exports.default = fn;`,
            loader: 'js',
          };
        }
        return {
          contents: `module.exports = window.__SNAP_VENDOR__[${JSON.stringify(args.path)}];`,
          loader: 'js',
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'snap-ui-kit' }, (args) => ({
        contents: `module.exports = window.__SNAP_UI__[${JSON.stringify(args.path)}];`,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-ext' }, (args) => ({
        contents: `module.exports = (window.__SNAP_EXT__ && window.__SNAP_EXT__[${JSON.stringify(args.path)}]) || {};`,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-vfs' }, (args) => {
        const source = fileMap.get(args.path);
        if (source === undefined) return { errors: [{ text: `文件不存在 ${args.path}` }] };
        if (args.path.toLowerCase().endsWith('.css')) {
          collectedCss.set(args.path, source);
          return { contents: '', loader: 'js' };
        }
        if (args.path.toLowerCase().endsWith('.json')) {
          return { contents: source, loader: 'json' };
        }
        if (args.path.toLowerCase().endsWith('.vue')) {
          const sfc = transformVueSfc(source, args.path, { collectedCss });
          return { contents: sfc.code, loader: sfc.loader, resolveDir: `/${dirname(args.path)}` };
        }
        return { contents: source, loader: getLoader(args.path), resolveDir: `/${dirname(args.path)}` };
      });
    },
  };

  const result = await esbuild.build({
    entryPoints: [virtualEntryId],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [plugin],
  });

  const bundledCode = result.outputFiles?.[0]?.text ?? '';

  for (const cssPath of [
    `${frontendRoot}src/index.css`,
    `${frontendRoot}src/styles.css`,
    `${frontendRoot}src/App.css`,
  ]) {
    const norm = normalizePath(cssPath);
    if (fileMap.has(norm) && !collectedCss.has(norm)) {
      collectedCss.set(norm, fileMap.get(norm)!);
    }
  }

  const plainStyles: string[] = [];
  const tailwindStyles: string[] = [];
  for (const css of collectedCss.values()) {
    const { plainCss, tailwindCss } = sanitizeUserCss(css);
    if (plainCss) plainStyles.push(plainCss);
    if (tailwindCss) tailwindStyles.push(tailwindCss);
  }

  const vendorUrl = `${origin}/sandbox/vendor.js`;
  const uiKitUrl = `${origin}/sandbox/ui-kit.js`;
  const secondaryScripts = Array.from(usedSecondaryPackages)
    .sort()
    .map((pkg) => {
      const cssTag =
        pkg === 'leaflet' ? `<link rel="stylesheet" href="${origin}/sandbox/ext/leaflet.css" />` : '';
      return `${cssTag}<script src="${origin}/sandbox/ext/${pkg}.js"></script>`;
    })
    .join('\n  ');
  const csp = buildCspContent(origin, input.frontendStack === 'vue-ts');
  const resolvedPlainCss = rewriteSandboxAssetUrls(plainStyles.join('\n\n'), origin, detectedTheme);
  const resolvedTailwindCss = rewriteSandboxAssetUrls(
    tailwindStyles.join('\n\n'),
    origin,
    detectedTheme,
  );
  const resolvedBundledCode = rewriteSandboxAssetUrls(bundledCode, origin, detectedTheme);

  const srcdoc = `<!doctype html>
<html lang="zh-CN" class="${detectedTheme}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <style data-snap-layers>@layer theme, base, components, utilities;</style>
  <style data-snap-fonts>${escapeInlineStyle(fontFacesCss)}</style>
  <style data-snap-base>${escapeInlineStyle(baseStyleCss)}</style>
  <style type="text/tailwindcss">${escapeInlineStyle(tailwindConfigCss)}</style>
  ${resolvedPlainCss ? `<style>${escapeInlineStyle(resolvedPlainCss)}</style>` : ''}
  ${resolvedTailwindCss ? `<style type="text/tailwindcss">${escapeInlineStyle(resolvedTailwindCss)}</style>` : ''}
  <script>${escapeInlineScript(observerScript)}</script>
  <script src="${tailwindUrl}"></script>
  <script src="${vendorUrl}"></script>
  ${usedBuiltinUiKit ? `<script src="${uiKitUrl}"></script>` : ''}
  ${secondaryScripts}
</head>
<body>
  <div id="root"></div>
  <script>${escapeInlineScript(resolvedBundledCode)}</script>
</body>
</html>`;

  return { srcdoc, entryFile: resolvedEntry, detectedTheme };
}
