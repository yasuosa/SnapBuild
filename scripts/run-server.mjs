import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const mode = process.argv[2] === 'start' ? 'start' : 'dev';

// 静默 Node 24 内置 node:sqlite 的实验特性告警，跨平台替代 shell 环境变量语法
const existingNodeOptions = process.env.NODE_OPTIONS ? `${process.env.NODE_OPTIONS} ` : '';
const env = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV || (mode === 'start' ? 'production' : 'development'),
  NODE_OPTIONS: `${existingNodeOptions}--disable-warning=ExperimentalWarning`.trim(),
};

let cmd;
let args;
if (mode === 'dev') {
  const tsxCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  cmd = process.execPath;
  args = [tsxCli, 'watch', path.join(rootDir, 'apps', 'server', 'src', 'index.ts')];
} else {
  cmd = process.execPath;
  args = [path.join(rootDir, 'apps', 'server', 'dist', 'index.js')];
}

const child = spawn(cmd, args, {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
