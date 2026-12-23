import { useEffect, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Code2,
  MousePointerClick,
  Palette,
  Sparkles,
  Type,
  X,
} from 'lucide-react';
import { cn } from '../../lib/cn';

export interface SelectedDesignElement {
  tagName: string;
  sourceLoc: string | null;
  selectorHint: string;
  className: string;
  directText: string;
  isDirectTextEditable: boolean;
  computedStyles: {
    fontFamily?: string;
    fontSize?: string;
    fontWeight?: string;
    color?: string;
    backgroundColor?: string;
    borderRadius?: string;
    paddingTop?: string;
    paddingRight?: string;
    paddingBottom?: string;
    paddingLeft?: string;
    marginBottom?: string;
    textAlign?: string;
    borderWidth?: string;
  };
}

interface DesignInspectorPanelProps {
  selected: SelectedDesignElement | null;
  onClose: () => void;
  onOpenThemeStudio: () => void;
  onJumpToCode: (filePath?: string) => void;
  onConvertToAiAnchor: (el: SelectedDesignElement) => void;
  onPreviewLiveStyle: (styles: Record<string, string>, directText?: string) => void;
  onApplyTailwindClasses: (classes: string[]) => void;
  onCommitDirectText: (newText: string) => void;
}

const FONT_FAMILY_OPTIONS = [
  { label: '无衬线', cls: 'font-sans', css: 'var(--font-sans)' },
  { label: '展示体', cls: 'font-display', css: 'var(--font-display)' },
  { label: '衬线体', cls: 'font-serif', css: 'var(--font-serif)' },
  { label: '等宽', cls: 'font-mono', css: 'var(--font-mono)' },
] as const;

const FONT_SIZE_OPTIONS = [
  { label: 'XS', cls: 'text-xs', css: '12px' },
  { label: 'SM', cls: 'text-sm', css: '14px' },
  { label: 'Base', cls: 'text-base', css: '16px' },
  { label: 'LG', cls: 'text-lg', css: '18px' },
  { label: 'XL', cls: 'text-xl', css: '20px' },
  { label: '2XL', cls: 'text-2xl', css: '24px' },
  { label: '3XL', cls: 'text-3xl', css: '30px' },
  { label: '4XL', cls: 'text-4xl', css: '36px' },
  { label: '5XL', cls: 'text-5xl', css: '48px' },
] as const;

const FONT_WEIGHT_OPTIONS = [
  { label: '常规', cls: 'font-normal', css: '400' },
  { label: '中等', cls: 'font-medium', css: '500' },
  { label: '半粗', cls: 'font-semibold', css: '600' },
  { label: '粗体', cls: 'font-bold', css: '700' },
] as const;

const TEXT_COLOR_SWATCHES = [
  { label: '前景色', cls: 'text-foreground', swatch: 'var(--text-primary)' },
  { label: '次要灰', cls: 'text-muted-foreground', swatch: '#71717a' },
  { label: '主色', cls: 'text-primary', swatch: '#18181b' },
  { label: '纯白', cls: 'text-white', swatch: '#ffffff' },
  { label: '深黑', cls: 'text-zinc-900', swatch: '#09090b' },
  { label: '靛蓝', cls: 'text-indigo-500', swatch: '#6366f1' },
  { label: '翡翠', cls: 'text-emerald-500', swatch: '#10b981' },
  { label: '琥珀', cls: 'text-amber-500', swatch: '#f59e0b' },
  { label: '玫瑰', cls: 'text-rose-500', swatch: '#f43f5e' },
] as const;

const BG_COLOR_SWATCHES = [
  { label: '透明', cls: 'bg-transparent', swatch: 'transparent' },
  { label: '背景', cls: 'bg-background', swatch: 'var(--bg-canvas)' },
  { label: '卡片', cls: 'bg-card', swatch: 'var(--bg-surface)' },
  { label: '柔和', cls: 'bg-muted', swatch: '#27272a' },
  { label: '主色', cls: 'bg-primary', swatch: '#18181b' },
  { label: '白底', cls: 'bg-white', swatch: '#ffffff' },
  { label: '深炭', cls: 'bg-zinc-900', swatch: '#18181b' },
  { label: '靛蓝', cls: 'bg-indigo-600', swatch: '#4f46e5' },
  { label: '翡翠', cls: 'bg-emerald-600', swatch: '#059669' },
  { label: '暖橙', cls: 'bg-amber-500', swatch: '#f59e0b' },
  { label: '玫瑰', cls: 'bg-rose-600', swatch: '#e11d48' },
] as const;

const RADIUS_OPTIONS = [
  { label: '直角', cls: 'rounded-none', css: '0px' },
  { label: '小', cls: 'rounded-md', css: '6px' },
  { label: '中', cls: 'rounded-xl', css: '12px' },
  { label: '大', cls: 'rounded-2xl', css: '16px' },
  { label: '胶囊', cls: 'rounded-full', css: '9999px' },
] as const;

const SHADOW_OPTIONS = [
  { label: '无', cls: 'shadow-none' },
  { label: '轻', cls: 'shadow-sm' },
  { label: '中', cls: 'shadow-md' },
  { label: '强', cls: 'shadow-xl' },
] as const;

const SPACING_STEPS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12] as const;

function pxToStepIndex(pxStr: string | undefined): number {
  const num = Number.parseFloat(pxStr ?? '0');
  if (!Number.isFinite(num) || num <= 0) return 0;
  const targetUnits = Math.round(num / 4);
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < SPACING_STEPS.length; i++) {
    const diff = Math.abs(SPACING_STEPS[i] - targetUnits);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function DesignInspectorPanel({
  selected,
  onClose,
  onOpenThemeStudio,
  onJumpToCode,
  onConvertToAiAnchor,
  onPreviewLiveStyle,
  onApplyTailwindClasses,
  onCommitDirectText,
}: DesignInspectorPanelProps) {
  const [textDraft, setTextDraft] = useState(selected?.directText ?? '');
  const [paddingIdx, setPaddingIdx] = useState(0);
  const [marginBottomIdx, setMarginBottomIdx] = useState(0);

  useEffect(() => {
    setTextDraft(selected?.directText ?? '');
    setPaddingIdx(pxToStepIndex(selected?.computedStyles.paddingTop));
    setMarginBottomIdx(pxToStepIndex(selected?.computedStyles.marginBottom));
  }, [selected]);

  const classTokens = new Set((selected?.className ?? '').split(/\s+/).filter(Boolean));
  const filePathFromLoc = selected?.sourceLoc
    ? selected.sourceLoc.replace(/:\d+(?::\d+)?$/, '')
    : undefined;

  return (
    <aside className="flex h-full w-[284px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[12px] shadow-lg select-none">
      {/* 头部 */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
          <MousePointerClick className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>设计直调</span>
          <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
            AST
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenThemeStudio}
            title="打开全局 Theme Studio"
            className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Palette className="h-3 w-3" />
            <span>主题</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设计直调"
            className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {!selected ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--accent-focus)]">
            <MousePointerClick className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
              点选画布元素实时微调
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              单击任意组件调整字号、配色、圆角与间距；双击文字节点可原地改文案，改动通过 tailwind-merge 安全写回草稿源码。
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenThemeStudio}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Palette className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            <span>配置全局 Theme Studio</span>
          </button>
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto p-3">
          {/* 当前选中节点摘要 */}
          <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-focus)]">
                &lt;{selected.tagName}&gt;
              </span>
              <div className="flex items-center gap-1">
                {filePathFromLoc && (
                  <button
                    type="button"
                    onClick={() => onJumpToCode(filePathFromLoc)}
                    title="跳转到源码"
                    className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Code2 className="h-3 w-3" />
                    <span>源码</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onConvertToAiAnchor(selected)}
                  title="转为 AI 对话精准改码锚点"
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] px-1.5 text-[10.5px] font-medium text-[var(--accent-focus)] hover:opacity-90 cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>AI 改码</span>
                </button>
              </div>
            </div>
            <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
              {selected.sourceLoc || selected.selectorHint}
            </div>
          </div>

          {/* 1. 原地文案直改 */}
          {selected.isDirectTextEditable && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-primary)]">
                  <Type className="h-3 w-3 text-[var(--text-muted)]" />
                  <span>文本内容</span>
                </label>
                <span className="text-[10px] text-[var(--text-muted)]">也可双击画布原地改</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={textDraft}
                  onChange={(e) => {
                    setTextDraft(e.target.value);
                    onPreviewLiveStyle({}, e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      onCommitDirectText(textDraft);
                    }
                  }}
                  className="h-8 min-w-0 flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => onCommitDirectText(textDraft)}
                  className="h-8 shrink-0 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
                >
                  应用
                </button>
              </div>
            </div>
          )}

          {/* 2. 排印：字族 / 字号 / 字重 / 对齐 */}
          <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
            <div className="text-[11px] font-semibold tracking-wide text-[var(--text-secondary)]">
              排印与字色
            </div>

            <div className="grid grid-cols-4 gap-1">
              {FONT_FAMILY_OPTIONS.map((opt) => (
                <button
                  key={opt.cls}
                  type="button"
                  onClick={() => {
                    onPreviewLiveStyle({ fontFamily: opt.css });
                    onApplyTailwindClasses([opt.cls]);
                  }}
                  className={cn(
                    'h-7 rounded border text-[11px] transition-colors cursor-pointer',
                    classTokens.has(opt.cls)
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-5 gap-1">
              {FONT_SIZE_OPTIONS.map((opt) => (
                <button
                  key={opt.cls}
                  type="button"
                  onClick={() => {
                    onPreviewLiveStyle({ fontSize: opt.css });
                    onApplyTailwindClasses([opt.cls]);
                  }}
                  className={cn(
                    'h-6.5 rounded border font-mono text-[10.5px] transition-colors cursor-pointer',
                    classTokens.has(opt.cls)
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-semibold text-[var(--accent-focus)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <div className="grid flex-1 grid-cols-4 gap-1">
                {FONT_WEIGHT_OPTIONS.map((opt) => (
                  <button
                    key={opt.cls}
                    type="button"
                    onClick={() => {
                      onPreviewLiveStyle({ fontWeight: opt.css });
                      onApplyTailwindClasses([opt.cls]);
                    }}
                    className={cn(
                      'h-7 rounded border text-[10.5px] transition-colors cursor-pointer',
                      classTokens.has(opt.cls)
                        ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                {(
                  [
                    { icon: AlignLeft, cls: 'text-left', css: 'left' },
                    { icon: AlignCenter, cls: 'text-center', css: 'center' },
                    { icon: AlignRight, cls: 'text-right', css: 'right' },
                  ] as const
                ).map((a) => {
                  const Icon = a.icon;
                  return (
                    <button
                      key={a.cls}
                      type="button"
                      onClick={() => {
                        onPreviewLiveStyle({ textAlign: a.css });
                        onApplyTailwindClasses([a.cls]);
                      }}
                      className={cn(
                        'flex h-6 w-6 items-center justify-center rounded cursor-pointer',
                        classTokens.has(a.cls)
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <Icon className="h-3 w-3" />
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 字色色卡 */}
            <div className="flex flex-wrap items-center gap-1.5">
              {TEXT_COLOR_SWATCHES.map((s) => (
                <button
                  key={s.cls}
                  type="button"
                  title={`${s.label} (${s.cls})`}
                  onClick={() => onApplyTailwindClasses([s.cls])}
                  className={cn(
                    'h-5.5 w-5.5 rounded-full border transition-transform hover:scale-110 cursor-pointer',
                    classTokens.has(s.cls)
                      ? 'ring-2 ring-[var(--accent-focus)] ring-offset-1 ring-offset-[var(--bg-surface)] border-white/50'
                      : 'border-[var(--border-default)]',
                  )}
                  style={{ backgroundColor: s.swatch }}
                />
              ))}
            </div>
          </div>

          {/* 3. 背景表面 / 圆角 / 边框 / 阴影 */}
          <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
            <div className="text-[11px] font-semibold tracking-wide text-[var(--text-secondary)]">
              表面、圆角与边框
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {BG_COLOR_SWATCHES.map((s) => (
                <button
                  key={s.cls}
                  type="button"
                  title={`${s.label} (${s.cls})`}
                  onClick={() => onApplyTailwindClasses([s.cls])}
                  className={cn(
                    'h-5.5 w-5.5 rounded-md border transition-transform hover:scale-110 cursor-pointer',
                    classTokens.has(s.cls)
                      ? 'ring-2 ring-[var(--accent-focus)] ring-offset-1 ring-offset-[var(--bg-surface)] border-white/50'
                      : 'border-[var(--border-default)]',
                  )}
                  style={{
                    background:
                      s.swatch === 'transparent'
                        ? 'repeating-conic-gradient(#80808033 0% 25%, transparent 0% 50%) 50% / 8px 8px'
                        : s.swatch,
                  }}
                />
              ))}
            </div>

            <div className="grid grid-cols-5 gap-1">
              {RADIUS_OPTIONS.map((opt) => (
                <button
                  key={opt.cls}
                  type="button"
                  onClick={() => {
                    onPreviewLiveStyle({ borderRadius: opt.css });
                    onApplyTailwindClasses([opt.cls]);
                  }}
                  className={cn(
                    'h-7 rounded border text-[10.5px] transition-colors cursor-pointer',
                    classTokens.has(opt.cls)
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onApplyTailwindClasses(
                    classTokens.has('border') ? ['border-0'] : ['border', 'border-border'],
                  )
                }
                className={cn(
                  'h-7 flex-1 rounded border text-[11px] transition-colors cursor-pointer',
                  classTokens.has('border')
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                )}
              >
                {classTokens.has('border') ? '边框：开' : '边框：关'}
              </button>
              <div className="grid flex-1 grid-cols-4 gap-0.5">
                {SHADOW_OPTIONS.map((opt) => (
                  <button
                    key={opt.cls}
                    type="button"
                    onClick={() => onApplyTailwindClasses([opt.cls])}
                    className={cn(
                      'h-7 rounded border text-[10.5px] cursor-pointer',
                      classTokens.has(opt.cls)
                        ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 4. 间距滑块（4px 步进，拖动 60fps 实时预览，松手 AST 写回） */}
          <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
            <div className="text-[11px] font-semibold tracking-wide text-[var(--text-secondary)]">
              间距（4px 步进）
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">内边距 Padding</span>
                <span className="font-mono text-[var(--accent-focus)]">
                  p-{SPACING_STEPS[paddingIdx]} ({SPACING_STEPS[paddingIdx] * 4}px)
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={SPACING_STEPS.length - 1}
                step={1}
                value={paddingIdx}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setPaddingIdx(next);
                  onPreviewLiveStyle({ padding: `${SPACING_STEPS[next] * 4}px` });
                }}
                onMouseUp={() => onApplyTailwindClasses([`p-${SPACING_STEPS[paddingIdx]}`])}
                onTouchEnd={() => onApplyTailwindClasses([`p-${SPACING_STEPS[paddingIdx]}`])}
                className="w-full accent-[var(--accent-focus)] cursor-pointer"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)]">下外边距 Margin Bottom</span>
                <span className="font-mono text-[var(--accent-focus)]">
                  mb-{SPACING_STEPS[marginBottomIdx]} ({SPACING_STEPS[marginBottomIdx] * 4}px)
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={SPACING_STEPS.length - 1}
                step={1}
                value={marginBottomIdx}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setMarginBottomIdx(next);
                  onPreviewLiveStyle({ marginBottom: `${SPACING_STEPS[next] * 4}px` });
                }}
                onMouseUp={() => onApplyTailwindClasses([`mb-${SPACING_STEPS[marginBottomIdx]}`])}
                onTouchEnd={() => onApplyTailwindClasses([`mb-${SPACING_STEPS[marginBottomIdx]}`])}
                className="w-full accent-[var(--accent-focus)] cursor-pointer"
              />
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
