import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let cachedProjectRoot: string | null = null;

function hasWorkspacesPackageJson(dir: string): boolean {
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return false;
  }
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { workspaces?: unknown };
    return Boolean(parsed && parsed.workspaces);
  } catch {
    return false;
  }
}

function walkUpForRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (hasWorkspacesPackageJson(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/**
 * 向上查找包含 workspaces 字段的根 package.json，
 * 确保 tsx watch 开发态与 esbuild 打包生产态都能稳定定位项目根目录。
 */
export function resolveProjectRoot(): string {
  if (cachedProjectRoot) {
    return cachedProjectRoot;
  }

  const fromMeta = walkUpForRoot(path.dirname(fileURLToPath(import.meta.url)));
  if (fromMeta) {
    cachedProjectRoot = fromMeta;
    return cachedProjectRoot;
  }

  const fromCwd = walkUpForRoot(process.cwd());
  if (fromCwd) {
    cachedProjectRoot = fromCwd;
    return cachedProjectRoot;
  }

  cachedProjectRoot = process.cwd();
  return cachedProjectRoot;
}

export function getDataDir(): string {
  const customDir = process.env.SNAPBUILD_DATA_DIR?.trim();
  const dir = customDir ? path.resolve(customDir) : path.join(resolveProjectRoot(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDatabasePath(): string {
  return path.join(getDataDir(), 'snapbuild.db');
}

export function getSecretKeyPath(): string {
  return path.join(getDataDir(), '.secret.key');
}

export function getPluginsDir(): string {
  return path.join(resolveProjectRoot(), 'plugins', 'providers');
}

export function getSkillsDir(): string {
  return path.join(resolveProjectRoot(), 'skills');
}

export function getUserSkillsDir(): string {
  const dir = path.join(getDataDir(), 'skills');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getUserPluginsDir(): string {
  const dir = path.join(getDataDir(), 'plugins');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getAttachmentsDir(): string {
  const dir = path.join(getDataDir(), 'attachments');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getAvatarsDir(): string {
  const dir = path.join(getDataDir(), 'avatars');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getBackupsDir(): string {
  const dir = path.join(getDataDir(), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getPkgCacheDir(): string {
  const dir = path.join(getDataDir(), 'pkg-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getWorkspacesDir(): string {
  const dir = path.join(getDataDir(), 'workspaces');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getSandboxCacheDir(): string {
  const dir = path.join(getDataDir(), 'sandbox-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getSharesDir(): string {
  const dir = path.join(getDataDir(), 'shares');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (process.platform === 'win32') {
    const lowerRoot = resolvedRoot.toLowerCase();
    const lowerTarget = resolvedTarget.toLowerCase();
    return lowerTarget === lowerRoot || lowerTarget.startsWith(lowerRoot + path.sep);
  }
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

export function getMarketplaceExamplesDir(): string {
  return path.join(resolveProjectRoot(), 'plugins', 'marketplace');
}

/**
 * 将项目根内的路径转为统一 POSIX 相对路径用于落库（如 skills/design-tokens-kit、data/plugins/foo/index.mjs），
 * 确保目录迁移或跨平台拷贝数据库后仍可正确解析。
 */
export function toProjectRelativePosixPath(targetPath: string): string {
  const projectRoot = resolveProjectRoot();
  const resolved = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(projectRoot, targetPath);
  const rel = path.relative(projectRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return resolved;
  }
  return rel.split(path.sep).join('/');
}

/**
 * 解析数据库中存储的路径为本机绝对路径，向下兼容历史存量绝对路径与新版项目相对路径。
 */
export function resolveStoredProjectPath(storedPath: string): string {
  if (path.isAbsolute(storedPath)) {
    return path.resolve(storedPath);
  }
  return path.resolve(resolveProjectRoot(), storedPath);
}

export function getPluginWorkerHostPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    // 生产打包后 dist/index.js 与 dist/pluginWorkerHost.mjs 同级
    path.join(currentDir, 'pluginWorkerHost.mjs'),
    // 开发态 src/utils/paths.ts -> src/plugins/pluginWorkerHost.mjs
    path.resolve(currentDir, '..', 'plugins', 'pluginWorkerHost.mjs'),
    path.join(resolveProjectRoot(), 'apps', 'server', 'dist', 'pluginWorkerHost.mjs'),
    path.join(resolveProjectRoot(), 'apps', 'server', 'src', 'plugins', 'pluginWorkerHost.mjs'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

export function getWebDistDir(): string {
  return path.join(resolveProjectRoot(), 'apps', 'web', 'dist');
}

/**
 * 读取项目根 .env.local，仅为尚未在 process.env 中声明的变量赋值。
 */
export function loadEnvLocal(): void {
  const envPath = path.join(resolveProjectRoot(), '.env.local');
  if (!fs.existsSync(envPath)) {
    return;
  }

  let content: string;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return;
  }

  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = normalized.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = normalized.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }

    let value = normalized.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"');
      }
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}
