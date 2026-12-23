import type {
  AskUserQuestionItem,
  BackendStack,
  FrontendStack,
  StyleDirectionCardOption,
  StyleDirectionLayoutVariant,
  StyleDirectionMediaPlanItem,
  StyleDirectionSelectionOverride,
  StyleDirectionSurfaceStyle,
  StyleDirectionTokens,
} from '@snapbuild/shared';
import type { RequestQuestionOutcome } from '../../agent/questionCoordinator.js';

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

const VALID_LAYOUTS = new Set<StyleDirectionLayoutVariant>([
  'editorial_split',
  'dark_bento',
  'dashboard_sidebar',
  'consumer_gallery',
  'neo_brutalist',
  'minimal_hero',
]);

const VALID_SURFACES = new Set<StyleDirectionSurfaceStyle>([
  'flat_hairline',
  'soft_shadow',
  'glass_glow',
  'hard_brutal',
]);

const VALID_DISPLAY_FONTS = new Set<'serif' | 'display' | 'sans' | 'mono'>([
  'serif',
  'display',
  'sans',
  'mono',
]);

const VALID_BODY_FONTS = new Set<'sans' | 'serif' | 'mono'>(['sans', 'serif', 'mono']);

export const STYLE_DIRECTION_QUESTION_ID = 'style_direction';

function normalizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return fallback;
  if (trimmed.length === 4) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return trimmed.toLowerCase();
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex, '#18181b').slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * 依据 WCAG 相对亮度为任意主色自动推导高对比度前景色（#ffffff 或 #09090b）。
 */
export function pickContrastForeground(bgHex: string): string {
  const lum = relativeLuminance(bgHex);
  const contrastWhite = 1.05 / (lum + 0.05);
  const contrastBlack = (lum + 0.05) / 0.05;
  return contrastWhite >= contrastBlack ? '#ffffff' : '#09090b';
}

function defaultTokensForMode(mode: 'light' | 'dark'): StyleDirectionTokens {
  if (mode === 'dark') {
    return {
      background: '#09090b',
      foreground: '#fafafa',
      card: '#121216',
      primary: '#e4e4e7',
      primaryForeground: '#09090b',
      muted: '#1c1c22',
      mutedForeground: '#a1a1aa',
      border: '#27272a',
      accent: '#3b82f6',
      radius: '0.625rem',
    };
  }
  return {
    background: '#faf8f5',
    foreground: '#18181b',
    card: '#ffffff',
    primary: '#18181b',
    primaryForeground: '#fafafa',
    muted: '#f2efe9',
    mutedForeground: '#57534e',
    border: '#e5e0d8',
    accent: '#c25934',
    radius: '0.625rem',
  };
}

function normalizeRadius(raw: unknown): string {
  if (typeof raw !== 'string') return '0.625rem';
  const trimmed = raw.trim();
  if (/^(?:0|0px|\d+(?:\.\d+)?(?:rem|px))$/.test(trimmed)) {
    return trimmed;
  }
  return '0.625rem';
}

function extractJsonCandidate(rawText: string): string | null {
  const fencedRe = /```(?:snap-style-directions|json)?\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fencedRe.exec(rawText)) !== null) {
    const inner = (match[1] ?? '').trim();
    if (inner.startsWith('{') || inner.startsWith('[')) {
      return inner;
    }
  }
  const trimmed = rawText.trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    return trimmed.slice(firstBracket, lastBracket + 1);
  }
  return null;
}

/**
 * 构建轻量风格方向预选请求（单次纯文本 JSON 输出，约 900~1200 Token，2~4 秒内产出 3 套针对用户业务的差异化视觉 Demo 方案）。
 */
export function buildStyleDirectionsRequest(params: {
  userPrompt: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  engineContext?: {
    label: string;
    recommendedEngine?: string;
  } | null;
}): { systemPrompt: string; messages: Array<{ role: 'user'; content: string }> } {
  const engineDirective = params.engineContext
    ? [
        '',
        '## 专业图形/交互引擎工作台适配（最高优先级）',
        `- 当前需求属于【${params.engineContext.label}】${params.engineContext.recommendedEngine ? `，将采用真实专业引擎 ${params.engineContext.recommendedEngine} 驱动` : ''}。`,
        '- 请将 3 套方向构思为 **3 套风格迥异的专业交互工作台/HUD 视觉皮肤**（如：深空遥测暗色 HUD、高对比科研浅色观测台、复古天文仪/琥珀金控台），`navItems` 写工作台图层/模式切换项，`cards` 写核心控制模块或数据图层，**绝不要做成上下滚动的普通品牌营销官网**。',
        '- 所有方案的 `mediaPlan` 必须留空数组 `[]`（画布/3D 场景由专业引擎实时渲染，严禁预生成 2D 平面假图替代）。',
      ]
    : [];

  const systemPrompt = [
    '你是 SnapBuild 的首席品牌视觉总监。收到用户的产品需求后，你的唯一任务是快速构思 **3 套风格迥异、各有辨识度的视觉设计方向**，供用户在正式写码前一眼对比选择。',
    ...engineDirective,
    '',
    '## 严格输出协议',
    '- **只输出**一个 ```snap-style-directions 代码块（严格合法 JSON，不要输出任何额外解释文字或代码）。',
    '- `options` 数组必须包含 **恰好 3 个**风格差异明显的方向：',
    '  1. 第 1 套设为 `recommended: true`，最契合目标品类的王牌视觉（如美食/咖啡/旅行用温润纸感衬线，AI/开发者工具用深邃暗调 Bento，B2B 办公用高对比日光极简）。',
    '  2. 第 2 套与第 1 套在明暗模式（`light` vs `dark`）或表面质感上形成强烈反差。',
    '  3. 第 3 套提供独特的替代审美（如编辑部杂志排版、新粗野硬阴影撞色、复古像素工坊或高质感卡片流）。',
    '- **文案必须贴合用户真实业务**：所有 `brandName`、`headline`、`navItems`、`cards` 必须结合用户需求现拟地道中文（若用户用英文则用英文），严禁出现 `Northstar`、`北极星`、`Acme`、`Nexus`、`Aura`、`Lorem ipsum`。',
    '- **色彩必须满足 WCAG AA 对比度**：浅色主题背景用 `#ffffff` / `#faf6f0` / `#f6f3ed` 配深色文字；暗色主题背景用 `#09090b` / `#0c0f16` / `#100f0e` 配亮白文字；所有颜色使用标准 6 位 `#rrggbb`。',
    '- **真实摄影预配图规划（`mediaPlan`）**：若目标品类为品牌官网、餐饮烘焙、音乐节/活动票务、旅行、零售电商、作品集或内容杂志等视觉场景，必须为每套方案附带 `mediaPlan`（2~3 条贴合该方案色调与业务主题的英文摄影生图提示词，包含 `photorealistic editorial photography, no text, no watermark`）；纯工具、后台看板或小游戏可留空数组 `[]`。',
    '',
    '## JSON 结构模板',
    '```snap-style-directions',
    '{',
    '  "options": [',
    '    {',
    '      "id": "style-a",',
    '      "name": "暖调编辑部（4~8字）",',
    '      "tagline": "一句话概括气质与核心特征（12~26字）",',
    '      "recommended": true,',
    '      "themeMode": "light",',
    '      "layoutVariant": "editorial_split | dark_bento | dashboard_sidebar | consumer_gallery | neo_brutalist | minimal_hero",',
    '      "surfaceStyle": "flat_hairline | soft_shadow | glass_glow | hard_brutal",',
    '      "tokens": {',
    '        "background": "#faf6f0",',
    '        "foreground": "#1f1915",',
    '        "card": "#ffffff",',
    '        "primary": "#c25934",',
    '        "primaryForeground": "#ffffff",',
    '        "muted": "#efe8df",',
    '        "mutedForeground": "#6b5f55",',
    '        "border": "#e3d9cc",',
    '        "accent": "#c25934",',
    '        "radius": "0.5rem"',
    '      },',
    '      "typography": { "display": "serif", "body": "sans" },',
    '      "preview": {',
    '        "brandName": "山隅烘焙",',
    '        "navItems": ["当季豆单", "烘焙日志", "冲煮指南"],',
    '        "badge": "2026 春季微批次",',
    '        "headline": "把高海拔产区风味带回日常餐桌",',
    '        "subheadline": "小批量直火浅中烘焙，48 小时内新鲜直发。",',
    '        "ctaPrimary": "探索当季豆单",',
    '        "ctaSecondary": "冲煮参数",',
    '        "metrics": [{ "label": "产区直采", "value": "14+" }, { "label": "新鲜烘焙", "value": "48h" }],',
    '        "cards": [',
    '          { "title": "耶加雪菲 · 沃卡", "subtitle": "柑橘 / 白桃 / 茉莉", "tag": "浅烘" },',
    '          { "title": "云南保山 · 蜜处理", "subtitle": "焦糖 / 杏仁 / 红茶", "tag": "中烘" }',
    '        ]',
    '      },',
    '      "motionPrimitives": ["marquee", "blur-fade"],',
    '      "mediaPlan": [',
    '        { "slot": "hero", "mode": "generate", "promptOrQuery": "sunlit artisanal specialty coffee pour-over bar on warm oak counter, Kinfolk editorial photography, no text, no watermark", "aspectRatio": "16:9" },',
    '        { "slot": "featured_product", "mode": "generate", "promptOrQuery": "single-origin roasted coffee beans beside minimalist craft bag and ceramic cup on travertine stone, natural daylight photography, no text", "aspectRatio": "4:3" }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '```',
  ].join('\n');

  const userContent = [
    `目标技术栈：前端 ${params.frontendStack}${params.backendStack !== 'none' ? ` + 后端 ${params.backendStack}` : '（纯前端）'}`,
    '',
    '用户需求：',
    params.userPrompt.trim().slice(0, 3000),
    '',
    '请直接输出 ```snap-style-directions JSON，包含 3 套差异鲜明的视觉方向方案。',
  ].join('\n');

  return {
    systemPrompt,
    messages: [{ role: 'user', content: userContent }],
  };
}

/**
 * 解析并安全归一化模型输出的 3 套视觉方向卡片，确保每个颜色、字族和预览文案都合法可用。
 * 解析失败时返回 null，交由调用方静默跳过卡片阶段、不阻断主构建链路。
 */
export function parseStyleDirections(rawText: string): StyleDirectionCardOption[] | null {
  const jsonStr = extractJsonCandidate(rawText);
  if (!jsonStr) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    return null;
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).options)
      ? ((parsed as Record<string, unknown>).options as unknown[])
      : null;

  if (!rawList || rawList.length < 2) {
    return null;
  }

  const fallbackLayouts: StyleDirectionLayoutVariant[] = [
    'editorial_split',
    'dark_bento',
    'consumer_gallery',
  ];

  const parseMediaPlanList = (rawPlan: unknown): StyleDirectionMediaPlanItem[] => {
    if (!Array.isArray(rawPlan)) return [];
    const out: StyleDirectionMediaPlanItem[] = [];
    for (const rawItem of rawPlan) {
      if (out.length >= 3) break;
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const promptOrQuery =
        typeof item.promptOrQuery === 'string'
          ? item.promptOrQuery.trim().slice(0, 400)
          : typeof item.prompt === 'string'
            ? item.prompt.trim().slice(0, 400)
            : typeof item.query === 'string'
              ? item.query.trim().slice(0, 200)
              : '';
      if (!promptOrQuery) continue;
      const rawRatio = typeof item.aspectRatio === 'string' ? item.aspectRatio.trim() : '';
      const aspectRatio: '1:1' | '16:9' | '4:3' | '3:4' =
        rawRatio === '1:1' || rawRatio === '16:9' || rawRatio === '4:3' || rawRatio === '3:4'
          ? rawRatio
          : '16:9';
      out.push({
        slot:
          typeof item.slot === 'string' && item.slot.trim()
            ? item.slot.trim().slice(0, 48)
            : `slot_${out.length + 1}`,
        mode:
          typeof item.mode === 'string' && item.mode.trim().toLowerCase() === 'stock'
            ? 'stock'
            : 'generate',
        promptOrQuery,
        aspectRatio,
        ...(typeof item.style === 'string' && item.style.trim()
          ? { style: item.style.trim().slice(0, 120) }
          : {}),
      });
    }
    return out;
  };

  const topLevelMediaPlan =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parseMediaPlanList((parsed as Record<string, unknown>).mediaPlan)
      : [];

  const normalized: StyleDirectionCardOption[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < Math.min(3, rawList.length); i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;

    const baseId =
      typeof obj.id === 'string' && /^[a-z0-9_-]{2,32}$/i.test(obj.id.trim())
        ? obj.id.trim().toLowerCase()
        : `style-${String.fromCharCode(97 + i)}`;
    const id = usedIds.has(baseId) ? `style-${i + 1}` : baseId;
    usedIds.add(id);

    const name =
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 28)
        : `视觉方案 ${String.fromCharCode(65 + i)}`;
    const tagline =
      typeof obj.tagline === 'string' && obj.tagline.trim()
        ? obj.tagline.trim().slice(0, 80)
        : '高辨识度定制视觉方案';

    const themeMode: 'light' | 'dark' =
      typeof obj.themeMode === 'string' && obj.themeMode.trim().toLowerCase() === 'dark'
        ? 'dark'
        : 'light';

    const rawLayout = typeof obj.layoutVariant === 'string' ? obj.layoutVariant.trim() : '';
    const layoutVariant: StyleDirectionLayoutVariant = VALID_LAYOUTS.has(
      rawLayout as StyleDirectionLayoutVariant,
    )
      ? (rawLayout as StyleDirectionLayoutVariant)
      : fallbackLayouts[i] ?? 'minimal_hero';

    const rawSurface = typeof obj.surfaceStyle === 'string' ? obj.surfaceStyle.trim() : '';
    const surfaceStyle: StyleDirectionSurfaceStyle = VALID_SURFACES.has(
      rawSurface as StyleDirectionSurfaceStyle,
    )
      ? (rawSurface as StyleDirectionSurfaceStyle)
      : layoutVariant === 'neo_brutalist'
        ? 'hard_brutal'
        : themeMode === 'dark'
          ? 'glass_glow'
          : 'soft_shadow';

    const defaults = defaultTokensForMode(themeMode);
    const rawTokens =
      obj.tokens && typeof obj.tokens === 'object' && !Array.isArray(obj.tokens)
        ? (obj.tokens as Record<string, unknown>)
        : {};

    const primary = normalizeHexColor(rawTokens.primary, defaults.primary);
    const tokens: StyleDirectionTokens = {
      background: normalizeHexColor(rawTokens.background, defaults.background),
      foreground: normalizeHexColor(rawTokens.foreground, defaults.foreground),
      card: normalizeHexColor(rawTokens.card, defaults.card),
      primary,
      primaryForeground: normalizeHexColor(
        rawTokens.primaryForeground,
        pickContrastForeground(primary),
      ),
      muted: normalizeHexColor(rawTokens.muted, defaults.muted),
      mutedForeground: normalizeHexColor(rawTokens.mutedForeground, defaults.mutedForeground),
      border: normalizeHexColor(rawTokens.border, defaults.border),
      accent: normalizeHexColor(rawTokens.accent, primary),
      radius: normalizeRadius(rawTokens.radius),
    };

    const rawTypo =
      obj.typography && typeof obj.typography === 'object' && !Array.isArray(obj.typography)
        ? (obj.typography as Record<string, unknown>)
        : {};
    const displayFont =
      typeof rawTypo.display === 'string' &&
      VALID_DISPLAY_FONTS.has(rawTypo.display.trim() as 'serif' | 'display' | 'sans' | 'mono')
        ? (rawTypo.display.trim() as 'serif' | 'display' | 'sans' | 'mono')
        : layoutVariant === 'editorial_split'
          ? 'serif'
          : 'display';
    const bodyFont =
      typeof rawTypo.body === 'string' &&
      VALID_BODY_FONTS.has(rawTypo.body.trim() as 'sans' | 'serif' | 'mono')
        ? (rawTypo.body.trim() as 'sans' | 'serif' | 'mono')
        : 'sans';

    const rawPreview =
      obj.preview && typeof obj.preview === 'object' && !Array.isArray(obj.preview)
        ? (obj.preview as Record<string, unknown>)
        : {};
    const navItems = Array.isArray(rawPreview.navItems)
      ? rawPreview.navItems
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 14))
          .slice(0, 4)
      : ['概览', '特性', '方案'];

    const metrics = Array.isArray(rawPreview.metrics)
      ? rawPreview.metrics
          .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
          .map((m) => ({
            label: typeof m.label === 'string' ? m.label.trim().slice(0, 16) : '',
            value: typeof m.value === 'string' ? m.value.trim().slice(0, 14) : '',
          }))
          .filter((m) => m.label && m.value)
          .slice(0, 3)
      : undefined;

    const cards = Array.isArray(rawPreview.cards)
      ? rawPreview.cards
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c) => ({
            title: typeof c.title === 'string' ? c.title.trim().slice(0, 28) : '核心模块',
            subtitle: typeof c.subtitle === 'string' ? c.subtitle.trim().slice(0, 44) : '精炼信息展示',
            ...(typeof c.tag === 'string' && c.tag.trim()
              ? { tag: c.tag.trim().slice(0, 12) }
              : {}),
          }))
          .slice(0, 3)
      : [
          { title: '核心能力', subtitle: '围绕业务主链路打造流畅交互', tag: '精选' },
          { title: '实时数据', subtitle: '清晰指标层级与即时状态反馈', tag: '高亮' },
        ];

    const motionPrimitives = Array.isArray(obj.motionPrimitives)
      ? obj.motionPrimitives
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().toLowerCase().slice(0, 32))
          .slice(0, 3)
      : undefined;

    const styleSkillSlug =
      typeof obj.styleSkillSlug === 'string' && obj.styleSkillSlug.trim().startsWith('ui-style-')
        ? obj.styleSkillSlug.trim().slice(0, 50)
        : undefined;

    const optionMediaPlan = parseMediaPlanList(obj.mediaPlan);
    const effectiveMediaPlan = optionMediaPlan.length > 0 ? optionMediaPlan : topLevelMediaPlan;

    normalized.push({
      id,
      name,
      tagline,
      recommended: Boolean(obj.recommended),
      themeMode,
      layoutVariant,
      surfaceStyle,
      tokens,
      typography: { display: displayFont, body: bodyFont },
      preview: {
        brandName:
          typeof rawPreview.brandName === 'string' && rawPreview.brandName.trim()
            ? rawPreview.brandName.trim().slice(0, 22)
            : name,
        navItems,
        badge:
          typeof rawPreview.badge === 'string' && rawPreview.badge.trim()
            ? rawPreview.badge.trim().slice(0, 26)
            : name,
        headline:
          typeof rawPreview.headline === 'string' && rawPreview.headline.trim()
            ? rawPreview.headline.trim().slice(0, 48)
            : tagline,
        subheadline:
          typeof rawPreview.subheadline === 'string' && rawPreview.subheadline.trim()
            ? rawPreview.subheadline.trim().slice(0, 88)
            : '高对比度视觉层次与完整交互体验。',
        ctaPrimary:
          typeof rawPreview.ctaPrimary === 'string' && rawPreview.ctaPrimary.trim()
            ? rawPreview.ctaPrimary.trim().slice(0, 16)
            : '立即体验',
        ...(typeof rawPreview.ctaSecondary === 'string' && rawPreview.ctaSecondary.trim()
          ? { ctaSecondary: rawPreview.ctaSecondary.trim().slice(0, 16) }
          : {}),
        ...(metrics && metrics.length > 0 ? { metrics } : {}),
        cards:
          cards.length > 0
            ? cards
            : [{ title: '核心体验', subtitle: '结构清晰、即点即用', tag: '推荐' }],
      },
      ...(styleSkillSlug ? { styleSkillSlug } : {}),
      ...(motionPrimitives && motionPrimitives.length > 0 ? { motionPrimitives } : {}),
      ...(effectiveMediaPlan.length > 0 ? { mediaPlan: effectiveMediaPlan } : {}),
    });
  }

  if (normalized.length < 2) {
    return null;
  }

  // 确保有且仅有 1 个推荐方案
  const recIdx = normalized.findIndex((c) => c.recommended);
  const chosenRec = recIdx >= 0 ? recIdx : 0;
  for (let i = 0; i < normalized.length; i++) {
    normalized[i].recommended = i === chosenRec;
  }

  return normalized;
}

/**
 * 将用户在卡片底部做的亮/暗底切换与主强调色微调实时合成到选定方案中，保持对比度安全。
 */
export function applyStyleDirectionOverride(
  card: StyleDirectionCardOption,
  override?: Partial<StyleDirectionSelectionOverride> | null,
): { card: StyleDirectionCardOption; wasCustomized: boolean } {
  if (!override) {
    return { card, wasCustomized: false };
  }

  let nextThemeMode = card.themeMode;
  let nextTokens: StyleDirectionTokens = { ...card.tokens };
  let wasCustomized = false;

  if (
    (override.themeMode === 'light' || override.themeMode === 'dark') &&
    override.themeMode !== card.themeMode
  ) {
    nextThemeMode = override.themeMode;
    const modeBase = defaultTokensForMode(nextThemeMode);
    nextTokens = {
      ...modeBase,
      primary: nextTokens.primary,
      primaryForeground: pickContrastForeground(nextTokens.primary),
      accent: nextTokens.accent ?? nextTokens.primary,
      radius: nextTokens.radius,
    };
    wasCustomized = true;
  }

  if (override.primaryColor && HEX_COLOR_RE.test(override.primaryColor.trim())) {
    const cleanPrimary = normalizeHexColor(override.primaryColor, nextTokens.primary);
    if (cleanPrimary !== nextTokens.primary) {
      nextTokens = {
        ...nextTokens,
        primary: cleanPrimary,
        primaryForeground: pickContrastForeground(cleanPrimary),
        accent: cleanPrimary,
      };
      wasCustomized = true;
    }
  }

  return {
    card: {
      ...card,
      themeMode: nextThemeMode,
      tokens: nextTokens,
    },
    wasCustomized,
  };
}

export function buildStyleDirectionQuestionItem(
  cards: StyleDirectionCardOption[],
): AskUserQuestionItem {
  return {
    id: STYLE_DIRECTION_QUESTION_ID,
    header: '视觉风格方向',
    question: '请选择最贴合你预期的视觉风格方向（支持切换亮/暗底与微调主色，或跳过按推荐方案直接构建）',
    selectionMode: 'single',
    allowCustomText: true,
    options: cards.map((card) => ({
      label: card.name,
      description: `${card.themeMode === 'dark' ? '暗色' : '浅色'} · ${card.tagline}`,
      recommended: Boolean(card.recommended),
    })),
  };
}

export function resolveSelectedStyleDirection(
  cards: StyleDirectionCardOption[],
  outcome: Pick<RequestQuestionOutcome, 'status' | 'answers' | 'freeformReply'>,
): {
  selectedCard: StyleDirectionCardOption;
  userNote?: string;
  wasCustomized: boolean;
  wasSkipped: boolean;
} {
  const recommendedCard = cards.find((c) => c.recommended) ?? cards[0];
  if (outcome.status === 'skipped' || outcome.status === 'timeout_auto_proceed') {
    return {
      selectedCard: recommendedCard,
      ...(outcome.freeformReply?.trim() ? { userNote: outcome.freeformReply.trim() } : {}),
      wasCustomized: false,
      wasSkipped: true,
    };
  }

  const answer = outcome.answers?.find((a) => a.questionId === STYLE_DIRECTION_QUESTION_ID) ?? outcome.answers?.[0];
  let parsedOverride: Partial<StyleDirectionSelectionOverride> | null = null;
  let plainCustomNote = '';

  if (answer?.customText) {
    const rawCustom = answer.customText.trim();
    if (rawCustom.startsWith('{') && rawCustom.endsWith('}')) {
      try {
        const obj = JSON.parse(rawCustom) as Record<string, unknown>;
        parsedOverride = {
          optionId: typeof obj.optionId === 'string' ? obj.optionId : undefined,
          themeMode:
            obj.themeMode === 'light' || obj.themeMode === 'dark' ? obj.themeMode : undefined,
          primaryColor: typeof obj.primaryColor === 'string' ? obj.primaryColor : undefined,
          note: typeof obj.note === 'string' ? obj.note.trim() : undefined,
        };
      } catch {
        plainCustomNote = rawCustom;
      }
    } else {
      plainCustomNote = rawCustom;
    }
  }

  const selectedLabel = answer?.selectedLabels?.[0]?.trim();
  const matchedCard =
    (parsedOverride?.optionId ? cards.find((c) => c.id === parsedOverride?.optionId) : undefined) ??
    (selectedLabel
      ? cards.find((c) => c.name === selectedLabel || c.id === selectedLabel)
      : undefined) ??
    recommendedCard;

  const { card: finalCard, wasCustomized } = applyStyleDirectionOverride(matchedCard, parsedOverride);
  const noteParts = [parsedOverride?.note, plainCustomNote, outcome.freeformReply?.trim()].filter(
    (s): s is string => Boolean(s && s.length > 0),
  );

  return {
    selectedCard: finalCard,
    ...(noteParts.length > 0 ? { userNote: noteParts.join('；') } : {}),
    wasCustomized,
    wasSkipped: false,
  };
}

/**
 * 依据用户选定的风格方案生成可直接预置进虚拟工作区的 Tailwind v4 `src/index.css` 语义令牌底座，
 * 确保首帧渲染的色彩、圆角与暗/亮底和用户点击的 Demo 卡片严格一致。
 */
export function buildSeedIndexCssFromStyleDirection(card: StyleDirectionCardOption): string {
  const lightTokens =
    card.themeMode === 'light'
      ? card.tokens
      : {
          ...defaultTokensForMode('light'),
          primary: card.tokens.primary,
          primaryForeground: pickContrastForeground(card.tokens.primary),
          accent: card.tokens.accent ?? card.tokens.primary,
          radius: card.tokens.radius,
        };
  const darkTokens =
    card.themeMode === 'dark'
      ? card.tokens
      : {
          ...defaultTokensForMode('dark'),
          primary: card.tokens.primary,
          primaryForeground: pickContrastForeground(card.tokens.primary),
          accent: card.tokens.accent ?? card.tokens.primary,
          radius: card.tokens.radius,
        };

  const activeTokens = card.themeMode === 'dark' ? darkTokens : lightTokens;
  const displayStack =
    card.typography.display === 'serif'
      ? '"Playfair Display", "Instrument Serif", "Noto Serif SC", Georgia, serif'
      : card.typography.display === 'mono'
        ? '"JetBrains Mono", ui-monospace, monospace'
        : card.typography.display === 'display'
          ? '"Space Grotesk", "Plus Jakarta Sans", "Noto Sans SC", sans-serif'
          : '"Plus Jakarta Sans", "Inter", "Noto Sans SC", sans-serif';
  const bodyStack =
    card.typography.body === 'serif'
      ? '"Playfair Display", "Noto Serif SC", Georgia, serif'
      : card.typography.body === 'mono'
        ? '"JetBrains Mono", ui-monospace, monospace'
        : '"Plus Jakarta Sans", "Inter", "Noto Sans SC", sans-serif';

  const toVarLines = (t: StyleDirectionTokens) => `  --background: ${t.background};
  --foreground: ${t.foreground};
  --card: ${t.card};
  --card-foreground: ${t.foreground};
  --popover: ${t.card};
  --popover-foreground: ${t.foreground};
  --primary: ${t.primary};
  --primary-foreground: ${t.primaryForeground};
  --secondary: ${t.muted};
  --secondary-foreground: ${t.foreground};
  --muted: ${t.muted};
  --muted-foreground: ${t.mutedForeground};
  --accent: ${t.accent ?? t.primary};
  --accent-foreground: ${pickContrastForeground(t.accent ?? t.primary)};
  --destructive: #ef4444;
  --destructive-foreground: #fafafa;
  --border: ${t.border};
  --input: ${t.border};
  --ring: ${t.primary};
  --radius: ${t.radius};`;

  // 将用户选定的主题（亮或暗）同时设为 :root 默认，保证沙箱无论宿主明暗切换都精准还原选定方案
  return `@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

:root {
  color-scheme: ${card.themeMode};
${toVarLines(activeTokens)}
}

.dark {
${toVarLines(darkTokens)}
}

@theme inline {
  --font-display: ${displayStack};
  --font-sans: ${bodyStack};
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
    font-family: ${bodyStack};
  }
}
`;
}

/**
 * 将用户选定（含实时微调）的风格方案转化为执行模型必须严格遵守的视觉契约简报。
 */
export function formatStyleDirectionBriefForExecution(params: {
  card: StyleDirectionCardOption;
  userNote?: string;
  wasCustomized: boolean;
  wasSkipped: boolean;
  seededCssPath?: string | null;
}): string {
  const { card, userNote, wasCustomized, wasSkipped, seededCssPath } = params;
  const modeLabel = card.themeMode === 'dark' ? '暗色主题（Dark）' : '浅色主题（Light）';
  const surfaceDesc: Record<StyleDirectionSurfaceStyle, string> = {
    flat_hairline: '克制细线与平面层次，极少阴影',
    soft_shadow: '柔和表面阶梯与精致弥散阴影',
    glass_glow: '深邃背景配半透明玻璃态与微妙高光描边',
    hard_brutal: '2px 纯黑硬实线边框与硬偏移实心阴影（Neo-Brutalist）',
  };

  const lines: string[] = [
    `## 用户已确认的视觉风格契约（必须严格落实，做到所选即所得）`,
    `- **选定方案**：${card.name}（${wasSkipped ? '已采纳推荐方案' : wasCustomized ? '用户已选定并微调配色/明暗' : '用户主动选定'}）`,
    `- **风格气质**：${card.tagline}`,
    `- **明暗模式**：${modeLabel}（页面根容器直接按该明暗色板渲染，切勿擅自反转明暗底色）`,
    `- **布局骨架**：\`${card.layoutVariant}\`；**表面质感**：${surfaceDesc[card.surfaceStyle]}`,
    `- **核心色板**：背景 \`${card.tokens.background}\`，主字 \`${card.tokens.foreground}\`，卡片 \`${card.tokens.card}\`，主强调色 \`${card.tokens.primary}\`（按钮字色 \`${card.tokens.primaryForeground}\`），次表面 \`${card.tokens.muted}\`，次字色 \`${card.tokens.mutedForeground}\`，边框 \`${card.tokens.border}\`，圆角 \`${card.tokens.radius}\``,
    `- **字体组合**：主视觉标题 \`font-${card.typography.display}\`，正文 \`font-${card.typography.body}\``,
    `- **延续品牌与首屏锚点**：品牌名可沿用「${card.preview.brandName}」，主标题方向参考「${card.preview.headline}」，并在完整应用中落地真实可交互的导航、主模块、详情交互与完整数据。`,
  ];

  if (card.motionPrimitives && card.motionPrimitives.length > 0) {
    lines.push(
      `- **推荐动效点缀**：按需复用内置 \`@/components/motion/*\` 中的 ${card.motionPrimitives.map((m) => `\`${m}\``).join('、')}（每页 2~3 处焦点，克制不花哨）。`,
    );
  }

  if (seededCssPath) {
    lines.push(
      `- **令牌底座已预置**：系统已按以上色板与字族自动预置 \`${seededCssPath}\`，请优先复用 \`bg-background\`、\`text-foreground\`、\`bg-card\`、\`bg-primary\`、\`text-primary-foreground\`、\`bg-muted\`、\`text-muted-foreground\`、\`border-border\`，切勿推翻上述主色与底色。`,
    );
  }

  if (userNote) {
    lines.push(`- **用户补充微调要求（最高优先级）**：${userNote}`);
  }

  return lines.join('\n');
}
