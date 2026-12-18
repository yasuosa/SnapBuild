import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const outDir = path.resolve(__dirname, '../web/public/sandbox');
fs.mkdirSync(outDir, { recursive: true });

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

  const report = [vendorOutFile, wasmDest, twDest].map((file) => {
    const stat = fs.statSync(file);
    return `${path.basename(file)} (${(stat.size / 1024).toFixed(1)} KB)`;
  });

  console.log(`[sandbox-runtime] 离线底座构建完成 (${Date.now() - startTime}ms): ${report.join(', ')}`);
}

main().catch((err) => {
  console.error('[sandbox-runtime] 构建失败:', err);
  process.exit(1);
});
