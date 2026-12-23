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

  const tasks = params.mediaPlan.slice(0, MAX_PREFETCH_MEDIA_ITEMS).map(async (item) => {
    if (params.signal?.aborted) return null;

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
        signal: params.signal,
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
      signal: params.signal,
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
    '【已预生成就绪的真实视觉素材（可直接用于 `<img src="..." />`，无需重复生图）】',
    ...assets.map(
      (a) =>
        `- 槽位 \`${a.slot}\`：\`${a.virtualUrl}\`（alt: ${a.alt}${a.credit ? `；署名: ${a.credit}` : ''}）`,
    ),
  ];
  return lines.join('\n');
}
