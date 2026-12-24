import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

export type BrowserInspectSkipReason = 'skipped_disabled' | 'skipped_low_memory';

export interface BrowserInspectGuardConfig {
  enabled: boolean;
  maxConcurrency: number;
  minFreeMb: number;
  inspectTimeoutMs: number;
  maxInspectCalls: number;
}

const DEFAULT_MAX_CONCURRENCY = 1;
const DEFAULT_INSPECT_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_INSPECT_CALLS = 8;

function parseEnvBoolean(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw === null) return defaultValue;
  const norm = raw.trim().toLowerCase();
  if (!norm) return defaultValue;
  if (norm === 'false' || norm === '0' || norm === 'off' || norm === 'no') return false;
  if (norm === 'true' || norm === '1' || norm === 'on' || norm === 'yes') return true;
  return defaultValue;
}

function parseEnvInt(
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === null || !raw.trim()) return defaultValue;
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.max(min, Math.min(max, n));
}

/**
 * 实时读取无头浏览器视觉检查资源防护配置（全环境变量驱动，扩缩容无需改代码）：
 * - SNAPBUILD_VISUAL_INSPECT_ENABLED: 默认 true
 * - SNAPBUILD_INSPECT_MAX_CONCURRENCY: 默认 1（1~8）
 * - SNAPBUILD_INSPECT_MIN_FREE_MB: 默认 0（不限制；设为正数如 384/512 时启前拦截低内存）
 * - SNAPBUILD_INSPECT_TIMEOUT_MS: 默认 90000（15000~300000）
 * - SNAPBUILD_INSPECT_MAX_CALLS: 单次运行 inspect_preview 调用上限，默认 8（1~24）
 */
export function getBrowserInspectGuardConfig(): BrowserInspectGuardConfig {
  return {
    enabled: parseEnvBoolean(process.env.SNAPBUILD_VISUAL_INSPECT_ENABLED, true),
    maxConcurrency: parseEnvInt(
      process.env.SNAPBUILD_INSPECT_MAX_CONCURRENCY,
      DEFAULT_MAX_CONCURRENCY,
      1,
      8,
    ),
    minFreeMb: parseEnvInt(process.env.SNAPBUILD_INSPECT_MIN_FREE_MB, 0, 0, 65_536),
    inspectTimeoutMs: parseEnvInt(
      process.env.SNAPBUILD_INSPECT_TIMEOUT_MS,
      DEFAULT_INSPECT_TIMEOUT_MS,
      15_000,
      300_000,
    ),
    maxInspectCalls: parseEnvInt(
      process.env.SNAPBUILD_INSPECT_MAX_CALLS,
      DEFAULT_MAX_INSPECT_CALLS,
      1,
      24,
    ),
  };
}

/**
 * 从 Linux `/proc/meminfo` 内容中提取 `MemAvailable` 并换算为 MB（优先于 MemFree，真实反映含可回收页缓存的可用内存）。
 */
export function parseMemAvailableMbFromProcMeminfo(raw: string): number | null {
  const match = /^MemAvailable:\s+(\d+)\s*kB/im.exec(raw);
  if (!match?.[1]) return null;
  const kb = Number.parseInt(match[1], 10);
  if (!Number.isFinite(kb) || kb < 0) return null;
  return Math.floor(kb / 1024);
}

/**
 * 获取宿主机当前可用内存（MB）：Linux 优先读 `/proc/meminfo` 的 `MemAvailable`，其余平台或读取失败回退 `os.freemem()`。
 */
export function getHostAvailableMemoryMb(): number {
  if (process.platform === 'linux') {
    try {
      const content = fs.readFileSync('/proc/meminfo', 'utf8');
      const availMb = parseMemAvailableMbFromProcMeminfo(content);
      if (availMb !== null) {
        return availMb;
      }
    } catch {
      // 回退 os.freemem()
    }
  }
  return Math.floor(os.freemem() / (1024 * 1024));
}

export type BrowserInspectPreconditionResult =
  | {
      ok: true;
      freeMb: number;
      config: BrowserInspectGuardConfig;
    }
  | {
      ok: false;
      skipReason: BrowserInspectSkipReason;
      message: string;
      freeMb: number | null;
      config: BrowserInspectGuardConfig;
    };

/**
 * 在启动无头 Chrome 前执行统一资源前置检查：
 * - 总开关关闭 -> skipped_disabled；
 * - 宿主机可用内存低于 SNAPBUILD_INSPECT_MIN_FREE_MB -> skipped_low_memory。
 */
export function checkBrowserInspectPreconditions(options?: {
  getFreeMb?: () => number;
  skipMemoryCheck?: boolean;
}): BrowserInspectPreconditionResult {
  const config = getBrowserInspectGuardConfig();
  if (!config.enabled) {
    return {
      ok: false,
      skipReason: 'skipped_disabled',
      message: '已通过 SNAPBUILD_VISUAL_INSPECT_ENABLED=false 关闭无头浏览器视觉检查，已优雅跳过',
      freeMb: null,
      config,
    };
  }

  const freeMb = (options?.getFreeMb ?? getHostAvailableMemoryMb)();
  if (!options?.skipMemoryCheck && config.minFreeMb > 0 && freeMb < config.minFreeMb) {
    return {
      ok: false,
      skipReason: 'skipped_low_memory',
      message: `宿主机当前可用内存 ${freeMb}MB 低于阈值 SNAPBUILD_INSPECT_MIN_FREE_MB=${config.minFreeMb}MB，为防止 OOM/Swap 抖动已优雅跳过无头浏览器检查`,
      freeMb,
      config,
    };
  }

  return { ok: true, freeMb, config };
}

// ==================== 全局共享无头 Chrome 并发信号量 ====================

let activeBrowserInspectSlots = 0;
const browserInspectWaitQueue: Array<() => void> = [];

function drainBrowserInspectQueue(): void {
  const maxConcurrency = getBrowserInspectGuardConfig().maxConcurrency;
  while (activeBrowserInspectSlots < maxConcurrency && browserInspectWaitQueue.length > 0) {
    const next = browserInspectWaitQueue.shift();
    if (next) {
      activeBrowserInspectSlots += 1;
      next();
    }
  }
}

export function getActiveBrowserInspectConcurrency(): number {
  return activeBrowserInspectSlots;
}

/**
 * 申请全局无头浏览器并发槽位（由 liveBrowserInspector 与 renderCriticService 共享，遵守 SNAPBUILD_INSPECT_MAX_CONCURRENCY）。
 */
export async function acquireBrowserInspectSlot(signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) {
    throw new Error('无头浏览器检查等待并发槽位时已取消');
  }

  const maxConcurrency = getBrowserInspectGuardConfig().maxConcurrency;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeBrowserInspectSlots = Math.max(0, activeBrowserInspectSlots - 1);
    drainBrowserInspectQueue();
  };

  if (activeBrowserInspectSlots < maxConcurrency) {
    activeBrowserInspectSlots += 1;
    return release;
  }

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const idx = browserInspectWaitQueue.indexOf(wake);
      if (idx !== -1) {
        browserInspectWaitQueue.splice(idx, 1);
      }
      reject(new Error('无头浏览器检查等待并发槽位时已取消'));
    };
    const wake = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    browserInspectWaitQueue.push(wake);
  });

  return release;
}

// ==================== 统一无头 Chrome 启动参数与进程树回收 ====================

export function buildHeadlessChromeArgs(
  userDataDir: string,
  options?: { angleBackend?: 'swiftshader-webgl' | 'swiftshader' },
): string[] {
  const angleBackend = options?.angleBackend ?? 'swiftshader-webgl';
  return [
    '--headless=new',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    `--use-angle=${angleBackend}`,
    '--enable-webgl',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--metrics-recording-only',
    '--disable-gpu-shader-disk-cache',
    '--hide-scrollbars',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];
}

/**
 * 托管启动无头 Chrome：
 * - POSIX（Linux/macOS）下以 `detached: true` 建立独立进程组，便于后续用 `process.kill(-pid, 'SIGKILL')`
 *   一次性回收主进程及所有 SwiftShader GPU / Renderer 子进程，彻底杜绝僵尸/孤儿进程泄漏。
 */
export function spawnManagedHeadlessChrome(chromePath: string, args: string[]): ChildProcess {
  return spawn(chromePath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
}

/**
 * 彻底回收无头 Chrome 完整进程树并销毁管道句柄。
 */
export function killManagedChromeProcessTree(proc: ChildProcess | null | undefined): void {
  if (!proc) return;
  try {
    if (!proc.killed) {
      if (process.platform === 'win32' && proc.pid) {
        execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
          stdio: 'ignore',
          timeout: 4000,
          windowsHide: true,
        });
      } else if (proc.pid) {
        try {
          // 负 PID 精准查杀整个独立进程组（主进程 + renderer + gpu/swiftshader 子进程）
          process.kill(-proc.pid, 'SIGKILL');
        } catch {
          proc.kill('SIGKILL');
        }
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

export function formatBrowserSkipHumanReason(skipReason: string | undefined): string {
  switch (skipReason) {
    case 'skipped_disabled':
      return '站点已通过 SNAPBUILD_VISUAL_INSPECT_ENABLED=false 关闭无头浏览器视觉检查';
    case 'skipped_low_memory':
      return '宿主机当前可用内存低于 SNAPBUILD_INSPECT_MIN_FREE_MB 保护阈值，已主动跳过视觉截图检查';
    case 'NO_BROWSER_AVAILABLE':
      return '宿主机未检测到无头 Chrome/Edge，已跳过浏览器自检';
    case 'SANDBOX_RUNTIME_MISSING':
      return '离线沙箱运行时产物未构建，已跳过离线浏览器自检';
    default:
      return skipReason || '已跳过无头浏览器视觉检查';
  }
}
