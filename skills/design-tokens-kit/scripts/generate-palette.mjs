#!/usr/bin/env node
/**
 * 无外部依赖的 Design Tokens 色板与对比度生成脚本。
 * 示例：node generate-palette.mjs --brand #2563EB --mode dark
 */

function parseArgs(argv) {
  const out = { brand: '#3B82F6', mode: 'dark' };
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === '--brand' && argv[i + 1]) {
      out.brand = argv[++i];
    } else if (cur === '--mode' && argv[i + 1]) {
      out.mode = argv[++i];
    }
  }
  return out;
}

function hexToRgb(hex) {
  const clean = String(hex).trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    return { r: 59, g: 130, b: 246 };
  }
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function mix(a, b, ratio) {
  return {
    r: a.r + (b.r - a.r) * ratio,
    g: a.g + (b.g - a.g) * ratio,
    b: a.b + (b.b - a.b) * ratio,
  };
}

function relativeLuminance({ r, g, b }) {
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return Number(((bright + 0.05) / (dark + 0.05)).toFixed(2));
}

const { brand, mode } = parseArgs(process.argv.slice(2));
const base = hexToRgb(brand);
const white = { r: 255, g: 255, b: 255 };
const black = { r: 9, g: 9, b: 11 };

const scale = {
  50: rgbToHex(mix(base, white, 0.92)),
  100: rgbToHex(mix(base, white, 0.84)),
  200: rgbToHex(mix(base, white, 0.68)),
  300: rgbToHex(mix(base, white, 0.48)),
  400: rgbToHex(mix(base, white, 0.24)),
  500: rgbToHex(base),
  600: rgbToHex(mix(base, black, 0.16)),
  700: rgbToHex(mix(base, black, 0.34)),
  800: rgbToHex(mix(base, black, 0.52)),
  900: rgbToHex(mix(base, black, 0.7)),
  950: rgbToHex(mix(base, black, 0.84)),
};

const onBrandContrastWhite = contrastRatio(base, white);
const onBrandContrastBlack = contrastRatio(base, black);
const recommendedFg = onBrandContrastWhite >= onBrandContrastBlack ? '#FFFFFF' : '#09090B';

const surfaceTokens =
  mode === 'light'
    ? {
        bgCanvas: '#F8F8FA',
        bgSurface: '#FFFFFF',
        borderSubtle: '#E6E6EA',
        textPrimary: '#09090B',
        textSecondary: '#52525B',
      }
    : {
        bgCanvas: '#09090B',
        bgSurface: '#111113',
        borderSubtle: '#232327',
        textPrimary: '#FAFAFA',
        textSecondary: '#A1A1AA',
      };

const result = {
  brand: scale[500],
  mode: mode === 'light' ? 'light' : 'dark',
  scale,
  accessibility: {
    recommendedForegroundOnBrand: recommendedFg,
    contrastWithWhite: onBrandContrastWhite,
    contrastWithBlack: onBrandContrastBlack,
    meetsWcagAA: Math.max(onBrandContrastWhite, onBrandContrastBlack) >= 4.5,
  },
  surfaceTokens,
};

console.log(JSON.stringify(result, null, 2));
