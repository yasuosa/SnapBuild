import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

// 第三方运行依赖保持 external，@snapbuild/shared 源码内联进产物以便纯 Node 直接运行
const externals = [
  ...Object.keys(pkg.dependencies ?? {}).filter((dep) => dep !== '@snapbuild/shared'),
  'node:*',
];

await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: externals,
  outfile: path.join(__dirname, 'dist', 'index.js'),
  sourcemap: true,
});

const workerHostSrc = path.join(__dirname, 'src', 'plugins', 'pluginWorkerHost.mjs');
const workerHostDest = path.join(__dirname, 'dist', 'pluginWorkerHost.mjs');
fs.copyFileSync(workerHostSrc, workerHostDest);

console.log('[server] 生产构建完成: apps/server/dist/index.js (+ pluginWorkerHost.mjs)');
