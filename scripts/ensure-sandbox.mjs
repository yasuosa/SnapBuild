import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const sandboxDir = path.join(rootDir, 'apps', 'web', 'public', 'sandbox');
const cjkDir = path.join(sandboxDir, 'fonts', 'cjk');
const cjkManifestPath = path.join(
  rootDir,
  'apps',
  'web',
  'src',
  'components',
  'preview',
  'cjkFontManifest.ts',
);

const requiredFiles = [
  'vendor.js',
  'ui-kit.js',
  'esbuild.wasm',
  'tailwindcss-browser.js',
  'fonts/plus-jakarta-sans.woff2',
  'fonts/space-grotesk.woff2',
  'fonts/instrument-serif.woff2',
  'fonts/instrument-serif-italic.woff2',
  'fonts/playfair-display.woff2',
  'fonts/playfair-display-italic.woff2',
  'fonts/jetbrains-mono.woff2',
  'ext/echarts.js',
  'ext/d3.js',
  'ext/three.js',
  'ext/leaflet.js',
];

const hasCjkSlices =
  fs.existsSync(cjkDir) &&
  fs.readdirSync(cjkDir).some((name) => name.toLowerCase().endsWith('.woff2'));

const missing =
  requiredFiles.some((file) => !fs.existsSync(path.join(sandboxDir, file))) ||
  !hasCjkSlices ||
  !fs.existsSync(cjkManifestPath);

if (missing) {
  console.log('[snapbuild] 检测到离线沙箱底座缺失，正在自动构建...');
  execFileSync(process.execPath, [path.join(rootDir, 'apps', 'sandbox-runtime', 'build.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
  });
}
