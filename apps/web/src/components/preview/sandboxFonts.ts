/**
 * 离线沙箱字体族注册、Google Font 别名映射与 v0/shadcn 语义化视觉底座样式生成。
 * 所有 WOFF2 字体由 apps/sandbox-runtime/build.mjs 预打包至 apps/web/public/sandbox/fonts/，
 * 并在 Vite 与 Hono 生产静态服务中配置 Access-Control-Allow-Origin: *，确保 null 源 srcdoc iframe 100% 离线加载且零 CSP 报错。
 */

import { CJK_FONT_SLICES } from './cjkFontManifest';

const LATIN_UNICODE_RANGE =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

interface BundledFontGroup {
  file: string;
  weight: string;
  style: 'normal' | 'italic';
  families: string[];
}

const BUNDLED_FONT_GROUPS: BundledFontGroup[] = [
  // 1. Geometric / Neo-Grotesque Sans (weights 200-800)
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
  // 2. Display / Tech / Brutalist Grotesk (weights 300-700)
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
  // 3. Editorial Display Serif (400 normal & italic)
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
  // 4. Multi-Weight Editorial / Luxury Serif (weights 400-900 normal & italic)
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
  // 5. Code / Data / Terminal Mono (weights 100-800)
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

function sanitizeOrigin(origin: string): string {
  return origin && origin !== 'null' ? origin.replace(/\/+$/, '') : '';
}

export interface SandboxFontFacesOptions {
  enableCjkFonts?: boolean;
}

/**
 * 生成离线 @font-face 声明，浏览器仅按需下载页面实际引用的 WOFF2，并复用同源缓存；
 * 拉丁字体采用 Latin unicode-range，中文启用分片 Noto Sans SC / Noto Serif SC 变量字体（按需拉取出现汉字的分片）。
 */
export function buildSandboxFontFacesCss(
  origin: string,
  options: SandboxFontFacesOptions = {},
): string {
  const enableCjkFonts = options.enableCjkFonts ?? true;
  const base = `${sanitizeOrigin(origin)}/sandbox/fonts`;
  const rules: string[] = [];

  for (const group of BUNDLED_FONT_GROUPS) {
    const url = `${base}/${group.file}`;
    for (const family of group.families) {
      rules.push(
        `@font-face{font-family:"${family}";font-style:${group.style};font-weight:${group.weight};font-display:swap;src:url("${url}") format("woff2");unicode-range:${LATIN_UNICODE_RANGE};}`,
      );
    }
  }

  if (enableCjkFonts) {
    const cjkBase = `${base}/cjk`;
    for (const slice of CJK_FONT_SLICES) {
      rules.push(
        `@font-face{font-family:"${slice.family}";font-style:normal;font-weight:${slice.weight};font-display:swap;src:url("${cjkBase}/${slice.file}") format("woff2");unicode-range:${slice.unicodeRange};}`,
      );
    }
  }

  return rules.join('\n');
}

/**
 * 生成置于用户样式之前的 @layer base 默认语义变量与排版基础。
 * 故意放在普通 <style> 而非 <style type="text/tailwindcss"> 中，避免 @tailwindcss/browser
 * 将编译产物追加到 <head> 末尾时反超用户自定义 body/root 样式。
 */
export function buildSandboxBaseStyleCss(theme: 'dark' | 'light'): string {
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
    text-rendering: optimizeLegibility;
  }

  body {
    font-family: var(--font-sans, "Plus Jakarta Sans", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif);
    background-color: var(--background);
    color: var(--foreground);
  }

  *::-webkit-scrollbar {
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
  }
}

@keyframes snap-accordion-down {
  from { height: 0; }
  to { height: var(--radix-accordion-content-height); }
}

@keyframes snap-accordion-up {
  from { height: var(--radix-accordion-content-height); }
  to { height: 0; }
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

/**
 * 注入到 <style type="text/tailwindcss"> 的 Tailwind v4 核心配置：
 * - 显式 @import "tailwindcss" 保证与用户后续 text/tailwindcss 合并时永不丢失底座
 * - @custom-variant dark 对齐宿主 .dark 类切换
 * - @theme 声明 5 组高质量字体变量（含分片离线中文回退栈）
 * - @theme inline 将 v0/shadcn 语义色与圆角动态映射到 CSS 变量，用户覆写 :root / .dark 即时生效
 */
export function buildSandboxTailwindConfigCss(): string {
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
