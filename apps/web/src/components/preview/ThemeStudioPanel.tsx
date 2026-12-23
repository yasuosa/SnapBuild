import { useState } from 'react';
import { Check, Palette, Sparkles, X } from 'lucide-react';
import { cn } from '../../lib/cn';

interface ThemePreset {
  id: string;
  name: string;
  mode: 'dark' | 'light';
  swatches: [string, string, string];
  tokens: Record<string, string>;
}

const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'obsidian-dark',
    name: '黑曜石极简',
    mode: 'dark',
    swatches: ['#09090b', '#18181b', '#fafafa'],
    tokens: {
      '--background': '#09090b',
      '--foreground': '#fafafa',
      '--card': '#111113',
      '--card-foreground': '#fafafa',
      '--popover': '#111113',
      '--popover-foreground': '#fafafa',
      '--primary': '#fafafa',
      '--primary-foreground': '#09090b',
      '--muted': '#1f1f23',
      '--muted-foreground': '#a1a1aa',
      '--border': '#27272a',
      '--radius': '0.625rem',
    },
  },
  {
    id: 'editorial-ivory',
    name: '暖象牙编辑部',
    mode: 'light',
    swatches: ['#f6f3ed', '#ffffff', '#9a3412'],
    tokens: {
      '--background': '#f6f3ed',
      '--foreground': '#1c1917',
      '--card': '#ffffff',
      '--card-foreground': '#1c1917',
      '--popover': '#ffffff',
      '--popover-foreground': '#1c1917',
      '--primary': '#9a3412',
      '--primary-foreground': '#fff7ed',
      '--muted': '#ede8de',
      '--muted-foreground': '#57534e',
      '--border': '#d6d0c4',
      '--radius': '0.5rem',
    },
  },
  {
    id: 'daylight-zinc',
    name: '纯净日光白',
    mode: 'light',
    swatches: ['#ffffff', '#f4f4f5', '#18181b'],
    tokens: {
      '--background': '#ffffff',
      '--foreground': '#09090b',
      '--card': '#ffffff',
      '--card-foreground': '#09090b',
      '--popover': '#ffffff',
      '--popover-foreground': '#09090b',
      '--primary': '#18181b',
      '--primary-foreground': '#fafafa',
      '--muted': '#f4f4f5',
      '--muted-foreground': '#52525b',
      '--border': '#e4e4e7',
      '--radius': '0.625rem',
    },
  },
  {
    id: 'cobalt-fintech',
    name: '钴蓝金融终端',
    mode: 'dark',
    swatches: ['#060b16', '#0f172a', '#3b82f6'],
    tokens: {
      '--background': '#060b16',
      '--foreground': '#f8fafc',
      '--card': '#0f172a',
      '--card-foreground': '#f8fafc',
      '--popover': '#0f172a',
      '--popover-foreground': '#f8fafc',
      '--primary': '#3b82f6',
      '--primary-foreground': '#ffffff',
      '--muted': '#1e293b',
      '--muted-foreground': '#94a3b8',
      '--border': '#1e293b',
      '--radius': '0.5rem',
    },
  },
  {
    id: 'emerald-pine',
    name: '松林翡翠暗调',
    mode: 'dark',
    swatches: ['#07120e', '#0e1f19', '#10b981'],
    tokens: {
      '--background': '#07120e',
      '--foreground': '#ecfdf5',
      '--card': '#0e1f19',
      '--card-foreground': '#ecfdf5',
      '--popover': '#0e1f19',
      '--popover-foreground': '#ecfdf5',
      '--primary': '#10b981',
      '--primary-foreground': '#022c22',
      '--muted': '#132a22',
      '--muted-foreground': '#a7f3d0',
      '--border': '#1e3a30',
      '--radius': '0.75rem',
    },
  },
  {
    id: 'rose-atelier',
    name: '玫瑰工坊轻奢',
    mode: 'light',
    swatches: ['#fffbfc', '#fff1f2', '#be123c'],
    tokens: {
      '--background': '#fffbfc',
      '--foreground': '#1f1216',
      '--card': '#ffffff',
      '--card-foreground': '#1f1216',
      '--popover': '#ffffff',
      '--popover-foreground': '#1f1216',
      '--primary': '#be123c',
      '--primary-foreground': '#ffffff',
      '--muted': '#ffe4e6',
      '--muted-foreground': '#6b4450',
      '--border': '#fecdd3',
      '--radius': '1rem',
    },
  },
];

const ACCENT_COLORS = [
  { label: '纯黑/白', hex: '#18181b', fg: '#fafafa' },
  { label: '靛蓝', hex: '#4f46e5', fg: '#ffffff' },
  { label: '科技蓝', hex: '#2563eb', fg: '#ffffff' },
  { label: '翡翠绿', hex: '#059669', fg: '#ffffff' },
  { label: '暖琥珀', hex: '#d97706', fg: '#ffffff' },
  { label: '珊瑚红', hex: '#e11d48', fg: '#ffffff' },
  { label: '紫罗兰', hex: '#7c3aed', fg: '#ffffff' },
  { label: '赤陶棕', hex: '#9a3412', fg: '#fff7ed' },
] as const;

const RADIUS_PRESETS = [
  { label: '锐利', value: '0rem' },
  { label: '紧凑', value: '0.375rem' },
  { label: '均衡', value: '0.625rem' },
  { label: '柔和', value: '1rem' },
  { label: '圆润', value: '1.35rem' },
] as const;

const FONT_PAIRINGS = [
  {
    id: 'modern-sans',
    label: '现代 SaaS 无衬线',
    desc: 'Plus Jakarta Sans + Noto Sans SC',
    tokens: {
      '--font-sans': '"Plus Jakarta Sans", "Noto Sans SC", sans-serif',
      '--font-display': '"Space Grotesk", "Plus Jakarta Sans", "Noto Sans SC", sans-serif',
    },
  },
  {
    id: 'editorial-serif',
    label: '杂志编辑衬线',
    desc: 'Playfair Display + Noto Serif SC',
    tokens: {
      '--font-sans': '"Plus Jakarta Sans", "Noto Sans SC", sans-serif',
      '--font-serif': '"Playfair Display", "Instrument Serif", "Noto Serif SC", serif',
      '--font-display': '"Playfair Display", "Noto Serif SC", serif',
    },
  },
  {
    id: 'tech-mono',
    label: '工程终端风格',
    desc: 'Space Grotesk + JetBrains Mono',
    tokens: {
      '--font-sans': '"Space Grotesk", "Noto Sans SC", sans-serif',
      '--font-mono': '"JetBrains Mono", ui-monospace, monospace',
    },
  },
] as const;

interface ThemeStudioPanelProps {
  currentTheme: 'dark' | 'light';
  onClose: () => void;
  onPreviewThemeTokens: (tokens: Record<string, string>) => void;
  onCommitThemeTokens: (selector: ':root' | '.dark', tokens: Record<string, string>) => void;
}

export function ThemeStudioPanel({
  currentTheme,
  onClose,
  onPreviewThemeTokens,
  onCommitThemeTokens,
}: ThemeStudioPanelProps) {
  const [activePresetId, setActivePresetId] = useState<string>('');
  const [customPrimary, setCustomPrimary] = useState('#4f46e5');
  const [activeRadius, setActiveRadius] = useState('0.625rem');
  const [activeFontId, setActiveFontId] = useState('modern-sans');

  const activeSelector: ':root' | '.dark' = currentTheme === 'dark' ? '.dark' : ':root';

  const applyPreset = (preset: ThemePreset) => {
    setActivePresetId(preset.id);
    if (preset.tokens['--radius']) {
      setActiveRadius(preset.tokens['--radius']);
    }
    onPreviewThemeTokens(preset.tokens);
    onCommitThemeTokens(preset.mode === 'dark' ? '.dark' : ':root', preset.tokens);
  };

  return (
    <aside className="flex h-full w-[284px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[12px] shadow-lg select-none">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
          <Palette className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>Theme Studio</span>
          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
            {activeSelector}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭 Theme Studio"
          className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {/* 1. 一键精选主题预设 */}
        <div className="space-y-2">
          <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text-secondary)]">
            <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>一键主题预设</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {THEME_PRESETS.map((preset) => {
              const active = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={cn(
                    'flex flex-col gap-1.5 rounded-lg border p-2 text-left transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/70'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center -space-x-1">
                      {preset.swatches.map((hex, i) => (
                        <span
                          key={i}
                          className="h-3.5 w-3.5 rounded-full border border-white/25 shadow-xs"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    {active && <Check className="h-3 w-3 text-[var(--accent-focus)]" />}
                  </div>
                  <div className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                    {preset.name}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. 主品牌强调色 */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              主强调色 (--primary)
            </span>
            <label className="inline-flex items-center gap-1 font-mono text-[10.5px] text-[var(--text-muted)] cursor-pointer">
              <input
                type="color"
                value={customPrimary}
                onChange={(e) => {
                  const hex = e.target.value;
                  setCustomPrimary(hex);
                  const tokens = { '--primary': hex, '--ring': hex };
                  onPreviewThemeTokens(tokens);
                  onCommitThemeTokens(activeSelector, tokens);
                }}
                className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
              />
              <span>{customPrimary}</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {ACCENT_COLORS.map((c) => (
              <button
                key={c.hex}
                type="button"
                title={c.label}
                onClick={() => {
                  setCustomPrimary(c.hex);
                  const tokens = {
                    '--primary': c.hex,
                    '--primary-foreground': c.fg,
                    '--ring': c.hex,
                  };
                  onPreviewThemeTokens(tokens);
                  onCommitThemeTokens(activeSelector, tokens);
                }}
                className="h-6 w-6 rounded-full border border-[var(--border-default)] transition-transform hover:scale-110 cursor-pointer"
                style={{ backgroundColor: c.hex }}
              />
            ))}
          </div>
        </div>

        {/* 3. 全局圆角档位 */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              全局圆角 (--radius)
            </span>
            <span className="font-mono text-[10.5px] text-[var(--accent-focus)]">
              {activeRadius}
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {RADIUS_PRESETS.map((r) => (
              <button
                key={r.value}
                type="button"
                onClick={() => {
                  setActiveRadius(r.value);
                  const tokens = { '--radius': r.value };
                  onPreviewThemeTokens(tokens);
                  onCommitThemeTokens(activeSelector, tokens);
                }}
                className={cn(
                  'h-7 rounded border text-[10.5px] transition-colors cursor-pointer',
                  activeRadius === r.value
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        {/* 4. 字体组合 */}
        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
            全局字体组合
          </span>
          <div className="space-y-1.5">
            {FONT_PAIRINGS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  setActiveFontId(f.id);
                  onPreviewThemeTokens(f.tokens);
                  onCommitThemeTokens(':root', f.tokens);
                }}
                className={cn(
                  'flex w-full flex-col items-start rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer',
                  activeFontId === f.id
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/70'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]',
                )}
              >
                <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
                  {f.label}
                </span>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">{f.desc}</span>
              </button>
            ))}
          </div>
        </div>

        <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-2.5 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
          所有主题改动会实时同步到预览画布，并自动写入当前版本的 <code className="font-mono">src/index.css</code> 本地草稿，可在顶部横幅一键保存为新版本或放弃。
        </p>
      </div>
    </aside>
  );
}
