import type * as esbuild from 'esbuild-wasm';
import {
  extractBareImportSpecifiers,
  getDefaultEntryFile,
  parseNpmPackageSpecifier,
  resolveBuiltinUiKitImport,
  SANDBOX_SECONDARY_PACKAGES,
  SANDBOX_UI_KIT_COMPONENTS,
  SANDBOX_VENDOR_PACKAGES,
  transformVueSfc,
  type BackendStack,
  type DynamicPackageEntry,
  type FrontendStack,
  type ResolvePackagesResponse,
} from '@snapbuild/shared';
import { getEsbuild } from './esbuildClient';
import { injectLoopGuard } from './loopGuard';
import {
  buildSandboxBaseStyleCss,
  buildSandboxFontFacesCss,
  buildSandboxTailwindConfigCss,
} from './sandboxFonts';

export { SANDBOX_VENDOR_PACKAGES };

const VENDOR_SET = new Set<string>(SANDBOX_VENDOR_PACKAGES);
const SECONDARY_SET = new Set<string>(SANDBOX_SECONDARY_PACKAGES);

// 浏览器端会话级动态包元信息缓存，重复切换预览或微调代码时零额外 HTTP 往返
const browserDynamicPkgCache = new Map<string, DynamicPackageEntry>();

async function resolveDynamicPackagesViaApi(
  origin: string,
  specifiers: string[],
): Promise<{ entries: Record<string, DynamicPackageEntry>; errors: Record<string, string> }> {
  const entries: Record<string, DynamicPackageEntry> = {};
  const errors: Record<string, string> = {};
  const toFetch: string[] = [];

  for (const raw of specifiers) {
    const spec = raw.trim();
    if (!spec) continue;
    const hit = browserDynamicPkgCache.get(spec);
    if (hit) {
      entries[spec] = hit;
    } else if (!toFetch.includes(spec)) {
      toFetch.push(spec);
    }
  }

  for (let i = 0; i < toFetch.length; i += 15) {
    const chunk = toFetch.slice(i, i + 15);
    const resp = await fetch(`${origin.replace(/\/+$/, '')}/api/public/pkg/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ specifiers: chunk }),
    });
    if (!resp.ok) {
      const msg = `服务端动态依赖解析接口返回 HTTP ${resp.status}`;
      for (const spec of chunk) {
        errors[spec] = msg;
      }
      continue;
    }
    const payload = (await resp.json()) as ResolvePackagesResponse;
    if (payload.packages) {
      for (const [spec, entry] of Object.entries(payload.packages)) {
        browserDynamicPkgCache.set(spec, entry);
        entries[spec] = entry;
      }
    }
    if (payload.errors) {
      for (const [spec, errMsg] of Object.entries(payload.errors)) {
        errors[spec] = errMsg;
      }
    }
  }

  return { entries, errors };
}

export interface SandboxVirtualFile {
  path: string;
  content: string;
}

export interface SandboxBrokenImageInfo {
  src: string;
  alt: string;
}

export interface SandboxVisualHealthReport {
  rootHeight: number;
  isEmptyRoot: boolean;
  horizontalOverflowPx: number;
  hasHorizontalOverflow: boolean;
  brokenImages: SandboxBrokenImageInfo[];
  loadedFontsCount: number;
  loadedFontFamilies: string[];
  cspViolationCount: number;
  cspViolations: string[];
  largeEmojiNodesCount: number;
  viewportWidth: number;
  viewportHeight: number;
  timestamp: number;
}

export interface SandboxCompileInput {
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  files: SandboxVirtualFile[];
  renderToken: string;
  theme?: 'dark' | 'light';
  enableInspect?: boolean;
  enableTelemetry?: boolean;
  enableCjkFonts?: boolean;
  /** 当会话启用 L2 真实全栈运行时代理时，允许沙箱连接该受控本地代理路径 */
  runtimeProxyBaseUrl?: string | null;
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

const PLACEHOLDER_SVG_URL_RE =
  /(['"(=\s]|^)(\/placeholder\.svg(?:\?(?:\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]{1,6}\}|[^"'\s)<>\\])*)?)/gi;

function decodeJsUnicodeEscapes(input: string): string {
  if (!input.includes('\\u')) return input;
  return input
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}

const PLACEHOLDER_TONES: Record<
  string,
  { bg1: string; bg2: string; stroke: string; accent: string; fg: string; muted: string }
> = {
  dark: {
    bg1: '#141418',
    bg2: '#0b0b0f',
    stroke: '#27272e',
    accent: '#52525b',
    fg: '#e4e4e7',
    muted: '#71717a',
  },
  light: {
    bg1: '#f5f5f4',
    bg2: '#e7e5e4',
    stroke: '#d6d3d1',
    accent: '#a8a29e',
    fg: '#292524',
    muted: '#78716c',
  },
  warm: {
    bg1: '#f7efe5',
    bg2: '#ebd9c6',
    stroke: '#d8bea3',
    accent: '#c25934',
    fg: '#2c1e16',
    muted: '#7c5d47',
  },
  editorial: {
    bg1: '#f3f1ec',
    bg2: '#e6e2d8',
    stroke: '#ccc5b7',
    accent: '#8c7a6b',
    fg: '#1c1917',
    muted: '#78716c',
  },
  sage: {
    bg1: '#edf2ea',
    bg2: '#dce6d7',
    stroke: '#bfd0b7',
    accent: '#3f624d',
    fg: '#1f2e24',
    muted: '#5c7263',
  },
  ocean: {
    bg1: '#0f172a',
    bg2: '#0c2340',
    stroke: '#1e3a5f',
    accent: '#38bdf8',
    fg: '#e0f2fe',
    muted: '#7dd3fc',
  },
  amber: {
    bg1: '#1f160c',
    bg2: '#130e08',
    stroke: '#3f2e18',
    accent: '#f59e0b',
    fg: '#fef3c7',
    muted: '#d97706',
  },
  rose: {
    bg1: '#fdf2f4',
    bg2: '#fce4e8',
    stroke: '#f5c2cc',
    accent: '#e11d48',
    fg: '#3b101d',
    muted: '#9f4a60',
  },
  neon: {
    bg1: '#0b0a16',
    bg2: '#140f2d',
    stroke: '#2b225a',
    accent: '#22d3ee',
    fg: '#ecfeff',
    muted: '#818cf8',
  },
  mono: {
    bg1: '#18181b',
    bg2: '#09090b',
    stroke: '#2e2e34',
    accent: '#a1a1aa',
    fg: '#fafafa',
    muted: '#71717a',
  },
};

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildOfflinePlaceholderSvgDataUri(rawUrl: string, theme: 'dark' | 'light'): string {
  const decodedUrl = decodeJsUnicodeEscapes(rawUrl);
  const qIndex = decodedUrl.indexOf('?');
  const rawQuery = qIndex >= 0 ? decodedUrl.slice(qIndex + 1).replace(/&amp;/gi, '&') : '';
  const params = new URLSearchParams(rawQuery);

  const rawW = Number(params.get('width') ?? params.get('w') ?? 640);
  const rawH = Number(params.get('height') ?? params.get('h') ?? 400);
  const width = Number.isFinite(rawW) ? Math.max(80, Math.min(1600, Math.round(rawW))) : 640;
  const height = Number.isFinite(rawH) ? Math.max(80, Math.min(1200, Math.round(rawH))) : 400;

  const rawLabel = (
    params.get('label') ??
    params.get('text') ??
    params.get('title') ??
    params.get('query') ??
    ''
  )
    .trim()
    .slice(0, 36);
  const label = rawLabel || `${width} × ${height}`;
  const rawTone = (params.get('tone') ?? params.get('bg') ?? '').trim().toLowerCase();

  let palette = PLACEHOLDER_TONES[rawTone] ?? (theme === 'dark' ? PLACEHOLDER_TONES.dark : PLACEHOLDER_TONES.light);
  const hexMatch = /^#?([0-9a-f]{6})$/i.exec(rawTone);
  if (hexMatch) {
    const hex = `#${hexMatch[1]}`;
    const r = parseInt(hexMatch[1].slice(0, 2), 16);
    const g = parseInt(hexMatch[1].slice(2, 4), 16);
    const b = parseInt(hexMatch[1].slice(4, 6), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    palette = {
      bg1: hex,
      bg2: hex,
      stroke: lum < 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.14)',
      accent: lum < 0.5 ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.35)',
      fg: lum < 0.5 ? '#f4f4f5' : '#18181b',
      muted: lum < 0.5 ? 'rgba(244,244,245,0.65)' : 'rgba(24,24,27,0.55)',
    };
  }

  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  const minSide = Math.min(width, height);
  const titleSize = Math.max(13, Math.min(24, Math.round(minSide * 0.044)));
  const subSize = Math.max(10, Math.min(12, Math.round(titleSize * 0.58)));
  const lineW = Math.max(28, Math.min(56, Math.round(width * 0.07)));

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs>`,
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${palette.bg1}"/><stop offset="100%" stop-color="${palette.bg2}"/></linearGradient>`,
    `<radialGradient id="glowA" cx="22%" cy="18%" r="65%"><stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.22"/><stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/></radialGradient>`,
    `<radialGradient id="glowB" cx="82%" cy="84%" r="60%"><stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.14"/><stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/></radialGradient>`,
    `</defs>`,
    `<rect width="100%" height="100%" fill="url(#g)"/>`,
    `<rect width="100%" height="100%" fill="url(#glowA)"/>`,
    `<rect width="100%" height="100%" fill="url(#glowB)"/>`,
    `<rect x="16" y="16" width="${Math.max(1, width - 32)}" height="${Math.max(1, height - 32)}" rx="12" fill="none" stroke="${palette.stroke}" stroke-width="1" opacity="0.55"/>`,
    `<line x1="${cx - Math.round(lineW / 2)}" y1="${cy - Math.round(titleSize * 1.05)}" x2="${cx + Math.round(lineW / 2)}" y2="${cy - Math.round(titleSize * 1.05)}" stroke="${palette.accent}" stroke-width="1.5" stroke-linecap="round" opacity="0.7"/>`,
    `<text x="${cx}" y="${cy + Math.round(titleSize * 0.25)}" text-anchor="middle" fill="${palette.fg}" font-family="Plus Jakarta Sans,Noto Sans SC,-apple-system,sans-serif" font-size="${titleSize}" font-weight="600" letter-spacing="0.02em">${escapeXmlText(label)}</text>`,
    rawLabel
      ? `<text x="${cx}" y="${cy + Math.round(titleSize * 0.25) + subSize + 10}" text-anchor="middle" fill="${palette.muted}" font-family="JetBrains Mono,ui-monospace,monospace" font-size="${subSize}" opacity="0.8">${width} × ${height}</text>`
      : '',
    `</svg>`,
  ].join('');

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * 将代码/HTML/CSS 中的离线占位图路径 /placeholder.svg?... 确定性重写为内置 SVG Data URI，
 * 避免离线隔离沙箱内出现图片 404 或破图。
 */
function rewritePlaceholderSvgUrls(source: string, theme: 'dark' | 'light'): string {
  if (!source.includes('/placeholder.svg')) {
    return source;
  }
  return source.replace(PLACEHOLDER_SVG_URL_RE, (_full, prefix: string, rawUrl: string) => {
    return `${prefix}${buildOfflinePlaceholderSvgDataUri(rawUrl, theme)}`;
  });
}

const BUNDLED_SANDBOX_TEXTURES_RE =
  /(['"(`=\s]|^)\/(?:sandbox\/)?textures\/(earth-day\.jpg|earth-night\.jpg|earth-clouds\.png|earth-topology\.png|earth-water\.png|moon\.jpg)(?=['"`)?\s]|$)/gi;

/**
 * 将 `/sandbox/textures/*` 或 `/textures/*`（命中内置 NASA 公共领域贴图清单时）重写为带宿主绝对源的地址，
 * 确保 `null` 源隔离 iframe 中的 `THREE.TextureLoader` 可零外网依赖、免 CORS 故障秒级加载。
 */
function rewriteSandboxStaticTextureUrls(source: string, origin: string): string {
  if (!source.includes('textures/')) {
    return source;
  }
  const safeOrigin = origin && origin !== 'null' ? origin.replace(/\/+$/, '') : '';
  return source.replace(BUNDLED_SANDBOX_TEXTURES_RE, `$1${safeOrigin}/sandbox/textures/$2`);
}

function rewriteSandboxAssetUrls(
  source: string,
  origin: string,
  theme: 'dark' | 'light',
): string {
  return rewritePlaceholderSvgUrls(
    rewriteSandboxStaticTextureUrls(rewriteVirtualAssetUrls(source, origin), origin),
    theme,
  );
}

const BARE_RESET_SEGMENT_RE =
  /^(?:\*|\*(?:::?(?:before|after|placeholder|selection|marker))|::?(?:selection|-webkit-scrollbar(?:-[a-z-]+)?)|#root|(?:html|body|main|section|article|aside|header|footer|nav|h[1-6]|p|a|span|div|ul|ol|li|dl|dt|dd|button|input|textarea|select|label|form|fieldset|legend|img|svg|picture|video|canvas|iframe|table|thead|tbody|tfoot|tr|th|td|figure|figcaption|blockquote|pre|code|hr|small|strong|em|sub|sup)(?:::[a-z-]+|:[a-z-]+(?:\([^)]*\))?)*)$/i;

function isBareElementOrResetSelector(selectorPart: string): boolean {
  const clean = selectorPart.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!clean) return false;
  // 含类选择器、属性选择器或 :root 时保留原始层级，确保用户覆写 :root / .dark 变量与组件类生效
  if (/[.\[]/.test(clean) || /:root\b/i.test(clean)) {
    return false;
  }
  const tokens = clean.split(/[\s>+~]+/).filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.every((tok) => BARE_RESET_SEGMENT_RE.test(tok));
}

function shouldWrapSelectorInBaseLayer(selectorPrelude: string): boolean {
  const parts = selectorPrelude
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => isBareElementOrResetSelector(part));
}

/**
 * 轻量级注释与引号感知的顶层 CSS 块扫描器，将未分层的全局 reset（如 `* { margin: 0; }`, `body { ... }`）
 * 包裹进 `@layer base` 以防止覆盖 Tailwind v4 `@layer utilities`，同时完整保留 `@keyframes`、`@font-face`、
 * `@property`、`@layer`、`:root`/`.dark` 变量与自定义组件类。
 */
function splitTopLevelCssStatements(css: string): string[] {
  const statements: string[] = [];
  const len = css.length;
  let i = 0;
  let start = 0;
  let depth = 0;
  let quote: '"' | "'" | null = null;

  while (i < len) {
    const ch = css[i];
    const next = css[i + 1];

    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      const endComment = css.indexOf('*/', i + 2);
      i = endComment === -1 ? len : endComment + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }

    if (ch === '{') {
      depth++;
      i++;
      continue;
    }

    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      i++;
      if (depth === 0) {
        const stmt = css.slice(start, i).trim();
        if (stmt) statements.push(stmt);
        start = i;
      }
      continue;
    }

    if (ch === ';' && depth === 0) {
      i++;
      const stmt = css.slice(start, i).trim();
      if (stmt) statements.push(stmt);
      start = i;
      continue;
    }

    i++;
  }

  const tail = css.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

const TAILWIND_DIRECTIVE_RE = /@(?:apply|theme|utility|variant|custom-variant)\b/i;

function sanitizeUserCss(css: string): { plainCss: string; tailwindCss: string } {
  // 剔除需要外网或本地包解析的 @import 与旧版 @tailwind 指令，防止 @tailwindcss/browser 报错
  const cleaned = css
    .replace(/@import\s+(?:url\([^)]*\)|["'][^"']+["'])[^;]*;?/gi, '')
    .replace(/@tailwind\s+(?:base|components|utilities)\s*;?/gi, '')
    .trim();

  if (!cleaned) {
    return { plainCss: '', tailwindCss: '' };
  }

  const statements = splitTopLevelCssStatements(cleaned);
  const plainParts: string[] = [];
  const baseLayerRules: string[] = [];
  const tailwindParts: string[] = [];

  for (const stmt of statements) {
    if (TAILWIND_DIRECTIVE_RE.test(stmt)) {
      tailwindParts.push(stmt);
      continue;
    }

    // 保留 @keyframes / @font-face / @property / @layer / @media / @supports / @container 原样
    if (stmt.startsWith('@')) {
      plainParts.push(stmt);
      continue;
    }

    const braceIdx = stmt.indexOf('{');
    if (braceIdx > 0) {
      const prelude = stmt.slice(0, braceIdx).trim();
      if (shouldWrapSelectorInBaseLayer(prelude)) {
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

function normalizeRuntimeProxyUrl(
  origin: string,
  runtimeProxyBaseUrl?: string | null,
): string | null {
  if (!runtimeProxyBaseUrl) return null;
  const trimmed = runtimeProxyBaseUrl.trim().replace(/\/+$/, '');
  const full = trimmed.startsWith('/api/runtime/') ? `${origin}${trimmed}` : trimmed;
  if (!full.startsWith(`${origin}/api/runtime/`)) {
    return null;
  }
  return full;
}

function buildCspContent(
  origin: string,
  allowEval: boolean,
  runtimeProxyBaseUrl?: string | null,
): string {
  const scriptSrc = allowEval
    ? `'unsafe-inline' 'unsafe-eval' ${origin}/sandbox/ ${origin}/api/public/pkg/`
    : `'unsafe-inline' ${origin}/sandbox/ ${origin}/api/public/pkg/`;

  const resolvedProxy = normalizeRuntimeProxyUrl(origin, runtimeProxyBaseUrl);
  const staticAssetConnectSrc = `${origin}/sandbox/textures/ ${origin}/api/public/assets/`;
  const connectSrc = resolvedProxy
    ? `${staticAssetConnectSrc} ${resolvedProxy} ${resolvedProxy}/`
    : staticAssetConnectSrc;

  return [
    `default-src 'none'`,
    `script-src ${scriptSrc}`,
    `style-src 'unsafe-inline' ${origin}/sandbox/ ${origin}/api/public/pkg/`,
    `img-src * data: blob:`,
    `font-src data: ${origin}/sandbox/`,
    `connect-src ${connectSrc}`,
  ].join('; ');
}

const SKIP_HTML_LOC_TAGS = new Set([
  'html',
  'head',
  'meta',
  'link',
  'title',
  'base',
  'noscript',
  'script',
  'style',
  'template',
  'slot',
  'br',
  'wbr',
  'param',
  'source',
  'track',
  'col',
  'transition',
  'transition-group',
  'keep-alive',
  'teleport',
  'suspense',
  'component',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title']);

function countNewlines(text: string, from: number, to: number): number {
  let count = 0;
  for (let i = from; i < to; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function escapeHtmlAttrValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function findRawTextCloseEnd(source: string, tagNameLower: string, fromIndex: number): number {
  const closeRe = new RegExp(`</${tagNameLower}\\s*>`, 'gi');
  closeRe.lastIndex = fromIndex;
  const match = closeRe.exec(source);
  return match ? match.index + match[0].length : source.length;
}

/**
 * 为原生 HTML 或 Vue <template> 的可见开始标签按原始行号轻量注入 data-snap-loc="路径:行号"。
 * 使用引号感知扫描，避免误伤属性表达式（如 Vue @click="a > b"）、注释与 script/style 内容体。
 */
function injectHtmlSourceLocs(source: string, filePath: string, startLine = 1): string {
  if (!source) return source;
  const len = source.length;
  const safePath = escapeHtmlAttrValue(filePath);
  const chunks: string[] = [];
  let lastEmit = 0;
  let i = 0;
  let line = startLine;

  while (i < len) {
    const lt = source.indexOf('<', i);
    if (lt === -1) break;
    line += countNewlines(source, i, lt);
    i = lt;

    // 跳过 HTML 注释并同步维护行号
    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4);
      const next = end === -1 ? len : end + 3;
      line += countNewlines(source, i, next);
      i = next;
      continue;
    }

    const nextChar = source[i + 1];
    // 跳过 DOCTYPE / CDATA / 处理指令
    if (nextChar === '!' || nextChar === '?') {
      if (source.startsWith('<![CDATA[', i)) {
        const end = source.indexOf(']]>', i + 9);
        const next = end === -1 ? len : end + 3;
        line += countNewlines(source, i, next);
        i = next;
      } else {
        const end = source.indexOf('>', i + 2);
        const next = end === -1 ? len : end + 1;
        line += countNewlines(source, i, next);
        i = next;
      }
      continue;
    }

    // 跳过闭合标签
    if (nextChar === '/') {
      const end = source.indexOf('>', i + 2);
      const next = end === -1 ? len : end + 1;
      line += countNewlines(source, i, next);
      i = next;
      continue;
    }

    // 文本里的孤立 '<'（例如 `a < 5`）直接略过
    if (!nextChar || !/[A-Za-z]/.test(nextChar)) {
      i++;
      continue;
    }

    const tagStartLine = line;
    let nameEnd = i + 2;
    while (nameEnd < len && /[A-Za-z0-9:_-]/.test(source[nameEnd])) {
      nameEnd++;
    }
    const tagNameLower = source.slice(i + 1, nameEnd).toLowerCase();
    const afterName = source[nameEnd];
    if (afterName && !/[\s/>]/.test(afterName)) {
      i = nameEnd;
      continue;
    }

    let j = nameEnd;
    let quote: '"' | "'" | null = null;
    let tagNewlines = 0;
    let lastUnquotedNonWsIdx = -1;

    while (j < len) {
      const ch = source[j];
      if (ch === '\n') tagNewlines++;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      } else if (!/\s/.test(ch)) {
        lastUnquotedNonWsIdx = j;
      }
      j++;
    }

    if (j >= len) break;

    const tagEnd = j;
    const isSelfClosing = lastUnquotedNonWsIdx !== -1 && source[lastUnquotedNonWsIdx] === '/';
    const attrSlice = source.slice(nameEnd, tagEnd);

    if (!SKIP_HTML_LOC_TAGS.has(tagNameLower) && !/\bdata-snap-loc\s*=/i.test(attrSlice)) {
      const lastNewlineBeforeTag = source.lastIndexOf('\n', i - 1);
      const tagStartCol = i - lastNewlineBeforeTag;
      const insertPos = isSelfClosing ? lastUnquotedNonWsIdx : tagEnd;
      chunks.push(source.slice(lastEmit, insertPos));
      chunks.push(
        isSelfClosing
          ? ` data-snap-loc="${safePath}:${tagStartLine}:${tagStartCol}" `
          : ` data-snap-loc="${safePath}:${tagStartLine}:${tagStartCol}"`,
      );
      lastEmit = insertPos;
    }

    line += tagNewlines;
    i = tagEnd + 1;

    if (!isSelfClosing && RAW_TEXT_TAGS.has(tagNameLower)) {
      const closeEnd = findRawTextCloseEnd(source, tagNameLower, i);
      line += countNewlines(source, i, closeEnd);
      i = closeEnd;
    }
  }

  if (lastEmit === 0) return source;
  chunks.push(source.slice(lastEmit));
  return chunks.join('');
}

/**
 * 注入到隔离 iframe 内的通信桥、错误捕获与（工作台专用）视觉点选定位脚本。
 * 每帧携带随机 renderToken，宿主与沙箱双向严格校验来源与 renderToken。
 */
function buildBridgeScript(
  renderToken: string,
  hostOrigin: string,
  enableInspect: boolean,
  enableTelemetry: boolean,
): string {
  const safeOrigin = hostOrigin && hostOrigin !== 'null' ? hostOrigin : '*';
  const telemetryBlock = enableTelemetry
    ? `
  var cspViolations = [];
  var erroredImageSrcs = {};
  var healthSent = false;

  document.addEventListener('securitypolicyviolation', function(ev) {
    try {
      if (cspViolations.length >= 20) return;
      var dir = ev.effectiveDirective || ev.violatedDirective || 'csp';
      var blocked = (ev.blockedURI || 'inline').slice(0, 120);
      cspViolations.push(dir + ': ' + blocked);
    } catch (_) {}
  });

  window.addEventListener('error', function(ev) {
    try {
      var target = ev && ev.target;
      if (target && target.tagName && String(target.tagName).toLowerCase() === 'img') {
        var rawSrc = (target.getAttribute && target.getAttribute('src')) || target.currentSrc || '';
        if (rawSrc) erroredImageSrcs[rawSrc.slice(0, 160)] = true;
      }
    } catch (_) {}
  }, true);

  function countLargeEmojiNodes() {
    var count = 0;
    try {
      var hostRoot = document.getElementById('root') || document.body;
      if (!hostRoot) return 0;
      var emojiRe = new RegExp('\\\\p{Extended_Pictographic}', 'gu');
      var stripModifiersRe = /[\\uFE0E\\uFE0F\\u200D\\s]/g;
      var skinToneRe = new RegExp('[\\\\u{1F3FB}-\\\\u{1F3FF}]', 'gu');
      var nodes = hostRoot.querySelectorAll('*');
      var limit = Math.min(nodes.length, 1500);
      for (var i = 0; i < limit; i++) {
        var el = nodes[i];
        if (!el || el.children.length > 0) continue;
        var tag = (el.tagName || '').toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'noscript' || tag === 'path') continue;
        if (el.closest && el.closest('[data-snap-inspect-ui]')) continue;
        var text = (el.textContent || '').trim();
        if (!text || text.length > 16) continue;
        var compact = text.replace(stripModifiersRe, '').replace(skinToneRe, '');
        if (!compact) continue;
        var matches = compact.match(emojiRe);
        if (!matches || matches.length < 1 || matches.length > 3) continue;
        if (compact.replace(emojiRe, '').length > 0) continue;
        var cs = window.getComputedStyle(el);
        if (!cs || cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (parseFloat(cs.opacity || '1') <= 0) continue;
        var fontSize = parseFloat(cs.fontSize || '0');
        if (fontSize < 28) continue;
        var rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          count++;
        }
      }
    } catch (_) {}
    return count;
  }

  function runVisualHealthCheck() {
    if (healthSent) return;
    healthSent = true;
    try {
      var rootEl = document.getElementById('root');
      var measureEl = rootEl || document.body;
      var rect = measureEl ? measureEl.getBoundingClientRect() : { height: 0 };
      var rootHeight = Math.round(rect.height || 0);
      var isEmptyRoot = rootEl
        ? (rootHeight <= 0 || rootEl.childElementCount === 0)
        : (rootHeight <= 0);

      var docEl = document.documentElement;
      var scrollW = docEl ? docEl.scrollWidth : 0;
      var clientW = docEl ? docEl.clientWidth : window.innerWidth;
      var horizontalOverflowPx = Math.max(0, Math.round(scrollW - clientW));
      var hasHorizontalOverflow = horizontalOverflowPx > 4;

      var brokenImages = [];
      var seenBroken = {};
      var imgs = document.querySelectorAll('img');
      for (var i = 0; i < imgs.length && brokenImages.length < 5; i++) {
        var img = imgs[i];
        var srcAttr = (img.getAttribute('src') || img.currentSrc || '').slice(0, 140);
        var failed = (img.complete && img.naturalWidth === 0) || Boolean(srcAttr && erroredImageSrcs[srcAttr.slice(0, 160)]);
        if (failed) {
          var key = srcAttr || ('img-' + i);
          if (!seenBroken[key]) {
            seenBroken[key] = true;
            brokenImages.push({
              src: srcAttr || '(empty src)',
              alt: (img.getAttribute('alt') || '').slice(0, 40)
            });
          }
        }
      }

      var loadedFontsCount = 0;
      var loadedFontFamilies = [];
      var seenFamilies = {};
      if (document.fonts && typeof document.fonts.forEach === 'function') {
        document.fonts.forEach(function(face) {
          if (face && face.status === 'loaded') {
            loadedFontsCount++;
            var fam = String(face.family || '').replace(/^["']|["']$/g, '').trim();
            if (fam && !seenFamilies[fam] && loadedFontFamilies.length < 10) {
              seenFamilies[fam] = true;
              loadedFontFamilies.push(fam);
            }
          }
        });
      }

      post('visual_health', {
        rootHeight: rootHeight,
        isEmptyRoot: isEmptyRoot,
        horizontalOverflowPx: horizontalOverflowPx,
        hasHorizontalOverflow: hasHorizontalOverflow,
        brokenImages: brokenImages,
        loadedFontsCount: loadedFontsCount,
        loadedFontFamilies: loadedFontFamilies,
        cspViolationCount: cspViolations.length,
        cspViolations: cspViolations.slice(0, 5),
        largeEmojiNodesCount: countLargeEmojiNodes(),
        viewportWidth: window.innerWidth || clientW || 0,
        viewportHeight: window.innerHeight || 0,
        timestamp: Date.now()
      });
    } catch (_) {}
  }

  function scheduleVisualHealthCheck() {
    window.setTimeout(runVisualHealthCheck, 650);
  }
`
    : `
  function scheduleVisualHealthCheck() {}
`;
  const inspectBlock = enableInspect
    ? `
  var inspectEnabled = false;
  var overlayStyle = null;
  var overlayBox = null;
  var overlayLabel = null;
  var hoveredEl = null;
  var flashTimer = null;
  var isFlashing = false;

  function ensureOverlay() {
    var root = document.documentElement || document.body;
    if (!root) return false;
    if (!overlayStyle || !overlayStyle.isConnected) {
      overlayStyle = document.createElement('style');
      overlayStyle.setAttribute('data-snap-inspect-ui', '1');
      overlayStyle.textContent =
        'html[data-snap-inspect-active="1"], html[data-snap-inspect-active="1"] * { cursor: crosshair !important; }' +
        '@keyframes snapInspectPulse { 0% { box-shadow: 0 0 0 0 rgba(99,102,241,0.55); opacity: 1; } 50% { box-shadow: 0 0 0 6px rgba(99,102,241,0.18); opacity: 0.92; } 100% { box-shadow: 0 0 0 0 rgba(99,102,241,0); opacity: 1; } }';
      (document.head || root).appendChild(overlayStyle);
    }
    if (!overlayBox || !overlayBox.isConnected) {
      overlayBox = document.createElement('div');
      overlayBox.setAttribute('data-snap-inspect-ui', '1');
      overlayBox.style.cssText =
        'position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;display:none;' +
        'border:2px solid #6366f1;background:rgba(99,102,241,0.14);border-radius:4px;' +
        'transition:top 60ms ease,left 60ms ease,width 60ms ease,height 60ms ease,opacity 120ms ease;';
      root.appendChild(overlayBox);
    }
    if (!overlayLabel || !overlayLabel.isConnected) {
      overlayLabel = document.createElement('div');
      overlayLabel.setAttribute('data-snap-inspect-ui', '1');
      overlayLabel.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;display:none;' +
        'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;' +
        'font-size:11px;line-height:1.3;font-weight:500;white-space:nowrap;' +
        'max-width:min(360px,calc(100vw - 16px));overflow:hidden;text-overflow:ellipsis;' +
        'padding:2px 7px;border-radius:4px;background:#4f46e5;color:#ffffff;' +
        'box-shadow:0 4px 12px rgba(15,23,42,0.28);';
      root.appendChild(overlayLabel);
    }
    return true;
  }

  function hideOverlay() {
    if (overlayBox) {
      overlayBox.style.display = 'none';
      overlayBox.style.animation = '';
    }
    if (overlayLabel) {
      overlayLabel.style.display = 'none';
    }
  }

  function getClassString(el) {
    if (!el) return '';
    if (typeof el.className === 'string') return el.className;
    if (el.getAttribute) return el.getAttribute('class') || '';
    return '';
  }

  function getSourceLoc(el) {
    if (!el) return null;
    var own = el.getAttribute ? el.getAttribute('data-snap-loc') : null;
    if (own) return own;
    var anc = el.closest ? el.closest('[data-snap-loc]') : null;
    return anc ? anc.getAttribute('data-snap-loc') : null;
  }

  function resolveInspectTarget(raw) {
    var el = raw;
    if (!el) return null;
    if (el.nodeType !== 1) el = el.parentElement;
    if (!el || el.nodeType !== 1) return null;
    if (el.closest && el.closest('[data-snap-inspect-ui]')) return null;
    if (el === document.documentElement) return null;
    var tag = (el.tagName || '').toLowerCase();
    if (
      !el.getAttribute('data-snap-loc') &&
      (tag === 'path' || tag === 'circle' || tag === 'rect' || tag === 'line' ||
       tag === 'polyline' || tag === 'polygon' || tag === 'g' || tag === 'ellipse')
    ) {
      var locHost = el.closest ? el.closest('[data-snap-loc]') : null;
      if (locHost) return locHost;
      var svgHost = el.closest ? el.closest('svg') : null;
      if (svgHost) return svgHost;
    }
    return el;
  }

  function buildSelectorHint(el) {
    var parts = [];
    var curr = el;
    var depth = 0;
    while (curr && curr.nodeType === 1 && depth < 4) {
      var tag = (curr.tagName || 'div').toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      var id = curr.getAttribute ? curr.getAttribute('id') : '';
      if (id && /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(id)) {
        parts.unshift(tag + '#' + id);
        break;
      }
      var part = tag;
      var clsStr = getClassString(curr).trim();
      if (clsStr) {
        var tokens = clsStr.split(/\\s+/).filter(function(c) {
          return /^[A-Za-z_-][A-Za-z0-9_-]{1,28}$/.test(c);
        }).slice(0, 2);
        if (tokens.length > 0) {
          part += '.' + tokens.join('.');
        }
      }
      var parent = curr.parentElement;
      if (parent) {
        var sameTagIdx = 0;
        var sameTagTotal = 0;
        var children = parent.children;
        for (var k = 0; k < children.length; k++) {
          if (children[k].tagName === curr.tagName) {
            sameTagTotal++;
            if (children[k] === curr) sameTagIdx = sameTagTotal;
          }
        }
        if (sameTagTotal > 1 && sameTagIdx > 0) {
          part += ':nth-of-type(' + sameTagIdx + ')';
        }
      }
      parts.unshift(part);
      curr = parent;
      depth++;
    }
    return parts.join(' > ').slice(0, 140);
  }

  function paintOverlay(el, pulse) {
    if (!el || !el.getBoundingClientRect) {
      hideOverlay();
      return;
    }
    if (!ensureOverlay()) return;
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      hideOverlay();
      return;
    }
    overlayBox.style.display = 'block';
    overlayBox.style.top = rect.top + 'px';
    overlayBox.style.left = rect.left + 'px';
    overlayBox.style.width = rect.width + 'px';
    overlayBox.style.height = rect.height + 'px';
    overlayBox.style.animation = pulse ? 'snapInspectPulse 450ms ease-in-out 2' : '';

    var tag = (el.tagName || 'element').toLowerCase();
    var loc = getSourceLoc(el);
    var clsFirst = getClassString(el).trim().split(/\\s+/)[0] || '';
    var labelText = '<' + tag + '>' + (loc ? (' · ' + loc) : (clsFirst ? ('.' + clsFirst.slice(0, 24)) : ''));
    overlayLabel.textContent = labelText;
    overlayLabel.style.display = 'block';

    var labelH = overlayLabel.offsetHeight || 20;
    var labelW = overlayLabel.offsetWidth || 120;
    var topPos = rect.top - labelH - 6;
    if (topPos < 6) {
      var belowPos = rect.bottom + 6;
      topPos = belowPos + labelH <= window.innerHeight - 4 ? belowPos : Math.max(6, rect.top + 6);
    }
    var leftPos = Math.max(6, Math.min(rect.left, window.innerWidth - labelW - 6));
    overlayLabel.style.top = topPos + 'px';
    overlayLabel.style.left = leftPos + 'px';
  }

  var designModeEnabled = false;
  var selectedDesignEl = null;
  var inlineEditingEl = null;
  var inlineEditingOrigText = '';

  function isInteractiveCanvasMode() {
    return inspectEnabled || designModeEnabled;
  }

  function isDirectLeafTextElement(el) {
    if (!el || !el.childNodes) return false;
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'canvas') {
      return false;
    }
    var hasText = false;
    for (var idx = 0; idx < el.childNodes.length; idx++) {
      var node = el.childNodes[idx];
      if (node.nodeType === 1) return false;
      if (node.nodeType === 3 && (node.nodeValue || '').trim().length > 0) hasText = true;
    }
    return hasText;
  }

  function emitDesignSelect(el) {
    if (!el) return;
    selectedDesignEl = el;
    paintOverlay(el, true);
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    var editable = isDirectLeafTextElement(el);
    var directText = editable ? (el.textContent || '').trim() : '';
    post('design_select', {
      tagName: (el.tagName || 'div').toLowerCase(),
      sourceLoc: getSourceLoc(el),
      selectorHint: buildSelectorHint(el),
      className: getClassString(el),
      directText: directText.slice(0, 300),
      isDirectTextEditable: editable,
      computedStyles: cs ? {
        fontFamily: cs.fontFamily || '',
        fontSize: cs.fontSize || '',
        fontWeight: cs.fontWeight || '',
        color: cs.color || '',
        backgroundColor: cs.backgroundColor || '',
        borderRadius: cs.borderRadius || '',
        paddingTop: cs.paddingTop || '',
        paddingRight: cs.paddingRight || '',
        paddingBottom: cs.paddingBottom || '',
        paddingLeft: cs.paddingLeft || '',
        marginBottom: cs.marginBottom || '',
        textAlign: cs.textAlign || '',
        borderWidth: cs.borderTopWidth || ''
      } : {}
    });
  }

  function finishInlineTextEdit(commit) {
    if (!inlineEditingEl) return;
    var el = inlineEditingEl;
    var origText = inlineEditingOrigText;
    inlineEditingEl = null;
    inlineEditingOrigText = '';
    el.removeAttribute('contenteditable');
    el.style.outline = '';
    el.style.outlineOffset = '';
    if (!commit) {
      el.textContent = origText;
      return;
    }
    var nextText = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (nextText !== origText) {
      post('design_inline_text_commit', {
        tagName: (el.tagName || 'div').toLowerCase(),
        sourceLoc: getSourceLoc(el),
        selectorHint: buildSelectorHint(el),
        oldText: origText,
        newText: nextText
      });
    }
    if (selectedDesignEl === el) {
      emitDesignSelect(el);
    }
  }

  function onDesignDblClick(e) {
    if (!designModeEnabled) return;
    var target = resolveInspectTarget(e.target) || selectedDesignEl;
    if (!target || !isDirectLeafTextElement(target)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    if (inlineEditingEl && inlineEditingEl !== target) {
      finishInlineTextEdit(true);
    }
    inlineEditingEl = target;
    inlineEditingOrigText = (target.textContent || '').trim();
    target.setAttribute('contenteditable', 'true');
    target.style.outline = '2px solid #22c55e';
    target.style.outlineOffset = '2px';
    try { target.focus(); } catch (_) {}
    var onBlur = function() {
      target.removeEventListener('blur', onBlur);
      target.removeEventListener('keydown', onInlineKey);
      finishInlineTextEdit(true);
    };
    var onInlineKey = function(ke) {
      if (ke.key === 'Escape') {
        ke.preventDefault();
        ke.stopPropagation();
        target.removeEventListener('blur', onBlur);
        target.removeEventListener('keydown', onInlineKey);
        finishInlineTextEdit(false);
      } else if (ke.key === 'Enter' && !ke.shiftKey) {
        ke.preventDefault();
        ke.stopPropagation();
        target.removeEventListener('blur', onBlur);
        target.removeEventListener('keydown', onInlineKey);
        finishInlineTextEdit(true);
      }
    };
    target.addEventListener('blur', onBlur);
    target.addEventListener('keydown', onInlineKey);
  }

  function onPointerMove(e) {
    if (!isInteractiveCanvasMode() || inlineEditingEl) return;
    e.stopPropagation();
    var target = resolveInspectTarget(e.target);
    if (target !== hoveredEl) {
      hoveredEl = target;
    }
    if (target) {
      paintOverlay(target, false);
    } else if (designModeEnabled && selectedDesignEl && selectedDesignEl.isConnected) {
      paintOverlay(selectedDesignEl, false);
    } else if (!isFlashing) {
      hideOverlay();
    }
  }

  function onBlockPointer(e) {
    if (!isInteractiveCanvasMode()) return;
    if (inlineEditingEl && (e.target === inlineEditingEl || inlineEditingEl.contains(e.target))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  function onInspectClick(e) {
    if (!isInteractiveCanvasMode()) return;
    if (inlineEditingEl && (e.target === inlineEditingEl || inlineEditingEl.contains(e.target))) return;
    if (inlineEditingEl) {
      finishInlineTextEdit(true);
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    var target = resolveInspectTarget(e.target) || hoveredEl;
    if (!target) return;
    if (designModeEnabled) {
      emitDesignSelect(target);
      return;
    }
    var tagName = (target.tagName || 'div').toLowerCase();
    var sourceLoc = getSourceLoc(target);
    var rawText = (typeof target.innerText === 'string' && target.innerText) || target.textContent || '';
    var textPreview = rawText.replace(/\\s+/g, ' ').trim().slice(0, 60);
    var classPreview = getClassString(target).replace(/\\s+/g, ' ').trim().slice(0, 80);
    var selectorHint = buildSelectorHint(target);
    paintOverlay(target, true);
    post('inspect_select', {
      tagName: tagName,
      sourceLoc: sourceLoc,
      textPreview: textPreview,
      selectorHint: selectorHint,
      classPreview: classPreview,
      shiftKey: Boolean(e.shiftKey)
    });
  }

  function onInspectScrollOrResize() {
    if (designModeEnabled && selectedDesignEl && selectedDesignEl.isConnected) {
      paintOverlay(selectedDesignEl, false);
    } else if (inspectEnabled && hoveredEl && hoveredEl.isConnected && !isFlashing) {
      paintOverlay(hoveredEl, false);
    }
  }

  function onInspectPointerLeave() {
    if (designModeEnabled && selectedDesignEl && selectedDesignEl.isConnected) {
      paintOverlay(selectedDesignEl, false);
    } else if (inspectEnabled && !isFlashing) {
      hoveredEl = null;
      hideOverlay();
    }
  }

  function syncCanvasModeListeners() {
    var active = isInteractiveCanvasMode();
    var docEl = document.documentElement;
    if (active) {
      ensureOverlay();
      if (docEl) docEl.setAttribute('data-snap-inspect-active', '1');
      window.addEventListener('pointermove', onPointerMove, true);
      window.addEventListener('pointerdown', onBlockPointer, true);
      window.addEventListener('mousedown', onBlockPointer, true);
      window.addEventListener('click', onInspectClick, true);
      window.addEventListener('dblclick', onDesignDblClick, true);
      window.addEventListener('scroll', onInspectScrollOrResize, true);
      window.addEventListener('resize', onInspectScrollOrResize, true);
      document.addEventListener('pointerleave', onInspectPointerLeave, true);
    } else {
      if (inlineEditingEl) finishInlineTextEdit(true);
      if (docEl) docEl.removeAttribute('data-snap-inspect-active');
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerdown', onBlockPointer, true);
      window.removeEventListener('mousedown', onBlockPointer, true);
      window.removeEventListener('click', onInspectClick, true);
      window.removeEventListener('dblclick', onDesignDblClick, true);
      window.removeEventListener('scroll', onInspectScrollOrResize, true);
      window.removeEventListener('resize', onInspectScrollOrResize, true);
      document.removeEventListener('pointerleave', onInspectPointerLeave, true);
      hoveredEl = null;
      selectedDesignEl = null;
      if (!isFlashing) hideOverlay();
    }
  }

  function setInspectEnabled(next) {
    var enabled = Boolean(next);
    if (inspectEnabled === enabled) return;
    inspectEnabled = enabled;
    if (enabled) designModeEnabled = false;
    syncCanvasModeListeners();
  }

  function setDesignModeEnabled(next) {
    var enabled = Boolean(next);
    if (designModeEnabled === enabled) return;
    designModeEnabled = enabled;
    if (enabled) inspectEnabled = false;
    if (!enabled) selectedDesignEl = null;
    syncCanvasModeListeners();
  }

  function applyDesignLiveStyle(payload) {
    if (!payload || typeof payload !== 'object') return;
    var el = selectedDesignEl;
    if ((!el || !el.isConnected) && payload.sourceLoc) {
      var escapedLoc = String(payload.sourceLoc).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
      try { el = document.querySelector('[data-snap-loc="' + escapedLoc + '"]'); } catch (_) {}
    }
    if (!el) return;
    var styles = payload.styles || {};
    var keys = Object.keys(styles);
    for (var k = 0; k < keys.length; k++) {
      try { el.style[keys[k]] = String(styles[keys[k]]); } catch (_) {}
    }
    if (typeof payload.directText === 'string' && isDirectLeafTextElement(el)) {
      el.textContent = payload.directText;
    }
    paintOverlay(el, false);
  }

  function applyLiveThemeTokens(payload) {
    if (!payload || typeof payload !== 'object') return;
    var tokens = payload.tokens || {};
    var rootEl = document.documentElement;
    if (!rootEl) return;
    var keys = Object.keys(tokens);
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k];
      if (key.indexOf('--') === 0) {
        try { rootEl.style.setProperty(key, String(tokens[key])); } catch (_) {}
      }
    }
  }

  function highlightAnchor(payload) {
    if (flashTimer) {
      window.clearTimeout(flashTimer);
      flashTimer = null;
    }
    isFlashing = false;
    if (!payload || (!payload.sourceLoc && !payload.selectorHint)) {
      if (!inspectEnabled) hideOverlay();
      return;
    }
    var target = null;
    if (payload.selectorHint) {
      try {
        var bySel = document.querySelector(payload.selectorHint);
        if (bySel && (!payload.sourceLoc || getSourceLoc(bySel) === payload.sourceLoc)) {
          target = bySel;
        }
      } catch (_) {}
    }
    if (!target && payload.sourceLoc) {
      var escapedLoc = String(payload.sourceLoc).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
      try {
        target = document.querySelector('[data-snap-loc="' + escapedLoc + '"]');
      } catch (_) {}
    }
    if (!target && payload.selectorHint) {
      try {
        target = document.querySelector(payload.selectorHint);
      } catch (_) {}
    }
    if (!target) {
      if (!inspectEnabled) hideOverlay();
      return;
    }
    try {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    } catch (_) {}
    isFlashing = true;
    paintOverlay(target, true);
    flashTimer = window.setTimeout(function() {
      flashTimer = null;
      isFlashing = false;
      if (inspectEnabled && hoveredEl && hoveredEl.isConnected) {
        paintOverlay(hoveredEl, false);
      } else {
        hideOverlay();
      }
    }, 900);
  }

  window.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && (inspectEnabled || designModeEnabled) && !inlineEditingEl) {
      e.preventDefault();
      post('inspect_escape', {});
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'i' || e.key === 'I' || e.code === 'KeyI')) {
      e.preventDefault();
      post('inspect_toggle_shortcut', {});
    }
  }, true);

  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    if (TARGET_ORIGIN !== '*' && event.origin !== TARGET_ORIGIN) return;
    var d = event.data;
    if (!d || typeof d !== 'object') return;
    if (d.source !== 'snapbuild-host' || d.renderToken !== TOKEN) return;
    if (d.type === 'toggle_inspect') {
      setInspectEnabled(Boolean(d.payload && d.payload.enabled));
    } else if (d.type === 'toggle_design_mode') {
      setDesignModeEnabled(Boolean(d.payload && d.payload.enabled));
    } else if (d.type === 'design_live_style') {
      applyDesignLiveStyle(d.payload);
    } else if (d.type === 'design_live_theme_tokens') {
      applyLiveThemeTokens(d.payload);
    } else if (d.type === 'design_clear_selection') {
      selectedDesignEl = null;
      if (!isFlashing) hideOverlay();
    } else if (d.type === 'highlight_anchor') {
      highlightAnchor(d.payload || null);
    }
  });
`
    : '';

  return `
(function() {
  window.__SNAP_SANDBOX__ = true;
  (function installSandboxStorageShim() {
    function createMemoryStorage() {
      var store = Object.create(null);
      return {
        get length() { return Object.keys(store).length; },
        key: function(i) { var ks = Object.keys(store); return i >= 0 && i < ks.length ? ks[i] : null; },
        getItem: function(k) { var key = String(k); return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
        setItem: function(k, v) { store[String(k)] = String(v); },
        removeItem: function(k) { delete store[String(k)]; },
        clear: function() { store = Object.create(null); }
      };
    }
    ['localStorage', 'sessionStorage'].forEach(function(prop) {
      try {
        var s = window[prop];
        var probe = '__snap_probe__';
        s.setItem(probe, '1');
        s.removeItem(probe);
      } catch (_) {
        try {
          Object.defineProperty(window, prop, {
            configurable: true,
            enumerable: true,
            value: createMemoryStorage()
          });
        } catch (__) {}
      }
    });
  })();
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

  // 虚拟浏览器历史栈：避免 srcdoc(null origin) 下 history.pushState 抛 SecurityError，
  // 且隔离原生 history.back/forward，防止越界回退污染宿主浏览器标签页。
  function normalizeNavPath(raw) {
    if (raw === null || raw === undefined) return '/';
    var str = String(raw).trim();
    if (!str || str === '#' || str === 'about:srcdoc') return '/';
    if (str.indexOf('about:srcdoc') === 0) {
      str = str.slice('about:srcdoc'.length) || '/';
    }
    if (/^https?:\\/\\//i.test(str)) {
      try {
        var u = new URL(str);
        str = (u.pathname || '/') + (u.search || '') + (u.hash || '');
      } catch (_) {}
    }
    if (str.charAt(0) === '#') {
      return str.charAt(1) === '/' ? str.slice(1) : '/' + str;
    }
    if (str.charAt(0) !== '/') {
      str = '/' + str;
    }
    return str;
  }

  function extractHashFromRaw(raw) {
    if (raw === null || raw === undefined) return '';
    var str = String(raw).trim();
    var idx = str.indexOf('#');
    return idx >= 0 ? str.slice(idx) : '';
  }

  var __snapInitialHash = window.location.hash || '';
  var __snapNavStack = [{
    path: normalizeNavPath(__snapInitialHash || '/'),
    hash: __snapInitialHash,
    state: null,
    scrollY: 0
  }];
  var __snapNavIndex = 0;
  var __snapExpectedHash = null;
  window.__SNAP_VIRTUAL_PATH__ = __snapNavStack[0].path;

  function postNavState() {
    var cur = __snapNavStack[__snapNavIndex] || { path: '/' };
    post('nav_state', {
      canGoBack: __snapNavIndex > 0,
      canGoForward: __snapNavIndex < __snapNavStack.length - 1,
      currentPath: cur.path || '/',
      index: __snapNavIndex,
      length: __snapNavStack.length
    });
  }

  function dispatchSyntheticPopState(state) {
    try {
      window.dispatchEvent(new PopStateEvent('popstate', { state: state }));
    } catch (_) {
      try {
        var ev = document.createEvent('Event');
        ev.initEvent('popstate', false, false);
        ev.state = state;
        window.dispatchEvent(ev);
      } catch (_) {}
    }
  }

  function dispatchSyntheticHashChange(oldHash, newHash) {
    try {
      window.dispatchEvent(new HashChangeEvent('hashchange', {
        oldURL: 'about:srcdoc' + (oldHash || ''),
        newURL: 'about:srcdoc' + (newHash || '')
      }));
    } catch (_) {
      try {
        window.dispatchEvent(new Event('hashchange'));
      } catch (_) {}
    }
  }

  function applyHashSilently(nextHash) {
    var curHash = window.location.hash || '';
    var targetHash = nextHash && nextHash !== '#' ? nextHash : '';
    if (curHash === targetHash) return false;
    __snapExpectedHash = targetHash;
    try {
      // 在 about:srcdoc 沙箱内绝不能调用 location.replace('#...')，Chromium 会尝试重导航并销毁 srcdoc 文档；
      // 仅更新 location.hash 即可在当前文档内安全切换锚点并触发原生 hashchange。
      window.location.hash = targetHash;
      return true;
    } catch (_) {
      __snapExpectedHash = null;
      return false;
    }
  }

  function pushVirtualNavEntry(nextPath, nextHash, stateVal) {
    var prevEntry = __snapNavStack[__snapNavIndex];
    if (prevEntry) {
      prevEntry.scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    }
    __snapNavStack = __snapNavStack.slice(0, __snapNavIndex + 1);
    __snapNavStack.push({
      path: nextPath || '/',
      hash: nextHash || '',
      state: stateVal === undefined ? null : stateVal,
      scrollY: 0
    });
    if (__snapNavStack.length > 100) {
      __snapNavStack.shift();
    }
    __snapNavIndex = __snapNavStack.length - 1;
    window.__SNAP_VIRTUAL_PATH__ = __snapNavStack[__snapNavIndex].path;
    postNavState();
  }

  function stepNav(delta) {
    var d = Number(delta) || 0;
    if (d === 0) return;
    var nextIndex = __snapNavIndex + d;
    if (nextIndex < 0 || nextIndex >= __snapNavStack.length) return;
    var prevEntry = __snapNavStack[__snapNavIndex];
    if (prevEntry) {
      prevEntry.scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    }
    __snapNavIndex = nextIndex;
    var target = __snapNavStack[__snapNavIndex];
    window.__SNAP_VIRTUAL_PATH__ = target.path;

    var oldHash = prevEntry ? (prevEntry.hash || '') : '';
    var newHash = target.hash || '';
    var hashApplied = false;
    if (oldHash !== newHash) {
      hashApplied = applyHashSilently(newHash);
      if (!hashApplied) {
        dispatchSyntheticHashChange(oldHash, newHash);
      }
    }
    if (!hashApplied || target.state !== null) {
      dispatchSyntheticPopState(target.state);
    }

    try {
      if (typeof target.scrollY === 'number') {
        window.scrollTo(0, target.scrollY);
      }
    } catch (_) {}
    postNavState();
  }

  function navigateToPath(rawInput) {
    var raw = String(rawInput || '/').trim();
    if (!raw) raw = '/';
    var nextPath = normalizeNavPath(raw);
    var nextHash = raw.charAt(0) === '#'
      ? (raw === '#' ? '' : raw)
      : (raw.indexOf('#') >= 0
          ? raw.slice(raw.indexOf('#'))
          : (nextPath === '/' ? '' : '#' + nextPath));
    var prevEntry = __snapNavStack[__snapNavIndex];
    var oldHash = prevEntry ? (prevEntry.hash || '') : '';
    if (prevEntry && prevEntry.path === nextPath && oldHash === nextHash) {
      postNavState();
      return;
    }
    pushVirtualNavEntry(nextPath, nextHash, null);
    var hashApplied = false;
    if (oldHash !== nextHash) {
      hashApplied = applyHashSilently(nextHash);
      if (!hashApplied) {
        dispatchSyntheticHashChange(oldHash, nextHash);
      }
    }
    if (!hashApplied) {
      dispatchSyntheticPopState(null);
    }
    if (nextHash && nextHash.length > 1 && nextHash.charAt(1) !== '/') {
      try {
        var anchorEl = document.getElementById(decodeURIComponent(nextHash.slice(1)));
        if (anchorEl && typeof anchorEl.scrollIntoView === 'function') {
          anchorEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } catch (_) {}
    } else if (nextPath === '/') {
      try { window.scrollTo(0, 0); } catch (_) {}
    }
  }

  (function installVirtualHistory() {
    var hist = window.history;
    if (!hist) return;
    try {
      Object.defineProperty(hist, 'state', {
        configurable: true,
        get: function() {
          var cur = __snapNavStack[__snapNavIndex];
          return cur ? cur.state : null;
        }
      });
    } catch (_) {}
    try {
      Object.defineProperty(hist, 'length', {
        configurable: true,
        get: function() {
          return __snapNavStack.length;
        }
      });
    } catch (_) {}

    hist.pushState = function(state, unused, url) {
      var cur = __snapNavStack[__snapNavIndex] || { path: '/', hash: '' };
      var hasUrl = url !== undefined && url !== null && String(url).trim() !== '';
      var nextPath = hasUrl ? normalizeNavPath(url) : cur.path;
      var nextHash = hasUrl ? extractHashFromRaw(url) : cur.hash;
      pushVirtualNavEntry(nextPath, nextHash, state);
      if (hasUrl && String(url).trim().charAt(0) === '#') {
        applyHashSilently(nextHash);
      }
    };

    hist.replaceState = function(state, unused, url) {
      var cur = __snapNavStack[__snapNavIndex];
      if (!cur) return;
      var hasUrl = url !== undefined && url !== null && String(url).trim() !== '';
      if (hasUrl) {
        cur.path = normalizeNavPath(url);
        cur.hash = extractHashFromRaw(url);
        window.__SNAP_VIRTUAL_PATH__ = cur.path;
        if (String(url).trim().charAt(0) === '#') {
          applyHashSilently(cur.hash);
        }
      }
      cur.state = state === undefined ? null : state;
      postNavState();
    };

    hist.back = function() { stepNav(-1); };
    hist.forward = function() { stepNav(1); };
    hist.go = function(delta) {
      var d = Number(delta);
      if (!d) {
        postNavState();
        return;
      }
      stepNav(d);
    };
  })();

  window.addEventListener('hashchange', function() {
    var curHash = window.location.hash || '';
    if (__snapExpectedHash !== null && curHash === __snapExpectedHash) {
      __snapExpectedHash = null;
      return;
    }
    __snapExpectedHash = null;
    var nextPath = normalizeNavPath(curHash || '/');
    var curEntry = __snapNavStack[__snapNavIndex];
    if (curEntry && curEntry.hash === curHash && curEntry.path === nextPath) {
      postNavState();
      return;
    }
    pushVirtualNavEntry(nextPath, curHash, null);
  });

  // 冒泡阶段监听链接点击：不干扰 React/Vue onClick(preventDefault)，
  // 为锚点跳转保留回退前滚动位置，并拦截会破坏 about:srcdoc 的站内相对路径跳转。
  document.addEventListener('click', function(e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    var target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    var link = target.closest('a[href]');
    if (!link) return;
    var href = (link.getAttribute('href') || '').trim();
    if (!href) return;
    if (href.charAt(0) === '#') {
      e.preventDefault();
      navigateToPath(href);
      return;
    }
    var targetAttr = (link.getAttribute('target') || '').toLowerCase();
    if (targetAttr === '_blank' || /^(https?:|mailto:|tel:|javascript:|data:|blob:)/i.test(href)) {
      return;
    }
    e.preventDefault();
    navigateToPath(href);
  }, false);

  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    if (TARGET_ORIGIN !== '*' && event.origin !== TARGET_ORIGIN) return;
    var d = event.data;
    if (!d || typeof d !== 'object') return;
    if (d.source !== 'snapbuild-host' || d.renderToken !== TOKEN) return;
    if (d.type === 'nav_back') {
      stepNav(-1);
    } else if (d.type === 'nav_forward') {
      stepNav(1);
    } else if (d.type === 'nav_go') {
      navigateToPath(d.payload && d.payload.path ? d.payload.path : '/');
    }
  });
${telemetryBlock}
  window.__SNAP_REPORT_READY__ = function() {
    post('ready', { timestamp: Date.now() });
    postNavState();
    scheduleVisualHealthCheck();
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
        if (consoleCount < 120) {
          consoleCount++;
          var args = Array.prototype.slice.call(arguments, 0, 5).map(function(arg) {
            if (typeof arg === 'string') return arg.slice(0, 300);
            try { return JSON.stringify(arg).slice(0, 300); } catch (_) { return String(arg).slice(0, 300); }
          });
          post('console', { level: level, args: args, timestamp: Date.now() });
        }
      } catch (_) {}
      return orig.apply(console, arguments);
    };
  });
${inspectBlock}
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

function compileHtmlStack(
  fileMap: Map<string, string>,
  entryPath: string,
  origin: string,
  renderToken: string,
  theme: 'dark' | 'light',
  enableInspect: boolean,
  enableTelemetry: boolean,
  enableCjkFonts: boolean,
): SandboxCompileResult {
  const warnings: string[] = [];
  const rawHtml = fileMap.get(entryPath) ?? '';
  const entryDir = dirname(entryPath);
  const tailwindUrl = `${origin}/sandbox/tailwindcss-browser.js`;
  const csp = buildCspContent(origin, false);
  const bridgeScript = buildBridgeScript(renderToken, origin, enableInspect, enableTelemetry);
  const fontFacesCss = buildSandboxFontFacesCss(origin, { enableCjkFonts });
  const baseStyleCss = buildSandboxBaseStyleCss(theme);
  const tailwindConfigCss = buildSandboxTailwindConfigCss();

  // 先在原始源码上按真实行号注入定位标记，避免后续内联脚本/头标签导致行号偏移
  let html = enableInspect ? injectHtmlSourceLocs(rawHtml, entryPath, 1) : rawHtml;

  // 移除可能触发 CSP 报错的外网 CDN 脚本与 Google Fonts 外链（由离线字体别名与内置 Tailwind 承接）
  html = html.replace(
    /<script[^>]+src=["']https?:\/\/cdn\.tailwindcss\.com[^"']*["'][^>]*>\s*<\/script>/gi,
    '',
  );
  html = html.replace(
    /<link\b[^>]+href=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*["'][^>]*>/gi,
    '',
  );

  // 清洗内联 <style> 中的未分层全局 reset，防止覆盖 Tailwind v4 @layer utilities
  html = html.replace(
    /<style\b([^>]*)>([\s\S]*?)<\/style>/gi,
    (full, attrs: string, body: string) => {
      if (/type\s*=\s*["']text\/tailwindcss["']/i.test(attrs)) {
        const cleaned = body
          .replace(/@import\s+(?:url\([^)]*\)|["'][^"']+["'])[^;]*;?/gi, '')
          .replace(/@tailwind\s+(?:base|components|utilities)\s*;?/gi, '')
          .trim();
        return cleaned ? `<style type="text/tailwindcss">${escapeInlineStyle(cleaned)}</style>` : '';
      }
      if (!body.trim()) return full;
      const { plainCss, tailwindCss } = sanitizeUserCss(body);
      const tags: string[] = [];
      if (plainCss) tags.push(`<style${attrs}>${escapeInlineStyle(plainCss)}</style>`);
      if (tailwindCss) {
        tags.push(`<style type="text/tailwindcss">${escapeInlineStyle(tailwindCss)}</style>`);
      }
      return tags.join('\n');
    },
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

  // 若 <html> 存在但未显式指定 dark / light 类，则补充宿主当前主题类
  html = html.replace(/<html(\b[^>]*)>/i, (full, attrs: string) => {
    const classMatch = /\bclass\s*=\s*(["'])([^"']*)\1/i.exec(attrs);
    if (classMatch) {
      const classes = classMatch[2].split(/\s+/).filter(Boolean);
      if (classes.includes('dark') || classes.includes('light')) {
        return full;
      }
      const nextAttrs = attrs.replace(
        /\bclass\s*=\s*(["'])([^"']*)\1/i,
        `class=${classMatch[1]}${classMatch[2]} ${theme}${classMatch[1]}`,
      );
      return `<html${nextAttrs}>`;
    }
    return `<html${attrs} class="${theme}">`;
  });

  // 按严格级联顺序注入：@layer 声明 -> 离线字体 -> @layer base 语义底座 -> Tailwind v4 配置 -> 桥接与运行时
  const headInject = [
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    `<style data-snap-layers>@layer theme, base, components, utilities;</style>`,
    `<style data-snap-fonts>${escapeInlineStyle(fontFacesCss)}</style>`,
    `<style data-snap-base>${escapeInlineStyle(baseStyleCss)}</style>`,
    `<style type="text/tailwindcss">${escapeInlineStyle(tailwindConfigCss)}</style>`,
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

  return { srcdoc: rewriteSandboxAssetUrls(html, origin, theme), warnings };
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

// 通过浅拷贝读取导出，避免入口仅使用 export default 时 esbuild 发出静态属性缺失噪声告警
const mod = Object.assign({}, UserModule);
const UserApp =
  mod['default'] ||
  mod['App'] ||
  Object.values(mod).find((v) => typeof v === 'function');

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

const mod = Object.assign({}, UserModule);
const UserApp =
  mod['default'] ||
  mod['App'] ||
  Object.values(mod).find((v) => v && (typeof v === 'object' || typeof v === 'function'));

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
  const {
    frontendStack,
    backendStack,
    entryFile,
    files,
    renderToken,
    theme = 'dark',
    enableInspect = false,
    enableTelemetry = enableInspect,
    enableCjkFonts = true,
    runtimeProxyBaseUrl = null,
  } = input;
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
    return compileHtmlStack(
      fileMap,
      resolvedEntry,
      origin,
      renderToken,
      theme,
      enableInspect,
      enableTelemetry,
      enableCjkFonts,
    );
  }

  const esbuildApi = await getEsbuild();
  const frontendRoot = detectFrontendRoot(fileMap, resolvedEntry, backendStack);
  const collectedCss = new Map<string, string>();
  const warnings: string[] = [];
  const isReactStack = frontendStack === 'react-ts' || frontendStack === 'react-js';
  let usedBuiltinUiKit = false;
  const usedSecondaryPackages = new Set<string>();
  const usedDynamicPackages = new Map<string, DynamicPackageEntry>();

  // 预扫描工作区裸 npm 依赖并单次批量向服务端解析打包，避免构建阶段串行往返
  const candidateDynamicSpecs = extractBareImportSpecifiers(fileMap).filter((spec) => {
    if (VENDOR_SET.has(spec) || SECONDARY_SET.has(spec)) return false;
    return parseNpmPackageSpecifier(spec).ok;
  });
  const preResolveErrors: Record<string, string> = {};
  if (candidateDynamicSpecs.length > 0) {
    try {
      const resolvedBatch = await resolveDynamicPackagesViaApi(origin, candidateDynamicSpecs);
      Object.assign(preResolveErrors, resolvedBatch.errors);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      for (const spec of candidateDynamicSpecs) {
        preResolveErrors[spec] = msg;
      }
    }
  }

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

      // 2. 路由全部模块引用：白名单包 / 二级扩展 / 相对路径 / @/ 别名 / 同源动态 npm 依赖
      build.onResolve({ filter: /.*/ }, async (args) => {
        const specifier = args.path;

        // 白名单离线包
        if (VENDOR_SET.has(specifier)) {
          return {
            path: specifier,
            namespace: 'snap-vendor',
          };
        }

        // 按需懒加载二级扩展库（echarts / d3 / three / leaflet）
        if (SECONDARY_SET.has(specifier)) {
          usedSecondaryPackages.add(specifier);
          return {
            path: specifier,
            namespace: 'snap-ext',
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

        // @/ 别名映射当前前端根 src/（工作区同名文件始终优先生效，未命中时回落至内置 26 个 UI Kit 组件）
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
          if (isReactStack) {
            const builtinUiKitKey = resolveBuiltinUiKitImport(specifier);
            if (builtinUiKitKey) {
              usedBuiltinUiKit = true;
              return {
                path: builtinUiKitKey,
                namespace: 'snap-ui-kit',
              };
            }
          }
          return {
            errors: [
              {
                text: `无法解析别名路径 "${specifier}"（已尝试 ${primaryCandidate}；内置 UI 组件支持 @/lib/utils 及 @/components/ui/{${SANDBOX_UI_KIT_COMPONENTS.slice(0, 6).join(', ')}, ...}）`,
              },
            ],
          };
        }

        // 同源动态 npm 依赖：经服务端按需安装打包并缓存后挂载至 window.__SNAP_DYN__
        const checked = parseNpmPackageSpecifier(specifier);
        if (!checked.ok) {
          return {
            errors: [
              {
                text: `沙箱不支持外部依赖 "${specifier}"：${checked.reason}。请移除该依赖或点击「交给 AI 一键修复」。`,
              },
            ],
          };
        }

        let entry = browserDynamicPkgCache.get(specifier);
        let resolveErr = preResolveErrors[specifier];
        if (!entry && !resolveErr) {
          try {
            const single = await resolveDynamicPackagesViaApi(origin, [specifier]);
            entry = single.entries[specifier];
            resolveErr = single.errors[specifier];
          } catch (err) {
            resolveErr = err instanceof Error ? err.message : String(err);
          }
        }

        if (entry) {
          usedDynamicPackages.set(specifier, entry);
          for (const secDep of entry.externalSecondaryDeps) {
            usedSecondaryPackages.add(secDep);
          }
          return {
            path: specifier,
            namespace: 'snap-dyn',
          };
        }

        return {
          errors: [
            {
              text: `无法动态加载外部依赖 "${specifier}"：${resolveErr || '未知解析错误'}。请检查包名是否正确或点击「交给 AI 一键修复」。`,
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

        // React 19 生产包中 react/jsx-dev-runtime.jsxDEV 为 undefined，
        // 统一包装并桥接到 react/jsx-runtime，同时在工作台点选模式下为原生标签附加 data-snap-loc。
        if (args.path === 'react/jsx-dev-runtime') {
          return {
            contents: `
const devRt = window.__SNAP_VENDOR__["react/jsx-dev-runtime"] || {};
const prodRt = window.__SNAP_VENDOR__["react/jsx-runtime"] || {};
const rawJsxDEV = typeof devRt.jsxDEV === "function" ? devRt.jsxDEV : null;
const fallbackJsx = typeof prodRt.jsx === "function" ? prodRt.jsx : null;
const fallbackJsxs = typeof prodRt.jsxs === "function" ? prodRt.jsxs : fallbackJsx;
const Fragment = devRt.Fragment || prodRt.Fragment;
const injectLoc = ${enableInspect ? 'true' : 'false'};
function jsxDEV(type, props, key, isStaticChildren, source, self) {
  var nextProps = props;
  if (
    injectLoc &&
    typeof type === "string" &&
    source &&
    source.fileName &&
    typeof source.lineNumber === "number" &&
    (!props || props["data-snap-loc"] == null)
  ) {
    nextProps = Object.assign({}, props, {
      "data-snap-loc":
        source.fileName +
        ":" +
        source.lineNumber +
        (typeof source.columnNumber === "number" ? ":" + source.columnNumber : "")
    });
  }
  if (rawJsxDEV) {
    return rawJsxDEV(type, nextProps, key, isStaticChildren, source, self);
  }
  var fn = isStaticChildren ? fallbackJsxs : fallbackJsx;
  return fn(type, nextProps || {}, key);
}
module.exports = { Fragment: Fragment, jsxDEV: jsxDEV };
`,
            loader: 'js',
          };
        }

        return {
          contents: `module.exports = window.__SNAP_VENDOR__[${JSON.stringify(args.path)}];`,
          loader: 'js',
        };
      });

      // 3b. 内置 shadcn/ui 组件从 window.__SNAP_UI__ 同步加载（共享 vendor.js 唯一 React 19 实例）
      build.onLoad({ filter: /.*/, namespace: 'snap-ui-kit' }, (args) => ({
        contents: `module.exports = window.__SNAP_UI__[${JSON.stringify(args.path)}];`,
        loader: 'js',
      }));

      // 3c. 按需二级扩展包从 window.__SNAP_EXT__ 加载（仅在源码实际 import 时按需注入脚本）
      build.onLoad({ filter: /.*/, namespace: 'snap-ext' }, (args) => ({
        contents: `module.exports = (window.__SNAP_EXT__ && window.__SNAP_EXT__[${JSON.stringify(args.path)}]) || {};`,
        loader: 'js',
      }));

      // 3d. 同源动态 npm 依赖从 window.__SNAP_DYN__ 加载（共享唯一 React/Three 等底座实例）
      build.onLoad({ filter: /.*/, namespace: 'snap-dyn' }, (args) => ({
        contents: `module.exports = (window.__SNAP_DYN__ && window.__SNAP_DYN__[${JSON.stringify(args.path)}]) || {};`,
        loader: 'js',
      }));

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
            contents: rewritePlaceholderSvgUrls(source, theme),
            loader: 'json',
          };
        }

        // 在 esbuild 将中文字符转义为 \uXXXX 之前先行重写离线占位图 URL，根除含中文参数占位图破图
        let codeToTransform = rewritePlaceholderSvgUrls(source, theme);
        let loader: esbuild.Loader = getLoaderFromPath(filePath);

        if (filePath.toLowerCase().endsWith('.vue')) {
          const sfc = transformVueSfc(source, filePath, {
            collectedCss,
            transformTemplate: enableInspect
              ? (body, startLine) => injectHtmlSourceLocs(body, filePath, startLine)
              : undefined,
          });
          codeToTransform = sfc.code;
          loader = sfc.loader;
        }

        const useJsxDev =
          enableInspect &&
          (frontendStack === 'react-ts' || frontendStack === 'react-js') &&
          (loader === 'tsx' || loader === 'jsx');

        // 先用 esbuild.transform 剥离 TS 类型与 JSX，再交给 acorn 注入循环计数器
        const transformed = await esbuildApi.transform(codeToTransform, {
          loader,
          jsx: 'automatic',
          jsxDev: useJsxDev,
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
  const uiKitUrl = `${origin}/sandbox/ui-kit.js`;
  const tailwindUrl = `${origin}/sandbox/tailwindcss-browser.js`;
  const resolvedRuntimeProxy = normalizeRuntimeProxyUrl(origin, runtimeProxyBaseUrl);
  const csp = buildCspContent(origin, frontendStack === 'vue-ts', resolvedRuntimeProxy);
  const bridgeScript = buildBridgeScript(renderToken, origin, enableInspect, enableTelemetry);
  const runtimeBridgeScript = resolvedRuntimeProxy
    ? `<script>window.__SNAP_RUNTIME_API_BASE__ = ${JSON.stringify(resolvedRuntimeProxy)};</script>`
    : '';
  const secondaryScripts = Array.from(usedSecondaryPackages)
    .sort()
    .map((pkg) => {
      const cssTag =
        pkg === 'leaflet' ? `<link rel="stylesheet" href="${origin}/sandbox/ext/leaflet.css" />` : '';
      return `${cssTag}<script src="${origin}/sandbox/ext/${pkg}.js"></script>`;
    })
    .join('\n  ');
  const dynamicPackageTags = Array.from(usedDynamicPackages.values())
    .sort((a, b) => a.specifier.localeCompare(b.specifier))
    .map((entry) => {
      const cssTag = entry.cssUrl
        ? `<link rel="stylesheet" href="${origin}${entry.cssUrl}" />`
        : '';
      const jsTag = entry.isCssOnly ? '' : `<script src="${origin}${entry.jsUrl}"></script>`;
      return `${cssTag}${jsTag}`;
    })
    .filter(Boolean)
    .join('\n  ');
  const fontFacesCss = buildSandboxFontFacesCss(origin, { enableCjkFonts });
  const baseStyleCss = buildSandboxBaseStyleCss(theme);
  const tailwindConfigCss = buildSandboxTailwindConfigCss();
  const resolvedPlainCss = rewriteSandboxAssetUrls(plainStyles.join('\n\n'), origin, theme);
  const resolvedTailwindCss = rewriteSandboxAssetUrls(tailwindStyles.join('\n\n'), origin, theme);
  const resolvedBundledCode = rewriteSandboxAssetUrls(bundledCode, origin, theme);

  const srcdoc = `<!doctype html>
<html lang="zh-CN" class="${theme}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <style data-snap-layers>@layer theme, base, components, utilities;</style>
  <style data-snap-fonts>${escapeInlineStyle(fontFacesCss)}</style>
  <style data-snap-base>${escapeInlineStyle(baseStyleCss)}</style>
  <style type="text/tailwindcss">${escapeInlineStyle(tailwindConfigCss)}</style>
  ${resolvedPlainCss ? `<style>${escapeInlineStyle(resolvedPlainCss)}</style>` : ''}
  ${
    resolvedTailwindCss
      ? `<style type="text/tailwindcss">${escapeInlineStyle(resolvedTailwindCss)}</style>`
      : ''
  }
  <script>${escapeInlineScript(bridgeScript)}</script>
  ${runtimeBridgeScript}
  <script src="${tailwindUrl}"></script>
  <script src="${vendorUrl}"></script>
  ${usedBuiltinUiKit ? `<script src="${uiKitUrl}"></script>` : ''}
  ${secondaryScripts}
  ${dynamicPackageTags}
</head>
<body>
  <div id="root"></div>
  <script>${escapeInlineScript(resolvedBundledCode)}</script>
</body>
</html>`;

  return { srcdoc, warnings };
}
