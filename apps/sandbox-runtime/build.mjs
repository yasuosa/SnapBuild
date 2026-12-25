import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const outDir = path.resolve(__dirname, '../web/public/sandbox');
const fontsOutDir = path.join(outDir, 'fonts');
const cjkFontsOutDir = path.join(fontsOutDir, 'cjk');
const extOutDir = path.join(outDir, 'ext');
const uiKitSrcRoot = path.resolve(__dirname, '../../packages/sandbox-ui-kit/src');
const cjkManifestOutFile = path.resolve(
  __dirname,
  '../web/src/components/preview/cjkFontManifest.ts',
);

fs.mkdirSync(cjkFontsOutDir, { recursive: true });
fs.mkdirSync(extOutDir, { recursive: true });

// 精选 5 组高质量离线拉丁字体（共 7 个 latin WOFF2，约 205 KB），覆盖几何无衬线、科技展示、编辑衬线与代码等宽
const LATIN_UNICODE_RANGE =
  'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

const BUNDLED_FONTS = [
  {
    pkg: '@fontsource-variable/plus-jakarta-sans',
    srcFile: 'files/plus-jakarta-sans-latin-wght-normal.woff2',
    destFile: 'plus-jakarta-sans.woff2',
    family: 'Plus Jakarta Sans',
    weight: '200 800',
    style: 'normal',
  },
  {
    pkg: '@fontsource-variable/space-grotesk',
    srcFile: 'files/space-grotesk-latin-wght-normal.woff2',
    destFile: 'space-grotesk.woff2',
    family: 'Space Grotesk',
    weight: '300 700',
    style: 'normal',
  },
  {
    pkg: '@fontsource/instrument-serif',
    srcFile: 'files/instrument-serif-latin-400-normal.woff2',
    destFile: 'instrument-serif.woff2',
    family: 'Instrument Serif',
    weight: '400',
    style: 'normal',
  },
  {
    pkg: '@fontsource/instrument-serif',
    srcFile: 'files/instrument-serif-latin-400-italic.woff2',
    destFile: 'instrument-serif-italic.woff2',
    family: 'Instrument Serif',
    weight: '400',
    style: 'italic',
  },
  {
    pkg: '@fontsource-variable/playfair-display',
    srcFile: 'files/playfair-display-latin-wght-normal.woff2',
    destFile: 'playfair-display.woff2',
    family: 'Playfair Display',
    weight: '400 900',
    style: 'normal',
  },
  {
    pkg: '@fontsource-variable/playfair-display',
    srcFile: 'files/playfair-display-latin-wght-italic.woff2',
    destFile: 'playfair-display-italic.woff2',
    family: 'Playfair Display',
    weight: '400 900',
    style: 'italic',
  },
  {
    pkg: '@fontsource-variable/jetbrains-mono',
    srcFile: 'files/jetbrains-mono-latin-wght-normal.woff2',
    destFile: 'jetbrains-mono.woff2',
    family: 'JetBrains Mono',
    weight: '100 800',
    style: 'normal',
  },
];

// 离线中文变量字体分片来源（严格按 unicode-range 懒加载，页面仅拉取实际出现的汉字子集）
const BUNDLED_CJK_FONT_PACKAGES = [
  {
    pkg: '@fontsource-variable/noto-sans-sc',
    family: 'Noto Sans SC',
    defaultWeight: '100 900',
  },
  {
    pkg: '@fontsource-variable/noto-serif-sc',
    family: 'Noto Serif SC',
    defaultWeight: '200 900',
  },
];

// ui-kit.js 共享 vendor.js 中的核心依赖，确保全沙箱唯一 React 19 实例并避免重复打包体积
const UI_KIT_VENDOR_EXTERNALS = new Set([
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  'lucide-react',
  'clsx',
  'tailwind-merge',
  'class-variance-authority',
  'sonner',
  'cmdk',
  'vaul',
  'framer-motion',
  '@number-flow/react',
]);

function resolveUiKitSourceFile(subPath) {
  const candidates = [
    path.join(uiKitSrcRoot, subPath),
    path.join(uiKitSrcRoot, `${subPath}.tsx`),
    path.join(uiKitSrcRoot, `${subPath}.ts`),
    path.join(uiKitSrcRoot, subPath, 'index.tsx'),
    path.join(uiKitSrcRoot, subPath, 'index.ts'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) ?? null;
}

function parseFontsourceCjkSlices(pkgName, family, defaultWeight) {
  const pkgDir = path.dirname(require.resolve(`${pkgName}/package.json`));
  const cssPath = path.join(pkgDir, 'index.css');
  if (!fs.existsSync(cssPath)) {
    throw new Error(`未在 ${pkgDir} 找到 CJK 字体样式清单 index.css`);
  }
  const rawCss = fs.readFileSync(cssPath, 'utf8');
  const faceRe = /@font-face\s*\{([\s\S]*?)\}/gi;
  const slices = [];
  let match;

  while ((match = faceRe.exec(rawCss)) !== null) {
    const body = match[1];
    const urlMatch = /url\(\s*['"]?\.\/files\/([^'")\s]+\.woff2)['"]?\s*\)/i.exec(body);
    const rangeMatch = /unicode-range\s*:\s*([^;]+);/i.exec(body);
    const weightMatch = /font-weight\s*:\s*([^;]+);/i.exec(body);
    if (!urlMatch || !rangeMatch) continue;

    const file = urlMatch[1].trim();
    const srcPath = path.join(pkgDir, 'files', file);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`未找到 CJK 分片字体文件 ${srcPath}`);
    }
    const weight = (weightMatch?.[1] ?? defaultWeight).trim();
    const unicodeRange = rangeMatch[1].replace(/\s+/g, ' ').trim();
    slices.push({
      family,
      file,
      srcPath,
      weight,
      unicodeRange,
    });
  }

  if (slices.length === 0) {
    throw new Error(`解析 ${cssPath} 未提取到任何 @font-face 分片规则`);
  }

  return slices;
}

function writeCjkFontManifestTs(slices) {
  // 对 Noto Sans SC / Noto Serif SC 共享的 unicode-range 字符串去重，显著缩小前端 TS 模块体积
  const uniqueRanges = [];
  const rangeIndexByValue = new Map();
  const compactEntries = [];

  for (const slice of slices) {
    let idx = rangeIndexByValue.get(slice.unicodeRange);
    if (idx === undefined) {
      idx = uniqueRanges.length;
      rangeIndexByValue.set(slice.unicodeRange, idx);
      uniqueRanges.push(slice.unicodeRange);
    }
    compactEntries.push([slice.family, slice.file, slice.weight, idx]);
  }

  const lines = [
    '// 此文件由 apps/sandbox-runtime/build.mjs 自动生成，请勿手动编辑。',
    '',
    'export interface CjkFontSliceEntry {',
    "  family: 'Noto Sans SC' | 'Noto Serif SC';",
    '  file: string;',
    '  weight: string;',
    '  unicodeRange: string;',
    '}',
    '',
    `const CJK_UNICODE_RANGES: readonly string[] = ${JSON.stringify(uniqueRanges)};`,
    '',
    `const CJK_SLICE_TUPLES: ReadonlyArray<readonly ['Noto Sans SC' | 'Noto Serif SC', string, string, number]> = ${JSON.stringify(compactEntries)};`,
    '',
    'export const CJK_FONT_SLICES: readonly CjkFontSliceEntry[] = CJK_SLICE_TUPLES.map(',
    '  ([family, file, weight, rangeIndex]) => ({',
    '    family,',
    '    file,',
    '    weight,',
    '    unicodeRange: CJK_UNICODE_RANGES[rangeIndex] ?? \'\',',
    '  }),',
    ');',
    '',
  ];

  fs.mkdirSync(path.dirname(cjkManifestOutFile), { recursive: true });
  fs.writeFileSync(cjkManifestOutFile, lines.join('\n'), 'utf8');
}

async function main() {
  const startTime = Date.now();

  // 1. 预打包白名单运行时底座为单文件 IIFE，供离线 iframe 沙箱同步挂载
  const vendorOutFile = path.join(outDir, 'vendor.js');
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'entry.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
    outfile: vendorOutFile,
  });

  // 2. 预打包内置 26 个标准 shadcn/ui + Radix UI 组件底座为 ui-kit.js（共享 window.__SNAP_VENDOR__ 的唯一 React 19 实例）
  const uiKitOutFile = path.join(outDir, 'ui-kit.js');
  const uiKitExternalPlugin = {
    name: 'snap-ui-kit-externals',
    setup(build) {
      build.onResolve({ filter: /^@\// }, (args) => {
        const subPath = args.path.slice(2);
        const resolved = resolveUiKitSourceFile(subPath);
        if (!resolved) {
          return {
            errors: [{ text: `无法解析 UI Kit 别名模块 "${args.path}"（查找根目录：${uiKitSrcRoot}）` }],
          };
        }
        return { path: resolved };
      });

      build.onResolve({ filter: /.*/ }, (args) => {
        if (UI_KIT_VENDOR_EXTERNALS.has(args.path)) {
          return {
            path: args.path,
            namespace: 'snap-vendor-bridge',
          };
        }
        return null;
      });

      build.onLoad({ filter: /.*/, namespace: 'snap-vendor-bridge' }, (args) => {
        if (args.path === 'clsx') {
          return {
            contents: `
const m = window.__SNAP_VENDOR__["clsx"];
const fn = (m && (m.clsx || m.default)) || m;
module.exports = fn;
module.exports.clsx = fn;
module.exports.default = fn;
`,
            loader: 'js',
          };
        }
        return {
          contents: `module.exports = window.__SNAP_VENDOR__[${JSON.stringify(args.path)}];`,
          loader: 'js',
        };
      });
    },
  };

  await esbuild.build({
    entryPoints: [path.join(__dirname, 'ui-kit-entry.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    plugins: [uiKitExternalPlugin],
    outfile: uiKitOutFile,
  });

  // 3. 复制同版本 esbuild.wasm 到离线静态目录（必须与前端 esbuild-wasm 包版本严格一致）
  const esbuildWasmPkgDir = path.dirname(require.resolve('esbuild-wasm/package.json'));
  const wasmSrc = path.join(esbuildWasmPkgDir, 'esbuild.wasm');
  const wasmDest = path.join(outDir, 'esbuild.wasm');
  fs.copyFileSync(wasmSrc, wasmDest);

  // 4. 复制 @tailwindcss/browser 离线运行时
  const twPkgDir = path.dirname(require.resolve('@tailwindcss/browser/package.json'));
  const twCandidates = [
    path.join(twPkgDir, 'dist', 'index.global.js'),
    path.join(twPkgDir, 'dist', 'index.js'),
  ];
  const twSrc = twCandidates.find((candidate) => fs.existsSync(candidate));
  if (!twSrc) {
    throw new Error(`未在 ${twPkgDir} 找到 @tailwindcss/browser 构建产物`);
  }
  const twDest = path.join(outDir, 'tailwindcss-browser.js');
  fs.copyFileSync(twSrc, twDest);

  // 5. 复制离线拉丁 WOFF2 字体族到 apps/web/public/sandbox/fonts/
  let totalFontBytes = 0;
  for (const font of BUNDLED_FONTS) {
    const pkgDir = path.dirname(require.resolve(`${font.pkg}/package.json`));
    const src = path.join(pkgDir, font.srcFile);
    if (!fs.existsSync(src)) {
      throw new Error(`未在 ${pkgDir} 找到离线字体文件 ${font.srcFile}`);
    }
    const dest = path.join(fontsOutDir, font.destFile);
    fs.copyFileSync(src, dest);
    totalFontBytes += fs.statSync(dest).size;
  }

  // 6. 解析并复制分片 CJK 变量字体（Noto Sans SC / Noto Serif SC）到 apps/web/public/sandbox/fonts/cjk/，并生成前端分片清单与服务端样式模板
  const allCjkSlices = [];
  let totalCjkBytes = 0;
  for (const cjkPkg of BUNDLED_CJK_FONT_PACKAGES) {
    const slices = parseFontsourceCjkSlices(cjkPkg.pkg, cjkPkg.family, cjkPkg.defaultWeight);
    for (const slice of slices) {
      const dest = path.join(cjkFontsOutDir, slice.file);
      fs.copyFileSync(slice.srcPath, dest);
      totalCjkBytes += fs.statSync(dest).size;
      allCjkSlices.push(slice);
    }
  }
  writeCjkFontManifestTs(allCjkSlices);
  const cjkFacesTemplate = allCjkSlices
    .map(
      (s) =>
        `@font-face{font-family:"${s.family}";font-style:normal;font-weight:${s.weight};font-display:swap;src:url("__SNAP_ORIGIN__/sandbox/fonts/cjk/${s.file}") format("woff2");unicode-range:${s.unicodeRange};}`,
    )
    .join('\n');
  fs.writeFileSync(path.join(cjkFontsOutDir, 'faces.css'), cjkFacesTemplate, 'utf8');

  // 生成统一相对路径样式表 fonts/fonts.css，供实时 Vite 沙箱、无头浏览器与公开分享页零外网延迟加载拉丁+CJK 字体
  const latinFacesCss = BUNDLED_FONTS.map(
    (font) =>
      `@font-face{font-family:"${font.family}";font-style:${font.style};font-weight:${font.weight};font-display:swap;src:url("./${font.destFile}") format("woff2");unicode-range:${LATIN_UNICODE_RANGE};}`,
  ).join('\n');
  const cjkRelativeFacesCss = allCjkSlices
    .map(
      (s) =>
        `@font-face{font-family:"${s.family}";font-style:normal;font-weight:${s.weight};font-display:swap;src:url("./cjk/${s.file}") format("woff2");unicode-range:${s.unicodeRange};}`,
    )
    .join('\n');
  const unifiedFontsCss = `/* 自动生成自 apps/sandbox-runtime/build.mjs，请勿手动编辑 */\n${latinFacesCss}\n${cjkRelativeFacesCss}\n`;
  const unifiedFontsCssPath = path.join(fontsOutDir, 'fonts.css');
  fs.writeFileSync(unifiedFontsCssPath, unifiedFontsCss, 'utf8');

  // 7. 预打包按需懒加载二级扩展库（echarts / d3 / three / leaflet）到 apps/web/public/sandbox/ext/
  const SECONDARY_PACKAGES = ['echarts', 'd3', 'three', 'leaflet'];
  let totalExtBytes = 0;
  for (const pkgName of SECONDARY_PACKAGES) {
    const extOutFile = path.join(extOutDir, `${pkgName}.js`);
    await esbuild.build({
      stdin: {
        contents: `import * as mod from ${JSON.stringify(pkgName)};
const keys = Object.keys(mod);
const hasDefault = keys.includes('default');
const defVal = hasDefault ? mod['default'] : undefined;
const resolved = hasDefault && keys.length === 1 && defVal && (typeof defVal === 'object' || typeof defVal === 'function')
  ? Object.assign({ default: defVal }, defVal)
  : Object.assign({}, mod, hasDefault ? {} : { default: mod });
window.__SNAP_EXT__ = window.__SNAP_EXT__ || {};
window.__SNAP_EXT__[${JSON.stringify(pkgName)}] = resolved;`,
        resolveDir: __dirname,
        loader: 'js',
      },
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      minify: true,
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      outfile: extOutFile,
    });
    totalExtBytes += fs.statSync(extOutFile).size;
  }
  const leafletCssSrc = path.join(path.dirname(require.resolve('leaflet/package.json')), 'dist', 'leaflet.css');
  if (fs.existsSync(leafletCssSrc)) {
    fs.copyFileSync(leafletCssSrc, path.join(extOutDir, 'leaflet.css'));
  }

  const report = [vendorOutFile, uiKitOutFile, wasmDest, twDest].map((file) => {
    const stat = fs.statSync(file);
    return `${path.basename(file)} (${(stat.size / 1024).toFixed(1)} KB)`;
  });
  report.push(`fonts/${BUNDLED_FONTS.length} latin woff2 (${(totalFontBytes / 1024).toFixed(1)} KB)`);
  report.push(`fonts/cjk/${allCjkSlices.length} slices (${(totalCjkBytes / 1024 / 1024).toFixed(2)} MB)`);
  report.push(`fonts/fonts.css (${(fs.statSync(unifiedFontsCssPath).size / 1024).toFixed(1)} KB)`);
  report.push(`ext/${SECONDARY_PACKAGES.length} lazy libs (${(totalExtBytes / 1024 / 1024).toFixed(2)} MB)`);

  console.log(`[sandbox-runtime] 离线底座构建完成 (${Date.now() - startTime}ms): ${report.join(', ')}`);
}

main().catch((err) => {
  console.error('[sandbox-runtime] 构建失败:', err);
  process.exit(1);
});
