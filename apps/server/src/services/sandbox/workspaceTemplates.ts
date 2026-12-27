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

const BASE_PACKAGE_VERSIONS: Record<string, string> = {
  react: '^19.1.0',
  'react-dom': '^19.1.0',
  vue: '^3.5.13',
  vite: '^6.3.5',
  '@vitejs/plugin-react': '^4.5.0',
  '@vitejs/plugin-vue': '^5.2.4',
  tailwindcss: '^4.1.7',
  '@tailwindcss/vite': '^4.1.7',
  typescript: '^5.8.3',
  '@types/react': '^19.1.5',
  '@types/react-dom': '^19.1.5',
  'lucide-react': '^0.511.0',
  clsx: '^2.1.1',
  'tailwind-merge': '^3.3.0',
  'class-variance-authority': '^0.7.1',
  recharts: '^3.11.3',
  echarts: '^6.1.0',
  d3: '^7.9.2',
  three: '^0.188.0',
  '@types/three': '^0.188.0',
  leaflet: '^1.9.4',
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

// 通用主题自适应细滚动条底座（位于 @layer base，透明轨道 + currentColor 半透明滑块，
// 无论应用是否给 <html> 挂 .dark 类，深浅色及定制色系卡片都能自动贴合主题，且允许用户自定义样式轻松覆盖）
const ADAPTIVE_SCROLLBAR_BASE_RULES = `  *::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  *::-webkit-scrollbar-track {
    background: transparent;
  }
  *::-webkit-scrollbar-thumb {
    background-color: color-mix(in srgb, currentColor 24%, transparent);
    border-radius: 9999px;
    border: 1px solid transparent;
    background-clip: content-box;
  }
  *::-webkit-scrollbar-thumb:hover {
    background-color: color-mix(in srgb, currentColor 42%, transparent);
  }
  *::-webkit-scrollbar-corner {
    background: transparent;
  }
  *::-webkit-scrollbar-button {
    display: none;
    width: 0;
    height: 0;
  }
  @supports not selector(::-webkit-scrollbar) {
    * {
      scrollbar-width: thin;
      scrollbar-color: color-mix(in srgb, currentColor 24%, transparent) transparent;
    }
  }`;

export const DEFAULT_HTML_SCROLLBAR_STYLE_TAG = `    <style data-snapbuild-scrollbar-base="1">
      @layer base {
${ADAPTIVE_SCROLLBAR_BASE_RULES}
      }
    </style>`;

export const DEFAULT_LOCAL_FONTS_LINK_TAG =
  '    <link rel="stylesheet" href="/sandbox/fonts/fonts.css" data-snapbuild-fonts="1" />';

const DEFAULT_FONT_LINK_TAGS = `${DEFAULT_LOCAL_FONTS_LINK_TAG}
${DEFAULT_HTML_SCROLLBAR_STYLE_TAG}`;

const DEFAULT_TAILWIND_INDEX_CSS = `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

:root {
  color-scheme: light;
  --font-sans: "Plus Jakarta Sans", "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
  --font-display: "Space Grotesk", "Noto Sans SC", "PingFang SC", system-ui, sans-serif;
  --font-serif: "Instrument Serif", "Playfair Display", "Noto Serif SC", "Songti SC", Georgia, serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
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
  color-scheme: dark;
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
  --font-sans: var(--font-sans);
  --font-display: var(--font-display);
  --font-serif: var(--font-serif);
  --font-mono: var(--font-mono);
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
${ADAPTIVE_SCROLLBAR_BASE_RULES}
}
`;

const ALIAS_IMPORT_RE =
  /(?:import\s+[\s\S]*?\s+from\s+|import\s+|export\s+[\s\S]*?\s+from\s+|import\s*\(\s*)['"](@\/(?:components\/(?:ui|motion)\/[a-z0-9-]+|lib\/utils)(?:\.(?:tsx|ts|jsx|js))?)['"]/gi;

let cachedUiKitRoot: string | null | undefined;

function findUiKitSourceRoot(): string | null {
  if (cachedUiKitRoot !== undefined) {
    return cachedUiKitRoot;
  }
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth++) {
    const candidate = path.join(cursor, 'packages', 'sandbox-ui-kit', 'src');
    if (fs.existsSync(path.join(candidate, 'lib', 'utils.ts'))) {
      cachedUiKitRoot = candidate;
      return candidate;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  cachedUiKitRoot = null;
  return null;
}

function readUiKitFile(uiKitRoot: string, key: string): { relPath: string; content: string } | null {
  if (key === 'lib/utils') {
    const p = path.join(uiKitRoot, 'lib', 'utils.ts');
    return fs.existsSync(p) ? { relPath: 'src/lib/utils.ts', content: fs.readFileSync(p, 'utf8') } : null;
  }
  if (key.startsWith('components/ui/')) {
    const slug = key.slice('components/ui/'.length);
    if (!/^[a-z0-9-]+$/.test(slug)) return null;
    const p = path.join(uiKitRoot, 'components', 'ui', `${slug}.tsx`);
    return fs.existsSync(p)
      ? { relPath: `src/components/ui/${slug}.tsx`, content: fs.readFileSync(p, 'utf8') }
      : null;
  }
  if (key.startsWith('components/motion/')) {
    const slug = key.slice('components/motion/'.length);
    if (!/^[a-z0-9-]+$/.test(slug)) return null;
    const p = path.join(uiKitRoot, 'components', 'motion', `${slug}.tsx`);
    return fs.existsSync(p)
      ? { relPath: `src/components/motion/${slug}.tsx`, content: fs.readFileSync(p, 'utf8') }
      : null;
  }
  return null;
}

// 新建 React 工作区默认预物化的高频 shadcn/ui 核心组件与工具函数清单，方便 Agent 通过 list_files 立即复用
export const PRE_MATERIALIZED_UI_KIT_KEYS = [
  'lib/utils',
  'components/ui/button',
  'components/ui/card',
  'components/ui/badge',
  'components/ui/input',
  'components/ui/tabs',
  'components/ui/dialog',
  'components/ui/select',
  'components/ui/slider',
  'components/ui/switch',
  'components/ui/separator',
  'components/ui/sheet',
  'components/ui/tooltip',
] as const;

export const PRE_MATERIALIZED_UI_KIT_REL_PATHS: readonly string[] =
  PRE_MATERIALIZED_UI_KIT_KEYS.map((key) =>
    key === 'lib/utils' ? 'src/lib/utils.ts' : `src/${key}.tsx`,
  );

let cachedPreMaterializedCanonicalByRelPath: Map<string, string> | null = null;

function getPreMaterializedCanonicalByRelPath(): Map<string, string> {
  if (cachedPreMaterializedCanonicalByRelPath) {
    return cachedPreMaterializedCanonicalByRelPath;
  }
  const map = new Map<string, string>();
  const uiKitRoot = findUiKitSourceRoot();
  if (uiKitRoot) {
    for (const key of PRE_MATERIALIZED_UI_KIT_KEYS) {
      const loaded = readUiKitFile(uiKitRoot, key);
      if (loaded) {
        map.set(loaded.relPath, loaded.content.replace(/\r\n/g, '\n'));
      }
    }
  }
  cachedPreMaterializedCanonicalByRelPath = map;
  return map;
}

/**
 * 若某相对路径属于 SnapBuild 自动补齐的默认样式或预物化内置 UI 组件，返回其标准默认源码；
 * 供工作区版本同步/放弃草稿时做原地比对恢复，避免先删后建触发不必要的 Vite 整页重载。
 */
export function getCanonicalScaffoldDefaultContent(relPath: string): string | null {
  const normalized = relPath.replace(/\\/g, '/').replace(/^frontend\//, '');
  if (normalized === 'src/index.css') {
    return DEFAULT_TAILWIND_INDEX_CSS;
  }
  const canonical = getPreMaterializedCanonicalByRelPath().get(normalized);
  return canonical ?? null;
}

/**
 * 判断磁盘上的预物化 shadcn/ui 文件是否与内置源码完全一致（忽略 CRLF/LF 差异），
 * 防止空白工作区恢复探测把未改动预物化组件误判为未落库代码。
 */
export function isUntouchedPreMaterializedUiKitFile(relPath: string, content: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  const stripped = normalized.startsWith('frontend/')
    ? normalized.slice('frontend/'.length)
    : normalized;
  const canonical = getPreMaterializedCanonicalByRelPath().get(stripped);
  if (canonical === undefined) {
    return false;
  }
  return content.replace(/\r\n/g, '\n') === canonical;
}

/**
 * 当工作区源码引用了 `@/components/ui/*`、`@/components/motion/*` 或 `@/lib/utils` 且尚未自定义时，
 * 直接将标准组件源码物化到真实工作区目录，使 Vite 构建与导出零私有运行时依赖。
 */
export function materializeMissingUiKitSources(frontendDir: string, sourceFiles: Map<string, string>): string[] {
  const uiKitRoot = findUiKitSourceRoot();
  if (!uiKitRoot) return [];

  const queue: string[] = [];
  const seen = new Set<string>();
  const collectKeys = (source: string) => {
    ALIAS_IMPORT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ALIAS_IMPORT_RE.exec(source)) !== null) {
      const key = m[1] ? resolveBuiltinUiKitImport(m[1]) : null;
      if (key && !seen.has(key)) {
        seen.add(key);
        queue.push(key);
      }
    }
  };

  for (const [rel, content] of sourceFiles.entries()) {
    if (/\.(?:tsx|ts|jsx|js|mjs)$/i.test(rel)) {
      collectKeys(content);
    }
  }

  const created: string[] = [];
  while (queue.length > 0) {
    const key = queue.shift()!;
    const loaded = readUiKitFile(uiKitRoot, key);
    if (!loaded) continue;
    const dest = path.join(frontendDir, loaded.relPath);
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, loaded.content, 'utf8');
      created.push(loaded.relPath);
      collectKeys(loaded.content);
    }
  }
  return created;
}

/**
 * 构造注入于子路径反向代理预览 HTML <head> 顶部的轻量运行时前缀桥接脚本：
 * - 将 SnapBuild 虚拟签名素材路径 `/__snap_asset__/<id>/<sig>.<ext>` 直接改写为 `/api/public/assets/<id>/<sig>.<ext>`；
 * - 在 `/preview/<sessionId>/<token>/` 下自动把用户代码中根相对的 `fetch('/api/...')`、
 *   `TextureLoader`/`img`/`audio`/`video` `src="/assets/..."`、XHR 与 EventSource 透明重写到当前预览前缀；
 * - 导出或以根路径 `'/'` 运行时零注入、零入侵。
 */
export function buildPreviewBasePathShimScript(basePath: string): string {
  const cleanBase = basePath.replace(/\/+$/, '');
  if (!cleanBase || cleanBase === '/') return '';
  return `(function(){var B=${JSON.stringify(cleanBase)};function rw(u){if(typeof u!=="string")return u;if(u.indexOf("/__snap_asset__/")===0){return "/api/public/assets/"+u.slice(16);}if(u.indexOf("__snap_asset__/")===0){return "/api/public/assets/"+u.slice(15);}if(B&&u.indexOf(B+"/__snap_asset__/")===0){return "/api/public/assets/"+u.slice(B.length+16);}if(u===B||u.indexOf(B+"/")===0)return u;if(u.charAt(0)==="/"&&u.charAt(1)!=="/"&&u.indexOf("/preview/")!==0&&u.indexOf("/api/public/")!==0&&u.indexOf("/sandbox/")!==0){return B+u;}return u;}var _f=window.fetch;if(_f){window.fetch=function(input,init){if(typeof input==="string"){input=rw(input);}else if(typeof URL!=="undefined"&&input instanceof URL&&input.origin===location.origin){var np=rw(input.pathname);if(np!==input.pathname)input=new URL(np+input.search+input.hash,input.origin);}else if(input&&typeof input==="object"&&typeof input.url==="string"){try{var p=new URL(input.url,location.href);if(p.origin===location.origin){var np2=rw(p.pathname);if(np2!==p.pathname)input=new Request(p.origin+np2+p.search+p.hash,input);}}catch(_){}}return _f.call(this,input,init);};}var _xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){if(typeof u==="string")arguments[1]=rw(u);return _xo.apply(this,arguments);};function pp(C,k){if(!C||!C.prototype)return;var d=Object.getOwnPropertyDescriptor(C.prototype,k);if(d&&d.set&&d.configurable){Object.defineProperty(C.prototype,k,{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){return d.set.call(this,typeof v==="string"?rw(v):v);}});}}pp(window.HTMLImageElement,"src");pp(window.HTMLAudioElement,"src");pp(window.HTMLVideoElement,"src");pp(window.HTMLSourceElement,"src");var _sa=Element.prototype.setAttribute;Element.prototype.setAttribute=function(k,v){if((k==="src"||k==="poster")&&typeof v==="string"&&(this.tagName==="IMG"||this.tagName==="AUDIO"||this.tagName==="VIDEO"||this.tagName==="SOURCE")){v=rw(v);}return _sa.call(this,k,v);};var _Au=window.Audio;if(_Au){var WrappedAudio=function(u){return new _Au(typeof u==="string"?rw(u):u);};WrappedAudio.prototype=_Au.prototype;window.Audio=WrappedAudio;}var _ES=window.EventSource;if(_ES){var WrappedES=function(u,cfg){return new _ES(typeof u==="string"?rw(u):u,cfg);};WrappedES.prototype=_ES.prototype;window.EventSource=WrappedES;}})();`;
}

/**
 * 构造注入于 `/preview/<sessionId>/<token>/` 实时 Vite 预览 HTML 中的完整运行时桥接脚本：
 * - 仅在 iframe 嵌入态（window !== window.top）激活，独立新标签页或无头 Chrome 打开时零入侵直接退出；
 * - 复用与宿主工作台一致的 `snapbuild-host` / `snapbuild-sandbox` + `proxyToken` 令牌鉴权协议，
 *   统一补齐 AI 点选、设计直调（元素选中/实时样式预览/双击改文案/HMR 重绑定）、锚点悬浮高亮、
 *   React/Vue/HTML 源码定位、Theme Studio 实时变量与清理、浏览器 Console 捕获、
 *   运行时错误与视觉健康巡检上报、以及前进/后退/地址栏导航桥接。
 */
export function buildLivePreviewInspectBridgeScript(proxyToken: string, basePath = '/'): string {
  const safeToken = proxyToken.trim();
  if (!safeToken) return '';
  const cleanBase = basePath.replace(/\/+$/, '');
  const effectiveBase = cleanBase === '/' ? '' : cleanBase;
  return `(function(){
if(window.__SNAP_LIVE_INSPECT_BRIDGE__||window===window.top)return;
window.__SNAP_LIVE_INSPECT_BRIDGE__=true;
var TOKEN=${JSON.stringify(safeToken)};
var BASE=${JSON.stringify(effectiveBase)};
var inspectEnabled=false;
var designModeEnabled=false;
var hoveredEl=null;
var selectedDesignEl=null;
var selectedDesignLoc=null;
var inlineEditingEl=null;
var inlineEditingOrigText='';
var trackedInlineEl=null;
var trackedInlineProps={};
var trackedThemeTokens={};
var overlayBox=null;
var overlayLabel=null;
var styleEl=null;
var isFlashing=false;
var flashTimer=null;
var hmrObserver=null;
var hmrResyncTimer=null;
var lastEmittedSignature='';

function post(type,payload){
  try{window.parent.postMessage({source:'snapbuild-sandbox',renderToken:TOKEN,type:type,payload:payload||{}},'*');}catch(_){}
}

// ==================== 1. Console 与运行时错误捕获 ====================
function formatConsoleArg(arg){
  if(arg===null)return 'null';
  if(arg===undefined)return 'undefined';
  var t=typeof arg;
  if(t==='string')return arg.slice(0,600);
  if(t==='number'||t==='boolean'||t==='bigint')return String(arg);
  if(arg instanceof Error)return (arg.name?arg.name+': ':'')+(arg.message||String(arg));
  try{return JSON.stringify(arg).slice(0,600);}catch(_){return String(arg).slice(0,300);}
}
(function hookConsole(){
  var levels=['log','warn','error'];
  for(var i=0;i<levels.length;i++){
    (function(lvl){
      var orig=console[lvl];
      if(typeof orig!=='function')return;
      console[lvl]=function(){
        try{
          var args=[];
          for(var j=0;j<arguments.length&&j<8;j++){args.push(formatConsoleArg(arguments[j]));}
          var joined=args.join(' ');
          if(joined.indexOf('[vite] connected')===-1&&joined.indexOf('[vite] connecting')===-1){
            post('console',{level:lvl,args:args,timestamp:Date.now()});
          }
        }catch(_){}
        return orig.apply(console,arguments);
      };
    })(levels[i]);
  }
})();

window.addEventListener('error',function(ev){
  try{
    var msg=(ev&&ev.message)||'页面运行时发生未捕获错误';
    if(typeof msg==='string'&&msg.indexOf('ResizeObserver loop')!==-1)return;
    var stack=(ev&&ev.error&&ev.error.stack)?String(ev.error.stack).slice(0,1200):undefined;
    post('runtime_error',{message:String(msg).slice(0,400),stack:stack});
  }catch(_){}
});

window.addEventListener('unhandledrejection',function(ev){
  try{
    var reason=ev?ev.reason:null;
    var msg=reason instanceof Error?reason.message:String(reason||'Promise 未处理拒绝');
    var stack=reason instanceof Error&&reason.stack?String(reason.stack).slice(0,1200):undefined;
    post('runtime_error',{message:String(msg).slice(0,400),stack:stack});
  }catch(_){}
});

// ==================== 2. 路由历史导航桥接（上一步 / 下一步 / 地址栏） ====================
function getCleanRoutePath(){
  var p=location.pathname||'/';
  if(BASE&&p.indexOf(BASE)===0){
    p=p.slice(BASE.length)||'/';
  }
  if(p.charAt(0)!=='/')p='/'+p;
  return p+(location.search||'')+(location.hash||'');
}
var navStack=[getCleanRoutePath()];
var navIndex=0;
var suppressNavRecord=false;
function emitNavState(){
  post('nav_state',{
    canGoBack:navIndex>0,
    canGoForward:navIndex<navStack.length-1,
    currentPath:navStack[navIndex]||getCleanRoutePath(),
    index:navIndex,
    length:navStack.length
  });
}
function recordNavPath(replace){
  if(suppressNavRecord)return;
  var cur=getCleanRoutePath();
  if(replace){
    navStack[navIndex]=cur;
  }else if(navStack[navIndex]!==cur){
    navStack=navStack.slice(0,navIndex+1);
    navStack.push(cur);
    if(navStack.length>40){navStack.shift();}
    navIndex=navStack.length-1;
  }
  emitNavState();
}
try{
  var origPush=history.pushState;
  var origReplace=history.replaceState;
  if(typeof origPush==='function'){
    history.pushState=function(){
      var r=origPush.apply(history,arguments);
      recordNavPath(false);
      return r;
    };
  }
  if(typeof origReplace==='function'){
    history.replaceState=function(){
      var r=origReplace.apply(history,arguments);
      recordNavPath(true);
      return r;
    };
  }
}catch(_){}
window.addEventListener('popstate',function(){
  if(suppressNavRecord){suppressNavRecord=false;emitNavState();return;}
  var cur=getCleanRoutePath();
  var found=-1;
  for(var i=navStack.length-1;i>=0;i--){if(navStack[i]===cur){found=i;break;}}
  if(found>=0){navIndex=found;emitNavState();}else{recordNavPath(false);}
});
window.addEventListener('hashchange',function(){recordNavPath(false);});

function navigateToTargetPath(rawPath){
  var target=typeof rawPath==='string'&&rawPath.trim()?rawPath.trim():'/';
  if(target.charAt(0)==='#'){
    location.hash=target;
    return;
  }
  if(target.charAt(0)!=='/')target='/'+target;
  var full=(BASE||'')+target;
  try{
    history.pushState(null,'',full);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }catch(_){
    location.href=full;
  }
}

// ==================== 3. 视觉健康巡检上报 ====================
var visualHealthSent=false;
function reportVisualHealth(){
  if(visualHealthSent)return;
  visualHealthSent=true;
  try{
    var rootEl=document.getElementById('root')||document.getElementById('app')||document.body;
    var rootH=rootEl?Math.round(rootEl.getBoundingClientRect().height):0;
    var vw=window.innerWidth||0;
    var vh=window.innerHeight||0;
    var overflow=Math.max(0,Math.round((document.documentElement.scrollWidth||0)-vw));
    var imgs=document.querySelectorAll('img');
    var broken=[];
    for(var i=0;i<imgs.length&&broken.length<8;i++){
      var im=imgs[i];
      if(im.complete&&im.naturalWidth===0&&(im.getAttribute('src')||'')){
        broken.push({src:(im.getAttribute('src')||'').slice(0,140),alt:(im.getAttribute('alt')||'').slice(0,40)});
      }
    }
    var hasCanvas=document.querySelectorAll('canvas').length>0;
    var textLen=((document.body&&document.body.innerText)||'').trim().length;
    post('visual_health',{
      rootHeight:rootH,
      isEmptyRoot:rootH<4&&!hasCanvas&&textLen===0,
      horizontalOverflowPx:overflow,
      hasHorizontalOverflow:overflow>12,
      brokenImages:broken,
      loadedFontsCount:document.fonts?document.fonts.size:0,
      loadedFontFamilies:[],
      cspViolationCount:0,
      cspViolations:[],
      largeEmojiNodesCount:0,
      viewportWidth:vw,
      viewportHeight:vh,
      timestamp:Date.now()
    });
  }catch(_){}
}

// ==================== 4. AI 视觉点选与锚点高亮 ====================
function ensureOverlay(){
  var root=document.body||document.documentElement;
  if(!root)return false;
  if(!styleEl){
    styleEl=document.createElement('style');
    styleEl.setAttribute('data-snap-inspect-ui','1');
    styleEl.textContent='[data-snap-inspect-active="1"],[data-snap-inspect-active="1"] *{cursor:crosshair !important;}@keyframes snapInspectPulse{0%,100%{box-shadow:0 0 0 2px rgba(79,70,229,0.22);}50%{box-shadow:0 0 0 6px rgba(79,70,229,0.42);}}';
    (document.head||root).appendChild(styleEl);
  }
  if(!overlayBox||!overlayBox.isConnected){
    overlayBox=document.createElement('div');
    overlayBox.setAttribute('data-snap-inspect-ui','1');
    overlayBox.style.cssText='position:fixed;z-index:2147483646;pointer-events:none;display:none;border:2px solid #4f46e5;background:rgba(79,70,229,0.12);border-radius:4px;box-sizing:border-box;transition:top 45ms ease-out,left 45ms ease-out,width 45ms ease-out,height 45ms ease-out;';
    root.appendChild(overlayBox);
  }
  if(!overlayLabel||!overlayLabel.isConnected){
    overlayLabel=document.createElement('div');
    overlayLabel.setAttribute('data-snap-inspect-ui','1');
    overlayLabel.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;display:none;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.35;font-weight:500;white-space:nowrap;max-width:min(360px,calc(100vw - 16px));overflow:hidden;text-overflow:ellipsis;padding:2px 7px;border-radius:4px;background:#4f46e5;color:#ffffff;box-shadow:0 4px 12px rgba(15,23,42,0.28);';
    root.appendChild(overlayLabel);
  }
  return true;
}

function hideOverlay(){
  if(overlayBox){overlayBox.style.display='none';overlayBox.style.animation='';}
  if(overlayLabel){overlayLabel.style.display='none';}
}

function getClassString(el){
  if(!el)return '';
  if(typeof el.className==='string')return el.className;
  if(el.getAttribute)return el.getAttribute('class')||'';
  return '';
}

function normalizeSourcePath(raw){
  if(!raw||typeof raw!=='string')return null;
  var cleaned=raw.replace(/\\\\/g,'/').replace(/^file:\\/\\/\\//i,'');
  var idx=cleaned.indexOf('/src/');
  if(idx>=0)return cleaned.slice(idx+1);
  var idx2=cleaned.indexOf('src/');
  if(idx2>=0)return cleaned.slice(idx2);
  var parts=cleaned.split('/').filter(Boolean);
  return parts.length>2?parts.slice(-2).join('/'):cleaned;
}

function getFrameworkSourceLoc(el){
  try{
    var keys=Object.keys(el);
    for(var i=0;i<keys.length;i++){
      if(keys[i].indexOf('__reactFiber$')===0){
        var fiber=el[keys[i]];
        var hops=0;
        var compName=null;
        while(fiber&&hops<20){
          if(fiber._debugSource&&fiber._debugSource.fileName){
            var p=normalizeSourcePath(fiber._debugSource.fileName);
            if(p)return fiber._debugSource.lineNumber?p+':'+fiber._debugSource.lineNumber:p;
          }
          if(fiber._debugStack&&typeof fiber._debugStack.stack==='string'){
            var m=/(src\\/[^\\s):?]+\\.[jt]sx?):(\\d+)/.exec(fiber._debugStack.stack);
            if(m)return m[1]+':'+m[2];
          }
          if(!compName&&typeof fiber.type==='function'){
            var fnName=fiber.type.displayName||fiber.type.name||'';
            if(fnName&&/^[A-Z]/.test(fnName)&&fnName!=='Fragment')compName=fnName;
          }
          fiber=fiber.return;
          hops++;
        }
        if(compName)return '<'+compName+'>';
        break;
      }
    }
    var vueComp=el.__vueParentComponent;
    if(vueComp&&vueComp.type){
      if(vueComp.type.__file){
        var vp=normalizeSourcePath(vueComp.type.__file);
        if(vp)return vp;
      }
      if(vueComp.type.__name||vueComp.type.name){
        return '<'+(vueComp.type.__name||vueComp.type.name)+'>';
      }
    }
  }catch(_){}
  return null;
}

function getSourceLoc(el){
  if(!el)return null;
  var own=el.getAttribute?el.getAttribute('data-snap-loc'):null;
  if(own)return own;
  var anc=el.closest?el.closest('[data-snap-loc]'):null;
  if(anc)return anc.getAttribute('data-snap-loc');
  return getFrameworkSourceLoc(el);
}

function resolveInspectTarget(raw){
  var el=raw;
  if(!el)return null;
  if(el.nodeType!==1)el=el.parentElement;
  if(!el||el.nodeType!==1)return null;
  if(el.closest&&el.closest('[data-snap-inspect-ui]'))return null;
  if(el===document.documentElement)return null;
  var tag=(el.tagName||'').toLowerCase();
  if(!el.getAttribute('data-snap-loc')&&(tag==='path'||tag==='circle'||tag==='rect'||tag==='line'||tag==='polyline'||tag==='polygon'||tag==='g'||tag==='ellipse')){
    var svgHost=el.closest?el.closest('svg'):null;
    if(svgHost)return svgHost;
  }
  return el;
}

function buildSelectorHint(el){
  var parts=[];
  var curr=el;
  var depth=0;
  while(curr&&curr.nodeType===1&&depth<4){
    var tag=(curr.tagName||'div').toLowerCase();
    if(tag==='html'||tag==='body')break;
    var id=curr.getAttribute?curr.getAttribute('id'):'';
    if(id&&/^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(id)){
      parts.unshift(tag+'#'+id);
      break;
    }
    var part=tag;
    var clsStr=getClassString(curr).trim();
    if(clsStr){
      var tokens=clsStr.split(/\\s+/).filter(function(c){return /^[A-Za-z_-][A-Za-z0-9_-]{1,28}$/.test(c);}).slice(0,2);
      if(tokens.length>0)part+='.'+tokens.join('.');
    }
    var parent=curr.parentElement;
    if(parent){
      var sameTagIdx=0,sameTagTotal=0,children=parent.children;
      for(var k=0;k<children.length;k++){
        if(children[k].tagName===curr.tagName){
          sameTagTotal++;
          if(children[k]===curr)sameTagIdx=sameTagTotal;
        }
      }
      if(sameTagTotal>1&&sameTagIdx>0)part+=':nth-of-type('+sameTagIdx+')';
    }
    parts.unshift(part);
    curr=parent;
    depth++;
  }
  return parts.join(' > ').slice(0,140);
}

function paintOverlay(el,pulse){
  if(!el||!el.getBoundingClientRect){hideOverlay();return;}
  if(!ensureOverlay())return;
  var rect=el.getBoundingClientRect();
  if(rect.width<=0&&rect.height<=0){hideOverlay();return;}
  overlayBox.style.display='block';
  overlayBox.style.top=rect.top+'px';
  overlayBox.style.left=rect.left+'px';
  overlayBox.style.width=rect.width+'px';
  overlayBox.style.height=rect.height+'px';
  overlayBox.style.animation=pulse?'snapInspectPulse 450ms ease-in-out 2':'';
  var tag=(el.tagName||'element').toLowerCase();
  var loc=getSourceLoc(el);
  var clsFirst=getClassString(el).trim().split(/\\s+/)[0]||'';
  overlayLabel.textContent='<'+tag+'>'+(loc?(' · '+loc):(clsFirst?('.'+clsFirst.slice(0,24)):''));
  overlayLabel.style.display='block';
  var labelH=overlayLabel.offsetHeight||20;
  var labelW=overlayLabel.offsetWidth||120;
  var topPos=rect.top-labelH-6;
  if(topPos<6){
    var belowPos=rect.bottom+6;
    topPos=belowPos+labelH<=window.innerHeight-4?belowPos:Math.max(6,rect.top+6);
  }
  var leftPos=Math.max(6,Math.min(rect.left,window.innerWidth-labelW-6));
  overlayLabel.style.top=topPos+'px';
  overlayLabel.style.left=leftPos+'px';
}

function isInteractiveCanvasMode(){
  return inspectEnabled||designModeEnabled;
}

function findBySourceLoc(loc){
  if(!loc)return null;
  var escaped=String(loc).replace(/\\\\/g,'\\\\\\\\').replace(/"/g,'\\\\"');
  try{return document.querySelector('[data-snap-loc="'+escaped+'"]');}catch(_){return null;}
}

function isDirectLeafTextElement(el){
  if(!el||!el.childNodes)return false;
  var tag=(el.tagName||'').toLowerCase();
  if(tag==='input'||tag==='textarea'||tag==='select'||tag==='img'||tag==='svg'||tag==='video'||tag==='canvas'){
    return false;
  }
  var hasText=false;
  for(var idx=0;idx<el.childNodes.length;idx++){
    var node=el.childNodes[idx];
    if(node.nodeType===1)return false;
    if(node.nodeType===3&&(node.nodeValue||'').trim().length>0)hasText=true;
  }
  return hasText;
}

function emitDesignSelect(el,silentPulse){
  if(!el)return;
  selectedDesignEl=el;
  selectedDesignLoc=getSourceLoc(el);
  paintOverlay(el,!silentPulse);
  var cs=window.getComputedStyle?window.getComputedStyle(el):null;
  var editable=isDirectLeafTextElement(el);
  var directText=editable?(el.textContent||'').trim():'';
  var cls=getClassString(el);
  lastEmittedSignature=(selectedDesignLoc||'')+'|'+cls+'|'+directText.slice(0,120)+(cs?('|'+cs.fontSize+'|'+cs.color+'|'+cs.backgroundColor+'|'+cs.borderRadius+'|'+cs.paddingTop):'');
  post('design_select',{
    tagName:(el.tagName||'div').toLowerCase(),
    sourceLoc:selectedDesignLoc,
    selectorHint:buildSelectorHint(el),
    className:cls,
    directText:directText.slice(0,300),
    isDirectTextEditable:editable,
    computedStyles:cs?{
      fontFamily:cs.fontFamily||'',
      fontSize:cs.fontSize||'',
      fontWeight:cs.fontWeight||'',
      color:cs.color||'',
      backgroundColor:cs.backgroundColor||'',
      borderRadius:cs.borderRadius||'',
      paddingTop:cs.paddingTop||'',
      paddingRight:cs.paddingRight||'',
      paddingBottom:cs.paddingBottom||'',
      paddingLeft:cs.paddingLeft||'',
      marginBottom:cs.marginBottom||'',
      textAlign:cs.textAlign||'',
      borderWidth:cs.borderTopWidth||''
    }:{}
  });
}

function finishInlineTextEdit(commit){
  if(!inlineEditingEl)return;
  var el=inlineEditingEl;
  var origText=inlineEditingOrigText;
  inlineEditingEl=null;
  inlineEditingOrigText='';
  el.removeAttribute('contenteditable');
  el.style.outline='';
  el.style.outlineOffset='';
  if(!commit){
    el.textContent=origText;
    return;
  }
  var nextText=(el.textContent||'').replace(/\\s+/g,' ').trim();
  if(nextText!==origText){
    post('design_inline_text_commit',{
      tagName:(el.tagName||'div').toLowerCase(),
      sourceLoc:getSourceLoc(el),
      selectorHint:buildSelectorHint(el),
      oldText:origText,
      newText:nextText
    });
  }
  if(selectedDesignEl===el){
    emitDesignSelect(el,true);
  }
}

function onDesignDblClick(e){
  if(!designModeEnabled)return;
  var target=resolveInspectTarget(e.target)||selectedDesignEl;
  if(!target||!isDirectLeafTextElement(target))return;
  e.preventDefault();
  e.stopPropagation();
  if(e.stopImmediatePropagation)e.stopImmediatePropagation();
  if(inlineEditingEl&&inlineEditingEl!==target){
    finishInlineTextEdit(true);
  }
  inlineEditingEl=target;
  inlineEditingOrigText=(target.textContent||'').trim();
  target.setAttribute('contenteditable','true');
  target.style.outline='2px solid #22c55e';
  target.style.outlineOffset='2px';
  try{target.focus();}catch(_){}
  var onBlur=function(){
    target.removeEventListener('blur',onBlur);
    target.removeEventListener('keydown',onInlineKey);
    finishInlineTextEdit(true);
  };
  var onInlineKey=function(ke){
    if(ke.key==='Escape'){
      ke.preventDefault();
      ke.stopPropagation();
      target.removeEventListener('blur',onBlur);
      target.removeEventListener('keydown',onInlineKey);
      finishInlineTextEdit(false);
    }else if(ke.key==='Enter'&&!ke.shiftKey){
      ke.preventDefault();
      ke.stopPropagation();
      target.removeEventListener('blur',onBlur);
      target.removeEventListener('keydown',onInlineKey);
      finishInlineTextEdit(true);
    }
  };
  target.addEventListener('blur',onBlur);
  target.addEventListener('keydown',onInlineKey);
}

function scheduleHmrResync(){
  if(!designModeEnabled||!selectedDesignLoc||inlineEditingEl)return;
  if(hmrResyncTimer)window.clearTimeout(hmrResyncTimer);
  hmrResyncTimer=window.setTimeout(function(){
    hmrResyncTimer=null;
    if(!designModeEnabled||!selectedDesignLoc||inlineEditingEl)return;
    var fresh=findBySourceLoc(selectedDesignLoc);
    if(!fresh){
      if(selectedDesignEl&&selectedDesignEl.isConnected){
        paintOverlay(selectedDesignEl,false);
      }
      return;
    }
    var changedNode=fresh!==selectedDesignEl;
    selectedDesignEl=fresh;
    paintOverlay(fresh,false);
    var cs=window.getComputedStyle?window.getComputedStyle(fresh):null;
    var editable=isDirectLeafTextElement(fresh);
    var directText=editable?(fresh.textContent||'').trim():'';
    var sig=(selectedDesignLoc||'')+'|'+getClassString(fresh)+'|'+directText.slice(0,120)+(cs?('|'+cs.fontSize+'|'+cs.color+'|'+cs.backgroundColor+'|'+cs.borderRadius+'|'+cs.paddingTop):'');
    if(changedNode||sig!==lastEmittedSignature){
      emitDesignSelect(fresh,true);
    }
  },140);
}

function stopHmrObserver(){
  if(hmrResyncTimer){window.clearTimeout(hmrResyncTimer);hmrResyncTimer=null;}
  if(hmrObserver){
    try{hmrObserver.disconnect();}catch(_){}
    hmrObserver=null;
  }
}

function startHmrObserver(){
  stopHmrObserver();
  if(typeof MutationObserver!=='function'||!document.body)return;
  hmrObserver=new MutationObserver(function(records){
    if(!designModeEnabled||!selectedDesignLoc||inlineEditingEl)return;
    for(var i=0;i<records.length;i++){
      var tgt=records[i].target;
      if(tgt&&tgt.nodeType===1&&tgt.closest&&tgt.closest('[data-snap-inspect-ui]'))continue;
      scheduleHmrResync();
      return;
    }
  });
  try{
    hmrObserver.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','data-snap-loc']});
  }catch(_){}
}

function onPointerMove(e){
  if(!isInteractiveCanvasMode()||inlineEditingEl)return;
  e.stopPropagation();
  var target=resolveInspectTarget(e.target);
  hoveredEl=target;
  if(target){
    paintOverlay(target,false);
  }else if(designModeEnabled&&selectedDesignEl&&selectedDesignEl.isConnected){
    paintOverlay(selectedDesignEl,false);
  }else if(!isFlashing){
    hideOverlay();
  }
}

function onBlockPointer(e){
  if(!isInteractiveCanvasMode())return;
  if(inlineEditingEl&&(e.target===inlineEditingEl||inlineEditingEl.contains(e.target)))return;
  e.preventDefault();
  e.stopPropagation();
  if(e.stopImmediatePropagation)e.stopImmediatePropagation();
}

function onInspectClick(e){
  if(!isInteractiveCanvasMode())return;
  if(inlineEditingEl&&(e.target===inlineEditingEl||inlineEditingEl.contains(e.target)))return;
  if(inlineEditingEl){
    finishInlineTextEdit(true);
  }
  e.preventDefault();
  e.stopPropagation();
  if(e.stopImmediatePropagation)e.stopImmediatePropagation();
  var target=resolveInspectTarget(e.target)||hoveredEl;
  if(!target)return;
  if(designModeEnabled){
    emitDesignSelect(target,false);
    return;
  }
  var tagName=(target.tagName||'div').toLowerCase();
  var sourceLoc=getSourceLoc(target);
  var rawText=(typeof target.innerText==='string'&&target.innerText)||target.textContent||'';
  var textPreview=rawText.replace(/\\s+/g,' ').trim().slice(0,60);
  var classPreview=getClassString(target).replace(/\\s+/g,' ').trim().slice(0,80);
  var selectorHint=buildSelectorHint(target);
  paintOverlay(target,true);
  post('inspect_select',{
    tagName:tagName,
    sourceLoc:sourceLoc,
    textPreview:textPreview,
    selectorHint:selectorHint,
    classPreview:classPreview,
    shiftKey:Boolean(e.shiftKey)
  });
}

function onScrollOrResize(){
  if(designModeEnabled&&selectedDesignEl&&selectedDesignEl.isConnected){
    paintOverlay(selectedDesignEl,false);
  }else if(inspectEnabled&&hoveredEl&&hoveredEl.isConnected&&!isFlashing){
    paintOverlay(hoveredEl,false);
  }
}

function onPointerLeave(){
  if(designModeEnabled&&selectedDesignEl&&selectedDesignEl.isConnected){
    paintOverlay(selectedDesignEl,false);
  }else if(inspectEnabled&&!isFlashing){
    hoveredEl=null;
    hideOverlay();
  }
}

function syncCanvasModeListeners(){
  var active=isInteractiveCanvasMode();
  var docEl=document.documentElement;
  if(active){
    ensureOverlay();
    if(docEl)docEl.setAttribute('data-snap-inspect-active','1');
    window.addEventListener('pointermove',onPointerMove,true);
    window.addEventListener('pointerdown',onBlockPointer,true);
    window.addEventListener('mousedown',onBlockPointer,true);
    window.addEventListener('click',onInspectClick,true);
    window.addEventListener('dblclick',onDesignDblClick,true);
    window.addEventListener('scroll',onScrollOrResize,true);
    window.addEventListener('resize',onScrollOrResize,true);
    document.addEventListener('pointerleave',onPointerLeave,true);
    if(designModeEnabled){startHmrObserver();}else{stopHmrObserver();}
  }else{
    if(inlineEditingEl)finishInlineTextEdit(true);
    stopHmrObserver();
    if(docEl)docEl.removeAttribute('data-snap-inspect-active');
    window.removeEventListener('pointermove',onPointerMove,true);
    window.removeEventListener('pointerdown',onBlockPointer,true);
    window.removeEventListener('mousedown',onBlockPointer,true);
    window.removeEventListener('click',onInspectClick,true);
    window.removeEventListener('dblclick',onDesignDblClick,true);
    window.removeEventListener('scroll',onScrollOrResize,true);
    window.removeEventListener('resize',onScrollOrResize,true);
    document.removeEventListener('pointerleave',onPointerLeave,true);
    hoveredEl=null;
    selectedDesignEl=null;
    selectedDesignLoc=null;
    lastEmittedSignature='';
    if(!isFlashing)hideOverlay();
  }
}

function setInspectEnabled(next){
  var enabled=Boolean(next);
  if(inspectEnabled===enabled)return;
  inspectEnabled=enabled;
  if(enabled)designModeEnabled=false;
  syncCanvasModeListeners();
}

function setDesignModeEnabled(next){
  var enabled=Boolean(next);
  if(designModeEnabled===enabled)return;
  designModeEnabled=enabled;
  if(enabled)inspectEnabled=false;
  if(!enabled){
    selectedDesignEl=null;
    selectedDesignLoc=null;
    lastEmittedSignature='';
  }
  syncCanvasModeListeners();
}

function clearTrackedInlineStyles(){
  if(trackedInlineEl){
    var keys=Object.keys(trackedInlineProps);
    for(var i=0;i<keys.length;i++){
      try{trackedInlineEl.style[keys[i]]=trackedInlineProps[keys[i]];}catch(_){}
    }
  }
  trackedInlineEl=null;
  trackedInlineProps={};
  if(designModeEnabled&&selectedDesignLoc){
    var fresh=findBySourceLoc(selectedDesignLoc)||selectedDesignEl;
    if(fresh&&fresh.isConnected){
      emitDesignSelect(fresh,true);
    }
  }
}

function applyDesignLiveStyle(payload){
  if(!payload||typeof payload!=='object')return;
  var el=(selectedDesignEl&&selectedDesignEl.isConnected)?selectedDesignEl:null;
  if(!el&&payload.sourceLoc){
    el=findBySourceLoc(payload.sourceLoc);
  }
  if(!el)return;
  if(trackedInlineEl&&trackedInlineEl!==el){
    clearTrackedInlineStyles();
  }
  trackedInlineEl=el;
  var styles=payload.styles||{};
  var keys=Object.keys(styles);
  for(var k=0;k<keys.length;k++){
    var prop=keys[k];
    if(!Object.prototype.hasOwnProperty.call(trackedInlineProps,prop)){
      try{trackedInlineProps[prop]=el.style[prop]||'';}catch(_){trackedInlineProps[prop]='';}
    }
    try{el.style[prop]=String(styles[prop]);}catch(_){}
  }
  if(typeof payload.directText==='string'&&isDirectLeafTextElement(el)){
    el.textContent=payload.directText;
  }
  paintOverlay(el,false);
}

function highlightAnchor(payload){
  if(flashTimer){window.clearTimeout(flashTimer);flashTimer=null;}
  isFlashing=false;
  if(!payload||(!payload.sourceLoc&&!payload.selectorHint)){
    if(!isInteractiveCanvasMode())hideOverlay();
    return;
  }
  var target=null;
  if(payload.selectorHint){
    try{
      var bySel=document.querySelector(payload.selectorHint);
      if(bySel&&(!payload.sourceLoc||getSourceLoc(bySel)===payload.sourceLoc)){target=bySel;}
    }catch(_){}
  }
  if(!target&&payload.sourceLoc){
    target=findBySourceLoc(payload.sourceLoc);
  }
  if(!target&&payload.selectorHint){
    try{target=document.querySelector(payload.selectorHint);}catch(_){}
  }
  if(!target){if(!isInteractiveCanvasMode())hideOverlay();return;}
  try{target.scrollIntoView({behavior:'smooth',block:'nearest',inline:'nearest'});}catch(_){}
  isFlashing=true;
  paintOverlay(target,true);
  flashTimer=window.setTimeout(function(){
    flashTimer=null;
    isFlashing=false;
    if(designModeEnabled&&selectedDesignEl&&selectedDesignEl.isConnected){paintOverlay(selectedDesignEl,false);}
    else if(inspectEnabled&&hoveredEl&&hoveredEl.isConnected){paintOverlay(hoveredEl,false);}
    else{hideOverlay();}
  },900);
}

function applyLiveThemeTokens(payload){
  if(!payload||typeof payload!=='object')return;
  var tokens=payload.tokens||{};
  var rootEl=document.documentElement;
  if(!rootEl)return;
  var keys=Object.keys(tokens);
  for(var k=0;k<keys.length;k++){
    var key=keys[k];
    if(key.indexOf('--')===0){
      if(!Object.prototype.hasOwnProperty.call(trackedThemeTokens,key)){
        try{trackedThemeTokens[key]=rootEl.style.getPropertyValue(key)||'';}catch(_){trackedThemeTokens[key]='';}
      }
      try{rootEl.style.setProperty(key,String(tokens[key]));}catch(_){}
    }
  }
}

function clearLiveThemeTokens(){
  var rootEl=document.documentElement;
  if(rootEl){
    var keys=Object.keys(trackedThemeTokens);
    for(var k=0;k<keys.length;k++){
      var key=keys[k];
      var orig=trackedThemeTokens[key];
      try{
        if(orig){rootEl.style.setProperty(key,orig);}
        else{rootEl.style.removeProperty(key);}
      }catch(_){}
    }
  }
  trackedThemeTokens={};
}

window.addEventListener('keydown',function(e){
  if(e.key==='Escape'&&(inspectEnabled||designModeEnabled)&&!inlineEditingEl){
    e.preventDefault();
    post('inspect_escape',{});
  }else if(e.altKey&&!e.ctrlKey&&!e.metaKey&&(e.key==='i'||e.key==='I'||e.code==='KeyI')){
    e.preventDefault();
    post('inspect_toggle_shortcut',{});
  }
},true);

window.addEventListener('message',function(event){
  if(event.source!==window.parent)return;
  var d=event.data;
  if(!d||typeof d!=='object')return;
  if(d.source!=='snapbuild-host'||d.renderToken!==TOKEN)return;
  if(d.type==='toggle_inspect'){
    setInspectEnabled(Boolean(d.payload&&d.payload.enabled));
  }else if(d.type==='toggle_design_mode'){
    setDesignModeEnabled(Boolean(d.payload&&d.payload.enabled));
  }else if(d.type==='design_live_style'){
    applyDesignLiveStyle(d.payload);
  }else if(d.type==='design_clear_inline_style'){
    clearTrackedInlineStyles();
  }else if(d.type==='design_clear_selection'){
    selectedDesignEl=null;
    selectedDesignLoc=null;
    lastEmittedSignature='';
    if(!isFlashing)hideOverlay();
  }else if(d.type==='highlight_anchor'){
    highlightAnchor(d.payload||null);
  }else if(d.type==='design_live_theme_tokens'){
    applyLiveThemeTokens(d.payload);
  }else if(d.type==='design_clear_theme_tokens'){
    clearLiveThemeTokens();
  }else if(d.type==='nav_back'){
    if(navIndex>0){navIndex--;suppressNavRecord=true;try{history.back();}catch(_){suppressNavRecord=false;}emitNavState();}
  }else if(d.type==='nav_forward'){
    if(navIndex<navStack.length-1){navIndex++;suppressNavRecord=true;try{history.forward();}catch(_){suppressNavRecord=false;}emitNavState();}
  }else if(d.type==='nav_go'){
    navigateToTargetPath(d.payload&&d.payload.path);
  }
});

post('ready',{live:true});
emitNavState();
if(document.readyState==='loading'){
  document.addEventListener('DOMContentLoaded',function(){post('ready',{live:true});emitNavState();},{once:true});
}
window.addEventListener('load',function(){
  post('ready',{live:true});
  emitNavState();
  window.setTimeout(reportVisualHealth,1400);
},{once:true});
})();`;
}

const SNAPBUILD_VITE_CONFIG_LOC_MARKER = 'snapbuildSourceLocPlugin-v1';

function buildViteConfigSource(frontendStack: FrontendStack): string {
  const isTs = frontendStack === 'react-ts' || frontendStack === 'vue-ts';
  const sourceLocHelperBlock = `// ${SNAPBUILD_VITE_CONFIG_LOC_MARKER}
const SNAP_HTML_LOC_TAGS = new Set([
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'button', 'section', 'article',
  'header', 'footer', 'main', 'nav', 'aside', 'ul', 'ol', 'li', 'form', 'label', 'input',
  'textarea', 'select', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'figure', 'figcaption',
  'blockquote', 'code', 'pre', 'img', 'svg', 'hr', 'small', 'strong', 'em', 'dl', 'dt', 'dd',
  'canvas', 'video', 'audio',
]);`;

  const reactBabelLocPluginBlock = `const SNAP_UI_PASSTHROUGH_TAGS = new Set([
  'Button', 'Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardContent', 'CardFooter',
  'CardAction', 'Badge', 'Input', 'Label', 'TabsTrigger', 'TabsContent',
]);

// 仅在 vite serve 阶段通过 Babel AST 注入源码行列坐标；vite build 生产构建零残留。
// 使用 unshift 而非 push，使内置 UI 组件末尾的 {...props} 允许调用侧 data-snap-loc 覆盖组件内部坐标。
function snapbuildJsxLocBabelPlugin({ types: t }) {
  return {
    name: 'snapbuild-jsx-source-loc',
    visitor: {
      JSXOpeningElement(nodePath, state) {
        const rawFile = state && state.filename ? String(state.filename).split('?')[0] : '';
        if (!rawFile || rawFile.includes('node_modules')) return;
        const nameNode = nodePath.node.name;
        if (!nameNode || nameNode.type !== 'JSXIdentifier') return;
        const tag = nameNode.name;
        if (!SNAP_HTML_LOC_TAGS.has(tag) && !SNAP_UI_PASSTHROUGH_TAGS.has(tag)) return;
        const loc = nodePath.node.loc && nodePath.node.loc.start;
        if (!loc || typeof loc.line !== 'number') return;
        const attrs = nodePath.node.attributes || [];
        for (let i = 0; i < attrs.length; i++) {
          const a = attrs[i];
          if (a && a.type === 'JSXAttribute' && a.name && a.name.name === 'data-snap-loc') {
            return;
          }
        }
        const rel = path.relative(__dirname, rawFile).replace(/\\\\/g, '/');
        if (!rel || rel.startsWith('..') || rel.includes('node_modules/')) return;
        const col = (typeof loc.column === 'number' ? loc.column : 0) + 1;
        attrs.unshift(
          t.jsxAttribute(
            t.jsxIdentifier('data-snap-loc'),
            t.stringLiteral(rel + ':' + loc.line + ':' + col),
          ),
        );
      },
    },
  };
}`;

  const htmlVueSourceLocPluginBlock = `function injectHtmlSourceLocs(source, relPath, lineOffset, colOffset) {
  let out = '';
  let i = 0;
  let line = 1 + (lineOffset || 0);
  let col = 1 + (colOffset || 0);
  const len = source.length;
  const advance = (endIdx) => {
    for (let k = i; k < endIdx; k++) {
      if (source.charCodeAt(k) === 10) {
        line++;
        col = 1;
      } else {
        col++;
      }
    }
    out += source.slice(i, endIdx);
    i = endIdx;
  };
  while (i < len) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      advance(len);
      break;
    }
    advance(lt);
    if (source.startsWith('<!--', i)) {
      const endC = source.indexOf('-->', i + 4);
      advance(endC === -1 ? len : endC + 3);
      continue;
    }
    const nextCh = source[i + 1];
    if (!nextCh || !/[A-Za-z]/.test(nextCh)) {
      advance(i + 1);
      continue;
    }
    let nameEnd = i + 2;
    while (nameEnd < len && /[A-Za-z0-9_-]/.test(source[nameEnd])) nameEnd++;
    const tagName = source.slice(i + 1, nameEnd);
    const tagLower = tagName.toLowerCase();
    const afterName = source[nameEnd];
    if (afterName && !/[\\s/>]/.test(afterName)) {
      advance(nameEnd);
      continue;
    }
    const tagLine = line;
    const tagCol = col;
    let j = nameEnd;
    let quote = null;
    while (j < len) {
      const ch = source[j];
      if (quote) {
        if (ch === quote) quote = null;
        j++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        j++;
        continue;
      }
      if (ch === '>') break;
      j++;
    }
    if (j >= len) {
      advance(len);
      break;
    }
    const attrSlice = source.slice(nameEnd, j);
    if (SNAP_HTML_LOC_TAGS.has(tagLower) && !attrSlice.includes('data-snap-loc')) {
      advance(nameEnd);
      out += ' data-snap-loc="' + relPath + ':' + tagLine + ':' + tagCol + '"';
      advance(j + 1);
    } else {
      advance(j + 1);
    }
    if (tagLower === 'script' || tagLower === 'style') {
      const closeRe = new RegExp('</' + tagLower + '\\\\s*>', 'i');
      const m = closeRe.exec(source.slice(i));
      if (m) advance(i + m.index + m[0].length);
    }
  }
  return out;
}

function snapbuildSourceLocPlugin(mode) {
  return {
    name: 'snapbuild-source-loc',
    apply: 'serve',
    enforce: 'pre',
    ...(mode === 'vue'
      ? {
          transform(code, id) {
            const cleanId = String(id || '').split('?')[0];
            if (!cleanId.endsWith('.vue') || cleanId.includes('node_modules')) return null;
            const rel = path.relative(__dirname, cleanId).replace(/\\\\/g, '/');
            if (!rel || rel.startsWith('..')) return null;
            const m = /(<template(?:\\s[^>]*)?>)([\\s\\S]*)(<\\/template>)/.exec(code);
            if (!m || m.index === undefined) return null;
            const bodyStart = m.index + m[1].length;
            const prefix = code.slice(0, bodyStart);
            let nlCount = 0;
            for (let k = 0; k < prefix.length; k++) {
              if (prefix.charCodeAt(k) === 10) nlCount++;
            }
            const lastNl = prefix.lastIndexOf('\\n');
            const colOffset = lastNl === -1 ? prefix.length : prefix.length - lastNl - 1;
            const injected = injectHtmlSourceLocs(m[2], rel, nlCount, colOffset);
            if (injected === m[2]) return null;
            return {
              code: code.slice(0, bodyStart) + injected + code.slice(bodyStart + m[2].length),
              map: null,
            };
          },
        }
      : {
          transformIndexHtml(html) {
            return injectHtmlSourceLocs(html, 'index.html', 0, 0);
          },
        }),
  };
}`;

  const sharedHelpersBlock = `const rawBasePath = process.env.SNAPBUILD_BASE_PATH || '/';
const normalizedBasePath = rawBasePath.endsWith('/') ? rawBasePath : rawBasePath + '/';
const basePrefix = normalizedBasePath === '/' ? '' : normalizedBasePath.slice(0, -1);

const SNAP_ASSET_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const SNAP_FONT_MIME = {
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

function snapbuildBaseShimPlugin() {
  return {
    name: 'snapbuild-base-shim',
    apply: 'serve',
    configureServer(server) {
      // 供无头 Chrome 直连 Vite 端口（inspect_preview）、Docker 容器及根路径子域预览时直接命中本地字体与物化素材
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url || '';
        const qIdx = rawUrl.indexOf('?');
        const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const stripped = basePrefix && pathname.startsWith(basePrefix + '/')
          ? pathname.slice(basePrefix.length)
          : pathname;
        if (stripped.startsWith('/sandbox/fonts/') && process.env.SNAPBUILD_FONTS_DIR) {
          const fontsRoot = path.resolve(process.env.SNAPBUILD_FONTS_DIR);
          let relFont = '';
          try {
            relFont = decodeURIComponent(stripped.slice('/sandbox/fonts/'.length));
          } catch {
            res.statusCode = 400;
            res.end('Bad font path');
            return;
          }
          if (relFont && !relFont.includes('\\0')) {
            const filePath = path.resolve(fontsRoot, relFont);
            if (filePath.startsWith(fontsRoot + path.sep) && fs.existsSync(filePath)) {
              const ext = path.extname(filePath).toLowerCase();
              const mime = SNAP_FONT_MIME[ext];
              if (mime) {
                try {
                  if (fs.statSync(filePath).isFile()) {
                    res.statusCode = 200;
                    res.setHeader('Content-Type', mime);
                    res.setHeader('Access-Control-Allow-Origin', '*');
                    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
                    res.setHeader(
                      'Cache-Control',
                      ext === '.css' ? 'public, max-age=3600' : 'public, max-age=31536000, immutable',
                    );
                    if (req.method === 'HEAD') {
                      res.end();
                      return;
                    }
                    fs.createReadStream(filePath).pipe(res);
                    return;
                  }
                } catch {
                  // 忽略读取异常并交由后续中间件处理
                }
              }
            }
          }
        }
        const assetMatch = /^\\/(?:__snap_asset__|api\\/public\\/assets)\\/([a-zA-Z0-9_-]+)\\/([0-9a-f]{32}\\.[a-z0-9]{2,6})$/i.exec(stripped);
        if (assetMatch) {
          const publicDir = path.resolve(__dirname, 'public', '__snap_asset__');
          const filePath = path.resolve(publicDir, assetMatch[1], assetMatch[2]);
          if (filePath.startsWith(publicDir + path.sep) && fs.existsSync(filePath)) {
            const ext = path.extname(filePath).toLowerCase();
            res.statusCode = 200;
            res.setHeader('Content-Type', SNAP_ASSET_MIME[ext] || 'application/octet-stream');
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            fs.createReadStream(filePath).pipe(res);
            return;
          }
        }
        if (stripped === '/placeholder.svg') {
          const sp = new URLSearchParams(qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '');
          const w = Math.max(64, Math.min(2400, Number.parseInt(sp.get('width') || '800', 10) || 800));
          const h = Math.max(64, Math.min(2400, Number.parseInt(sp.get('height') || '600', 10) || 600));
          res.statusCode = 200;
          res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
          res.end('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '"><rect width="100%" height="100%" fill="#1f1f23"/></svg>');
          return;
        }
        next();
      });
    },
    transformIndexHtml(html) {
      if (!basePrefix || html.includes('data-snapbuild-base-shim')) return html;
      const shim = '(function(){var B=' + JSON.stringify(basePrefix) + ';function rw(u){if(typeof u!=="string")return u;if(u.indexOf("/__snap_asset__/")===0){return "/api/public/assets/"+u.slice(16);}if(u.indexOf("__snap_asset__/")===0){return "/api/public/assets/"+u.slice(15);}if(B&&u.indexOf(B+"/__snap_asset__/")===0){return "/api/public/assets/"+u.slice(B.length+16);}if(u===B||u.indexOf(B+"/")===0)return u;if(u.charAt(0)==="/"&&u.charAt(1)!=="/"&&u.indexOf("/preview/")!==0&&u.indexOf("/api/public/")!==0&&u.indexOf("/sandbox/")!==0){return B+u;}return u;}var _f=window.fetch;if(_f){window.fetch=function(input,init){if(typeof input==="string"){input=rw(input);}else if(typeof URL!=="undefined"&&input instanceof URL&&input.origin===location.origin){var np=rw(input.pathname);if(np!==input.pathname)input=new URL(np+input.search+input.hash,input.origin);}else if(input&&typeof input==="object"&&typeof input.url==="string"){try{var p=new URL(input.url,location.href);if(p.origin===location.origin){var np2=rw(p.pathname);if(np2!==p.pathname)input=new Request(p.origin+np2+p.search+p.hash,input);}}catch(_){}}return _f.call(this,input,init);};}var _xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){if(typeof u==="string")arguments[1]=rw(u);return _xo.apply(this,arguments);};function pp(C,k){if(!C||!C.prototype)return;var d=Object.getOwnPropertyDescriptor(C.prototype,k);if(d&&d.set&&d.configurable){Object.defineProperty(C.prototype,k,{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){return d.set.call(this,typeof v==="string"?rw(v):v);}});}}pp(window.HTMLImageElement,"src");pp(window.HTMLAudioElement,"src");pp(window.HTMLVideoElement,"src");pp(window.HTMLSourceElement,"src");var _sa=Element.prototype.setAttribute;Element.prototype.setAttribute=function(k,v){if((k==="src"||k==="poster")&&typeof v==="string"&&(this.tagName==="IMG"||this.tagName==="AUDIO"||this.tagName==="VIDEO"||this.tagName==="SOURCE")){v=rw(v);}return _sa.call(this,k,v);};var _Au=window.Audio;if(_Au){var WrappedAudio=function(u){return new _Au(typeof u==="string"?rw(u):u);};WrappedAudio.prototype=_Au.prototype;window.Audio=WrappedAudio;}var _ES=window.EventSource;if(_ES){var WrappedES=function(u,cfg){return new _ES(typeof u==="string"?rw(u):u,cfg);};WrappedES.prototype=_ES.prototype;window.EventSource=WrappedES;}})();';
      return {
        html,
        tags: [
          {
            tag: 'script',
            attrs: { 'data-snapbuild-base-shim': '1' },
            children: shim,
            injectTo: 'head-prepend',
          },
        ],
      };
    },
  };
}

const apiTarget = process.env.SNAPBUILD_API_TARGET;
const apiProxy = apiTarget
  ? {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        ws: true,
      },
      ...(basePrefix
        ? {
            [basePrefix + '/api']: {
              target: apiTarget,
              changeOrigin: true,
              ws: true,
              rewrite: (p) => p.slice(basePrefix.length) || '/',
            },
          }
        : {}),
    }
  : undefined;`;

  if (frontendStack === 'vue-ts') {
    return `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
${sourceLocHelperBlock}
${htmlVueSourceLocPluginBlock}
${sharedHelpersBlock}

export default defineConfig(() => ({
  base: normalizedBasePath,
  plugins: [snapbuildSourceLocPlugin('vue'), vue(), tailwindcss(), snapbuildBaseShimPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      vue: 'vue/dist/vue.esm-bundler.js',
    },
  },
  server: {
    host: '127.0.0.1',
    allowedHosts: true,
    cors: true,
    proxy: apiProxy,
  },
}));
`;
  }

  if (frontendStack === 'html') {
    return `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
${sourceLocHelperBlock}
${htmlVueSourceLocPluginBlock}
${sharedHelpersBlock}

export default defineConfig(() => ({
  base: normalizedBasePath,
  plugins: [snapbuildSourceLocPlugin('html'), snapbuildBaseShimPlugin()],
  server: {
    host: '127.0.0.1',
    allowedHosts: true,
    cors: true,
    proxy: apiProxy,
  },
}));
`;
  }

  return `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
${sourceLocHelperBlock}
${reactBabelLocPluginBlock}
${sharedHelpersBlock}

export default defineConfig(({ command }) => ({
  base: normalizedBasePath,
  plugins: [
    react(
      command === 'serve'
        ? {
            babel: {
              plugins: [snapbuildJsxLocBabelPlugin],
            },
          }
        : undefined,
    ),
    tailwindcss(),
    snapbuildBaseShimPlugin(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    allowedHosts: true,
    cors: true,
    proxy: apiProxy,
  },
}));
${isTs ? '' : ''}`;
}

export function getBaseTemplatePackageJson(
  frontendStack: FrontendStack,
  appName = 'snapbuild-workspace',
): Record<string, unknown> {
  const safeName =
    appName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'snapbuild-workspace';

  if (frontendStack === 'vue-ts') {
    return {
      name: safeName,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        typecheck: 'tsc --noEmit',
        preview: 'vite preview',
      },
      dependencies: {
        vue: BASE_PACKAGE_VERSIONS.vue,
      },
      devDependencies: {
        '@tailwindcss/vite': BASE_PACKAGE_VERSIONS['@tailwindcss/vite'],
        '@vitejs/plugin-vue': BASE_PACKAGE_VERSIONS['@vitejs/plugin-vue'],
        tailwindcss: BASE_PACKAGE_VERSIONS.tailwindcss,
        typescript: BASE_PACKAGE_VERSIONS.typescript,
        vite: BASE_PACKAGE_VERSIONS.vite,
      },
    };
  }

  if (frontendStack === 'html') {
    return {
      name: safeName,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'vite',
        build: 'vite build',
        preview: 'vite preview',
      },
      dependencies: {},
      devDependencies: {
        vite: BASE_PACKAGE_VERSIONS.vite,
      },
    };
  }

  const isTs = frontendStack === 'react-ts';
  return {
    name: safeName,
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
      react: BASE_PACKAGE_VERSIONS.react,
      'react-dom': BASE_PACKAGE_VERSIONS['react-dom'],
      'lucide-react': BASE_PACKAGE_VERSIONS['lucide-react'],
      clsx: BASE_PACKAGE_VERSIONS.clsx,
      'tailwind-merge': BASE_PACKAGE_VERSIONS['tailwind-merge'],
      'class-variance-authority': BASE_PACKAGE_VERSIONS['class-variance-authority'],
      '@radix-ui/react-slot': BASE_PACKAGE_VERSIONS['@radix-ui/react-slot'],
      '@radix-ui/react-tabs': BASE_PACKAGE_VERSIONS['@radix-ui/react-tabs'],
      '@radix-ui/react-dialog': BASE_PACKAGE_VERSIONS['@radix-ui/react-dialog'],
      '@radix-ui/react-select': BASE_PACKAGE_VERSIONS['@radix-ui/react-select'],
      '@radix-ui/react-slider': BASE_PACKAGE_VERSIONS['@radix-ui/react-slider'],
      '@radix-ui/react-switch': BASE_PACKAGE_VERSIONS['@radix-ui/react-switch'],
      '@radix-ui/react-separator': BASE_PACKAGE_VERSIONS['@radix-ui/react-separator'],
      '@radix-ui/react-tooltip': BASE_PACKAGE_VERSIONS['@radix-ui/react-tooltip'],
    },
    devDependencies: {
      '@tailwindcss/vite': BASE_PACKAGE_VERSIONS['@tailwindcss/vite'],
      '@vitejs/plugin-react': BASE_PACKAGE_VERSIONS['@vitejs/plugin-react'],
      tailwindcss: BASE_PACKAGE_VERSIONS.tailwindcss,
      vite: BASE_PACKAGE_VERSIONS.vite,
      ...(isTs
        ? {
            '@types/react': BASE_PACKAGE_VERSIONS['@types/react'],
            '@types/react-dom': BASE_PACKAGE_VERSIONS['@types/react-dom'],
            typescript: BASE_PACKAGE_VERSIONS.typescript,
          }
        : {}),
    },
  };
}

function resolveImportRelativeFromMain(entryRel: string): string {
  const clean = entryRel.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  const noExt = clean.replace(/\.(?:tsx|ts|jsx|js)$/, '');
  if (noExt.startsWith('src/')) {
    return `./${noExt.slice(4)}`;
  }
  return `../${noExt}`;
}

function collectSourceTextMap(rootDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, relPrefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.git' || ent.name === '.vite') {
        continue;
      }
      const full = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else if (ent.isFile() && /\.(?:tsx|ts|jsx|js|mjs|vue|html|css)$/i.test(ent.name)) {
        try {
          out.set(rel, fs.readFileSync(full, 'utf8'));
        } catch {
          // ignore unreadable file
        }
      }
    }
  };
  walk(rootDir, '');
  return out;
}

/**
 * 为真实磁盘工作区补齐缺失的标准 Vite/TypeScript/Tailwind 工程骨架文件，
 * 并自动合并源码实际 import 的第三方依赖到 package.json（绝不覆盖用户或 Agent 已有源码）。
 */
export function ensureWorkspaceScaffold(params: {
  workDir: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile?: string | null;
  title?: string;
}): {
  frontendDir: string;
  backendDir: string | null;
  frontendPrefix: string;
  viteConfigUpgraded: boolean;
} {
  const { workDir, frontendStack, backendStack, title = 'SnapBuild App' } = params;
  const hasFrontendSubdir =
    backendStack !== 'none' ||
    (params.entryFile ?? '').replace(/\\/g, '/').startsWith('frontend/') ||
    fs.existsSync(path.join(workDir, 'frontend'));
  const frontendPrefix = hasFrontendSubdir ? 'frontend/' : '';
  const frontendDir = hasFrontendSubdir ? path.join(workDir, 'frontend') : workDir;
  const backendDir =
    backendStack !== 'none' || fs.existsSync(path.join(workDir, 'backend'))
      ? path.join(workDir, 'backend')
      : null;

  fs.mkdirSync(frontendDir, { recursive: true });
  fs.mkdirSync(path.join(frontendDir, 'public'), { recursive: true });

  const writeIfMissing = (relPath: string, content: string) => {
    const dest = path.join(frontendDir, relPath);
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, 'utf8');
    }
  };

  let viteConfigUpgraded = false;
  // 缺失时生成标准 SnapBuild vite.config；若已存在旧版由 SnapBuild 生成的配置（含 snapbuildBaseShimPlugin 但缺源码定位插件），
  // 自动平滑升级以支持 Vite 实时可视化编辑，绝不覆写用户自定义 vite.config。
  const ensureSnapbuildViteConfig = (preferredRel: string) => {
    const candidates = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs'];
    const existingRel = candidates.find((c) => fs.existsSync(path.join(frontendDir, c)));
    if (!existingRel) {
      writeIfMissing(preferredRel, buildViteConfigSource(frontendStack));
      return;
    }
    const existingPath = path.join(frontendDir, existingRel);
    try {
      const current = fs.readFileSync(existingPath, 'utf8');
      if (
        current.includes('snapbuildBaseShimPlugin') &&
        !current.includes(SNAPBUILD_VITE_CONFIG_LOC_MARKER)
      ) {
        fs.writeFileSync(existingPath, buildViteConfigSource(frontendStack), 'utf8');
        viteConfigUpgraded = true;
      }
    } catch {
      // ignore unreadable vite config
    }
  };

  // 为 React 工作区预物化高频内置 shadcn/ui 组件底座（仅补缺失，绝不覆盖用户或 Agent 已有改动），
  // 并扫描现有源码补齐其它按需引用的 UI Kit 组件源码
  if (frontendStack === 'react-ts' || frontendStack === 'react-js') {
    const uiKitRoot = findUiKitSourceRoot();
    if (uiKitRoot) {
      for (const key of PRE_MATERIALIZED_UI_KIT_KEYS) {
        const loaded = readUiKitFile(uiKitRoot, key);
        if (loaded) {
          writeIfMissing(loaded.relPath, loaded.content);
        }
      }
    }
    const initialSources = collectSourceTextMap(frontendDir);
    materializeMissingUiKitSources(frontendDir, initialSources);
  }

  const allSources = collectSourceTextMap(frontendDir);
  const safeTitle =
    title.replace(/[\r\n]+/g, ' ').replace(/[<>&"]/g, '').trim() || 'SnapBuild App';

  // 检测实际入口文件
  const rawEntry = (params.entryFile ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const entryInFrontend =
    frontendPrefix && rawEntry.startsWith(frontendPrefix)
      ? rawEntry.slice(frontendPrefix.length)
      : rawEntry;

  if (frontendStack === 'react-ts' || frontendStack === 'react-js') {
    const isTs = frontendStack === 'react-ts';
    const mainRel = isTs ? 'src/main.tsx' : 'src/main.jsx';
    const viteCfgRel = isTs ? 'vite.config.ts' : 'vite.config.js';
    const appRel =
      entryInFrontend && fs.existsSync(path.join(frontendDir, entryInFrontend))
        ? entryInFrontend
        : isTs
          ? 'src/App.tsx'
          : 'src/App.jsx';

    writeIfMissing('src/index.css', DEFAULT_TAILWIND_INDEX_CSS);
    writeIfMissing(
      appRel,
      `export default function App() {\n  return (\n    <main className="min-h-screen flex items-center justify-center bg-background text-foreground p-6">\n      <div className="text-center space-y-2">\n        <h1 className="text-2xl font-semibold">${safeTitle}</h1>\n        <p className="text-sm text-muted-foreground">Workspace ready.</p>\n      </div>\n    </main>\n  );\n}\n`,
    );

    const hasMain =
      fs.existsSync(path.join(frontendDir, 'src/main.tsx')) ||
      fs.existsSync(path.join(frontendDir, 'src/main.jsx'));
    if (!hasMain) {
      const appImport = resolveImportRelativeFromMain(appRel);
      const rootExpr = isTs
        ? "document.getElementById('root')!"
        : "document.getElementById('root')";
      writeIfMissing(
        mainRel,
        `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport './index.css';\nimport App from '${appImport}';\n\ncreateRoot(${rootExpr}).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`,
      );
    }

    writeIfMissing(
      'index.html',
      `<!doctype html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${safeTitle}</title>\n${DEFAULT_FONT_LINK_TAGS}\n  </head>\n  <body class="font-sans antialiased">\n    <div id="root"></div>\n    <script type="module" src="/${mainRel}"></script>\n  </body>\n</html>\n`,
    );

    ensureSnapbuildViteConfig(viteCfgRel);

    if (isTs) {
      writeIfMissing(
        'tsconfig.json',
        JSON.stringify(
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
              noUnusedLocals: false,
              noUnusedParameters: false,
              baseUrl: '.',
              paths: { '@/*': ['./src/*'] },
            },
            include: ['src'],
          },
          null,
          2,
        ) + '\n',
      );
    }
  } else if (frontendStack === 'vue-ts') {
    writeIfMissing('src/index.css', DEFAULT_TAILWIND_INDEX_CSS);
    const hasVueApp = fs.existsSync(path.join(frontendDir, 'src/App.vue'));
    const hasTsApp = fs.existsSync(path.join(frontendDir, 'src/App.ts'));
    const appRel =
      entryInFrontend && fs.existsSync(path.join(frontendDir, entryInFrontend))
        ? entryInFrontend
        : hasVueApp
          ? 'src/App.vue'
          : hasTsApp
            ? 'src/App.ts'
            : 'src/App.vue';
    if (!hasVueApp && !hasTsApp) {
      writeIfMissing(
        'src/App.vue',
        `<script setup lang="ts">\nconst title = ${JSON.stringify(safeTitle)};\n</script>\n\n<template>\n  <main class="min-h-screen flex items-center justify-center bg-background text-foreground p-6">\n    <h1 class="text-2xl font-semibold">{{ title }}</h1>\n  </main>\n</template>\n`,
      );
    }
    if (!fs.existsSync(path.join(frontendDir, 'src/main.ts'))) {
      const imp = appRel.endsWith('.vue')
        ? `./${appRel.replace(/^src\//, '')}`
        : resolveImportRelativeFromMain(appRel);
      writeIfMissing(
        'src/main.ts',
        `import { createApp } from 'vue';\nimport './index.css';\nimport App from '${imp}';\n\ncreateApp(App).mount('#app');\n`,
      );
    }
    writeIfMissing(
      'index.html',
      `<!doctype html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${safeTitle}</title>\n${DEFAULT_FONT_LINK_TAGS}\n  </head>\n  <body class="font-sans antialiased">\n    <div id="app"></div>\n    <script type="module" src="/src/main.ts"></script>\n  </body>\n</html>\n`,
    );
    ensureSnapbuildViteConfig('vite.config.ts');
    writeIfMissing(
      'src/vite-env.d.ts',
      `/// <reference types="vite/client" />\ndeclare module '*.vue' {\n  import type { DefineComponent } from 'vue';\n  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;\n  export default component;\n}\n`,
    );
    writeIfMissing(
      'tsconfig.json',
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            module: 'ESNext',
            skipLibCheck: true,
            moduleResolution: 'bundler',
            allowImportingTsExtensions: true,
            noEmit: true,
            strict: true,
            noUnusedLocals: false,
            noUnusedParameters: false,
            baseUrl: '.',
            paths: { '@/*': ['./src/*'] },
          },
          include: ['src'],
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    writeIfMissing(
      'index.html',
      `<!doctype html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${safeTitle}</title>\n${DEFAULT_FONT_LINK_TAGS}\n  </head>\n  <body>\n    <main><h1>${safeTitle}</h1></main>\n  </body>\n</html>\n`,
    );
    ensureSnapbuildViteConfig('vite.config.js');
  }

  // 自动创建或增量补齐 package.json（保留 Agent 手动添加的依赖，仅补足源码 import 但尚未写入 package.json 的包）
  const pkgPath = path.join(frontendDir, 'package.json');
  const basePkg = getBaseTemplatePackageJson(frontendStack, safeTitle) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    [key: string]: unknown;
  };

  let pkgObj = basePkg;
  if (fs.existsSync(pkgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        pkgObj = {
          ...basePkg,
          ...parsed,
          dependencies: {
            ...basePkg.dependencies,
            ...((parsed.dependencies as Record<string, string>) ?? {}),
          },
          devDependencies: {
            ...basePkg.devDependencies,
            ...((parsed.devDependencies as Record<string, string>) ?? {}),
          },
        };
      }
    } catch {
      pkgObj = basePkg;
    }
  }

  const refreshedSources = collectSourceTextMap(frontendDir);
  const bareSpecs = extractBareImportSpecifiers(refreshedSources);
  for (const spec of bareSpecs) {
    const checked = parseNpmPackageSpecifier(spec);
    if (!checked.ok) continue;
    const pkgName = checked.parsed.packageName;
    if (pkgObj.dependencies[pkgName] || pkgObj.devDependencies[pkgName]) continue;
    pkgObj.dependencies[pkgName] = BASE_PACKAGE_VERSIONS[pkgName] ?? 'latest';
    if (pkgName === 'three' && frontendStack === 'react-ts' && !pkgObj.devDependencies['@types/three']) {
      pkgObj.devDependencies['@types/three'] = BASE_PACKAGE_VERSIONS['@types/three'];
    }
  }

  const nextPkgStr = `${JSON.stringify(pkgObj, null, 2)}\n`;
  if (!fs.existsSync(pkgPath) || fs.readFileSync(pkgPath, 'utf8') !== nextPkgStr) {
    fs.writeFileSync(pkgPath, nextPkgStr, 'utf8');
  }

  return { frontendDir, backendDir, frontendPrefix, viteConfigUpgraded };
}
