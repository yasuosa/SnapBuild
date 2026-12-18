import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const sandboxDir = path.join(rootDir, 'apps', 'web', 'public', 'sandbox');

const requiredFiles = ['vendor.js', 'esbuild.wasm', 'tailwindcss-browser.js'];
const missing = requiredFiles.some((file) => !fs.existsSync(path.join(sandboxDir, file)));

if (missing) {
  console.log('[snapbuild] 检测到离线沙箱底座缺失，正在自动构建...');
  execFileSync(process.execPath, [path.join(rootDir, 'apps', 'sandbox-runtime', 'build.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
  });
}
