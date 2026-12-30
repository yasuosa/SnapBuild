import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { DatabaseSync } from 'node:sqlite';
import type {
  BackendStack,
  FrontendStack,
  SyncWorkspaceDraftsResponse,
  WorkspaceSandboxCapabilities,
  WorkspaceSandboxEngineMode,
  WorkspaceSandboxExecResult,
  WorkspaceSandboxLogEntry,
  WorkspaceSandboxProviderKind,
  WorkspaceSandboxStatus,
  WorkspaceSandboxStatusResponse,
} from '@snapbuild/shared';
import { getDb } from '../../db/index.js';
import { getSession, getVersion, getVersionFiles } from '../../db/repositories.js';
import {
  buildPlaceholderSvgResponse,
  buildPublicAssetNotFoundResponse,
  buildSignedPublicImageAssetResponse,
} from '../../routes/attachments.js';
import { MAX_FILE_BYTES, sanitizeFilePath } from '../../security/pathSanitizer.js';
import {
  readSignedPublicImageAsset,
  VIRTUAL_ASSET_URL_RE,
} from '../attachmentService.js';
import { AppError } from '../../utils/httpError.js';
import {
  getSandboxCacheDir,
  getWorkspacesDir,
  isPathInsideDir,
  resolveProjectRoot,
} from '../../utils/paths.js';
import {
  buildSafeSandboxEnv,
  DEFAULT_EXEC_TIMEOUT_MS,
  MAX_EXEC_TIMEOUT_MS,
  resolveSafeWorkspaceCwd,
  truncateExecOutput,
  validateSandboxCommand,
} from './commandGuard.js';
import type {
  SandboxBuildCheckResult,
  SandboxExecOptions,
  SandboxProvider,
} from './types.js';
import {
  buildLivePreviewInspectBridgeScript,
  buildPreviewBasePathShimScript,
  DEFAULT_HTML_SCROLLBAR_STYLE_TAG,
  DEFAULT_LOCAL_FONTS_LINK_TAG,
  ensureWorkspaceScaffold,
  getBaseTemplatePackageJson,
  getCanonicalScaffoldDefaultContent,
} from './workspaceTemplates.js';
import { readWorkspaceEnvRecord } from './workspaceOpsService.js';

const DEFAULT_MAX_WORKSPACES = 6;
const SANDBOX_IDLE_TTL_MS = 30 * 60 * 1000;
const MAX_LOG_ENTRIES = 300;
const VITE_STARTUP_TIMEOUT_MS = 25_000;
const BACKEND_STARTUP_TIMEOUT_MS = 20_000;
const NPM_INSTALL_TIMEOUT_MS = 90_000;
const DEFAULT_PRIMARY_REGISTRY = 'https://registry.npmmirror.com';
const FALLBACK_PUBLIC_REGISTRY = 'https://registry.npmjs.org';
export const DEFAULT_SANDBOX_DOCKER_IMAGE = 'node:22-slim';
const DEPS_HASH_FILENAME = '.snapbuild-deps-hash';
const SKIP_SYNC_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.vite',
  '.snapbuild',
  '__pycache__',
  '.venv',
]);
const DEV_LOG_REL_PATH = '.snapbuild/dev.log';
const MAX_DEV_LOG_BYTES = 256 * 1024;
const TEXT_SOURCE_EXTS = new Set([
  '.tsx',
  '.ts',
  '.jsx',
  '.js',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.html',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.json',
  '.py',
  '.go',
  '.mod',
  '.sum',
  '.txt',
  '.md',
  '.mdx',
  '.toml',
  '.yaml',
  '.yml',
  '.svg',
  '.glsl',
  '.vert',
  '.frag',
  '.wgsl',
  '.sql',
  '.prisma',
  '.graphql',
  '.gql',
  '.csv',
  '.xml',
  '.sh',
  '.ini',
  '.conf',
]);

interface ManagedWorkspaceSandbox {
  sessionId: string;
  ownerId: string;
  versionId: string | null;
  proxyToken: string;
  basePath: string;
  workDir: string;
  frontendDir: string;
  backendDir: string | null;
  frontendPrefix: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  providerKind: WorkspaceSandboxProviderKind;
  status: WorkspaceSandboxStatus;
  vitePort: number | null;
  backendPort: number | null;
  startedAt: number | null;
  lastAccessAt: number;
  expiresAt: number;
  errorMessage: string | null;
  logs: WorkspaceSandboxLogEntry[];
  stopHandles: (() => Promise<void>) | null;
  isBackendAlive: (() => boolean) | null;
  isViteAlive: (() => boolean) | null;
}

function checkCmd(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'ignore', timeout: 2500, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function allocateLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('无法分配回环端口'));
      });
    });
  });
}

async function waitForPortOpen(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        sock.destroy();
        resolve(false);
      }, 350);
      sock.once('connect', () => {
        clearTimeout(timer);
        sock.destroy();
        resolve(true);
      });
      sock.once('error', () => {
        clearTimeout(timer);
        sock.destroy();
        resolve(false);
      });
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

export interface HttpReadyProbeResult {
  ok: boolean;
  exitedEarly: boolean;
  statusCode?: number;
  reason?: string;
}

/**
 * 轮询探测 HTTP 响应头就绪（替代纯 TCP 连通检测）：
 * - 在 Docker `-p` 场景下，宿主机 `docker-proxy` 会立刻 accept TCP 连接并断开空 socket，
 *   只有真正收到任意 HTTP 响应头（100~599）才代表容器内 Vite 已启动就绪；
 * - 每次轮询前检查 `isAlive()`，容器或进程提前崩溃退出时立即 fail-fast 并携带错误摘要。
 */
export async function waitForHttpReady(params: {
  port: number;
  basePath?: string;
  timeoutMs: number;
  isAlive?: () => boolean;
  getFailureDetail?: () => string;
  probeTimeoutMs?: number;
  intervalMs?: number;
}): Promise<HttpReadyProbeResult> {
  const probePath = params.basePath
    ? params.basePath.startsWith('/')
      ? params.basePath
      : `/${params.basePath}`
    : '/';
  const probeTimeoutMs = Math.max(300, params.probeTimeoutMs ?? 1500);
  const intervalMs = Math.max(80, params.intervalMs ?? 250);
  const deadline = Date.now() + params.timeoutMs;
  let lastError = '';

  while (Date.now() < deadline) {
    if (params.isAlive && !params.isAlive()) {
      return {
        ok: false,
        exitedEarly: true,
        reason: params.getFailureDetail?.().trim() || lastError || '服务进程在就绪前已退出',
      };
    }

    const probe = await new Promise<{ ok: boolean; statusCode?: number; error?: string }>((resolve) => {
      let settled = false;
      const done = (res: { ok: boolean; statusCode?: number; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      const req = http.request(
        {
          host: '127.0.0.1',
          port: params.port,
          path: probePath,
          method: 'GET',
          headers: {
            Host: `127.0.0.1:${params.port}`,
            Connection: 'close',
          },
        },
        (res) => {
          const code = res.statusCode ?? 0;
          res.resume();
          req.destroy();
          if (code >= 100 && code < 600) {
            done({ ok: true, statusCode: code });
          } else {
            done({ ok: false, error: `无效 HTTP 状态码 ${code}` });
          }
        },
      );

      req.setTimeout(probeTimeoutMs, () => {
        req.destroy(new Error('HTTP 探测超时'));
      });
      req.once('error', (err) => {
        done({ ok: false, error: err.message });
      });
      req.end();
    });

    if (probe.ok) {
      return { ok: true, exitedEarly: false, statusCode: probe.statusCode };
    }
    if (probe.error) {
      lastError = probe.error;
    }

    if (params.isAlive && !params.isAlive()) {
      return {
        ok: false,
        exitedEarly: true,
        reason: params.getFailureDetail?.().trim() || lastError || '服务进程在就绪前已退出',
      };
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(intervalMs, remaining)));
  }

  return {
    ok: false,
    exitedEarly: false,
    reason: params.getFailureDetail?.().trim() || lastError || `在 ${Math.round(params.timeoutMs / 1000)}s 内未收到 HTTP 响应`,
  };
}

/**
 * 构造 Docker 容器非 root 运行身份与可写缓存环境变量参数：
 * 在 POSIX 宿主机下以宿主机服务进程的 `uid:gid` 运行容器，配合 `--cap-drop=ALL` 保持最小权限隔离，
 * 同时避免 `uid 0` 失去 `CAP_DAC_OVERRIDE` 后写入宿主挂载目录报 `EACCES` 及写 `/root/.npm` 失败。
 */
export function buildDockerUserAndEnvArgs(options?: {
  uid?: number | null;
  gid?: number | null;
  npmRegistry?: string | null;
}): string[] {
  const uid =
    options?.uid !== undefined
      ? options.uid
      : typeof process.getuid === 'function'
        ? process.getuid()
        : null;
  const gid =
    options?.gid !== undefined
      ? options.gid
      : typeof process.getgid === 'function'
        ? process.getgid()
        : null;

  const args: string[] = [];
  if (typeof uid === 'number' && typeof gid === 'number') {
    args.push('--user', `${uid}:${gid}`);
  }
  args.push(
    '-e',
    'HOME=/tmp',
    '-e',
    'npm_config_cache=/tmp/.npm',
    '-e',
    'XDG_CACHE_HOME=/tmp/.cache',
  );
  const registry = options?.npmRegistry?.trim();
  if (registry) {
    args.push('-e', `npm_config_registry=${registry}`);
  }
  return args;
}

/**
 * 定位本地离线字体目录（优先命中含 fonts.css 的构建产物目录，兼顾生产 dist 与开发 public 目录），
 * 供本地 Vite 中间件与 Docker 只读挂载零延迟服务 `/sandbox/fonts/*`。
 */
export function resolveLocalSandboxFontsDir(): string | null {
  const root = resolveProjectRoot();
  const candidates = [
    path.join(root, 'apps', 'web', 'dist', 'sandbox', 'fonts'),
    path.join(root, 'apps', 'web', 'public', 'sandbox', 'fonts'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'fonts.css'))) {
      return dir;
    }
  }
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function killProcessTree(proc: ChildProcess | null | undefined): void {
  if (!proc) return;
  try {
    if (!proc.killed) {
      if (process.platform === 'win32' && proc.pid) {
        execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
          stdio: 'ignore',
          timeout: 4000,
          windowsHide: true,
        });
      } else {
        proc.kill('SIGKILL');
      }
    }
  } catch {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  } finally {
    try {
      proc.stdout?.destroy();
      proc.stderr?.destroy();
      proc.stdin?.destroy();
      proc.unref();
    } catch {
      // ignore
    }
  }
}

function findNpmCliScript(): string | null {
  const execDir = path.dirname(process.execPath);
  const candidates = [
    path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

function getConfiguredRegistries(): string[] {
  const custom = process.env.SNAPBUILD_NPM_REGISTRY?.trim();
  const primary =
    custom && /^https?:\/\/[a-zA-Z0-9._:/-]+$/.test(custom)
      ? custom.replace(/\/+$/, '')
      : DEFAULT_PRIMARY_REGISTRY;
  return primary === FALLBACK_PUBLIC_REGISTRY ? [primary] : [primary, FALLBACK_PUBLIC_REGISTRY];
}

function computeDepsHash(pkgJsonPath: string): string {
  if (!fs.existsSync(pkgJsonPath)) return '';
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const canonical = JSON.stringify({
      dependencies: Object.entries(parsed.dependencies ?? {}).sort(([a], [b]) => a.localeCompare(b)),
      devDependencies: Object.entries(parsed.devDependencies ?? {}).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    });
    return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  } catch {
    return '';
  }
}

async function runNpmInstall(
  cwd: string,
  extraArgs: string[],
  onLog?: (line: string, stream: 'stdout' | 'stderr') => void,
  signal?: AbortSignal,
): Promise<void> {
  const npmCacheDir = path.join(getSandboxCacheDir(), 'npm-cache');
  fs.mkdirSync(npmCacheDir, { recursive: true });
  const npmCli = findNpmCliScript();
  const registries = getConfiguredRegistries();

  let lastErr: Error | null = null;
  for (const registry of registries) {
    const args = [
      'install',
      '--no-audit',
      '--no-fund',
      '--legacy-peer-deps',
      '--prefer-offline',
      `--registry=${registry}`,
      ...extraArgs,
    ];
    const env = buildSafeSandboxEnv({
      npm_config_cache: npmCacheDir,
      npm_config_ignore_scripts: 'false',
    });

    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('npm install 已取消'));
          return;
        }
        const child = npmCli
          ? spawn(process.execPath, [npmCli, ...args], {
              cwd,
              env,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
            })
          : spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
              cwd,
              env,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
              shell: process.platform === 'win32',
            });

        let stderr = '';
        let stdout = '';
        const onAbort = () => {
          killProcessTree(child);
          reject(new Error('npm install 已取消'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
          killProcessTree(child);
          reject(new Error(`npm install 超时（${NPM_INSTALL_TIMEOUT_MS / 1000}s）`));
        }, NPM_INSTALL_TIMEOUT_MS);

        child.stdout?.on('data', (chunk: Buffer) => {
          const s = chunk.toString('utf8');
          if (stdout.length < 4000) stdout += s;
          onLog?.(s, 'stdout');
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          const s = chunk.toString('utf8');
          if (stderr.length < 4000) stderr += s;
          onLog?.(s, 'stderr');
        });
        child.once('error', (err) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          if (code === 0) resolve();
          else {
            const detail = (stderr || stdout).trim().split(/\r?\n/).slice(-5).join(' | ');
            reject(new Error(`npm install 失败 (code=${code ?? 'null'}): ${detail}`));
          }
        });
      });
      return;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (signal?.aborted) break;
    }
  }
  throw lastErr ?? new Error('npm install 失败');
}

function fastCloneNodeModules(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'linux') {
    execFileSync('cp', ['-al', `${srcDir}/.`, destDir], {
      stdio: 'ignore',
      timeout: 30_000,
    });
    return;
  }
  if (process.platform === 'win32') {
    // robocopy 退出码 0..7 均表示成功
    try {
      execFileSync(
        'robocopy',
        [srcDir, destDir, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NC', '/NS', '/NP', '/MT:16'],
        { stdio: 'ignore', timeout: 60_000, windowsHide: true },
      );
      return;
    } catch (err: unknown) {
      const code = (err as { status?: number })?.status;
      if (typeof code === 'number' && code >= 0 && code <= 7) {
        return;
      }
    }
  }
  fs.cpSync(srcDir, destDir, { recursive: true, force: true });
}

const baseTemplateLocks = new Map<string, Promise<string>>();

async function ensureBaseTemplateNodeModules(
  frontendStack: FrontendStack,
  signal?: AbortSignal,
): Promise<{ dir: string; baseDepsHash: string; basePkgNames: Set<string> }> {
  const stackKey =
    frontendStack === 'vue-ts'
      ? 'vue-ts'
      : frontendStack === 'html'
        ? 'html'
        : 'react-ts';
  const baseDir = path.join(getSandboxCacheDir(), `base-${stackKey}`);
  const basePkg = getBaseTemplatePackageJson(
    stackKey === 'vue-ts' ? 'vue-ts' : stackKey === 'html' ? 'html' : 'react-ts',
    `base-${stackKey}`,
  ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
  const basePkgNames = new Set([
    ...Object.keys(basePkg.dependencies ?? {}),
    ...Object.keys(basePkg.devDependencies ?? {}),
  ]);
  const pkgPath = path.join(baseDir, 'package.json');
  const markerPath = path.join(baseDir, 'node_modules', DEPS_HASH_FILENAME);

  fs.mkdirSync(baseDir, { recursive: true });
  const expectedPkgStr = `${JSON.stringify(basePkg, null, 2)}\n`;
  if (!fs.existsSync(pkgPath) || fs.readFileSync(pkgPath, 'utf8') !== expectedPkgStr) {
    fs.writeFileSync(pkgPath, expectedPkgStr, 'utf8');
  }
  const baseDepsHash = computeDepsHash(pkgPath);

  if (
    fs.existsSync(markerPath) &&
    fs.readFileSync(markerPath, 'utf8').trim() === baseDepsHash
  ) {
    return { dir: baseDir, baseDepsHash, basePkgNames };
  }

  const existing = baseTemplateLocks.get(stackKey);
  if (existing) {
    await existing;
    return { dir: baseDir, baseDepsHash, basePkgNames };
  }

  const installPromise = (async () => {
    try {
      await runNpmInstall(baseDir, [], undefined, signal);
      fs.mkdirSync(path.join(baseDir, 'node_modules'), { recursive: true });
      fs.writeFileSync(markerPath, baseDepsHash, 'utf8');
      return baseDir;
    } finally {
      baseTemplateLocks.delete(stackKey);
    }
  })();

  baseTemplateLocks.set(stackKey, installPromise);
  await installPromise;
  return { dir: baseDir, baseDepsHash, basePkgNames };
}

async function execShellCommandLocal(
  workDir: string,
  command: string,
  options?: SandboxExecOptions,
): Promise<WorkspaceSandboxExecResult> {
  const checked = validateSandboxCommand(command);
  if (!checked.ok) {
    return {
      exitCode: 126,
      stdout: '',
      stderr: `命令被安全策略拒绝：${checked.reason}`,
      durationMs: 0,
      timedOut: false,
      command,
    };
  }

  const cwd = resolveSafeWorkspaceCwd(workDir, options?.cwdSubdir);
  const timeoutMs = Math.max(
    1000,
    Math.min(MAX_EXEC_TIMEOUT_MS, options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS),
  );
  const startedAt = Date.now();
  const npmCacheDir = path.join(getSandboxCacheDir(), 'npm-cache');
  fs.mkdirSync(npmCacheDir, { recursive: true });
  const env = buildSafeSandboxEnv({
    npm_config_cache: npmCacheDir,
    ...(options?.env ?? {}),
  });

  return new Promise<WorkspaceSandboxExecResult>((resolve) => {
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn('cmd.exe', ['/d', '/s', '/c', `"${checked.command}"`], {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: true,
        })
      : spawn('/bin/sh', ['-c', checked.command], {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const onAbort = () => {
      killProcessTree(child);
    };
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 48_000) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 48_000) stderr += chunk.toString('utf8');
    });

    child.once('error', (err) => {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: 1,
        stdout: truncateExecOutput(stdout),
        stderr: truncateExecOutput(`${stderr}\n${err.message}`.trim()),
        durationMs: Date.now() - startedAt,
        timedOut,
        command: checked.command,
      });
    });

    child.once('exit', (code) => {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: timedOut ? 124 : (code ?? 1),
        stdout: truncateExecOutput(stdout),
        stderr: truncateExecOutput(
          timedOut ? `${stderr}\n[命令执行超时：${Math.round(timeoutMs / 1000)}s]`.trim() : stderr,
        ),
        durationMs: Date.now() - startedAt,
        timedOut,
        command: checked.command,
      });
    });
  });
}

function execBinaryDirect(
  cwd: string,
  bin: string,
  args: string[],
  options?: { timeoutMs?: number; signal?: AbortSignal; env?: Record<string, string> },
): Promise<WorkspaceSandboxExecResult> {
  const timeoutMs = Math.max(
    1000,
    Math.min(MAX_EXEC_TIMEOUT_MS, options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS),
  );
  const startedAt = Date.now();
  const env = buildSafeSandboxEnv(options?.env);
  const command = `${bin} ${args.join(' ')}`;

  return new Promise<WorkspaceSandboxExecResult>((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const onAbort = () => killProcessTree(child);
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 48_000) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 48_000) stderr += chunk.toString('utf8');
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: 1,
        stdout: truncateExecOutput(stdout),
        stderr: truncateExecOutput(`${stderr}\n${err.message}`.trim()),
        durationMs: Date.now() - startedAt,
        timedOut,
        command,
      });
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: timedOut ? 124 : (code ?? 1),
        stdout: truncateExecOutput(stdout),
        stderr: truncateExecOutput(
          timedOut ? `${stderr}\n[执行超时：${Math.round(timeoutMs / 1000)}s]`.trim() : stderr,
        ),
        durationMs: Date.now() - startedAt,
        timedOut,
        command,
      });
    });
  });
}

class LocalProcessSandboxProvider implements SandboxProvider {
  readonly kind: WorkspaceSandboxProviderKind = 'local';

  isAvailable(): boolean {
    return true;
  }

  async execInWorkspace(
    workDir: string,
    _sessionId: string,
    command: string,
    options?: SandboxExecOptions,
  ): Promise<WorkspaceSandboxExecResult> {
    return execShellCommandLocal(workDir, command, options);
  }

  async startDevProcesses(params: {
    sessionId: string;
    workDir: string;
    frontendDir: string;
    backendDir: string | null;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    vitePort: number;
    backendPort: number | null;
    basePath?: string;
    onLog: (entry: WorkspaceSandboxLogEntry) => void;
  }): Promise<{
    stop: () => Promise<void>;
    isBackendAlive: () => boolean;
    isViteAlive: () => boolean;
  }> {
    let backendProc: ChildProcess | null = null;
    let backendAlive = false;
    let viteProc: ChildProcess | null = null;
    let viteAlive = false;

    const emitLines = (
      source: WorkspaceSandboxLogEntry['source'],
      stream: WorkspaceSandboxLogEntry['stream'],
      raw: string,
    ) => {
      for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
        const trimmed = line.trimEnd();
        if (!trimmed) continue;
        params.onLog({ ts: Date.now(), stream, source, text: trimmed.slice(0, 600) });
      }
    };

    // 1. 若有真实后端目录，先按需装包并启动后端服务
    if (params.backendDir && params.backendPort && params.backendStack !== 'none') {
      const bPortStr = String(params.backendPort);
      const userEnv = readWorkspaceEnvRecord(params.workDir);
      delete userEnv.PORT;
      delete userEnv.HOST;
      const bEnv = buildSafeSandboxEnv({
        ...userEnv,
        PORT: bPortStr,
        HOST: '127.0.0.1',
      });

      if (params.backendStack === 'node-ts') {
        const pkgPath = path.join(params.backendDir, 'package.json');
        const nmPath = path.join(params.backendDir, 'node_modules');
        if (fs.existsSync(pkgPath) && !fs.existsSync(nmPath)) {
          emitLines('backend', 'system', '正在安装 Node 后端依赖...');
          await runNpmInstall(params.backendDir, [], (s, st) => emitLines('backend', st, s));
        }
        const candidates = ['src/index.ts', 'src/index.mjs', 'src/index.js', 'index.ts', 'index.js'];
        const entry = candidates.find((c) => fs.existsSync(path.join(params.backendDir!, c))) ?? 'src/index.ts';
        const isPlainJs = entry.endsWith('.js') || entry.endsWith('.mjs');
        const localTsx = path.join(params.backendDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
        if (isPlainJs) {
          backendProc = spawn(process.execPath, [entry], {
            cwd: params.backendDir,
            env: bEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
        } else if (fs.existsSync(localTsx)) {
          backendProc = spawn(process.execPath, [localTsx, entry], {
            cwd: params.backendDir,
            env: bEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
        } else {
          const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
          backendProc = spawn(npxCmd, ['-y', 'tsx', entry], {
            cwd: params.backendDir,
            env: bEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            shell: process.platform === 'win32',
          });
        }
      } else if (params.backendStack === 'python-fastapi') {
        const pyCmd = checkCmd('python', ['--version']) ? 'python' : 'python3';
        const reqPath = path.join(params.backendDir, 'requirements.txt');
        const pipMarker = path.join(params.backendDir, '.snapbuild-pip-installed');
        if (fs.existsSync(reqPath) && !fs.existsSync(pipMarker)) {
          emitLines('backend', 'system', '正在安装 Python FastAPI 依赖...');
          await execShellCommandLocal(params.backendDir, `${pyCmd} -m pip install -q -r requirements.txt`);
          fs.writeFileSync(pipMarker, '1', 'utf8');
        }
        backendProc = spawn(
          pyCmd,
          ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', bPortStr],
          {
            cwd: params.backendDir,
            env: bEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          },
        );
      } else if (params.backendStack === 'go-gin') {
        if (fs.existsSync(path.join(params.backendDir, 'go.mod'))) {
          emitLines('backend', 'system', '正在准备 Go 模块依赖...');
          await execShellCommandLocal(params.backendDir, 'go mod download');
        }
        backendProc = spawn('go', ['run', '.'], {
          cwd: params.backendDir,
          env: bEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
      }

      if (backendProc) {
        backendAlive = true;
        backendProc.stdout?.on('data', (c: Buffer) => emitLines('backend', 'stdout', c.toString('utf8')));
        backendProc.stderr?.on('data', (c: Buffer) => emitLines('backend', 'stderr', c.toString('utf8')));
        backendProc.once('exit', (code) => {
          backendAlive = false;
          emitLines('backend', 'system', `后端进程已退出 (code=${code ?? 'null'})`);
        });
        const ready = await waitForPortOpen(params.backendPort, BACKEND_STARTUP_TIMEOUT_MS);
        if (ready) {
          emitLines('backend', 'system', `真实后端已监听 127.0.0.1:${params.backendPort}`);
        } else {
          emitLines('backend', 'stderr', `后端在 ${BACKEND_STARTUP_TIMEOUT_MS / 1000}s 内未监听端口 ${params.backendPort}`);
        }
      }
    }

    // 2. 启动真实 Vite Dev Server（通过 node 直接调用工作区本地 vite.js，零跨平台 shell 差异）
    const viteBin = path.join(params.frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!fs.existsSync(viteBin)) {
      throw new Error(`工作区未找到 Vite 可执行入口：${viteBin}`);
    }

    const normalizedBase = params.basePath
      ? params.basePath.endsWith('/')
        ? params.basePath
        : `${params.basePath}/`
      : '/';
    const fontsDir = resolveLocalSandboxFontsDir();
    const viteEnv = buildSafeSandboxEnv({
      SNAPBUILD_BASE_PATH: normalizedBase,
      ...(fontsDir ? { SNAPBUILD_FONTS_DIR: fontsDir } : {}),
      ...(params.backendPort ? { SNAPBUILD_API_TARGET: `http://127.0.0.1:${params.backendPort}` } : {}),
    });

    // 通过 CLI --base 强制指定公共前缀（Vite 合并优先级高于 vite.config.ts），
    // 确保即便模型或用户自定义了不含 base 的 vite.config.ts，/@vite/client、/@react-refresh 与 /src/main.tsx 也始终带正确预览前缀。
    viteProc = spawn(
      process.execPath,
      [
        viteBin,
        '--host',
        '127.0.0.1',
        '--port',
        String(params.vitePort),
        '--strictPort',
        '--base',
        normalizedBase,
      ],
      {
        cwd: params.frontendDir,
        env: viteEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    const recentViteStderr: string[] = [];
    let viteExitCode: number | null = null;
    viteAlive = true;
    viteProc.stdout?.on('data', (c: Buffer) => emitLines('vite', 'stdout', c.toString('utf8')));
    viteProc.stderr?.on('data', (c: Buffer) => {
      const raw = c.toString('utf8');
      emitLines('vite', 'stderr', raw);
      for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
        const trimmed = line.trim();
        if (trimmed) {
          recentViteStderr.push(trimmed.slice(0, 240));
          if (recentViteStderr.length > 10) recentViteStderr.shift();
        }
      }
    });
    viteProc.once('exit', (code) => {
      viteAlive = false;
      viteExitCode = code;
      emitLines('vite', 'system', `Vite Dev Server 已退出 (code=${code ?? 'null'})`);
    });

    const viteReady = await waitForHttpReady({
      port: params.vitePort,
      basePath: params.basePath || '/',
      timeoutMs: VITE_STARTUP_TIMEOUT_MS,
      isAlive: () => viteAlive,
      getFailureDetail: () => {
        const tail = recentViteStderr.slice(-4).join(' | ');
        return tail
          ? `exit=${viteExitCode ?? 'null'}: ${tail}`
          : `exit=${viteExitCode ?? 'null'}`;
      },
    });
    if (!viteReady.ok) {
      killProcessTree(viteProc);
      killProcessTree(backendProc);
      viteAlive = false;
      backendAlive = false;
      const detail = viteReady.reason ? `（${viteReady.reason.slice(0, 260)}）` : '';
      throw new Error(
        viteReady.exitedEarly
          ? `Vite Dev Server 启动后提前退出${detail}`
          : `Vite Dev Server 在 ${VITE_STARTUP_TIMEOUT_MS / 1000}s 内未就绪${detail}`,
      );
    }

    return {
      stop: async () => {
        killProcessTree(viteProc);
        killProcessTree(backendProc);
        viteAlive = false;
        backendAlive = false;
      },
      isBackendAlive: () => backendAlive,
      isViteAlive: () => viteAlive,
    };
  }
}

class DockerSandboxProvider implements SandboxProvider {
  readonly kind: WorkspaceSandboxProviderKind = 'docker';
  private readonly image =
    process.env.SNAPBUILD_SANDBOX_DOCKER_IMAGE?.trim() || DEFAULT_SANDBOX_DOCKER_IMAGE;
  private readonly containersBySession = new Map<string, string>();

  isAvailable(): boolean {
    if (!checkCmd('docker', ['info'])) return false;
    return checkCmd('docker', ['image', 'inspect', this.image]);
  }

  private containerNameFor(sessionId: string): string {
    const hash = crypto.createHash('sha1').update(sessionId).digest('hex').slice(0, 12);
    return `snapbuild-ws-${hash}`;
  }

  async execInWorkspace(
    workDir: string,
    sessionId: string,
    command: string,
    options?: SandboxExecOptions,
  ): Promise<WorkspaceSandboxExecResult> {
    const checked = validateSandboxCommand(command);
    if (!checked.ok) {
      return {
        exitCode: 126,
        stdout: '',
        stderr: `命令被安全策略拒绝：${checked.reason}`,
        durationMs: 0,
        timedOut: false,
        command,
      };
    }

    const containerName = this.containersBySession.get(sessionId);
    const timeoutMs = Math.max(
      1000,
      Math.min(MAX_EXEC_TIMEOUT_MS, options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS),
    );
    const startedAt = Date.now();
    const relSubdir = options?.cwdSubdir
      ? path
          .relative(path.resolve(workDir), resolveSafeWorkspaceCwd(workDir, options.cwdSubdir))
          .replace(/\\/g, '/')
      : '';
    const containerWorkdir = relSubdir ? `/workspace/${relSubdir}` : '/workspace';
    const userAndEnvArgs = buildDockerUserAndEnvArgs({
      npmRegistry: getConfiguredRegistries()[0],
    });

    const dockerArgs = containerName
      ? ['exec', ...userAndEnvArgs, '-w', containerWorkdir, containerName, 'sh', '-c', checked.command]
      : [
          'run',
          '--rm',
          '--memory=512m',
          '--cpus=1',
          '--pids-limit=128',
          '--cap-drop=ALL',
          ...userAndEnvArgs,
          '-v',
          `${path.resolve(workDir)}:/workspace`,
          '-w',
          containerWorkdir,
          this.image,
          'sh',
          '-c',
          checked.command,
        ];

    return new Promise<WorkspaceSandboxExecResult>((resolve) => {
      const child = spawn('docker', dockerArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
      }, timeoutMs);

      child.stdout?.on('data', (c: Buffer) => {
        if (stdout.length < 48_000) stdout += c.toString('utf8');
      });
      child.stderr?.on('data', (c: Buffer) => {
        if (stderr.length < 48_000) stderr += c.toString('utf8');
      });
      child.once('error', (err) => {
        clearTimeout(timer);
        resolve({
          exitCode: 1,
          stdout: truncateExecOutput(stdout),
          stderr: truncateExecOutput(err.message),
          durationMs: Date.now() - startedAt,
          timedOut,
          command: checked.command,
        });
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve({
          exitCode: timedOut ? 124 : (code ?? 1),
          stdout: truncateExecOutput(stdout),
          stderr: truncateExecOutput(stderr),
          durationMs: Date.now() - startedAt,
          timedOut,
          command: checked.command,
        });
      });
    });
  }

  async startDevProcesses(params: {
    sessionId: string;
    workDir: string;
    frontendDir: string;
    backendDir: string | null;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    vitePort: number;
    backendPort: number | null;
    basePath?: string;
    onLog: (entry: WorkspaceSandboxLogEntry) => void;
  }): Promise<{
    stop: () => Promise<void>;
    isBackendAlive: () => boolean;
    isViteAlive: () => boolean;
  }> {
    const containerName = this.containerNameFor(params.sessionId);
    try {
      execFileSync('docker', ['rm', '-f', containerName], {
        stdio: 'ignore',
        timeout: 5000,
        windowsHide: true,
      });
    } catch {
      // ignore
    }

    const feRel = path.relative(params.workDir, params.frontendDir).replace(/\\/g, '/');
    const feContainerDir = feRel ? `/workspace/${feRel}` : '/workspace';
    const hasNodeBackend = params.backendDir && params.backendPort && params.backendStack === 'node-ts';
    const apiEnvArgs = hasNodeBackend
      ? ['-e', `SNAPBUILD_API_TARGET=http://127.0.0.1:${params.backendPort}`]
      : [];
    const normalizedBase = params.basePath
      ? params.basePath.endsWith('/')
        ? params.basePath
        : `${params.basePath}/`
      : '/';
    const fontsDir = resolveLocalSandboxFontsDir();
    const fontsDockerArgs = fontsDir
      ? [
          '-v',
          `${path.resolve(fontsDir)}:/snapbuild-fonts:ro`,
          '-e',
          'SNAPBUILD_FONTS_DIR=/snapbuild-fonts',
        ]
      : [];
    const userAndEnvArgs = buildDockerUserAndEnvArgs({
      npmRegistry: getConfiguredRegistries()[0],
    });
    const workspaceUserEnvArgs: string[] = [];
    for (const [k, v] of Object.entries(readWorkspaceEnvRecord(params.workDir))) {
      if (
        k === 'PORT' ||
        k === 'HOST' ||
        k === 'HOME' ||
        k === 'PATH' ||
        k.startsWith('SNAPBUILD_') ||
        k.toLowerCase().startsWith('npm_config_')
      ) {
        continue;
      }
      workspaceUserEnvArgs.push('-e', `${k}=${v}`);
    }
    // CLI --base "$SNAPBUILD_BASE_PATH" 优先级高于用户自定义 vite.config.ts 中的 base 配置
    const viteBootCmd = `([ -f node_modules/vite/bin/vite.js ] && exec node node_modules/vite/bin/vite.js --host 0.0.0.0 --port ${params.vitePort} --strictPort --base "$SNAPBUILD_BASE_PATH" || exec npx vite --host 0.0.0.0 --port ${params.vitePort} --strictPort --base "$SNAPBUILD_BASE_PATH")`;
    const startupCmd = hasNodeBackend
      ? `cd /workspace/backend && ([ -d node_modules ] || npm install --no-audit --no-fund --legacy-peer-deps) && PORT=${params.backendPort} npx -y tsx src/index.ts & cd ${feContainerDir} && ([ -d node_modules ] || npm install --no-audit --no-fund --legacy-peer-deps) && ${viteBootCmd}`
      : `cd ${feContainerDir} && ([ -d node_modules ] || npm install --no-audit --no-fund --legacy-peer-deps) && ${viteBootCmd}`;

    const proc = spawn(
      'docker',
      [
        'run',
        '--rm',
        '--name',
        containerName,
        '--memory=512m',
        '--cpus=1',
        '--pids-limit=128',
        '--cap-drop=ALL',
        ...userAndEnvArgs,
        '-p',
        `127.0.0.1:${params.vitePort}:${params.vitePort}`,
        '-e',
        `SNAPBUILD_BASE_PATH=${normalizedBase}`,
        ...fontsDockerArgs,
        ...apiEnvArgs,
        ...workspaceUserEnvArgs,
        '-v',
        `${path.resolve(params.workDir)}:/workspace`,
        '-w',
        '/workspace',
        this.image,
        'sh',
        '-c',
        startupCmd,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    this.containersBySession.set(params.sessionId, containerName);
    let alive = true;
    let exitCode: number | null = null;
    const recentStderr: string[] = [];
    const emit = (stream: 'stdout' | 'stderr' | 'system', raw: string) => {
      for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
        const trimmed = line.trimEnd();
        if (!trimmed) continue;
        if (stream === 'stderr') {
          recentStderr.push(trimmed.trim().slice(0, 260));
          if (recentStderr.length > 12) recentStderr.shift();
        }
        params.onLog({ ts: Date.now(), stream, source: 'vite', text: trimmed.slice(0, 600) });
      }
    };
    proc.stdout?.on('data', (c: Buffer) => emit('stdout', c.toString('utf8')));
    proc.stderr?.on('data', (c: Buffer) => emit('stderr', c.toString('utf8')));
    proc.once('exit', (code) => {
      alive = false;
      exitCode = code;
      this.containersBySession.delete(params.sessionId);
      emit('system', `Docker 容器已退出 (code=${code ?? 'null'})`);
    });

    const ready = await waitForHttpReady({
      port: params.vitePort,
      basePath: params.basePath || '/',
      timeoutMs: VITE_STARTUP_TIMEOUT_MS + 15_000,
      isAlive: () => alive,
      getFailureDetail: () => {
        const tail = recentStderr.slice(-4).join(' | ');
        return tail ? `exit=${exitCode ?? 'null'}: ${tail}` : `exit=${exitCode ?? 'null'}`;
      },
    });
    if (!ready.ok) {
      alive = false;
      this.containersBySession.delete(params.sessionId);
      try {
        execFileSync('docker', ['rm', '-f', containerName], {
          stdio: 'ignore',
          timeout: 5000,
          windowsHide: true,
        });
      } catch {
        // ignore
      }
      killProcessTree(proc);
      const detail = ready.reason ? `（${ready.reason.slice(0, 320)}）` : '';
      throw new Error(
        ready.exitedEarly
          ? `Docker Vite 容器提前退出${detail}`
          : `Docker Vite 容器在超时窗口内未响应 HTTP 请求（端口 ${params.vitePort}）${detail}`,
      );
    }

    return {
      stop: async () => {
        alive = false;
        this.containersBySession.delete(params.sessionId);
        try {
          execFileSync('docker', ['rm', '-f', containerName], {
            stdio: 'ignore',
            timeout: 5000,
            windowsHide: true,
          });
        } catch {
          // ignore
        }
        killProcessTree(proc);
      },
      isBackendAlive: () => Boolean(hasNodeBackend && alive),
      isViteAlive: () => alive,
    };
  }
}

const NPM_PACKAGE_SPEC_RE = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}(?:@[a-zA-Z0-9*^~.=<>|-]{1,32})?$/;

export function validateNpmPackageSpecifiers(rawPackages: unknown): {
  ok: true;
  packages: string[];
} | {
  ok: false;
  reason: string;
} {
  if (!Array.isArray(rawPackages) || rawPackages.length === 0) {
    return { ok: false, reason: 'packages 必须为非空字符串数组，例如 ["three", "@types/three"]' };
  }
  if (rawPackages.length > 20) {
    return { ok: false, reason: '单次最多安装 20 个依赖包' };
  }
  const dedup = new Set<string>();
  const out: string[] = [];
  for (const raw of rawPackages) {
    if (typeof raw !== 'string') {
      return { ok: false, reason: '每个包名都必须为字符串' };
    }
    const spec = raw.trim();
    if (!spec || spec.startsWith('-') || spec.includes('..') || !NPM_PACKAGE_SPEC_RE.test(spec)) {
      return {
        ok: false,
        reason: `非法的 npm 包名格式：${spec || '(空)'}（仅允许标准包名或带版本号如 three@0.170.0、@types/three）`,
      };
    }
    if (!dedup.has(spec)) {
      dedup.add(spec);
      out.push(spec);
    }
  }
  return { ok: true, packages: out };
}

export function formatRunCommandShellHint(
  providerKind: WorkspaceSandboxProviderKind,
  platform: NodeJS.Platform = process.platform,
): string {
  const toolReminder =
    '安装 npm 依赖优先调用 install_packages，查目录/读文件优先调用 list_files / read_file / search_files。';
  if (providerKind === 'docker') {
    return `当前命令在 Linux Docker 容器（/bin/sh -c）中执行，请使用标准 POSIX Shell 语法（如 ls、mkdir -p、curl -sL）。${toolReminder}`;
  }
  if (platform === 'win32') {
    return `当前命令在 Windows cmd.exe（/d /s /c）中执行，请勿使用 ls、rm、mkdir -p、Get-ChildItem 等 Linux 或 PowerShell 语法；${toolReminder}`;
  }
  return `当前命令在 POSIX Shell（/bin/sh -c）中执行，可使用标准 Shell 语法。${toolReminder}`;
}

/**
 * 统一真实工作区沙箱引擎（v0.26.0）：
 * - 每会话持久化独立磁盘目录 `data/workspaces/<sessionId>/`；
 * - 可插拔 `SandboxProvider`（Docker 容器 / 本机隔离进程 / 预留云沙箱）；
 * - 统一驱动真实 Vite Dev Server、真实后端服务（Vite /api 代理）、真实 `tsc --noEmit` + `vite build` 校验、
 *   受控 `bash` 命令执行、流式 HTTP + WebSocket HMR 反向代理与公开分享静态打包。
 */
export class WorkspaceSandboxManager {
  private readonly instances = new Map<string, ManagedWorkspaceSandbox>();
  /**
   * 每个会话最近一次草稿热同步写入过的路径（含被草稿删除的路径）。
   * 下一次同步以「当前剩余草稿」为完整覆盖集，消失的路径恢复为基准版本状态，
   * 从而统一处理修改、新建、删除、重命名及其撤销。
   */
  private readonly liveDraftOverlays = new Map<string, Set<string>>();
  /** 每个会话最近一次已接受的草稿同步序号（按客户端实例区分，刷新页面后序号可重新开始）。 */
  private readonly liveDraftSeq = new Map<string, { clientId: string; seq: number }>();
  /** 工作区被版本快照整体重写的代数；草稿请求携带旧代数时视为过期写入并丢弃。 */
  private readonly workspaceEpochs = new Map<string, number>();
  private draftRestoreInProgress = false;
  private readonly localProvider = new LocalProcessSandboxProvider();
  private readonly dockerProvider = new DockerSandboxProvider();
  private cleanupTimer: NodeJS.Timeout | null = null;
  private capCache: {
    ts: number;
    docker: boolean;
    node: boolean;
    python: boolean;
    go: boolean;
  } | null = null;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      void this.evictExpired();
    }, 60_000);
    this.cleanupTimer.unref();
  }

  getEngineMode(): WorkspaceSandboxEngineMode {
    const raw = (process.env.SNAPBUILD_SANDBOX_ENGINE ?? 'workspace').trim().toLowerCase();
    return raw === 'legacy' ? 'legacy' : 'workspace';
  }

  private getMaxWorkspaces(): number {
    const n = Number(process.env.SNAPBUILD_MAX_SANDBOXES ?? DEFAULT_MAX_WORKSPACES);
    return Number.isFinite(n) && n >= 1 ? Math.min(32, Math.floor(n)) : DEFAULT_MAX_WORKSPACES;
  }

  private probeTools(): { docker: boolean; node: boolean; python: boolean; go: boolean } {
    const now = Date.now();
    if (this.capCache && now - this.capCache.ts < 60_000) {
      return this.capCache;
    }
    const docker = this.dockerProvider.isAvailable();
    const node = checkCmd(process.execPath, ['--version']);
    const python = checkCmd('python', ['--version']) || checkCmd('python3', ['--version']);
    const go = checkCmd('go', ['version']);
    this.capCache = { ts: now, docker, node, python, go };
    return this.capCache;
  }

  resolveProvider(): SandboxProvider {
    const forced = (process.env.SNAPBUILD_SANDBOX_PROVIDER ?? 'auto').trim().toLowerCase();
    if (forced === 'docker') {
      if (this.dockerProvider.isAvailable()) return this.dockerProvider;
      throw new AppError(
        503,
        'DOCKER_SANDBOX_UNAVAILABLE',
        '已强制指定 Docker 沙箱但宿主机未检测到 Docker 引擎或基础镜像',
      );
    }
    if (forced === 'local') {
      return this.localProvider;
    }
    // auto 模式：Linux 生产宿主机优先使用 Docker 容器隔离；Windows/macOS 本机开发使用本地隔离进程避免跨 OS 二进制与 9p 挂载瓶颈
    if (process.platform === 'linux' && this.dockerProvider.isAvailable()) {
      return this.dockerProvider;
    }
    return this.localProvider;
  }

  getRunCommandShellHint(): string {
    let providerKind: WorkspaceSandboxProviderKind = 'local';
    try {
      providerKind = this.resolveProvider().kind;
    } catch {
      providerKind = 'local';
    }
    return formatRunCommandShellHint(providerKind, process.platform);
  }

  getCapabilities(): WorkspaceSandboxCapabilities {
    const tools = this.probeTools();
    let preferredProvider: WorkspaceSandboxProviderKind = 'local';
    try {
      preferredProvider = this.resolveProvider().kind;
    } catch {
      preferredProvider = 'local';
    }
    return {
      engineMode: this.getEngineMode(),
      preferredProvider,
      dockerAvailable: tools.docker,
      nodeAvailable: tools.node,
      pythonAvailable: tools.python,
      goAvailable: tools.go,
      activeWorkspaces: this.instances.size,
      maxWorkspaces: this.getMaxWorkspaces(),
    };
  }

  getSessionWorkDir(sessionId: string): string {
    const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    if (!safeId) throw new AppError(400, 'INVALID_SESSION_ID', '无效的会话 ID');
    const dir = path.join(getWorkspacesDir(), safeId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private pushLog(inst: ManagedWorkspaceSandbox, entry: WorkspaceSandboxLogEntry): void {
    inst.logs.push(entry);
    if (inst.logs.length > MAX_LOG_ENTRIES) {
      inst.logs.splice(0, inst.logs.length - MAX_LOG_ENTRIES);
    }
    try {
      const logPath = path.join(inst.workDir, DEV_LOG_REL_PATH);
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      const ts = new Date(entry.ts).toISOString();
      const line = `[${ts}] [${entry.source}/${entry.stream}] ${entry.text}\n`;
      if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_DEV_LOG_BYTES) {
        const tail = fs.readFileSync(logPath, 'utf8').slice(-Math.floor(MAX_DEV_LOG_BYTES / 2));
        fs.writeFileSync(logPath, tail + line, 'utf8');
      } else {
        fs.appendFileSync(logPath, line, 'utf8');
      }
    } catch {
      // 日志落盘失败不影响主流程
    }
  }

  /**
   * 扫描源码中引用的 `/__snap_asset__/<id>/<sig>.<ext>` 签名图片并按需物化至工作区 `public/__snap_asset__/`，
   * 使无头 Chrome 直连 Vite（inspect_preview）、Docker 容器内预览与根路径子域均可零反代直接加载原图。
   */
  private materializeReferencedVirtualAssets(
    frontendDir: string,
    contents: Iterable<string>,
    db?: DatabaseSync,
  ): void {
    const refs = new Map<string, { id: string; tokenExt: string }>();
    for (const content of contents) {
      if (!content || !content.includes('/__snap_asset__/')) continue;
      VIRTUAL_ASSET_URL_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = VIRTUAL_ASSET_URL_RE.exec(content)) !== null) {
        const id = match[1];
        const tokenExt = match[2];
        const key = `${id}/${tokenExt}`;
        if (!refs.has(key)) {
          refs.set(key, { id, tokenExt });
        }
      }
    }
    if (refs.size === 0) return;

    let resolvedDb: DatabaseSync;
    try {
      resolvedDb = db ?? getDb();
    } catch {
      return;
    }

    const publicAssetsRoot = path.join(frontendDir, 'public', '__snap_asset__');
    for (const { id, tokenExt } of refs.values()) {
      const dest = path.resolve(publicAssetsRoot, id, tokenExt);
      if (!isPathInsideDir(dest, publicAssetsRoot)) continue;
      if (fs.existsSync(dest)) continue;
      try {
        const asset = readSignedPublicImageAsset(resolvedDb, id, tokenExt);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, asset.buffer);
      } catch {
        // 忽略无效签名或缺失附件，交由运行时按 403/404 处理
      }
    }
  }

  /**
   * 实时同步前端工作台未保存草稿（设计直调、Theme Studio、代码编辑器）到运行中的 Vite 工作区磁盘，
   * 触发毫秒级 Vite HMR；当用户放弃草稿时（restoreBaseVersion=true）一键恢复基准版本文件。
   */
  getWorkspaceEpoch(sessionId: string): number {
    return this.workspaceEpochs.get(sessionId) ?? 0;
  }

  private bumpWorkspaceEpoch(sessionId: string): void {
    this.workspaceEpochs.set(sessionId, this.getWorkspaceEpoch(sessionId) + 1);
    this.liveDraftOverlays.delete(sessionId);
  }

  syncDraftFilesToLiveWorkspace(params: {
    db: DatabaseSync;
    sessionId: string;
    ownerId: string;
    versionId?: string | null;
    files?: Record<string, string>;
    deletedPaths?: string[];
    restoreBaseVersion?: boolean;
    syncSeq?: number;
    syncClientId?: string;
    workspaceEpoch?: number;
  }): SyncWorkspaceDraftsResponse {
    const session = getSession(params.db, params.sessionId, params.ownerId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或无访问权限');
    }

    const inst = this.instances.get(params.sessionId);
    if (inst && inst.ownerId === params.ownerId) {
      inst.lastAccessAt = Date.now();
      inst.expiresAt = inst.lastAccessAt + SANDBOX_IDLE_TTL_MS;
    }

    const currentEpoch = this.getWorkspaceEpoch(params.sessionId);
    const staleEpoch =
      typeof params.workspaceEpoch === 'number' && params.workspaceEpoch !== currentEpoch;
    const clientId = typeof params.syncClientId === 'string' ? params.syncClientId : '';
    const seqState = this.liveDraftSeq.get(params.sessionId);
    const staleSeq =
      typeof params.syncSeq === 'number' &&
      Boolean(clientId) &&
      seqState !== undefined &&
      seqState.clientId === clientId &&
      params.syncSeq <= seqState.seq;
    if (staleEpoch || staleSeq) {
      return {
        ok: true,
        appliedCount: 0,
        deletedCount: 0,
        restored: false,
        skipped: true,
        workspaceEpoch: currentEpoch,
      };
    }
    if (typeof params.syncSeq === 'number' && clientId) {
      this.liveDraftSeq.set(params.sessionId, { clientId, seq: params.syncSeq });
    }

    if (params.restoreBaseVersion) {
      const targetVerId = params.versionId || session.activeVersionId;
      if (!targetVerId) {
        return { ok: true, appliedCount: 0, deletedCount: 0, restored: true };
      }
      const ver = getVersion(params.db, session.id, targetVerId);
      if (!ver) {
        throw new AppError(404, 'VERSION_NOT_FOUND', '指定基准版本不存在');
      }
      const rows = getVersionFiles(params.db, ver.id);
      this.draftRestoreInProgress = true;
      try {
      this.syncWorkspaceFromFiles({
        sessionId: params.sessionId,
        files: new Map(rows.map((r) => [r.path, r.content])),
        frontendStack: ver.frontendStack,
        backendStack: ver.backendStack,
        entryFile: ver.entryFile,
        title: session.title,
        pruneRemovedSources: true,
        db: params.db,
      });
      } finally {
        this.draftRestoreInProgress = false;
      }
      this.liveDraftOverlays.delete(params.sessionId);
      return {
        ok: true,
        appliedCount: rows.length,
        deletedCount: 0,
        restored: true,
        workspaceEpoch: this.getWorkspaceEpoch(params.sessionId),
      };
    }

    const workDir = this.getSessionWorkDir(params.sessionId);
    let appliedCount = 0;
    let deletedCount = 0;

    const normalizeDraftRel = (rawPath: string): string | null => {
      try {
        const cleanRel = sanitizeFilePath(rawPath);
        const dest = path.resolve(workDir, cleanRel);
        if (!isPathInsideDir(dest, workDir)) return null;
        return cleanRel;
      } catch {
        return null;
      }
    };

    const nextOverlay = new Set<string>();
    const incomingFiles = new Map<string, string>();
    for (const [rawPath, content] of Object.entries(params.files ?? {})) {
      if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
        continue;
      }
      const cleanRel = normalizeDraftRel(rawPath);
      if (!cleanRel) continue;
      incomingFiles.set(cleanRel, content);
      nextOverlay.add(cleanRel);
    }
    const incomingDeleted = new Set<string>();
    for (const rawPath of params.deletedPaths ?? []) {
      const cleanRel = normalizeDraftRel(rawPath);
      if (!cleanRel) continue;
      incomingDeleted.add(cleanRel);
      nextOverlay.add(cleanRel);
    }

    const previousOverlay = this.liveDraftOverlays.get(params.sessionId);
    if (previousOverlay && previousOverlay.size > 0) {
      const targetVerId = params.versionId || session.activeVersionId;
      const ver = targetVerId ? getVersion(params.db, session.id, targetVerId) : null;
      if (ver) {
        const baseFiles = new Map<string, string>();
        for (const row of getVersionFiles(params.db, ver.id)) {
          try {
            baseFiles.set(sanitizeFilePath(row.path), row.content);
          } catch {
            // 忽略无法规范化的历史路径
          }
        }
        for (const prevPath of previousOverlay) {
          if (nextOverlay.has(prevPath)) continue;
          const dest = path.resolve(workDir, prevPath);
          if (!isPathInsideDir(dest, workDir)) continue;
          if (baseFiles.has(prevPath)) {
            const baseContent = baseFiles.get(prevPath)!;
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            const prev =
              fs.existsSync(dest) && fs.statSync(dest).isFile() ? fs.readFileSync(dest, 'utf8') : null;
            if (prev !== baseContent) {
              fs.writeFileSync(dest, baseContent, 'utf8');
              appliedCount++;
            }
            if (baseContent.includes('/__snap_asset__/')) {
              const feDir = prevPath.startsWith('frontend/') ? path.join(workDir, 'frontend') : workDir;
              this.materializeReferencedVirtualAssets(feDir, [baseContent], params.db);
            }
          } else {
            try {
              if (fs.existsSync(dest) && fs.statSync(dest).isFile()) {
                fs.unlinkSync(dest);
                deletedCount++;
              }
            } catch {
              // ignore
            }
          }
        }
      }
    }

    for (const [cleanRel, content] of incomingFiles) {
      const dest = path.resolve(workDir, cleanRel);
      if (!isPathInsideDir(dest, workDir)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const prev = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
      if (prev !== content) {
        fs.writeFileSync(dest, content, 'utf8');
        appliedCount++;
      }
      if (content.includes('/__snap_asset__/')) {
        const feDir = cleanRel.startsWith('frontend/') ? path.join(workDir, 'frontend') : workDir;
        this.materializeReferencedVirtualAssets(feDir, [content], params.db);
      }
    }

    for (const cleanRel of incomingDeleted) {
      const dest = path.resolve(workDir, cleanRel);
      if (!isPathInsideDir(dest, workDir)) continue;
      try {
        if (fs.existsSync(dest)) {
          fs.unlinkSync(dest);
          deletedCount++;
        }
      } catch {
        // ignore
      }
    }

    this.liveDraftOverlays.set(params.sessionId, nextOverlay);
    return {
      ok: true,
      appliedCount,
      deletedCount,
      restored: false,
      workspaceEpoch: this.getWorkspaceEpoch(params.sessionId),
    };
  }

  /**
   * 实时单文件磁盘直写（供 VirtualWorkspace Disk-First Write-Through 调用，立刻触发 Vite HMR）。
   */
  writeWorkspaceFileDirect(sessionId: string, relPath: string, content: string): void {
    const workDir = this.getSessionWorkDir(sessionId);
    let cleanRel: string;
    try {
      cleanRel = sanitizeFilePath(relPath);
    } catch {
      return;
    }
    const dest = path.resolve(workDir, cleanRel);
    if (!isPathInsideDir(dest, workDir)) return;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, 'utf8');
    if (content.includes('/__snap_asset__/')) {
      const feDir = cleanRel.startsWith('frontend/') ? path.join(workDir, 'frontend') : workDir;
      this.materializeReferencedVirtualAssets(feDir, [content]);
    }
  }

  /**
   * 实时单文件磁盘删除（供 VirtualWorkspace Disk-First Write-Through 调用）。
   */
  deleteWorkspaceFileDirect(sessionId: string, relPath: string): void {
    const workDir = this.getSessionWorkDir(sessionId);
    let cleanRel: string;
    try {
      cleanRel = sanitizeFilePath(relPath);
    } catch {
      return;
    }
    const dest = path.resolve(workDir, cleanRel);
    if (!isPathInsideDir(dest, workDir)) return;
    try {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    } catch {
      // ignore
    }
  }

  /**
   * 读取工作区持久化开发服务日志（.snapbuild/dev.log）尾部，便于 Agent 排查 Vite / 后端异常。
   */
  readDevLogTail(sessionId: string, maxLines = 120): string {
    const workDir = this.getSessionWorkDir(sessionId);
    const logPath = path.join(workDir, DEV_LOG_REL_PATH);
    if (!fs.existsSync(logPath)) return '';
    try {
      const content = fs.readFileSync(logPath, 'utf8');
      const lines = content.split(/\r?\n/).filter(Boolean);
      return lines.slice(-Math.max(1, Math.min(300, maxLines))).join('\n');
    } catch {
      return '';
    }
  }

  /**
   * 查询指定会话当前是否已有热运行的开发服务器（不触发启动），用于告知 run_command 可直连地址。
   */
  getRunningPreviewInfo(sessionId: string): {
    status: WorkspaceSandboxStatus;
    previewUrl: string | null;
    publicPreviewUrl: string | null;
    vitePort: number | null;
    backendPort: number | null;
    devLogPath: string;
  } | null {
    const inst = this.instances.get(sessionId);
    if (!inst || inst.status !== 'running' || !inst.vitePort) return null;
    const urls = this.buildPreviewUrls(inst);
    return {
      status: inst.status,
      // run_command 在宿主机/工作区沙箱内执行，返回本机回环地址便于直接 curl 探测
      previewUrl: urls.internalPreviewUrl,
      publicPreviewUrl: urls.previewUrl,
      vitePort: inst.vitePort,
      backendPort: inst.backendPort,
      devLogPath: DEV_LOG_REL_PATH,
    };
  }

  private readonly warmupInFlight = new Set<string>();

  /**
   * 后台静默预热 Vite Dev Server（不阻塞主循环，去重防并发重复拉起），让 Agent 写码期间即享热服务与 HMR。
   */
  warmupLivePreviewBackground(params: {
    sessionId: string;
    ownerId: string;
    filesOverride: Map<string, string>;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile?: string | null;
    title?: string;
  }): void {
    if (this.getEngineMode() !== 'workspace') return;
    const existing = this.instances.get(params.sessionId);
    if (existing && existing.status === 'running' && existing.isViteAlive?.()) {
      return;
    }
    if (this.warmupInFlight.has(params.sessionId)) {
      return;
    }
    this.warmupInFlight.add(params.sessionId);
    void this.ensureLivePreview({
      sessionId: params.sessionId,
      ownerId: params.ownerId,
      filesOverride: params.filesOverride,
      frontendStack: params.frontendStack,
      backendStack: params.backendStack,
      entryFile: params.entryFile,
      title: params.title,
    })
      .catch(() => {
        // 后台预热失败不抛出未捕获异常，后续 inspect_preview 会显式返回错误详情
      })
      .finally(() => {
        this.warmupInFlight.delete(params.sessionId);
      });
  }

  private buildPreviewUrls(inst: ManagedWorkspaceSandbox): {
    previewUrl: string | null;
    proxyPreviewUrl: string | null;
    internalPreviewUrl: string | null;
  } {
    if (inst.status !== 'running' || !inst.vitePort) {
      return { previewUrl: null, proxyPreviewUrl: null, internalPreviewUrl: null };
    }
    const proxyPreviewUrl = `/preview/${inst.sessionId}/${inst.proxyToken}/`;
    const internalPreviewUrl = `http://127.0.0.1:${inst.vitePort}${inst.basePath}`;
    const wildcardDomain = process.env.SNAPBUILD_PREVIEW_DOMAIN?.trim().replace(/^\.+/, '');
    if (wildcardDomain) {
      const scheme = process.env.SNAPBUILD_PREVIEW_SCHEME?.trim() || 'https';
      return {
        previewUrl: `${scheme}://${inst.proxyToken}.${wildcardDomain}/`,
        proxyPreviewUrl,
        internalPreviewUrl,
      };
    }
    // 未配置泛域名时一律返回同源反向代理路径 /preview/<sessionId>/<token>/，
    // 确保公网 HTTPS 域名（如 https://snapbuild.rpy99.top）与本地单端口均能直接加载且零 127.0.0.1 泄漏。
    return {
      previewUrl: proxyPreviewUrl,
      proxyPreviewUrl,
      internalPreviewUrl,
    };
  }

  private toStatusResponse(inst: ManagedWorkspaceSandbox): WorkspaceSandboxStatusResponse {
    const urls = this.buildPreviewUrls(inst);
    return {
      engineMode: this.getEngineMode(),
      providerKind: inst.providerKind,
      sessionId: inst.sessionId,
      versionId: inst.versionId,
      frontendStack: inst.frontendStack,
      backendStack: inst.backendStack,
      status: inst.status,
      previewUrl: urls.previewUrl,
      proxyPreviewUrl: urls.proxyPreviewUrl,
      internalPreviewUrl: urls.internalPreviewUrl,
      vitePort: inst.vitePort,
      backendPort: inst.backendPort,
      backendRunning: Boolean(inst.isBackendAlive?.()),
      workspaceEpoch: this.getWorkspaceEpoch(inst.sessionId),
      startedAt: inst.startedAt,
      expiresAt: inst.expiresAt,
      errorMessage: inst.errorMessage,
      logs: [...inst.logs],
    };
  }

  getStatus(sessionId: string, ownerId: string): WorkspaceSandboxStatusResponse {
    const inst = this.instances.get(sessionId);
    if (!inst || inst.ownerId !== ownerId) {
      return {
        engineMode: this.getEngineMode(),
        providerKind: this.resolveProvider().kind,
        sessionId,
        versionId: null,
        frontendStack: null,
        backendStack: null,
        status: 'stopped',
        previewUrl: null,
        proxyPreviewUrl: null,
        internalPreviewUrl: null,
        vitePort: null,
        backendPort: null,
        backendRunning: false,
        workspaceEpoch: this.getWorkspaceEpoch(sessionId),
        startedAt: null,
        expiresAt: null,
        errorMessage: null,
        logs: [],
      };
    }
    inst.lastAccessAt = Date.now();
    inst.expiresAt = inst.lastAccessAt + SANDBOX_IDLE_TTL_MS;
    return this.toStatusResponse(inst);
  }

  /**
   * 将内存文件快照同步写入真实磁盘工作区（保留 node_modules、dist、.vite 与 public/ 二进制素材），
   * 并补齐标准 Vite/TypeScript/Tailwind 脚手架。
   */
  syncWorkspaceFromFiles(params: {
    sessionId: string;
    files: Map<string, string> | Array<{ path: string; content: string }>;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile?: string | null;
    title?: string;
    pruneRemovedSources?: boolean;
    db?: DatabaseSync;
  }): {
    workDir: string;
    frontendDir: string;
    backendDir: string | null;
    frontendPrefix: string;
    viteConfigUpgraded: boolean;
  } {
    const workDir = this.getSessionWorkDir(params.sessionId);
    const fileEntries =
      params.files instanceof Map
        ? Array.from(params.files.entries())
        : params.files.map((f) => [f.path, f.content] as const);

    if (!this.draftRestoreInProgress) {
      this.bumpWorkspaceEpoch(params.sessionId);
    }

    const writtenPaths = new Set<string>();
    for (const [rawPath, content] of fileEntries) {
      let cleanRel: string;
      try {
        cleanRel = sanitizeFilePath(rawPath);
      } catch {
        continue;
      }
      const dest = path.resolve(workDir, cleanRel);
      if (!isPathInsideDir(dest, workDir)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const prev = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
      if (prev !== content) {
        fs.writeFileSync(dest, content, 'utf8');
      }
      writtenPaths.add(cleanRel);
    }

    if (params.pruneRemovedSources) {
      const scaffoldKeep = new Set([
        'package.json',
        'package-lock.json',
        'vite.config.ts',
        'vite.config.js',
        'tsconfig.json',
        'index.html',
        'src/main.tsx',
        'src/main.jsx',
        'src/main.ts',
        'src/vite-env.d.ts',
        'frontend/package.json',
        'frontend/package-lock.json',
        'frontend/vite.config.ts',
        'frontend/vite.config.js',
        'frontend/tsconfig.json',
        'frontend/index.html',
        'frontend/src/main.tsx',
        'frontend/src/main.jsx',
        'frontend/src/main.ts',
        'frontend/src/vite-env.d.ts',
      ]);
      const pruneWalk = (dir: string, relPrefix: string) => {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const ent of entries) {
          if (SKIP_SYNC_DIRS.has(ent.name)) continue;
          const full = path.join(dir, ent.name);
          const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            // 保留 public/ 下通过脚本/媒体工具落盘的真实静态与二进制素材
            if (ent.name === 'public') continue;
            pruneWalk(full, rel);
          } else if (ent.isFile()) {
            const ext = path.extname(ent.name).toLowerCase();
            if (!TEXT_SOURCE_EXTS.has(ext)) continue;
            if (!writtenPaths.has(rel) && !scaffoldKeep.has(rel)) {
              const scaffoldDefault = getCanonicalScaffoldDefaultContent(rel);
              if (scaffoldDefault !== null) {
                // 预物化 UI Kit 组件与默认 src/index.css 保持原地比对恢复，避免先 unlink 再重建触发 Vite 整页刷新
                try {
                  const cur = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
                  if (cur !== scaffoldDefault.replace(/\r\n/g, '\n')) {
                    fs.writeFileSync(full, scaffoldDefault, 'utf8');
                  }
                } catch {
                  // ignore
                }
              } else {
                try {
                  fs.unlinkSync(full);
                } catch {
                  // ignore
                }
              }
            }
          }
        }
      };
      pruneWalk(workDir, '');
    }

    const scaffold = ensureWorkspaceScaffold({
      workDir,
      frontendStack: params.frontendStack,
      backendStack: params.backendStack,
      entryFile: params.entryFile,
      title: params.title,
    });

    this.materializeReferencedVirtualAssets(
      scaffold.frontendDir,
      fileEntries.map(([, content]) => content),
      params.db,
    );

    return { workDir, ...scaffold };
  }

  /**
   * 将真实磁盘工作区中被 bash 命令新增/修改的文本源码回读，便于与版本快照双向同步。
   */
  readWorkspaceTextFiles(sessionId: string): Map<string, string> {
    const workDir = this.getSessionWorkDir(sessionId);
    const out = new Map<string, string>();
    const walk = (dir: string, relPrefix: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (
          SKIP_SYNC_DIRS.has(ent.name) ||
          ent.name === 'package-lock.json' ||
          ent.name === 'pnpm-lock.yaml' ||
          ent.name === '.env' ||
          /^\.env\.(?:local|development|production|test)(?:\.local)?$/i.test(ent.name)
        ) {
          continue;
        }
        const full = path.join(dir, ent.name);
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          walk(full, rel);
        } else if (ent.isFile()) {
          try {
            const cleanRel = sanitizeFilePath(rel);
            const stat = fs.statSync(full);
            if (stat.size > MAX_FILE_BYTES) continue;
            const buf = fs.readFileSync(full);
            // 跳过含空字节的二进制文件（如 public/ 中的图片/GLB，由目录直接服务与导出）
            if (buf.includes(0)) continue;
            out.set(cleanRel, buf.toString('utf8'));
          } catch {
            // 跳过非安全扩展名或大文件
          }
        }
      }
    };
    walk(workDir, '');
    return out;
  }

  /**
   * 按安全相对路径按需从真实磁盘工作区读取单个文本文件，供 read_file/patch_file 在内存视图缺口时兜底同步。
   */
  readSingleWorkspaceTextFile(
    sessionId: string,
    rawPath: string,
  ): { path: string; content: string } | null {
    let cleanRel: string;
    try {
      cleanRel = sanitizeFilePath(rawPath);
    } catch {
      return null;
    }
    const workDir = this.getSessionWorkDir(sessionId);
    const full = path.resolve(workDir, cleanRel);
    if (!isPathInsideDir(full, workDir)) return null;
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) return null;
      return { path: cleanRel, content: buf.toString('utf8') };
    } catch {
      return null;
    }
  }

  /**
   * 收集工作区 `public/`（或 `frontend/public/`）下的真实静态/二进制素材，供 ZIP/GitHub 导出原生打包。
   */
  collectWorkspacePublicFiles(sessionId: string): Array<{ path: string; content: Buffer }> {
    const workDir = this.getSessionWorkDir(sessionId);
    const out: Array<{ path: string; content: Buffer }> = [];
    const scanPublic = (publicRel: string) => {
      const root = path.join(workDir, publicRel);
      if (!fs.existsSync(root)) return;
      const walk = (dir: string, sub: string) => {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const ent of entries) {
          const full = path.join(dir, ent.name);
          const rel = sub ? `${sub}/${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            walk(full, rel);
          } else if (ent.isFile()) {
            try {
              const stat = fs.statSync(full);
              if (stat.size <= 25 * 1024 * 1024) {
                out.push({ path: `${publicRel}/${rel}`, content: fs.readFileSync(full) });
              }
            } catch {
              // ignore
            }
          }
        }
      };
      walk(root, '');
    };
    scanPublic('public');
    scanPublic('frontend/public');
    return out;
  }

  /**
   * 将生成/下载/上传的真实二进制资源直接写入工作区 `public/assets/`，返回标准根路径 `/assets/<name>`。
   */
  writePublicAssetFile(params: {
    sessionId: string;
    frontendPrefix?: string;
    fileName: string;
    buffer: Buffer;
  }): { diskPath: string; publicUrl: string; workspaceRelPath: string } {
    const workDir = this.getSessionWorkDir(params.sessionId);
    const safeName = params.fileName
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/^-+/, '')
      .slice(0, 96) || `asset-${Date.now()}.bin`;
    const prefix = params.frontendPrefix || '';
    const workspaceRelPath = `${prefix}public/assets/${safeName}`;
    const diskPath = path.resolve(workDir, workspaceRelPath);
    if (!isPathInsideDir(diskPath, workDir)) {
      throw new AppError(400, 'INVALID_ASSET_PATH', '资产路径越界');
    }
    fs.mkdirSync(path.dirname(diskPath), { recursive: true });
    fs.writeFileSync(diskPath, params.buffer);
    return {
      diskPath,
      publicUrl: `/assets/${safeName}`,
      workspaceRelPath,
    };
  }

  async ensureFrontendDependencies(
    frontendDir: string,
    frontendStack: FrontendStack,
    onLog?: (line: string, stream: 'stdout' | 'stderr') => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const pkgPath = path.join(frontendDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return;

    const depsHash = computeDepsHash(pkgPath);
    const nmDir = path.join(frontendDir, 'node_modules');
    const markerPath = path.join(nmDir, DEPS_HASH_FILENAME);
    if (
      depsHash &&
      fs.existsSync(markerPath) &&
      fs.readFileSync(markerPath, 'utf8').trim() === depsHash
    ) {
      return;
    }

    // 若尚未存在 node_modules，先从预热基础模板秒级克隆隔离副本，再仅补装新增包
    const { dir: baseDir, baseDepsHash, basePkgNames } = await ensureBaseTemplateNodeModules(
      frontendStack,
      signal,
    );
    if (!fs.existsSync(nmDir) && fs.existsSync(path.join(baseDir, 'node_modules'))) {
      onLog?.('正在从基础模板缓存快速初始化隔离依赖...\n', 'stdout');
      fastCloneNodeModules(path.join(baseDir, 'node_modules'), nmDir);
      if (depsHash === baseDepsHash) {
        fs.writeFileSync(markerPath, depsHash, 'utf8');
        return;
      }
    }

    // 检查是否所有声明的包都已在基础模板中就绪（避免冗余 npm install）
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeclared = [
        ...Object.keys(parsed.dependencies ?? {}),
        ...Object.keys(parsed.devDependencies ?? {}),
      ];
      const missing = allDeclared.filter(
        (pkg) =>
          !basePkgNames.has(pkg) ||
          !fs.existsSync(path.join(nmDir, ...pkg.split('/'), 'package.json')),
      );
      if (missing.length === 0 && fs.existsSync(path.join(nmDir, 'vite', 'bin', 'vite.js'))) {
        fs.writeFileSync(markerPath, depsHash, 'utf8');
        return;
      }
    } catch {
      // fallback to npm install
    }

    onLog?.('正在按 package.json 安装项目新增依赖...\n', 'stdout');
    await runNpmInstall(frontendDir, [], onLog, signal);
    fs.mkdirSync(nmDir, { recursive: true });
    fs.writeFileSync(markerPath, depsHash, 'utf8');
  }

  /**
   * 结构化依赖安装工具底座（供 Agent `install_packages` 调用）：
   * 强校验 npm 包名杜绝命令注入，自动走离线缓存与多源镜像，并同步返回最新 `package.json`。
   */
  async installPackages(params: {
    sessionId: string;
    packages: string[];
    dev?: boolean;
    cwdSubdir?: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    files: Map<string, string>;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    installed: string[];
    packageJsonRelPath: string;
    packageJsonContent: string | null;
    durationMs: number;
    output: string;
    error?: string;
  }> {
    const startedAt = Date.now();
    const checked = validateNpmPackageSpecifiers(params.packages);
    if (!checked.ok) {
      return {
        ok: false,
        installed: [],
        packageJsonRelPath: 'package.json',
        packageJsonContent: null,
        durationMs: Date.now() - startedAt,
        output: '',
        error: checked.reason,
      };
    }

    const synced = this.syncWorkspaceFromFiles({
      sessionId: params.sessionId,
      files: params.files,
      frontendStack: params.frontendStack,
      backendStack: params.backendStack,
    });

    const targetDir = params.cwdSubdir
      ? resolveSafeWorkspaceCwd(synced.workDir, params.cwdSubdir)
      : synced.frontendDir;
    const isFrontendDir = path.resolve(targetDir) === path.resolve(synced.frontendDir);
    if (isFrontendDir) {
      await this.ensureFrontendDependencies(
        synced.frontendDir,
        params.frontendStack,
        undefined,
        params.signal,
      );
    }

    const extraArgs = [...(params.dev ? ['--save-dev'] : ['--save']), ...checked.packages];
    const logLines: string[] = [];
    const inst = this.instances.get(params.sessionId);
    try {
      await runNpmInstall(
        targetDir,
        extraArgs,
        (line, stream) => {
          const clean = line.trim();
          if (clean) {
            logLines.push(clean.slice(0, 300));
            if (logLines.length > 30) logLines.shift();
          }
          if (inst) {
            this.pushLog(inst, { ts: Date.now(), stream, source: 'exec', text: clean.slice(0, 400) });
          }
        },
        params.signal,
      );
    } catch (err) {
      return {
        ok: false,
        installed: [],
        packageJsonRelPath: path.relative(synced.workDir, path.join(targetDir, 'package.json')).replace(/\\/g, '/'),
        packageJsonContent: null,
        durationMs: Date.now() - startedAt,
        output: logLines.join('\n'),
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const pkgPath = path.join(targetDir, 'package.json');
    const nmDir = path.join(targetDir, 'node_modules');
    const depsHash = computeDepsHash(pkgPath);
    if (depsHash) {
      try {
        fs.mkdirSync(nmDir, { recursive: true });
        fs.writeFileSync(path.join(nmDir, DEPS_HASH_FILENAME), depsHash, 'utf8');
      } catch {
        // ignore
      }
    }

    const packageJsonRelPath = path.relative(synced.workDir, pkgPath).replace(/\\/g, '/');
    const packageJsonContent = fs.existsSync(pkgPath) ? fs.readFileSync(pkgPath, 'utf8') : null;
    return {
      ok: true,
      installed: checked.packages,
      packageJsonRelPath,
      packageJsonContent,
      durationMs: Date.now() - startedAt,
      output: logLines.slice(-10).join('\n'),
    };
  }

  /**
   * 使用真实 Vite 执行静态构建到指定目录（供公开分享 `/share-assets/:slug/` 原生承载）：
   * 同步源码 + 物化 `/__snap_asset__/` + 确保依赖 + `vite build --base <basePath> --outDir <outDir>`，
   * 并在产出 `index.html` 中注入根路径兼容 shim 与主题滚动条样式，保证 `public/assets/*` 与签名图均无缝加载。
   */
  async buildStaticBundleToDir(params: {
    db?: DatabaseSync;
    sessionId: string;
    files: Map<string, string> | Array<{ path: string; content: string }>;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile?: string | null;
    title?: string;
    basePath: string;
    outDir: string;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; durationMs: number; error?: string }> {
    const startedAt = Date.now();
    const synced = this.syncWorkspaceFromFiles({
      sessionId: params.sessionId,
      files: params.files,
      frontendStack: params.frontendStack,
      backendStack: params.backendStack,
      entryFile: params.entryFile,
      title: params.title,
      pruneRemovedSources: false,
      db: params.db,
    });

    try {
      await this.ensureFrontendDependencies(
        synced.frontendDir,
        params.frontendStack,
        undefined,
        params.signal,
      );
    } catch (err) {
      return {
        ok: false,
        durationMs: Date.now() - startedAt,
        error: `安装分享构建依赖失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const viteBin = path.join(synced.frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!fs.existsSync(viteBin)) {
      return {
        ok: false,
        durationMs: Date.now() - startedAt,
        error: '工作区缺少 Vite 构建入口',
      };
    }

    const normalizedBase = params.basePath.endsWith('/') ? params.basePath : `${params.basePath}/`;
    const res = await execBinaryDirect(
      synced.frontendDir,
      process.execPath,
      [viteBin, 'build', '--base', normalizedBase, '--outDir', params.outDir, '--emptyOutDir'],
      {
        timeoutMs: 60_000,
        signal: params.signal,
        env: { SNAPBUILD_BASE_PATH: normalizedBase },
      },
    );
    if (res.exitCode !== 0) {
      const detail = `${res.stderr}\n${res.stdout}`
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-8)
        .join(' | ');
      return {
        ok: false,
        durationMs: Date.now() - startedAt,
        error: detail || `vite build 失败 (code=${res.exitCode})`,
      };
    }

    const outIndex = path.join(params.outDir, 'index.html');
    if (fs.existsSync(outIndex)) {
      try {
        let html = fs.readFileSync(outIndex, 'utf8');
        const tags: string[] = [];
        if (normalizedBase !== '/' && !html.includes('data-snapbuild-base-shim')) {
          const shim = buildPreviewBasePathShimScript(normalizedBase);
          if (shim) tags.push(`<script data-snapbuild-base-shim="1">${shim}</script>`);
        }
        if (!html.includes('data-snapbuild-fonts') && !html.includes('/sandbox/fonts/fonts.css')) {
          tags.push(DEFAULT_LOCAL_FONTS_LINK_TAG.trim());
        }
        if (!html.includes('data-snapbuild-scrollbar-base')) {
          tags.push(DEFAULT_HTML_SCROLLBAR_STYLE_TAG.trim());
        }
        if (tags.length > 0) {
          const block = tags.join('\n');
          html = /<head[^>]*>/i.test(html)
            ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${block}`)
            : `${block}\n${html}`;
          fs.writeFileSync(outIndex, html, 'utf8');
        }
      } catch {
        // ignore post-process error
      }
    }

    return { ok: true, durationMs: Date.now() - startedAt };
  }

  listActiveSandboxes(): Array<{
    sessionId: string;
    ownerId: string;
    providerKind: WorkspaceSandboxProviderKind;
    status: WorkspaceSandboxStatus;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    vitePort: number | null;
    backendPort: number | null;
    backendRunning: boolean;
    startedAt: number | null;
    lastAccessAt: number;
    expiresAt: number;
    errorMessage: string | null;
  }> {
    return Array.from(this.instances.values())
      .map((inst) => ({
        sessionId: inst.sessionId,
        ownerId: inst.ownerId,
        providerKind: inst.providerKind,
        status: inst.status,
        frontendStack: inst.frontendStack,
        backendStack: inst.backendStack,
        vitePort: inst.vitePort,
        backendPort: inst.backendPort,
        backendRunning: Boolean(inst.isBackendAlive?.()),
        startedAt: inst.startedAt,
        lastAccessAt: inst.lastAccessAt,
        expiresAt: inst.expiresAt,
        errorMessage: inst.errorMessage,
      }))
      .sort((a, b) => b.lastAccessAt - a.lastAccessAt);
  }

  getActiveSessionIdSet(): Set<string> {
    return new Set(this.instances.keys());
  }

  async execCommand(
    sessionId: string,
    command: string,
    options?: SandboxExecOptions,
  ): Promise<WorkspaceSandboxExecResult> {
    const workDir = this.getSessionWorkDir(sessionId);
    const provider = this.resolveProvider();
    const res = await provider.execInWorkspace(workDir, sessionId, command, options);
    const inst = this.instances.get(sessionId);
    if (inst) {
      inst.lastAccessAt = Date.now();
      inst.expiresAt = inst.lastAccessAt + SANDBOX_IDLE_TTL_MS;
      this.pushLog(inst, { ts: Date.now(), stream: 'system', source: 'exec', text: `$ ${command}` });
      if (res.stdout.trim()) {
        this.pushLog(inst, {
          ts: Date.now(),
          stream: 'stdout',
          source: 'exec',
          text: res.stdout.trim().slice(0, 600),
        });
      }
      if (res.stderr.trim()) {
        this.pushLog(inst, {
          ts: Date.now(),
          stream: 'stderr',
          source: 'exec',
          text: res.stderr.trim().slice(0, 600),
        });
      }
    }
    return res;
  }

  /**
   * 真实工具链构建验收（替代假 esbuild stub 与正则审美警察）：
   * 1) 真实依赖安装；2) 真实 `tsc --noEmit`；3) 真实 `vite build`；4) 真实后端语法/类型检查。
   */
  async verifyRealBuild(params: {
    sessionId: string;
    files: Map<string, string>;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile?: string | null;
    title?: string;
    signal?: AbortSignal;
  }): Promise<SandboxBuildCheckResult> {
    const startedAt = Date.now();
    const errors: string[] = [];
    const warnings: string[] = [];
    let typecheckOutput = '';
    let buildOutput = '';
    let backendOutput = '';

    const synced = this.syncWorkspaceFromFiles({
      sessionId: params.sessionId,
      files: params.files,
      frontendStack: params.frontendStack,
      backendStack: params.backendStack,
      entryFile: params.entryFile,
      title: params.title,
      pruneRemovedSources: true,
    });

    try {
      await this.ensureFrontendDependencies(
        synced.frontendDir,
        params.frontendStack,
        undefined,
        params.signal,
      );
    } catch (err) {
      errors.push(`依赖安装失败：${err instanceof Error ? err.message : String(err)}`);
      return {
        ok: false,
        errors,
        warnings,
        typecheckOutput,
        buildOutput,
        backendOutput,
        durationMs: Date.now() - startedAt,
      };
    }

    // 1. 真实 TypeScript 类型与导出检查（tsc --noEmit）
    if (params.frontendStack === 'react-ts' || params.frontendStack === 'vue-ts') {
      const tscBin = path.join(synced.frontendDir, 'node_modules', 'typescript', 'bin', 'tsc');
      if (fs.existsSync(tscBin)) {
        const res = await execBinaryDirect(
          synced.frontendDir,
          process.execPath,
          [tscBin, '--noEmit'],
          { timeoutMs: 35_000, signal: params.signal },
        );
        typecheckOutput = `${res.stdout}\n${res.stderr}`.trim();
        if (res.exitCode !== 0) {
          const lines = typecheckOutput
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 14);
          errors.push(
            `[TypeScript 类型检查失败]\n${lines.join('\n') || `tsc 退出码 ${res.exitCode}`}`,
          );
        }
      }
    }

    // 2. 真实 Vite 生产打包检查（覆盖 React/Vue SFC/Tailwind CSS v4/Rollup 全部真实错误）
    const viteBin = path.join(synced.frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');
    if (fs.existsSync(viteBin)) {
      const res = await execBinaryDirect(
        synced.frontendDir,
        process.execPath,
        [viteBin, 'build', '--emptyOutDir'],
        { timeoutMs: 45_000, signal: params.signal },
      );
      buildOutput = `${res.stdout}\n${res.stderr}`.trim();
      if (res.exitCode !== 0) {
        const lines = buildOutput
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-14);
        errors.push(`[Vite 构建失败]\n${lines.join('\n') || `vite build 退出码 ${res.exitCode}`}`);
      }
    }

    // 3. 真实后端语法/编译检查
    if (synced.backendDir && fs.existsSync(synced.backendDir) && params.backendStack !== 'none') {
      if (params.backendStack === 'python-fastapi' && fs.existsSync(path.join(synced.backendDir, 'main.py'))) {
        const pyCmd = checkCmd('python', ['--version']) ? 'python' : 'python3';
        const res = await execBinaryDirect(
          synced.backendDir,
          pyCmd,
          ['-m', 'py_compile', 'main.py'],
          { timeoutMs: 15_000, signal: params.signal },
        );
        backendOutput = `${res.stdout}\n${res.stderr}`.trim();
        if (res.exitCode !== 0) {
          errors.push(`[Python 后端语法检查失败] ${backendOutput}`);
        }
      } else if (params.backendStack === 'go-gin' && fs.existsSync(path.join(synced.backendDir, 'go.mod'))) {
        if (checkCmd('go', ['version'])) {
          const res = await execBinaryDirect(synced.backendDir, 'go', ['vet', './...'], {
            timeoutMs: 25_000,
            signal: params.signal,
          });
          backendOutput = `${res.stdout}\n${res.stderr}`.trim();
          if (res.exitCode !== 0) {
            errors.push(`[Go 后端检查失败] ${backendOutput}`);
          }
        }
      } else if (params.backendStack === 'node-ts') {
        const idxJs = path.join(synced.backendDir, 'src', 'index.js');
        if (fs.existsSync(idxJs)) {
          const res = await execBinaryDirect(
            synced.backendDir,
            process.execPath,
            ['--check', 'src/index.js'],
            { timeoutMs: 15_000, signal: params.signal },
          );
          backendOutput = `${res.stdout}\n${res.stderr}`.trim();
          if (res.exitCode !== 0) {
            errors.push(`[Node 后端语法检查失败] ${backendOutput}`);
          }
        }
      }
    }

    return {
      ok: errors.length === 0,
      errors,
      warnings,
      typecheckOutput,
      buildOutput,
      backendOutput,
      durationMs: Date.now() - startedAt,
    };
  }

  /**
   * 启动（或增量热同步）指定会话的真实 Vite + 可选后端实时预览沙箱。
   */
  async ensureLivePreview(params: {
    db?: DatabaseSync;
    sessionId: string;
    ownerId: string;
    versionId?: string | null;
    filesOverride?: Map<string, string>;
    frontendStack?: FrontendStack;
    backendStack?: BackendStack;
    entryFile?: string | null;
    title?: string;
    signal?: AbortSignal;
  }): Promise<WorkspaceSandboxStatusResponse> {
    let frontendStack: FrontendStack = params.frontendStack ?? 'react-ts';
    let backendStack: BackendStack = params.backendStack ?? 'none';
    let entryFile: string | null = params.entryFile ?? null;
    let title = params.title ?? 'SnapBuild App';
    let versionId: string | null = params.versionId ?? null;
    let filesMap: Map<string, string>;

    if (params.filesOverride) {
      filesMap = params.filesOverride;
    } else if (params.db) {
      const session = getSession(params.db, params.sessionId, params.ownerId);
      if (!session) {
        throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或无访问权限');
      }
      title = session.title || title;
      const targetVerId = params.versionId || session.activeVersionId;
      if (!targetVerId) {
        throw new AppError(400, 'NO_ACTIVE_VERSION', '当前会话尚无版本，无法启动实时预览');
      }
      const ver = getVersion(params.db, session.id, targetVerId);
      if (!ver) {
        throw new AppError(404, 'VERSION_NOT_FOUND', '指定版本不存在');
      }
      versionId = ver.id;
      frontendStack = ver.frontendStack;
      backendStack = ver.backendStack;
      entryFile = ver.entryFile;
      const rows = getVersionFiles(params.db, ver.id);
      filesMap = new Map(rows.map((r) => [r.path, r.content]));
    } else {
      throw new AppError(400, 'MISSING_FILES', '未提供文件快照或数据库上下文');
    }

    const existing = this.instances.get(params.sessionId);
    const synced = this.syncWorkspaceFromFiles({
      sessionId: params.sessionId,
      files: filesMap,
      frontendStack,
      backendStack,
      entryFile,
      title,
      pruneRemovedSources: true,
      db: params.db,
    });

    // 若同栈实时沙箱已在运行且 vite.config 未升级，直接增量同步文件触发 Vite HMR，零重启！
    if (
      existing &&
      existing.ownerId === params.ownerId &&
      existing.status === 'running' &&
      existing.frontendStack === frontendStack &&
      existing.backendStack === backendStack &&
      !synced.viteConfigUpgraded &&
      existing.isViteAlive?.()
    ) {
      await this.ensureFrontendDependencies(
        synced.frontendDir,
        frontendStack,
        (text, stream) => this.pushLog(existing, { ts: Date.now(), stream, source: 'system', text }),
        params.signal,
      );
      existing.versionId = versionId;
      existing.lastAccessAt = Date.now();
      existing.expiresAt = existing.lastAccessAt + SANDBOX_IDLE_TTL_MS;
      return this.toStatusResponse(existing);
    }

    if (existing) {
      await this.stopSession(params.sessionId);
    }

    // 超出活跃并发上限时，优先淘汰最久未访问的闲置工作区
    if (this.instances.size >= this.getMaxWorkspaces()) {
      const oldest = Array.from(this.instances.values()).sort(
        (a, b) => a.lastAccessAt - b.lastAccessAt,
      )[0];
      if (oldest) {
        await this.stopSession(oldest.sessionId);
      }
    }

    const provider = this.resolveProvider();
    const now = Date.now();
    const proxyToken = crypto.randomBytes(16).toString('hex');
    const wildcardDomain = process.env.SNAPBUILD_PREVIEW_DOMAIN?.trim().replace(/^\.+/, '');
    const basePath = wildcardDomain ? '/' : `/preview/${params.sessionId}/${proxyToken}/`;
    const vitePort = await allocateLoopbackPort();
    const hasBackendFiles = Boolean(
      synced.backendDir &&
        backendStack !== 'none' &&
        fs.existsSync(synced.backendDir) &&
        fs.readdirSync(synced.backendDir).length > 0,
    );
    const backendPort = hasBackendFiles ? await allocateLoopbackPort() : null;

    const inst: ManagedWorkspaceSandbox = {
      sessionId: params.sessionId,
      ownerId: params.ownerId,
      versionId,
      proxyToken,
      basePath,
      workDir: synced.workDir,
      frontendDir: synced.frontendDir,
      backendDir: hasBackendFiles ? synced.backendDir : null,
      frontendPrefix: synced.frontendPrefix,
      frontendStack,
      backendStack,
      providerKind: provider.kind,
      status: 'starting',
      vitePort,
      backendPort,
      startedAt: now,
      lastAccessAt: now,
      expiresAt: now + SANDBOX_IDLE_TTL_MS,
      errorMessage: null,
      logs: [],
      stopHandles: null,
      isBackendAlive: null,
      isViteAlive: null,
    };
    this.instances.set(params.sessionId, inst);

    this.pushLog(inst, {
      ts: now,
      stream: 'system',
      source: 'system',
      text: `正在启动真实工作区沙箱 [provider=${provider.kind}, stack=${frontendStack}${backendStack !== 'none' ? `+${backendStack}` : ''}, vite=127.0.0.1:${vitePort}]`,
    });

    try {
      if (provider.kind === 'local') {
        await this.ensureFrontendDependencies(
          synced.frontendDir,
          frontendStack,
          (text, stream) => this.pushLog(inst, { ts: Date.now(), stream, source: 'system', text }),
          params.signal,
        );
      }

      const handles = await provider.startDevProcesses({
        sessionId: params.sessionId,
        workDir: synced.workDir,
        frontendDir: synced.frontendDir,
        backendDir: hasBackendFiles ? synced.backendDir : null,
        frontendStack,
        backendStack,
        vitePort,
        backendPort,
        basePath,
        onLog: (entry) => this.pushLog(inst, entry),
      });

      inst.stopHandles = handles.stop;
      inst.isBackendAlive = handles.isBackendAlive;
      inst.isViteAlive = handles.isViteAlive;
      inst.status = 'running';
      this.pushLog(inst, {
        ts: Date.now(),
        stream: 'system',
        source: 'system',
        text: `实时工作区沙箱已就绪：http://127.0.0.1:${vitePort}${basePath}`,
      });
      return this.toStatusResponse(inst);
    } catch (err) {
      inst.status = 'error';
      inst.errorMessage = err instanceof Error ? err.message : String(err);
      this.pushLog(inst, {
        ts: Date.now(),
        stream: 'stderr',
        source: 'system',
        text: `启动失败：${inst.errorMessage}`,
      });
      return this.toStatusResponse(inst);
    }
  }

  private stripHostAuthCookies(cookieHeader: string): string {
    return cookieHeader
      .split(';')
      .map((part) => part.trim())
      .filter((part) => {
        if (!part) return false;
        const eqIdx = part.indexOf('=');
        const name = (eqIdx === -1 ? part : part.slice(0, eqIdx)).trim().toLowerCase();
        return name !== 'sb_user_session' && name !== 'sb_admin_session' && name !== 'sb_anon_id';
      })
      .join('; ');
  }

  private buildProxyErrorResponse(status: number, message: string, acceptHeader: string): Response {
    if (acceptHeader.toLowerCase().includes('text/html')) {
      const safeMsg = escapeHtmlText(message);
      const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>实时预览暂不可用 (${status})</title>
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: system-ui, -apple-system, "PingFang SC", sans-serif; background: #09090b; color: #e4e4e7; padding: 24px; box-sizing: border-box; }
      .card { max-width: 520px; width: 100%; border: 1px solid #27272a; background: #18181b; border-radius: 12px; padding: 20px 22px; }
      h1 { margin: 0 0 8px; font-size: 16px; font-weight: 600; color: #fafafa; }
      p { margin: 0 0 16px; font-size: 13px; line-height: 1.6; color: #a1a1aa; word-break: break-word; }
      button { appearance: none; border: 1px solid #3f3f46; background: #27272a; color: #fafafa; border-radius: 8px; padding: 7px 14px; font-size: 12.5px; cursor: pointer; }
      button:hover { background: #3f3f46; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>实时预览服务暂不可用（HTTP ${status}）</h1>
      <p>${safeMsg}</p>
      <button type="button" onclick="location.reload()">重新加载</button>
    </div>
  </body>
</html>`;
      return new Response(html, {
        status,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    return new Response(message, {
      status,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  /**
   * 代理 /preview/:sessionId/:token/* 的 HTTP 请求（流式透传，保留业务 Cookie / Authorization / SSE，剥离宿主鉴权 Cookie）。
   */
  async proxyHttpRequest(params: {
    sessionId: string;
    proxyToken: string;
    subPath: string;
    method: string;
    headers: Headers;
    body?: ReadableStream<Uint8Array> | null;
    signal?: AbortSignal;
  }): Promise<Response> {
    const acceptHeader = params.headers.get('accept') ?? '';
    const inst = this.resolveVerifiedProxyInstance(params.sessionId, params.proxyToken);
    if (!inst || inst.status !== 'running' || !inst.vitePort) {
      return this.buildProxyErrorResponse(
        503,
        inst?.errorMessage || '实时工作区沙箱当前未运行，请点击刷新启动预览。',
        acceptHeader,
      );
    }
    if (inst.isViteAlive && !inst.isViteAlive()) {
      inst.status = 'error';
      inst.errorMessage = inst.errorMessage || '实时预览服务已退出，请点击刷新重启沙箱。';
      return this.buildProxyErrorResponse(503, inst.errorMessage, acceptHeader);
    }
    inst.lastAccessAt = Date.now();
    inst.expiresAt = inst.lastAccessAt + SANDBOX_IDLE_TTL_MS;

    const cleanSub = params.subPath.startsWith('/') ? params.subPath : `/${params.subPath}`;
    const qIdx = cleanSub.indexOf('?');
    const cleanSubPathOnly = qIdx >= 0 ? cleanSub.slice(0, qIdx) : cleanSub;
    const rawQuery = qIdx >= 0 ? cleanSub.slice(qIdx + 1) : '';

    // 拦截预览子路径下的 SnapBuild 虚拟签名素材与动态占位图请求：
    // 即使旧工作区缓存的 vite.config.ts shim 误拼了 /preview/<sid>/<tok>/__snap_asset__/...，也直接由宿主返回原图，绝不透传给 Vite 落入 SPA fallback 返回 index.html。
    if (cleanSubPathOnly === '/__snap_asset__' || cleanSubPathOnly.startsWith('/__snap_asset__/')) {
      const assetMatch = /^\/__snap_asset__\/([a-zA-Z0-9_-]+)\/([0-9a-f]{32}\.[a-z0-9]{2,6})$/i.exec(
        cleanSubPathOnly,
      );
      if (assetMatch) {
        return buildSignedPublicImageAssetResponse(getDb(), assetMatch[1], assetMatch[2]);
      }
      return buildPublicAssetNotFoundResponse();
    }
    if (cleanSubPathOnly === '/placeholder.svg') {
      return buildPlaceholderSvgResponse(new URLSearchParams(rawQuery));
    }

    const isApiRoute = cleanSubPathOnly === '/api' || cleanSubPathOnly.startsWith('/api/');
    // 本机模式下 /api/* 直接转发到已启动的真实后端端口，即便用户自定义 vite.config.ts 未配 server.proxy 也稳定生效；
    // Docker 模式下后端位于容器内网络命名空间，走容器内 Vite 代理；其余页面/模块/静态资源保留 inst.basePath 前缀与 Vite --base 原生匹配。
    const directBackendPort =
      isApiRoute && inst.providerKind === 'local' && inst.backendPort ? inst.backendPort : null;
    const targetPort = directBackendPort ?? inst.vitePort;
    const upstreamPath = directBackendPort
      ? cleanSub
      : isApiRoute || inst.basePath === '/'
        ? cleanSub
        : `${inst.basePath.replace(/\/+$/, '')}${cleanSub}`;
    const targetUrl = `http://127.0.0.1:${targetPort}${upstreamPath}`;

    const forwardHeaders = new Headers();
    for (const [k, v] of params.headers.entries()) {
      const lower = k.toLowerCase();
      if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue;
      if (lower === 'cookie') {
        const sanitizedCookie = this.stripHostAuthCookies(v);
        if (sanitizedCookie) forwardHeaders.set(k, sanitizedCookie);
        continue;
      }
      forwardHeaders.set(k, v);
    }
    forwardHeaders.set('host', `127.0.0.1:${targetPort}`);

    const fetchInit: RequestInit & { duplex?: 'half' } = {
      method: params.method,
      headers: forwardHeaders,
      redirect: 'manual',
      signal: params.signal,
    };
    if (params.method !== 'GET' && params.method !== 'HEAD' && params.body) {
      fetchInit.body = params.body as unknown as RequestInit['body'];
      fetchInit.duplex = 'half';
    }

    let upstream: Response;
    try {
      upstream = await fetch(targetUrl, fetchInit);
    } catch (err) {
      if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return new Response('Client closed preview request', {
          status: 499,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      const causeCode =
        err && typeof err === 'object' && 'cause' in err && err.cause && typeof err.cause === 'object'
          ? String((err.cause as { code?: unknown }).code ?? '')
          : '';
      const alive = inst.isViteAlive ? inst.isViteAlive() : true;
      const detail = causeCode ? `${causeCode}: ${errMsg}` : errMsg;
      const reason = !alive
        ? `实时预览服务已退出（${inst.errorMessage || detail}），请点击刷新重启沙箱。`
        : `实时预览上游暂不可达（${detail}），请稍候刷新重试。`;
      this.pushLog(inst, {
        ts: Date.now(),
        stream: 'stderr',
        source: 'system',
        text: `预览反代上游请求失败 (${targetUrl}): ${detail}`.slice(0, 500),
      });
      if (!alive) {
        inst.status = 'error';
        inst.errorMessage = reason;
      }
      return this.buildProxyErrorResponse(alive ? 502 : 503, reason, acceptHeader);
    }

    const outHeaders = new Headers(upstream.headers);
    outHeaders.delete('content-encoding');
    outHeaders.delete('content-length');
    outHeaders.delete('x-frame-options');

    // 兜底：若目标工作区使用历史 vite.config.ts 或未包含主题自适应滚动条底座，则在反代返回 HTML 时补注一次
    const contentType = (outHeaders.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html') && params.method === 'GET') {
      let html: string;
      try {
        html = await upstream.text();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return this.buildProxyErrorResponse(
          502,
          `读取实时预览页面响应中断（${errMsg}），请刷新重试。`,
          acceptHeader,
        );
      }
      const injectTags: string[] = [];
      if (inst.basePath !== '/' && !html.includes('data-snapbuild-base-shim')) {
        const shim = buildPreviewBasePathShimScript(inst.basePath);
        if (shim) {
          injectTags.push(`<script data-snapbuild-base-shim="1">${shim}</script>`);
        }
      }
      if (!html.includes('data-snapbuild-inspect-bridge')) {
        const inspectBridge = buildLivePreviewInspectBridgeScript(inst.proxyToken, inst.basePath);
        if (inspectBridge) {
          injectTags.push(`<script data-snapbuild-inspect-bridge="1">${inspectBridge}</script>`);
        }
      }
      if (!html.includes('data-snapbuild-fonts') && !html.includes('/sandbox/fonts/fonts.css')) {
        injectTags.push(DEFAULT_LOCAL_FONTS_LINK_TAG.trim());
      }
      if (!html.includes('data-snapbuild-scrollbar-base')) {
        injectTags.push(DEFAULT_HTML_SCROLLBAR_STYLE_TAG.trim());
      }
      if (injectTags.length > 0) {
        const block = injectTags.join('\n');
        html = /<head[^>]*>/i.test(html)
          ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${block}`)
          : `${block}\n${html}`;
      }
      return new Response(html, { status: upstream.status, headers: outHeaders });
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  }

  /**
   * 挂载到 Node http.Server 的 WebSocket Upgrade 代理，打通 /preview/:sessionId/:token/* 下的 Vite HMR 与后端 WS。
   */
  handleWebSocketUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const rawUrl = req.url ?? '';
    const match = /^\/preview\/([^/?]+)\/([^/?]+)(\/[^?]*)?(\?.*)?$/.exec(rawUrl);
    if (!match) return false;

    const sessionId = decodeURIComponent(match[1]);
    const token = decodeURIComponent(match[2]);
    const pathPart = match[3] || '/';
    const queryPart = match[4] || '';
    const subPath = `${pathPart}${queryPart}`;
    const inst = this.resolveVerifiedProxyInstance(sessionId, token);
    if (!inst || inst.status !== 'running' || !inst.vitePort) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return true;
    }

    const isApiWs = pathPart === '/api' || pathPart.startsWith('/api/');
    const directBackendPort =
      isApiWs && inst.providerKind === 'local' && inst.backendPort ? inst.backendPort : null;
    const targetPort = directBackendPort ?? inst.vitePort;
    const upstreamWsPath = directBackendPort
      ? subPath
      : isApiWs || inst.basePath === '/'
        ? subPath
        : `${inst.basePath.replace(/\/+$/, '')}${subPath}`;

    const upstream = net.connect(targetPort, '127.0.0.1', () => {
      const lines = [`${req.method || 'GET'} ${upstreamWsPath} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const v = req.rawHeaders[i + 1];
        const lower = k.toLowerCase();
        if (lower === 'host') {
          lines.push(`Host: 127.0.0.1:${targetPort}`);
        } else if (lower === 'origin') {
          lines.push(`Origin: http://127.0.0.1:${targetPort}`);
        } else if (lower === 'cookie') {
          const sanitizedCookie = this.stripHostAuthCookies(v);
          if (sanitizedCookie) lines.push(`${k}: ${sanitizedCookie}`);
        } else {
          lines.push(`${k}: ${v}`);
        }
      }
      lines.push('', '');
      upstream.write(lines.join('\r\n'));
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });

    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    return true;
  }

  private resolveVerifiedProxyInstance(
    sessionId: string,
    proxyToken: string,
  ): ManagedWorkspaceSandbox | null {
    const inst = this.instances.get(sessionId);
    if (!inst || !proxyToken || proxyToken.length !== inst.proxyToken.length) return null;
    try {
      const ok = crypto.timingSafeEqual(
        Buffer.from(proxyToken, 'utf8'),
        Buffer.from(inst.proxyToken, 'utf8'),
      );
      return ok ? inst : null;
    } catch {
      return null;
    }
  }

  private async evictExpired(): Promise<void> {
    const now = Date.now();
    for (const [sessionId, inst] of this.instances.entries()) {
      if (now >= inst.expiresAt) {
        await this.stopSession(sessionId);
      }
    }
  }

  async stopSession(sessionId: string): Promise<void> {
    const inst = this.instances.get(sessionId);
    if (!inst) return;
    this.instances.delete(sessionId);
    inst.status = 'stopped';
    try {
      await inst.stopHandles?.();
    } catch {
      // ignore
    }
  }

  async stopAll(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    const ids = Array.from(this.instances.keys());
    for (const id of ids) {
      await this.stopSession(id);
    }
  }
}

export const workspaceSandboxManager = new WorkspaceSandboxManager();
