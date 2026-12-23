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
fs.mkdirSync(fontsOutDir, { recursive: true });

// 精选 5 组高质量离线字体（共 7 个 latin WOFF2，约 205 KB），覆盖几何无衬线、科技展示、编辑衬线与代码等宽
const BUNDLED_FONTS = [
  {
    pkg: '@fontsource-variable/plus-jakarta-sans',
    srcFile: 'files/plus-jakarta-sans-latin-wght-normal.woff2',
    destFile: 'plus-jakarta-sans.woff2',
  },
  {
    pkg: '@fontsource-variable/space-grotesk',
    srcFile: 'files/space-grotesk-latin-wght-normal.woff2',
    destFile: 'space-grotesk.woff2',
  },
  {
    pkg: '@fontsource/instrument-serif',
    srcFile: 'files/instrument-serif-latin-400-normal.woff2',
    destFile: 'instrument-serif.woff2',
  },
  {
    pkg: '@fontsource/instrument-serif',
    srcFile: 'files/instrument-serif-latin-400-italic.woff2',
    destFile: 'instrument-serif-italic.woff2',
  },
  {
    pkg: '@fontsource-variable/playfair-display',
    srcFile: 'files/playfair-display-latin-wght-normal.woff2',
    destFile: 'playfair-display.woff2',
  },
  {
    pkg: '@fontsource-variable/playfair-display',
    srcFile: 'files/playfair-display-latin-wght-italic.woff2',
    destFile: 'playfair-display-italic.woff2',
  },
  {
    pkg: '@fontsource-variable/jetbrains-mono',
    srcFile: 'files/jetbrains-mono-latin-wght-normal.woff2',
    destFile: 'jetbrains-mono.woff2',
  },
];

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

  // 2. 复制同版本 esbuild.wasm 到离线静态目录（必须与前端 esbuild-wasm 包版本严格一致）
  const esbuildWasmPkgDir = path.dirname(require.resolve('esbuild-wasm/package.json'));
  const wasmSrc = path.join(esbuildWasmPkgDir, 'esbuild.wasm');
  const wasmDest = path.join(outDir, 'esbuild.wasm');
  fs.copyFileSync(wasmSrc, wasmDest);

  // 3. 复制 @tailwindcss/browser 离线运行时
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

  // 4. 复制离线 WOFF2 字体族到 apps/web/public/sandbox/fonts/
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

  const report = [vendorOutFile, wasmDest, twDest].map((file) => {
    const stat = fs.statSync(file);
    return `${path.basename(file)} (${(stat.size / 1024).toFixed(1)} KB)`;
  });
  report.push(`fonts/${BUNDLED_FONTS.length} woff2 (${(totalFontBytes / 1024).toFixed(1)} KB)`);

  console.log(`[sandbox-runtime] 离线底座构建完成 (${Date.now() - startTime}ms): ${report.join(', ')}`);
}

main().catch((err) => {
  console.error('[sandbox-runtime] 构建失败:', err);
  process.exit(1);
});
