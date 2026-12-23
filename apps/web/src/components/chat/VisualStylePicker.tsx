import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Palette, Sparkles } from 'lucide-react';
import type { SkillItem } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import {
  formatStyleModeLabel,
  getStyleSkillLabel,
  getStyleSkillVisualMeta,
  type StyleModeTag,
} from '../../lib/styleSkills';

export interface VisualStylePickerProps {
  styleSkills: SkillItem[];
  selectedStyleSlug: string | null;
  disabled?: boolean;
  /** 浮层展开方向：对话输入框底部默认向上展开，首页主卡片支持向下展开 */
  placement?: 'top' | 'bottom';
  onSelect: (slug: string | null) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

type ModeFilter = 'all' | 'dark' | 'light';

function SwatchDots({ swatches }: { swatches: [string, string, string] }) {
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1" aria-hidden="true">
      {swatches.map((color, idx) => (
        <span
          key={`${color}-${idx}`}
          style={{ backgroundColor: color }}
          className="h-2.5 w-2.5 rounded-full ring-1 ring-[var(--bg-surface)] border border-black/15"
        />
      ))}
    </span>
  );
}

export function VisualStylePicker({
  styleSkills,
  selectedStyleSlug,
  disabled = false,
  placement = 'top',
  onSelect,
  open: controlledOpen,
  onOpenChange,
  className,
}: VisualStylePickerProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [popoverCoords, setPopoverCoords] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;

  const setOpen = (next: boolean) => {
    if (!isControlled) {
      setInternalOpen(next);
    }
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) {
      setPopoverCoords(null);
      return;
    }

    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = vw < 640 ? vw - 24 : Math.min(396, vw - 24);
      const preferredHeight = Math.min(460, vh - 96);
      const spaceBelow = vh - rect.bottom - 16;
      const spaceAbove = rect.top - 16;

      const openBottom =
        placement === 'bottom'
          ? spaceBelow >= Math.min(280, preferredHeight) || spaceBelow >= spaceAbove
          : spaceAbove < Math.min(280, preferredHeight) && spaceBelow > spaceAbove;

      const maxHeight = Math.max(
        200,
        Math.min(preferredHeight, openBottom ? spaceBelow : spaceAbove),
      );
      const top = openBottom ? rect.bottom + 8 : Math.max(12, rect.top - maxHeight - 8);
      const left = vw < 640 ? 12 : Math.max(12, Math.min(rect.left, vw - width - 12));
      setPopoverCoords({ top, left, width, maxHeight });
    };

    updatePosition();

    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, placement]);

  const enriched = useMemo(
    () =>
      styleSkills.map((skill) => ({
        skill,
        label: getStyleSkillLabel(skill.slug, skill),
        meta: getStyleSkillVisualMeta(skill),
      })),
    [styleSkills],
  );

  const activeEntry = useMemo(
    () =>
      selectedStyleSlug
        ? enriched.find((item) => item.skill.slug === selectedStyleSlug) ?? null
        : null,
    [enriched, selectedStyleSlug],
  );

  const filtered = useMemo(() => {
    if (modeFilter === 'all') return enriched;
    return enriched.filter((item) => {
      const tag: StyleModeTag = item.meta.modeTag;
      if (tag === 'adaptive') return true;
      return tag === modeFilter;
    });
  }, [enriched, modeFilter]);

  if (styleSkills.length === 0) {
    return null;
  }

  const handleChoose = (slug: string | null) => {
    if (slug && slug === selectedStyleSlug) {
      onSelect(null);
    } else {
      onSelect(slug);
    }
    setOpen(false);
  };

  return (
    <div className={cn('relative shrink-0', className)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen(!open)}
        title={
          activeEntry
            ? `已锁定视觉风格：${activeEntry.label}（${activeEntry.meta.moodLabel}），点击切换或恢复自动匹配`
            : '选择界面视觉风格（默认由 AI 自动匹配）'
        }
        className={cn(
          'inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2 text-[11.5px] font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50',
          activeEntry || open
            ? 'border-[var(--accent-focus)]/45 bg-[var(--bg-elevated)] text-[var(--text-primary)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
        )}
      >
        {activeEntry ? (
          <>
            <SwatchDots swatches={activeEntry.meta.swatches} />
            <span className="max-w-[78px] truncate">{activeEntry.label}</span>
          </>
        ) : (
          <>
            <Palette className="h-3 w-3" />
            <span>风格</span>
          </>
        )}
      </button>

      {open &&
        popoverCoords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              top: popoverCoords.top,
              left: popoverCoords.left,
              width: popoverCoords.width,
              maxHeight: popoverCoords.maxHeight,
            }}
            className="fixed z-[80] flex flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
          >
          {/* 顶栏 + 明暗筛选 */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="flex items-center gap-1.5">
              <Palette className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                视觉风格预设
              </span>
              <span className="font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
                {enriched.length}
              </span>
            </div>

            {enriched.length > 5 && (
              <div className="inline-flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'dark', label: '深色' },
                    { id: 'light', label: '亮色' },
                  ] as Array<{ id: ModeFilter; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setModeFilter(tab.id)}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px] transition-colors cursor-pointer',
                      modeFilter === tab.id
                        ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-2">
            {/* 默认选项：自动匹配风格 */}
            <button
              type="button"
              onClick={() => handleChoose(null)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer',
                !selectedStyleSlug
                  ? 'border-[var(--accent-focus)]/50 bg-[var(--accent-soft)]/55'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/60',
              )}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent-focus)]">
                  <Sparkles className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">
                    自动匹配风格（推荐）
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                    根据产品领域与语义自动选择最佳配色与字体体系
                  </div>
                </div>
              </div>
              {!selectedStyleSlug && (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent-focus)] text-white">
                  <Check className="h-2.5 w-2.5" />
                </span>
              )}
            </button>

            {/* 2 列视觉风格卡片栅格 */}
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {filtered.map(({ skill, label, meta }) => {
                const selected = skill.slug === selectedStyleSlug;
                return (
                  <button
                    key={skill.id}
                    type="button"
                    onClick={() => handleChoose(skill.slug)}
                    title={`${skill.name}\n${skill.description}`}
                    className={cn(
                      'group flex flex-col gap-1.5 rounded-lg border p-2 text-left transition-all cursor-pointer',
                      selected
                        ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/45 shadow-xs'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/55',
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex h-2.5 w-14 overflow-hidden rounded-full border border-black/15">
                        <span style={{ backgroundColor: meta.swatches[0] }} className="flex-1" />
                        <span style={{ backgroundColor: meta.swatches[1] }} className="flex-1" />
                        <span style={{ backgroundColor: meta.swatches[2] }} className="flex-1" />
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="rounded bg-[var(--bg-surface)] px-1 py-0.5 text-[9.5px] leading-none text-[var(--text-muted)] border border-[var(--border-subtle)]">
                          {formatStyleModeLabel(meta.modeTag)}
                        </span>
                        {selected && (
                          <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--accent-focus)] text-white">
                            <Check className="h-2 w-2" />
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                          {label}
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                          {meta.moodLabel}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-[10.5px] leading-snug text-[var(--text-muted)]">
                        {skill.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
