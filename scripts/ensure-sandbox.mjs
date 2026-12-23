import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const sandboxDir = path.join(rootDir, 'apps', 'web', 'public', 'sandbox');

const requiredFiles = [
  'vendor.js',
  'esbuild.wasm',
  'tailwindcss-browser.js',
  'fonts/plus-jakarta-sans.woff2',
  'fonts/space-grotesk.woff2',
  'fonts/instrument-serif.woff2',
  'fonts/instrument-serif-italic.woff2',
  'fonts/playfair-display.woff2',
  'fonts/playfair-display-italic.woff2',
  'fonts/jetbrains-mono.woff2',
];
const missing = requiredFiles.some((file) => !fs.existsSync(path.join(sandboxDir, file)));

if (missing) {
  console.log('[snapbuild] 检测到离线沙箱底座缺失，正在自动构建...');
  execFileSync(process.execPath, [path.join(rootDir, 'apps', 'sandbox-runtime', 'build.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
  });
}
