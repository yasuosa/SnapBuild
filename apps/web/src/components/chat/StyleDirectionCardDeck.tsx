import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Loader2,
  Maximize2,
  Moon,
  Palette,
  RotateCcw,
  SkipForward,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type {
  QuestionAnswerItem,
  StyleDirectionCardOption,
  StyleDirectionSelectionOverride,
  StyleDirectionTokens,
} from '@snapbuild/shared';
import { cn } from '../../lib/cn';

const QUICK_ACCENT_SWATCHES: Array<{ label: string; hex: string }> = [
  { label: '陶土红', hex: '#c25934' },
  { label: '钴蓝', hex: '#2563eb' },
  { label: '松林绿', hex: '#059669' },
  { label: '暮夜紫', hex: '#7c3aed' },
  { label: '琥珀金', hex: '#d97706' },
  { label: '极简黑', hex: '#18181b' },
];

const PREVIEW_FONT_STYLE_ID = 'snapbuild-style-preview-fonts';

function ensurePreviewFontsInjected(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(PREVIEW_FONT_STYLE_ID)) return;
  const origin = window.location.origin;
  const style = document.createElement('style');
  style.id = PREVIEW_FONT_STYLE_ID;
  style.textContent = `
@font-face{font-family:"SnapPreviewSans";font-style:normal;font-weight:200 800;font-display:swap;src:url("${origin}/sandbox/fonts/plus-jakarta-sans.woff2") format("woff2");}
@font-face{font-family:"SnapPreviewDisplay";font-style:normal;font-weight:300 700;font-display:swap;src:url("${origin}/sandbox/fonts/space-grotesk.woff2") format("woff2");}
@font-face{font-family:"SnapPreviewSerif";font-style:normal;font-weight:400 900;font-display:swap;src:url("${origin}/sandbox/fonts/playfair-display.woff2") format("woff2");}
@font-face{font-family:"SnapPreviewMono";font-style:normal;font-weight:100 800;font-display:swap;src:url("${origin}/sandbox/fonts/jetbrains-mono.woff2") format("woff2");}
`;
  document.head.appendChild(style);
}

function getFontFamilyCss(kind: 'serif' | 'display' | 'sans' | 'mono'): string {
  switch (kind) {
    case 'serif':
      return '"SnapPreviewSerif", "Noto Serif SC", Georgia, serif';
    case 'display':
      return '"SnapPreviewDisplay", "SnapPreviewSans", "PingFang SC", sans-serif';
    case 'mono':
      return '"SnapPreviewMono", ui-monospace, monospace';
    default:
      return '"SnapPreviewSans", "PingFang SC", -apple-system, sans-serif';
  }
}

function pickContrastInk(hex: string): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean.padEnd(6, '0').slice(0, 6);
  const r = Number.parseInt(full.slice(0, 2), 16) / 255;
  const g = Number.parseInt(full.slice(2, 4), 16) / 255;
  const b = Number.parseInt(full.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.56 ? '#09090b' : '#ffffff';
}

function resolveEffectiveCard(
  base: StyleDirectionCardOption,
  override?: { themeMode?: 'light' | 'dark'; primaryColor?: string },
): StyleDirectionCardOption {
  if (!override) return base;
  let themeMode = base.themeMode;
  let tokens: StyleDirectionTokens = { ...base.tokens };

  if (override.themeMode && override.themeMode !== base.themeMode) {
    themeMode = override.themeMode;
    tokens =
      themeMode === 'dark'
        ? {
            background: '#09090b',
            foreground: '#fafafa',
            card: '#131318',
            primary: tokens.primary,
            primaryForeground: pickContrastInk(tokens.primary),
            muted: '#1e1e24',
            mutedForeground: '#a1a1aa',
            border: '#27272a',
            accent: tokens.primary,
            radius: tokens.radius,
          }
        : {
            background: '#faf8f5',
            foreground: '#18181b',
            card: '#ffffff',
            primary: tokens.primary,
            primaryForeground: pickContrastInk(tokens.primary),
            muted: '#f1ede6',
            mutedForeground: '#57534e',
            border: '#e5dfd6',
            accent: tokens.primary,
            radius: tokens.radius,
          };
  }

  if (override.primaryColor && /^#[0-9a-f]{6}$/i.test(override.primaryColor)) {
    tokens = {
      ...tokens,
      primary: override.primaryColor,
      primaryForeground: pickContrastInk(override.primaryColor),
      accent: override.primaryColor,
    };
  }

  return { ...base, themeMode, tokens };
}

function getSurfaceCardStyle(card: StyleDirectionCardOption): React.CSSProperties {
  const { tokens, surfaceStyle } = card;
  if (surfaceStyle === 'hard_brutal') {
    return {
      backgroundColor: tokens.card,
      border: `2px solid ${tokens.foreground}`,
      borderRadius: '2px',
      boxShadow: `3px 3px 0 0 ${tokens.foreground}`,
    };
  }
  if (surfaceStyle === 'glass_glow') {
    return {
      backgroundColor: tokens.card,
      border: `1px solid ${tokens.border}`,
      borderRadius: tokens.radius,
      boxShadow: `0 0 0 1px ${tokens.border}, 0 8px 20px -10px ${tokens.primary}45`,
    };
  }
  if (surfaceStyle === 'flat_hairline') {
    return {
      backgroundColor: tokens.card,
      border: `1px solid ${tokens.border}`,
      borderRadius: tokens.radius,
    };
  }
  return {
    backgroundColor: tokens.card,
    border: `1px solid ${tokens.border}`,
    borderRadius: tokens.radius,
    boxShadow: '0 4px 14px -6px rgba(0, 0, 0, 0.14)',
  };
}

/**
 * 零编译毫秒级高保真微缩画布：直接复用沙箱同源 WOFF2 字体与精确色板，支持 6 种布局骨架与 4 种表面质感。
 */
export function StyleMiniPreview({
  card,
  large = false,
}: {
  card: StyleDirectionCardOption;
  large?: boolean;
}) {
  const { tokens, preview, layoutVariant, surfaceStyle, typography } = card;
  const displayFont = getFontFamilyCss(typography.display);
  const bodyFont = getFontFamilyCss(typography.body);
  const cardSurface = getSurfaceCardStyle(card);
  const isBrutal = surfaceStyle === 'hard_brutal' || layoutVariant === 'neo_brutalist';

  const buttonStyle: React.CSSProperties = {
    backgroundColor: tokens.primary,
    color: tokens.primaryForeground,
    borderRadius: isBrutal ? '2px' : tokens.radius,
    ...(isBrutal ? { border: `1.5px solid ${tokens.foreground}`, boxShadow: `2px 2px 0 0 ${tokens.foreground}` } : {}),
  };

  return (
    <div
      style={{
        backgroundColor: tokens.background,
        color: tokens.foreground,
        fontFamily: bodyFont,
      }}
      className={cn(
        'relative flex w-full flex-col overflow-hidden select-none',
        large ? 'min-h-[380px] p-6 gap-5' : 'aspect-[16/11] p-3 gap-2',
      )}
    >
      {/* 暗调微光氛围层 */}
      {surfaceStyle === 'glass_glow' && (
        <div
          aria-hidden="true"
          style={{
            background: `radial-gradient(circle at 75% 15%, ${tokens.primary}30 0%, transparent 58%)`,
          }}
          className="pointer-events-none absolute inset-0"
        />
      )}

      {layoutVariant === 'dashboard_sidebar' ? (
        <div className={cn('relative z-10 flex flex-1 min-h-0', large ? 'gap-4' : 'gap-2')}>
          {/* 左侧导航轨 */}
          <div
            style={{
              backgroundColor: tokens.card,
              borderRight: `1px solid ${tokens.border}`,
              borderRadius: tokens.radius,
            }}
            className={cn(
              'flex shrink-0 flex-col justify-between',
              large ? 'w-36 p-3' : 'w-[26%] p-1.5',
            )}
          >
            <div className="space-y-1.5">
              <div
                style={{ fontFamily: displayFont }}
                className={cn('truncate font-bold', large ? 'text-[13px]' : 'text-[8.5px]')}
              >
                {preview.brandName}
              </div>
              <div className="space-y-1">
                {preview.navItems.slice(0, 3).map((nav, idx) => (
                  <div
                    key={nav}
                    style={
                      idx === 0
                        ? { backgroundColor: `${tokens.primary}20`, color: tokens.primary }
                        : { color: tokens.mutedForeground }
                    }
                    className={cn(
                      'truncate rounded px-1.5 py-0.5 font-medium',
                      large ? 'text-[11px]' : 'text-[7px]',
                    )}
                  >
                    {nav}
                  </div>
                ))}
              </div>
            </div>
            <div
              style={{ backgroundColor: tokens.muted, color: tokens.mutedForeground }}
              className={cn('truncate rounded px-1.5 py-0.5', large ? 'text-[10px]' : 'text-[6.5px]')}
            >
              {preview.badge}
            </div>
          </div>

          {/* 右侧主看板区 */}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div
                style={{ fontFamily: displayFont }}
                className={cn('truncate font-semibold', large ? 'text-[18px]' : 'text-[10px]')}
              >
                {preview.headline}
              </div>
              <span
                style={buttonStyle}
                className={cn('shrink-0 font-semibold', large ? 'px-3 py-1 text-[11px]' : 'px-1.5 py-0.5 text-[7px]')}
              >
                {preview.ctaPrimary}
              </span>
            </div>

            {/* 指标条 */}
            <div className="grid grid-cols-2 gap-1.5">
              {(preview.metrics ?? [
                { label: '核心指标', value: '98.4%' },
                { label: '响应延迟', value: '14ms' },
              ])
                .slice(0, 2)
                .map((m) => (
                  <div key={m.label} style={cardSurface} className={cn(large ? 'p-3' : 'p-1.5')}>
                    <div
                      style={{ color: tokens.mutedForeground }}
                      className={cn('truncate', large ? 'text-[11px]' : 'text-[6.5px]')}
                    >
                      {m.label}
                    </div>
                    <div
                      style={{ fontFamily: displayFont, color: tokens.primary }}
                      className={cn('font-bold tabular-nums', large ? 'text-[20px]' : 'text-[10.5px]')}
                    >
                      {m.value}
                    </div>
                  </div>
                ))}
            </div>

            {/* 微型柱状图 + 列表 */}
            <div style={cardSurface} className={cn('flex flex-1 flex-col justify-between', large ? 'p-3' : 'p-1.5')}>
              <div className="flex items-end gap-1.5 h-full min-h-[28px]">
                {[38, 62, 48, 84, 72, 95, 68].map((h, i) => (
                  <div
                    key={i}
                    style={{
                      height: `${h}%`,
                      backgroundColor: i === 5 ? tokens.primary : `${tokens.primary}45`,
                      borderRadius: '2px',
                    }}
                    className="flex-1"
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* 顶部导航条 */}
          <div
            style={{ borderBottom: `1px solid ${tokens.border}` }}
            className={cn('relative z-10 flex items-center justify-between gap-2 pb-1.5')}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                style={{ backgroundColor: tokens.primary }}
                className={cn('shrink-0 rounded-full', large ? 'h-2.5 w-2.5' : 'h-1.5 w-1.5')}
              />
              <span
                style={{ fontFamily: displayFont }}
                className={cn('truncate font-bold tracking-tight', large ? 'text-[14px]' : 'text-[8.5px]')}
              >
                {preview.brandName}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {preview.navItems.slice(0, 3).map((item) => (
                <span
                  key={item}
                  style={{ color: tokens.mutedForeground }}
                  className={cn('truncate', large ? 'text-[11px]' : 'text-[6.5px]')}
                >
                  {item}
                </span>
              ))}
              <span
                style={buttonStyle}
                className={cn('shrink-0 font-semibold', large ? 'px-2.5 py-0.5 text-[10.5px]' : 'px-1.5 py-0.5 text-[6.5px]')}
              >
                {preview.ctaPrimary}
              </span>
            </div>
          </div>

          {/* 主 Hero 区 */}
          <div
            className={cn(
              'relative z-10 grid items-center',
              layoutVariant === 'editorial_split' || layoutVariant === 'consumer_gallery'
                ? 'grid-cols-12 gap-2'
                : 'grid-cols-1 gap-1.5',
            )}
          >
            <div
              className={cn(
                layoutVariant === 'editorial_split' || layoutVariant === 'consumer_gallery'
                  ? 'col-span-7 space-y-1'
                  : 'space-y-1',
                layoutVariant === 'minimal_hero' || layoutVariant === 'dark_bento'
                  ? 'text-center flex flex-col items-center'
                  : '',
              )}
            >
              <span
                style={{
                  backgroundColor: tokens.muted,
                  color: tokens.primary,
                  border: `1px solid ${tokens.border}`,
                  borderRadius: isBrutal ? '2px' : '999px',
                }}
                className={cn(
                  'inline-block font-medium',
                  large ? 'px-2.5 py-0.5 text-[10.5px]' : 'px-1.5 py-0.5 text-[6.5px]',
                )}
              >
                {preview.badge}
              </span>
              <div
                style={{ fontFamily: displayFont }}
                className={cn(
                  'font-bold leading-[1.15] tracking-tight line-clamp-2',
                  large ? 'text-[24px]' : 'text-[11.5px]',
                )}
              >
                {preview.headline}
              </div>
              <p
                style={{ color: tokens.mutedForeground }}
                className={cn('line-clamp-2 leading-snug', large ? 'text-[12.5px] max-w-md' : 'text-[7px]')}
              >
                {preview.subheadline}
              </p>
            </div>

            {(layoutVariant === 'editorial_split' || layoutVariant === 'consumer_gallery') && (
              <div
                style={{
                  background: `linear-gradient(135deg, ${tokens.primary}26 0%, ${tokens.muted} 100%)`,
                  border: isBrutal ? `2px solid ${tokens.foreground}` : `1px solid ${tokens.border}`,
                  borderRadius: isBrutal ? '2px' : tokens.radius,
                }}
                className={cn(
                  'col-span-5 flex flex-col justify-end',
                  large ? 'h-32 p-3' : 'h-14 p-1.5',
                )}
              >
                <div className="flex items-end justify-between gap-1">
                  <span
                    style={{ color: tokens.primary, fontFamily: displayFont }}
                    className={cn('font-bold tabular-nums leading-none', large ? 'text-[22px]' : 'text-[11px]')}
                  >
                    {preview.metrics?.[0]?.value ?? '01'}
                  </span>
                  <span
                    style={{ color: tokens.mutedForeground }}
                    className={cn('truncate', large ? 'text-[10.5px]' : 'text-[6px]')}
                  >
                    {preview.metrics?.[0]?.label ?? preview.badge}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* 底部业务特性/商品卡组 */}
          <div className={cn('relative z-10 mt-auto grid grid-cols-2', large ? 'gap-3' : 'gap-1.5')}>
            {preview.cards.slice(0, 2).map((item, idx) => (
              <div
                key={`${item.title}-${idx}`}
                style={cardSurface}
                className={cn('min-w-0', large ? 'p-3.5 space-y-1' : 'p-1.5 space-y-0.5')}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    style={{ fontFamily: displayFont }}
                    className={cn('truncate font-semibold', large ? 'text-[13px]' : 'text-[7.5px]')}
                  >
                    {item.title}
                  </span>
                  {item.tag && (
                    <span
                      style={{
                        backgroundColor: `${tokens.primary}1a`,
                        color: tokens.primary,
                      }}
                      className={cn(
                        'shrink-0 rounded px-1 font-medium',
                        large ? 'text-[10px] py-0.5' : 'text-[6px]',
                      )}
                    >
                      {item.tag}
                    </span>
                  )}
                </div>
                <p
                  style={{ color: tokens.mutedForeground }}
                  className={cn('truncate', large ? 'text-[11.5px]' : 'text-[6.5px]')}
                >
                  {item.subtitle}
                </p>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

interface StyleDirectionCardDeckProps {
  title?: string;
  options: StyleDirectionCardOption[];
  expiresAt?: number;
  isPaused?: boolean;
  submitting: boolean;
  skipPreference: boolean;
  onChangeSkipPreference: (skip: boolean) => void;
  onSubmit: (
    action: 'submit' | 'skip',
    answers?: QuestionAnswerItem[],
    freeformReply?: string,
  ) => Promise<void> | void;
}

function formatSecCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

export function StyleDirectionCardDeck({
  title,
  options,
  expiresAt,
  isPaused = false,
  submitting,
  skipPreference,
  onChangeSkipPreference,
  onSubmit,
}: StyleDirectionCardDeckProps) {
  const defaultId = useMemo(
    () => options.find((o) => o.recommended)?.id ?? options[0]?.id ?? '',
    [options],
  );
  const [selectedId, setSelectedId] = useState<string>(defaultId);
  const [overridesById, setOverridesById] = useState<
    Record<string, { themeMode?: 'light' | 'dark'; primaryColor?: string }>
  >({});
  const [extraNote, setExtraNote] = useState('');
  const [rememberSkip, setRememberSkip] = useState(skipPreference);
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [remainingSec, setRemainingSec] = useState<number>(() =>
    expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : 0,
  );

  useEffect(() => {
    ensurePreviewFontsInjected();
  }, []);

  useEffect(() => {
    setSelectedId(defaultId);
  }, [defaultId]);

  useEffect(() => {
    if (!expiresAt || isPaused) return;
    const tick = () => {
      setRemainingSec(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, isPaused]);

  const effectiveCards = useMemo(
    () => options.map((opt) => resolveEffectiveCard(opt, overridesById[opt.id])),
    [options, overridesById],
  );

  const selectedBase = options.find((o) => o.id === selectedId) ?? options[0];
  const selectedEffective = effectiveCards.find((o) => o.id === selectedId) ?? effectiveCards[0];
  const currentOverride = selectedBase ? overridesById[selectedBase.id] : undefined;
  const hasTweak = Boolean(
    currentOverride &&
      ((currentOverride.themeMode && currentOverride.themeMode !== selectedBase?.themeMode) ||
        (currentOverride.primaryColor &&
          currentOverride.primaryColor.toLowerCase() !==
            selectedBase?.tokens.primary.toLowerCase())),
  );

  const expandedCard = expandedCardId
    ? effectiveCards.find((c) => c.id === expandedCardId) ?? null
    : null;

  const handleConfirm = () => {
    if (!selectedEffective || !selectedBase || submitting) return;
    if (rememberSkip !== skipPreference) {
      onChangeSkipPreference(rememberSkip);
    }
    const payloadOverride: StyleDirectionSelectionOverride = {
      optionId: selectedBase.id,
      themeMode: selectedEffective.themeMode,
      primaryColor: selectedEffective.tokens.primary,
      ...(extraNote.trim() ? { note: extraNote.trim() } : {}),
    };
    const answers: QuestionAnswerItem[] = [
      {
        questionId: 'style_direction',
        selectedLabels: [selectedBase.name],
        customText: JSON.stringify(payloadOverride),
      },
    ];
    void onSubmit('submit', answers, extraNote.trim() || undefined);
  };

  const handleSkip = () => {
    if (submitting) return;
    if (rememberSkip) {
      onChangeSkipPreference(true);
    }
    void onSubmit('skip', undefined, extraNote.trim() || undefined);
  };

  return (
    <div className="rounded-xl border border-[var(--accent-focus)]/35 bg-[var(--bg-surface)] shadow-sm overflow-hidden">
      {/* 头部标题与倒计时 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3.5 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-focus)]">
            <Palette className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
              {title || '先挑一套视觉风格方向，再正式构建'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              点击选中方案，下方可实时切换亮/暗底色与主强调色，选好后严格按此色板与布局生成
            </div>
          </div>
        </div>

        {!isPaused && expiresAt && remainingSec > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
            <Clock className="h-3 w-3" />
            <span>{formatSecCountdown(remainingSec)}</span>
          </span>
        )}
      </div>

      {/* 3 张差异化 Demo 预览卡 */}
      <div className="grid grid-cols-1 gap-2.5 p-3 md:grid-cols-3">
        {effectiveCards.map((card, idx) => {
          const isSelected = card.id === selectedId;
          return (
            <div
              key={card.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedId(card.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedId(card.id);
                }
              }}
              className={cn(
                'group relative flex flex-col overflow-hidden rounded-xl border text-left transition-all cursor-pointer outline-none',
                isSelected
                  ? 'border-[var(--accent-focus)] ring-2 ring-[var(--accent-focus)]/25 shadow-md'
                  : 'border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:shadow-xs',
              )}
            >
              {/* 微缩 Demo 画布 */}
              <div className="relative overflow-hidden border-b border-[var(--border-subtle)]">
                <StyleMiniPreview card={card} />
                <button
                  type="button"
                  title="放大查看该风格方案"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId(card.id);
                    setExpandedCardId(card.id);
                  }}
                  className="absolute right-2 top-2 z-20 flex h-6 w-6 items-center justify-center rounded-md bg-black/55 text-white opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100 hover:bg-black/75 cursor-pointer"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
                {card.recommended && (
                  <span className="absolute left-2 top-2 z-20 inline-flex items-center gap-0.5 rounded-full bg-[var(--action-primary-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--action-primary-fg)] shadow-xs">
                    <Sparkles className="h-2.5 w-2.5" />
                    <span>推荐</span>
                  </span>
                )}
              </div>

              {/* 卡片元信息与色板点 */}
              <div className="flex flex-1 flex-col justify-between gap-1.5 bg-[var(--bg-surface)] p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        0{idx + 1}
                      </span>
                      <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {card.name}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--text-muted)]">
                      {card.tagline}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border transition-colors',
                      isSelected
                        ? 'border-[var(--accent-focus)] bg-[var(--accent-focus)] text-white'
                        : 'border-[var(--border-strong)] bg-transparent',
                    )}
                  >
                    {isSelected && <Check className="h-3 w-3" />}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <div className="flex items-center gap-1">
                    {[card.tokens.background, card.tokens.card, card.tokens.primary].map(
                      (hex, sIdx) => (
                        <span
                          key={`${hex}-${sIdx}`}
                          style={{ backgroundColor: hex }}
                          className="h-3 w-3 rounded-full border border-black/15"
                        />
                      ),
                    )}
                    <span className="ml-1 text-[10px] text-[var(--text-muted)]">
                      {card.themeMode === 'dark' ? '暗色' : '浅色'}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    {card.typography.display}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 选中方案实时微调条（亮/暗底色切换 + 主色微调 + 一句话补充） */}
      {selectedEffective && selectedBase && (
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5 text-[11.5px]">
            {/* 亮/暗底切换 */}
            <div className="flex items-center gap-1.5">
              <span className="text-[var(--text-muted)]">底色</span>
              <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() =>
                    setOverridesById((prev) => ({
                      ...prev,
                      [selectedBase.id]: { ...prev[selectedBase.id], themeMode: 'light' },
                    }))
                  }
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer',
                    selectedEffective.themeMode === 'light'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Sun className="h-3 w-3" />
                  <span>浅色</span>
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() =>
                    setOverridesById((prev) => ({
                      ...prev,
                      [selectedBase.id]: { ...prev[selectedBase.id], themeMode: 'dark' },
                    }))
                  }
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer',
                    selectedEffective.themeMode === 'dark'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Moon className="h-3 w-3" />
                  <span>暗色</span>
                </button>
              </div>
            </div>

            {/* 主强调色快选与自定义取色 */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[var(--text-muted)]">主色</span>
              {QUICK_ACCENT_SWATCHES.map((swatch) => {
                const active =
                  selectedEffective.tokens.primary.toLowerCase() === swatch.hex.toLowerCase();
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    disabled={submitting}
                    title={`${swatch.label} (${swatch.hex})`}
                    onClick={() =>
                      setOverridesById((prev) => ({
                        ...prev,
                        [selectedBase.id]: {
                          ...prev[selectedBase.id],
                          primaryColor: swatch.hex,
                        },
                      }))
                    }
                    style={{ backgroundColor: swatch.hex }}
                    className={cn(
                      'h-4.5 w-4.5 rounded-full border border-black/20 transition-transform cursor-pointer',
                      active ? 'scale-110 ring-2 ring-[var(--accent-focus)] ring-offset-1 ring-offset-[var(--bg-surface)]' : 'hover:scale-105',
                    )}
                  />
                );
              })}
              <label
                title="自定义主强调色"
                className="relative flex h-5 w-5 items-center justify-center overflow-hidden rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] cursor-pointer"
              >
                <input
                  type="color"
                  disabled={submitting}
                  value={selectedEffective.tokens.primary}
                  onChange={(e) =>
                    setOverridesById((prev) => ({
                      ...prev,
                      [selectedBase.id]: {
                        ...prev[selectedBase.id],
                        primaryColor: e.target.value,
                      },
                    }))
                  }
                  className="h-7 w-7 cursor-pointer border-0 bg-transparent p-0"
                />
              </label>
              {hasTweak && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() =>
                    setOverridesById((prev) => {
                      const next = { ...prev };
                      delete next[selectedBase.id];
                      return next;
                    })
                  }
                  className="inline-flex items-center gap-0.5 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>还原</span>
                </button>
              )}
            </div>
          </div>

          {/* 可选补充一句 */}
          <input
            type="text"
            disabled={submitting}
            value={extraNote}
            onChange={(e) => setExtraNote(e.target.value)}
            placeholder={`对「${selectedEffective.name}」有细节偏好？（可选，如：多留白、首屏加数字滚动指标…）`}
            className="h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
          />

          {/* 底部提交与跳过操作栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberSkip}
                disabled={submitting}
                onChange={(e) => {
                  const next = e.target.checked;
                  setRememberSkip(next);
                  onChangeSkipPreference(next);
                }}
                className="h-3.5 w-3.5 rounded accent-[var(--accent-focus)] cursor-pointer"
              />
              <span>记住跳过，下次新建直接生成</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={handleSkip}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>跳过（按推荐直出）</span>
              </button>

              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirm}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-3.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>按「{selectedEffective.name}」开始构建</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 大图放大预览弹窗 */}
      {expandedCard && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpandedCardId(null);
          }}
        >
          <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {expandedCard.name}
                </span>
                <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                  {expandedCard.themeMode === 'dark' ? '暗色主题' : '浅色主题'} ·{' '}
                  {expandedCard.tokens.primary}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setExpandedCardId(null)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 bg-[var(--bg-canvas)]">
              <div className="overflow-hidden rounded-xl border border-[var(--border-default)] shadow-lg">
                <StyleMiniPreview card={expandedCard} large />
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-3">
              <p className="text-[12px] text-[var(--text-muted)]">{expandedCard.tagline}</p>
              <button
                type="button"
                onClick={() => {
                  setExpandedCardId(null);
                  handleConfirm();
                }}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                <span>选用此方案开始构建</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
