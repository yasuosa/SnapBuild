import type { SkillItem } from '@snapbuild/shared';

export const STYLE_SKILL_PREFIX = 'ui-style-';

export type StyleModeTag = 'dark' | 'light' | 'adaptive';

export interface StyleVisualMeta {
  swatches: [string, string, string];
  modeTag: StyleModeTag;
  moodLabel: string;
  shortName?: string;
}

const CURATED_STYLE_META: Record<string, StyleVisualMeta> = {
  'ui-style-cinema-camera-poster': {
    swatches: ['#0B0A09', '#1E1B18', '#E05A2B'],
    modeTag: 'dark',
    moodLabel: '胶片暗房',
    shortName: '电影海报',
  },
  'ui-style-dark-creative-studio': {
    swatches: ['#0A0A0B', '#18181B', '#F4F4F5'],
    modeTag: 'dark',
    moodLabel: '建筑极简',
    shortName: '暗色工作室',
  },
  'ui-style-dark-gallery-graphite': {
    swatches: ['#111214', '#1F2126', '#C8B69E'],
    modeTag: 'dark',
    moodLabel: '石墨策展',
    shortName: '暗调画廊',
  },
  'ui-style-dark-instrument-audio': {
    swatches: ['#0B0D0F', '#181C21', '#FF6B2C'],
    modeTag: 'dark',
    moodLabel: '精密仪器',
    shortName: '音频硬件',
  },
  'ui-style-dusk-night-sky': {
    swatches: ['#0C1021', '#182142', '#818CF8'],
    modeTag: 'dark',
    moodLabel: '暮蓝星夜',
    shortName: '暮色夜空',
  },
  'ui-style-editorial-newspaper': {
    swatches: ['#F6F3EC', '#E9E4D8', '#141413'],
    modeTag: 'light',
    moodLabel: '报刊排版',
    shortName: '编辑报刊',
  },
  'ui-style-journal-stationery': {
    swatches: ['#FAF5EB', '#EFE5D2', '#A85838'],
    modeTag: 'light',
    moodLabel: '温润纸感',
    shortName: '手账文具',
  },
  'ui-style-minimal-native': {
    swatches: ['#F8F9FA', '#FFFFFF', '#0071E3'],
    modeTag: 'adaptive',
    moodLabel: '克制原生',
    shortName: '原生极简',
  },
  'ui-style-nature-outdoor-green': {
    swatches: ['#F3F5EE', '#DFE7DA', '#2F5D46'],
    modeTag: 'light',
    moodLabel: '自然有机',
    shortName: '山野森系',
  },
  'ui-style-neon-night': {
    swatches: ['#070711', '#14142B', '#22D3EE'],
    modeTag: 'dark',
    moodLabel: '赛博流光',
    shortName: '霓虹夜幕',
  },
  'ui-style-playful-bright-pop': {
    swatches: ['#FFFBEB', '#FACC15', '#2563EB'],
    modeTag: 'light',
    moodLabel: '高饱和跳色',
    shortName: '活力波普',
  },
  'ui-style-soft-pastel-dreamy': {
    swatches: ['#FBF7FF', '#F0E4FF', '#EC4899'],
    modeTag: 'light',
    moodLabel: '轻盈柔彩',
    shortName: '柔雾马卡龙',
  },
  'ui-style-warm-lifestyle-product': {
    swatches: ['#FAF6F0', '#EFE5D8', '#C25934'],
    modeTag: 'light',
    moodLabel: '暖调品牌',
    shortName: '暖感生活',
  },
  'ui-style-neo-brutalist': {
    swatches: ['#FFFDF7', '#FFE500', '#111111'],
    modeTag: 'light',
    moodLabel: '硬边撞色',
    shortName: '新粗野风',
  },
  'ui-style-pixel-ascii-lab': {
    swatches: ['#0C0D10', '#14161B', '#A3E635'],
    modeTag: 'adaptive',
    moodLabel: '像素工坊',
    shortName: '像素ASCII',
  },
};

const FALLBACK_META: StyleVisualMeta = {
  swatches: ['#18181B', '#27272A', '#3B82F6'],
  modeTag: 'adaptive',
  moodLabel: '自定义风格',
};

export function isStyleSkillSlug(slug: string): boolean {
  return slug.trim().toLowerCase().startsWith(STYLE_SKILL_PREFIX);
}

export function isStyleSkill(skill: Pick<SkillItem, 'slug'>): boolean {
  return isStyleSkillSlug(skill.slug);
}

export function partitionSkills(skills: SkillItem[]): {
  styleSkills: SkillItem[];
  engineeringSkills: SkillItem[];
} {
  const styleSkills: SkillItem[] = [];
  const engineeringSkills: SkillItem[] = [];
  for (const skill of skills) {
    if (isStyleSkill(skill)) {
      styleSkills.push(skill);
    } else {
      engineeringSkills.push(skill);
    }
  }
  return { styleSkills, engineeringSkills };
}

function hexLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return 0.5;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

function extractHexSwatchesFromMarkdown(markdown: string): [string, string, string] | null {
  if (!markdown) return null;
  const matches = markdown.match(/#[0-9a-fA-F]{6}\b/g);
  if (!matches || matches.length === 0) return null;
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const upper = raw.toUpperCase();
    if (seen.has(upper)) continue;
    seen.add(upper);
    unique.push(upper);
    if (unique.length >= 3) break;
  }
  if (unique.length === 0) return null;
  const first = unique[0];
  const second = unique[1] ?? first;
  const third = unique[2] ?? second;
  return [first, second, third];
}

export function getStyleSkillVisualMeta(skillOrSlug: SkillItem | string): StyleVisualMeta {
  const slug = (typeof skillOrSlug === 'string' ? skillOrSlug : skillOrSlug.slug)
    .trim()
    .toLowerCase();
  const curated = CURATED_STYLE_META[slug];
  if (curated) {
    return curated;
  }

  if (typeof skillOrSlug !== 'string') {
    const extracted = extractHexSwatchesFromMarkdown(skillOrSlug.contentMd);
    if (extracted) {
      const lum = hexLuminance(extracted[0]);
      return {
        swatches: extracted,
        modeTag: lum < 0.4 ? 'dark' : 'light',
        moodLabel: skillOrSlug.tags[0] || '视觉风格',
      };
    }
    return {
      ...FALLBACK_META,
      moodLabel: skillOrSlug.tags[0] || '视觉风格',
    };
  }

  return FALLBACK_META;
}

export function getStyleSkillLabel(slug: string, skill?: SkillItem): string {
  const cleanSlug = slug.trim().toLowerCase();
  const curated = CURATED_STYLE_META[cleanSlug];
  if (curated?.shortName) {
    return curated.shortName;
  }
  if (skill?.name) {
    return skill.name.replace(/^(?:UI\s*风格|视觉风格)\s*[·:\-：]?\s*/i, '').trim() || skill.name;
  }
  return cleanSlug.replace(/^ui-style-/, '');
}

export function formatStyleModeLabel(modeTag: StyleModeTag): string {
  if (modeTag === 'dark') return '深色';
  if (modeTag === 'light') return '亮色';
  return '双模';
}
