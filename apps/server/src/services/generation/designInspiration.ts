import type { DatabaseSync } from 'node:sqlite';
import { imageConfigService } from '../imageConfigService.js';
import {
  MediaRunBudget,
  generateImageAsset,
  searchStockImages,
  type MediaAspectRatio,
  type StockOrientation,
} from '../mediaAssetService.js';

export type DesignArchetype =
  | 'editorial'
  | 'consumer_lifestyle'
  | 'dark_dashboard'
  | 'playful_interactive'
  | 'minimal_workspace'
  | 'luxury_brand';

export interface DesignMediaPlanItem {
  slot: string;
  mode: 'generate' | 'stock';
  promptOrQuery: string;
  aspectRatio: MediaAspectRatio;
  style?: string;
}

export interface DesignInspirationBrief {
  archetype: DesignArchetype;
  themeMode: 'dark' | 'light';
  visualDirection?: string;
  tokens?: Record<string, string>;
  typography?: {
    display?: string;
    body?: string;
    mono?: string;
  };
  uiKitComponents: string[];
  motionPrimitives?: string[];
  narrativeSections?: string[];
  componentTree: string[];
  mediaPlan: DesignMediaPlanItem[];
}

export interface PreFetchedMediaAsset {
  slot: string;
  mode: 'generate' | 'stock';
  virtualUrl: string;
  attachmentId: string;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  alt: string;
  credit?: string;
}

const VALID_ARCHETYPES = new Set<DesignArchetype>([
  'editorial',
  'consumer_lifestyle',
  'dark_dashboard',
  'playful_interactive',
  'minimal_workspace',
  'luxury_brand',
]);

const VALID_ASPECT_RATIOS = new Set<MediaAspectRatio>(['1:1', '16:9', '4:3', '3:4']);

const MAX_PREFETCH_MEDIA_ITEMS = 3;
const PREFETCH_MEDIA_DEADLINE_MS = 45_000;

function normalizeAspectRatio(raw: unknown): MediaAspectRatio {
  if (typeof raw === 'string' && VALID_ASPECT_RATIOS.has(raw.trim() as MediaAspectRatio)) {
    return raw.trim() as MediaAspectRatio;
  }
  return '16:9';
}

function aspectRatioToStockOrientation(ratio: MediaAspectRatio): StockOrientation {
  if (ratio === '3:4') return 'portrait';
  if (ratio === '1:1') return 'squarish';
  return 'landscape';
}

function extractFencedDesignBriefJson(rawText: string): string | null {
  const fencedRe = /```(?:snap-design-brief|json)\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fencedRe.exec(rawText)) !== null) {
    const candidate = (match[1] ?? '').trim();
    if (!candidate.startsWith('{')) continue;
    if (
      candidate.includes('"archetype"') ||
      candidate.includes('"mediaPlan"') ||
      candidate.includes('"tokens"') ||
      candidate.includes('"uiKitComponents"')
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * 从 Thinker Brief 文本中提取结构化 Design Inspiration 蓝图。
 * 解析失败时返回 brief=null 并完整保留原始 markdown 简报，确保永不阻断主链路。
 */
export function parseDesignInspirationBrief(rawText: string): {
  brief: DesignInspirationBrief | null;
  markdownText: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { brief: null, markdownText: '' };
  }

  const jsonStr = extractFencedDesignBriefJson(trimmed);
  if (!jsonStr) {
    return { brief: null, markdownText: trimmed };
  }

  try {
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { brief: null, markdownText: trimmed };
    }

    const rawArchetype =
      typeof parsed.archetype === 'string' ? parsed.archetype.trim().toLowerCase() : '';
    const archetype: DesignArchetype = VALID_ARCHETYPES.has(rawArchetype as DesignArchetype)
      ? (rawArchetype as DesignArchetype)
      : 'minimal_workspace';

    const themeMode: 'dark' | 'light' =
      typeof parsed.themeMode === 'string' && parsed.themeMode.trim().toLowerCase() === 'light'
        ? 'light'
        : 'dark';

    const visualDirection =
      typeof parsed.visualDirection === 'string' && parsed.visualDirection.trim()
        ? parsed.visualDirection.trim().slice(0, 280)
        : undefined;

    let tokens: Record<string, string> | undefined;
    if (parsed.tokens && typeof parsed.tokens === 'object' && !Array.isArray(parsed.tokens)) {
      const cleanTokens: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.tokens as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim() && Object.keys(cleanTokens).length < 16) {
          cleanTokens[k.trim().slice(0, 48)] = v.trim().slice(0, 80);
        }
      }
      if (Object.keys(cleanTokens).length > 0) {
        tokens = cleanTokens;
      }
    }

    let typography: DesignInspirationBrief['typography'];
    if (
      parsed.typography &&
      typeof parsed.typography === 'object' &&
      !Array.isArray(parsed.typography)
    ) {
      const t = parsed.typography as Record<string, unknown>;
      const display = typeof t.display === 'string' ? t.display.trim().slice(0, 64) : undefined;
      const body = typeof t.body === 'string' ? t.body.trim().slice(0, 64) : undefined;
      const mono = typeof t.mono === 'string' ? t.mono.trim().slice(0, 64) : undefined;
      if (display || body || mono) {
        typography = {
          ...(display ? { display } : {}),
          ...(body ? { body } : {}),
          ...(mono ? { mono } : {}),
        };
      }
    }

    const uiKitComponents = Array.isArray(parsed.uiKitComponents)
      ? Array.from(
          new Set(
            parsed.uiKitComponents
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim().toLowerCase().replace(/^@\/components\/ui\//, '').slice(0, 40)),
          ),
        ).slice(0, 16)
      : [];

    const motionPrimitives = Array.isArray(parsed.motionPrimitives)
      ? Array.from(
          new Set(
            parsed.motionPrimitives
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) =>
                x.trim().toLowerCase().replace(/^@\/components\/motion\//, '').slice(0, 40),
              ),
          ),
        ).slice(0, 4)
      : [];

    const narrativeSections = Array.isArray(parsed.narrativeSections)
      ? parsed.narrativeSections
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 64))
          .slice(0, 10)
      : [];

    const componentTree = Array.isArray(parsed.componentTree)
      ? parsed.componentTree
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 140))
          .slice(0, 14)
      : [];

    const mediaPlan: DesignMediaPlanItem[] = [];
    if (Array.isArray(parsed.mediaPlan)) {
      for (const rawItem of parsed.mediaPlan) {
        if (mediaPlan.length >= MAX_PREFETCH_MEDIA_ITEMS) break;
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
        const item = rawItem as Record<string, unknown>;
        const slot =
          typeof item.slot === 'string' && item.slot.trim()
            ? item.slot.trim().slice(0, 48)
            : `slot_${mediaPlan.length + 1}`;
        const promptOrQuery =
          typeof item.promptOrQuery === 'string'
            ? item.promptOrQuery.trim().slice(0, 400)
            : typeof item.prompt === 'string'
              ? item.prompt.trim().slice(0, 400)
              : typeof item.query === 'string'
                ? item.query.trim().slice(0, 200)
                : '';
        if (!promptOrQuery) continue;
        const rawMode = typeof item.mode === 'string' ? item.mode.trim().toLowerCase() : 'generate';
        const mode: 'generate' | 'stock' = rawMode === 'stock' ? 'stock' : 'generate';
        const aspectRatio = normalizeAspectRatio(item.aspectRatio);
        const style =
          typeof item.style === 'string' && item.style.trim()
            ? item.style.trim().slice(0, 120)
            : undefined;
        mediaPlan.push({
          slot,
          mode,
          promptOrQuery,
          aspectRatio,
          ...(style ? { style } : {}),
        });
      }
    }

    return {
      brief: {
        archetype,
        themeMode,
        ...(visualDirection ? { visualDirection } : {}),
        ...(tokens ? { tokens } : {}),
        ...(typography ? { typography } : {}),
        uiKitComponents,
        ...(motionPrimitives.length > 0 ? { motionPrimitives } : {}),
        ...(narrativeSections.length > 0 ? { narrativeSections } : {}),
        componentTree,
        mediaPlan,
      },
      markdownText: trimmed,
    };
  } catch {
    return { brief: null, markdownText: trimmed };
  }
}

/**
 * 并行预执行 Design Inspiration 产出的 mediaPlan（最多 3 张），
 * 仅在站点已配置生图或图库服务时触发，未配置时零延迟跳过；结果直接落盘为 `/__snap_asset__/...` 供执行模型零等待复用。
 */
export async function preExecuteDesignMediaPlan(
  db: DatabaseSync,
  params: {
    sessionId: string;
    ownerId: string | null;
    mediaPlan: DesignMediaPlanItem[];
    budget: MediaRunBudget;
    signal?: AbortSignal;
    testOverrides?: {
      unsplashBaseUrl?: string;
      pexelsBaseUrl?: string;
      allowLoopbackDownload?: boolean;
    };
  },
): Promise<PreFetchedMediaAsset[]> {
  if (!params.mediaPlan || params.mediaPlan.length === 0) {
    return [];
  }

  const caps = imageConfigService.getCapabilities(db);
  if (!caps.imageGenerationEnabled && !caps.stockSearchEnabled) {
    return [];
  }

  // 严格设置 45 秒总预拉图硬超时，杜绝上游图床慢响应或系统休眠拖垮整个生成任务
  const deadlineSignal = AbortSignal.timeout(PREFETCH_MEDIA_DEADLINE_MS);
  const prefetchSignal = params.signal
    ? AbortSignal.any([params.signal, deadlineSignal])
    : deadlineSignal;

  const tasks = params.mediaPlan.slice(0, MAX_PREFETCH_MEDIA_ITEMS).map(async (item) => {
    if (prefetchSignal.aborted) return null;

    // 优先按指定模式调用，若该模式未配置但另一模式已配置则自动平滑切换
    const effectiveMode: 'generate' | 'stock' | null =
      item.mode === 'generate'
        ? caps.imageGenerationEnabled
          ? 'generate'
          : caps.stockSearchEnabled
            ? 'stock'
            : null
        : caps.stockSearchEnabled
          ? 'stock'
          : caps.imageGenerationEnabled
            ? 'generate'
            : null;

    if (!effectiveMode) return null;

    if (effectiveMode === 'generate') {
      const res = await generateImageAsset(db, {
        sessionId: params.sessionId,
        ownerId: params.ownerId,
        prompt: item.promptOrQuery,
        aspectRatio: item.aspectRatio,
        style: item.style,
        budget: params.budget,
        signal: prefetchSignal,
      });
      if (!res.ok || !res.virtualUrl || !res.attachmentId || !res.relativePath || !res.name) {
        return null;
      }
      return {
        slot: item.slot,
        mode: 'generate' as const,
        virtualUrl: res.virtualUrl,
        attachmentId: res.attachmentId,
        name: res.name,
        relativePath: res.relativePath,
        mimeType: res.mimeType ?? 'image/png',
        sizeBytes: res.sizeBytes ?? 0,
        width: res.width ?? null,
        height: res.height ?? null,
        alt: res.alt ?? item.promptOrQuery.slice(0, 120),
      };
    }

    const stockRes = await searchStockImages(db, {
      sessionId: params.sessionId,
      ownerId: params.ownerId,
      query: item.promptOrQuery,
      orientation: aspectRatioToStockOrientation(item.aspectRatio),
      count: 1,
      budget: params.budget,
      signal: prefetchSignal,
      testOverrides: params.testOverrides,
    });
    const first = stockRes.items[0];
    if (!stockRes.ok || !first) {
      return null;
    }
    return {
      slot: item.slot,
      mode: 'stock' as const,
      virtualUrl: first.virtualUrl,
      attachmentId: first.attachmentId,
      name: first.name,
      relativePath: first.relativePath,
      mimeType: first.mimeType,
      sizeBytes: first.sizeBytes,
      width: first.width,
      height: first.height,
      alt: first.alt,
      credit: first.credit,
    };
  });

  const settled = await Promise.allSettled(tasks);
  const out: PreFetchedMediaAsset[] = [];
  for (const res of settled) {
    if (res.status === 'fulfilled' && res.value) {
      out.push(res.value);
    }
  }
  return out;
}

export function formatPreFetchedMediaAssetsBlock(assets: PreFetchedMediaAsset[]): string {
  if (assets.length === 0) return '';
  const lines = [
    '【已预生成就绪的真实高清视觉摄影素材（必须全部直接用于页面 `<img src="..." className="object-cover" />`，切勿弃置或改用占位图/手绘 SVG）】',
    ...assets.map(
      (a) =>
        `- 槽位 \`${a.slot}\`：\`${a.virtualUrl}\`（alt: ${a.alt}${a.credit ? `；署名: ${a.credit}` : ''}）`,
    ),
    '说明：以上真实摄影图已保存在当前会话资源库中；若其他商品/艺人卡片还需要更多配图，可在单步内继续并行调用 `generate_image`（总预算 6 张）或复用上述已就绪素材。',
  ];
  return lines.join('\n');
}

const BRIEF_HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function normalizeBriefHex(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!BRIEF_HEX_RE.test(trimmed)) return fallback;
  if (trimmed.length === 4) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

function contrastFgForHex(hex: string): string {
  const clean = normalizeBriefHex(hex, '#18181b').slice(1);
  const rgb = [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? '#ffffff' : '#09090b';
}

/**
 * 将 DesignInspirationBrief 中的色彩令牌安全编译为预置 `src/index.css`（仅在包含合法色值时返回）。
 */
export function buildSeedIndexCssFromDesignBrief(brief: DesignInspirationBrief): string | null {
  const rawTokens = brief.tokens;
  if (!rawTokens || Object.keys(rawTokens).length === 0) return null;

  const lookup = (keys: string[]): string | undefined => {
    for (const k of keys) {
      const val = rawTokens[k] ?? rawTokens[k.replace(/^--/, '')];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return undefined;
  };

  const isDark = brief.themeMode === 'dark';
  const bg = normalizeBriefHex(
    lookup(['--background', 'background']),
    isDark ? '#09090b' : '#faf8f5',
  );
  const fg = normalizeBriefHex(
    lookup(['--foreground', 'foreground']),
    isDark ? '#fafafa' : '#18181b',
  );
  const card = normalizeBriefHex(
    lookup(['--card', 'card']),
    isDark ? '#121216' : '#ffffff',
  );
  const primary = normalizeBriefHex(
    lookup(['--primary', 'primary', '--accent', 'accent']),
    isDark ? '#f97316' : '#c25934',
  );
  const primaryFg = normalizeBriefHex(
    lookup(['--primary-foreground', 'primaryForeground']),
    contrastFgForHex(primary),
  );
  const muted = normalizeBriefHex(
    lookup(['--muted', 'muted']),
    isDark ? '#1c1c22' : '#f2efe9',
  );
  const mutedFg = normalizeBriefHex(
    lookup(['--muted-foreground', 'mutedForeground']),
    isDark ? '#a1a1aa' : '#57534e',
  );
  const border = normalizeBriefHex(
    lookup(['--border', 'border']),
    isDark ? '#27272a' : '#e5e0d8',
  );
  const accent = normalizeBriefHex(lookup(['--accent', 'accent']), primary);
  const rawRadius = lookup(['--radius', 'radius']) ?? '0.625rem';
  const radius = /^(?:0|0px|\d+(?:\.\d+)?(?:rem|px))$/.test(rawRadius) ? rawRadius : '0.625rem';

  const displayHint = (brief.typography?.display ?? '').toLowerCase();
  const displayStack =
    displayHint.includes('serif') || displayHint.includes('playfair') || displayHint.includes('instrument')
      ? '"Playfair Display", "Instrument Serif", "Noto Serif SC", Georgia, serif'
      : '"Space Grotesk", "Plus Jakarta Sans", "Noto Sans SC", sans-serif';

  const varBlock = `  --background: ${bg};
  --foreground: ${fg};
  --card: ${card};
  --card-foreground: ${fg};
  --popover: ${card};
  --popover-foreground: ${fg};
  --primary: ${primary};
  --primary-foreground: ${primaryFg};
  --secondary: ${muted};
  --secondary-foreground: ${fg};
  --muted: ${muted};
  --muted-foreground: ${mutedFg};
  --accent: ${accent};
  --accent-foreground: ${contrastFgForHex(accent)};
  --destructive: #ef4444;
  --destructive-foreground: #fafafa;
  --border: ${border};
  --input: ${border};
  --ring: ${primary};
  --radius: ${radius};`;

  return `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

:root {
  color-scheme: ${brief.themeMode};
${varBlock}
}

.dark {
${varBlock}
}

@theme inline {
  --font-display: ${displayStack};
  --font-sans: "Plus Jakarta Sans", "Inter", "Noto Sans SC", sans-serif;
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
}

@layer base {
  body {
    background-color: var(--background);
    color: var(--foreground);
  }
}
`;
}
