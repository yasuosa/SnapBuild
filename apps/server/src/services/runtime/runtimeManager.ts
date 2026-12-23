import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  BackendStack,
  FullstackRuntimeProviderKind,
  FullstackRuntimeStatus,
  RuntimeApiTrace,
  RuntimeCapabilitiesResponse,
  RuntimeLogLine,
  RuntimeStatusResponse,
} from '@snapbuild/shared';
import { getSession, getVersion, getVersionFiles } from '../../db/repositories.js';
import { sanitizeFilePath } from '../../security/pathSanitizer.js';
import { AppError } from '../../utils/httpError.js';
import { siteConfigService } from '../siteConfigService.js';

const MAX_CONCURRENT_RUNTIMES = 3;
const RUNTIME_IDLE_TTL_MS = 15 * 60 * 1000;
const MAX_LOG_LINES = 200;
const MAX_TRACE_ITEMS = 50;
const STARTUP_WAIT_TIMEOUT_MS = 12_000;
const PROXY_TIMEOUT_MS = 20_000;

interface ManagedRuntimeInstance {
  id: string;
  sessionId: string;
  ownerId: string;
  versionId: string;
  proxyToken: string;
  backendStack: BackendStack;
  providerKind: FullstackRuntimeProviderKind;
  status: FullstackRuntimeStatus;
  port: number;
  workDir: string;
  dockerContainerName?: string;
  proc: ChildProcess | null;
  startedAt: number;
  lastAccessAt: number;
  expiresAt: number;
  errorMessage: string | null;
  logs: RuntimeLogLine[];
  traces: RuntimeApiTrace[];
}

function checkCommandExists(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, {
      stdio: 'ignore',
      timeout: 2500,
      windowsHide: true,
    });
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
        else reject(new Error('无法分配本机回环端口'));
      });
    });
  });
}

async function waitForPortListening(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 400);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(false);
      });
    });
    if (open) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function appendLog(inst: ManagedRuntimeInstance, stream: RuntimeLogLine['stream'], raw: string) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const now = Date.now();
  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (!trimmed) continue;
    inst.logs.push({ ts: now, stream, text: trimmed.slice(0, 600) });
    if (inst.logs.length > MAX_LOG_LINES) {
      inst.logs.shift();
    }
  }
}

/**
 * L2 可插拔全栈后端运行态管理器：
 * - 自动探测宿主机 Docker 容器引擎与 Node / Python / Go 工具链；
 * - 按会话隔离挂卷启动 backend/，严格绑定 127.0.0.1 回环端口，支持空闲 15 分钟自动回收与进程树清理；
 * - 提供带会话鉴权的反向代理、实时终端日志缓冲与接口请求追踪。
 */
class FullstackRuntimeManager {
  private readonly instancesBySession = new Map<string, ManagedRuntimeInstance>();
  private cachedCapabilities: {
    checkedAt: number;
    docker: boolean;
    node: boolean;
    python: boolean;
    go: boolean;
  } | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      void this.evictExpired();
    }, 60_000);
    this.cleanupTimer.unref();
  }

  private probeHostTools(): { docker: boolean; node: boolean; python: boolean; go: boolean } {
    const now = Date.now();
    if (this.cachedCapabilities && now - this.cachedCapabilities.checkedAt < 60_000) {
      return {
        docker: this.cachedCapabilities.docker,
        node: this.cachedCapabilities.node,
        python: this.cachedCapabilities.python,
        go: this.cachedCapabilities.go,
      };
    }
    const docker = checkCommandExists('docker', ['info']);
    const node = checkCommandExists(process.execPath, ['--version']);
    const python =
      checkCommandExists('python', ['--version']) || checkCommandExists('python3', ['--version']);
    const go = checkCommandExists('go', ['version']);
    this.cachedCapabilities = { checkedAt: now, docker, node, python, go };
    return { docker, node, python, go };
  }

  getCapabilities(db: DatabaseSync): RuntimeCapabilitiesResponse {
    const enabled = siteConfigService.getConfig(db).enableFullstackRuntime;
    const tools = this.probeHostTools();
    const forcedProvider = process.env.SNAPBUILD_RUNTIME_PROVIDER?.trim().toLowerCase();
    const preferredProvider: FullstackRuntimeProviderKind =
      forcedProvider === 'docker' || (forcedProvider !== 'local' && tools.docker)
        ? 'docker'
        : 'local';
    return {
      enabled,
      dockerAvailable: tools.docker,
      nodeAvailable: tools.node,
      pythonAvailable: tools.python,
      goAvailable: tools.go,
      preferredProvider,
      activeInstances: this.instancesBySession.size,
      maxInstances: MAX_CONCURRENT_RUNTIMES,
    };
  }

  getStatus(db: DatabaseSync, sessionId: string, ownerId: string): RuntimeStatusResponse {
    const enabled = siteConfigService.getConfig(db).enableFullstackRuntime;
    const inst = this.instancesBySession.get(sessionId);
    if (!inst || inst.ownerId !== ownerId) {
      return {
        enabled,
        sessionId,
        instanceId: null,
        versionId: null,
        backendStack: null,
        providerKind: null,
        status: 'stopped',
        proxyBasePath: null,
        startedAt: null,
        expiresAt: null,
        errorMessage: null,
        logs: [],
        traces: [],
      };
    }
    return this.toStatusView(inst, enabled);
  }

  private toStatusView(inst: ManagedRuntimeInstance, enabled: boolean): RuntimeStatusResponse {
    return {
      enabled,
      sessionId: inst.sessionId,
      instanceId: inst.id,
      versionId: inst.versionId,
      backendStack: inst.backendStack,
      providerKind: inst.providerKind,
      status: inst.status,
      proxyBasePath:
        inst.status === 'running'
          ? `/api/runtime/${inst.sessionId}/proxy/${inst.proxyToken}`
          : null,
      startedAt: inst.startedAt,
      expiresAt: inst.expiresAt,
      errorMessage: inst.errorMessage,
      logs: [...inst.logs],
      traces: [...inst.traces],
    };
  }

  private async evictExpired(): Promise<void> {
    const now = Date.now();
    for (const [sessionId, inst] of this.instancesBySession.entries()) {
      if (now >= inst.expiresAt) {
        await this.stopInstance(sessionId, inst.ownerId);
      }
    }
  }

  async stopInstance(sessionId: string, ownerId: string): Promise<void> {
    const inst = this.instancesBySession.get(sessionId);
    if (!inst || inst.ownerId !== ownerId) {
      return;
    }
    this.instancesBySession.delete(sessionId);
    inst.status = 'stopped';

    if (inst.dockerContainerName) {
      try {
        execFileSync('docker', ['rm', '-f', inst.dockerContainerName], {
          stdio: 'ignore',
          timeout: 5000,
          windowsHide: true,
        });
      } catch {
        // 忽略容器已退出
      }
    }

    if (inst.proc && !inst.proc.killed) {
      try {
        if (process.platform === 'win32' && inst.proc.pid) {
          execFileSync('taskkill', ['/PID', String(inst.proc.pid), '/T', '/F'], {
            stdio: 'ignore',
            timeout: 4000,
            windowsHide: true,
          });
        } else {
          inst.proc.kill('SIGKILL');
        }
      } catch {
        try {
          inst.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }

    try {
      fs.rmSync(inst.workDir, { recursive: true, force: true });
    } catch {
      // ignore temp dir cleanup failure
    }
  }

  async stopAll(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    const entries = Array.from(this.instancesBySession.values());
    for (const inst of entries) {
      await this.stopInstance(inst.sessionId, inst.ownerId);
    }
  }

  async startForSession(
    db: DatabaseSync,
    params: { sessionId: string; ownerId: string; versionId?: string },
  ): Promise<RuntimeStatusResponse> {
    const enabled = siteConfigService.getConfig(db).enableFullstackRuntime;
    if (!enabled) {
      throw new AppError(
        403,
        'FULLSTACK_RUNTIME_DISABLED',
        '管理员已关闭真实全栈后端运行时（可在管理后台站点设置中重新开启）',
      );
    }

    const session = getSession(db, params.sessionId, params.ownerId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或无访问权限');
    }

    const targetVersionId = params.versionId || session.activeVersionId;
    if (!targetVersionId) {
      throw new AppError(400, 'NO_ACTIVE_VERSION', '当前会话尚无已生成版本，无法启动后端运行态');
    }
    const version = getVersion(db, session.id, targetVersionId);
    if (!version) {
      throw new AppError(404, 'VERSION_NOT_FOUND', '指定版本不存在');
    }
    if (version.backendStack === 'none') {
      throw new AppError(400, 'NOT_FULLSTACK_VERSION', '当前版本为纯前端项目，无需启动后端运行态');
    }

    // 停掉该会话已有的旧运行实例
    if (this.instancesBySession.has(session.id)) {
      await this.stopInstance(session.id, params.ownerId);
    }

    if (this.instancesBySession.size >= MAX_CONCURRENT_RUNTIMES) {
      throw new AppError(
        429,
        'RUNTIME_POOL_FULL',
        `当前全栈运行实例已达并发上限（${MAX_CONCURRENT_RUNTIMES} 个），请先停止其他会话的后端实例`,
      );
    }

    const files = getVersionFiles(db, version.id);
    const backendFiles = files.filter((f) => f.path.replace(/\\/g, '/').startsWith('backend/'));
    if (backendFiles.length === 0) {
      throw new AppError(400, 'NO_BACKEND_FILES', '当前版本中未找到 backend/ 后端源码文件');
    }

    const instanceId = `rt_${crypto.randomBytes(6).toString('hex')}`;
    const proxyToken = crypto.randomBytes(16).toString('hex');
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `snapbuild-${instanceId}-`));
    const backendDir = path.join(workDir, 'backend');
    fs.mkdirSync(backendDir, { recursive: true });

    for (const file of backendFiles) {
      const safeRel = sanitizeFilePath(file.path);
      const dest = path.resolve(workDir, safeRel);
      if (!dest.startsWith(workDir + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.content, 'utf8');
    }

    const port = await allocateLoopbackPort();
    const caps = this.getCapabilities(db);
    const providerKind: FullstackRuntimeProviderKind = caps.preferredProvider;
    const now = Date.now();

    const inst: ManagedRuntimeInstance = {
      id: instanceId,
      sessionId: session.id,
      ownerId: params.ownerId,
      versionId: version.id,
      proxyToken,
      backendStack: version.backendStack,
      providerKind,
      status: 'starting',
      port,
      workDir,
      proc: null,
      startedAt: now,
      lastAccessAt: now,
      expiresAt: now + RUNTIME_IDLE_TTL_MS,
      errorMessage: null,
      logs: [],
      traces: [],
    };
    this.instancesBySession.set(session.id, inst);

    appendLog(
      inst,
      'system',
      `正在启动 L2 全栈后端运行态 [${version.backendStack}] (provider=${providerKind}, port=127.0.0.1:${port})`,
    );

    try {
      const proc = this.spawnBackendProcess(inst, backendDir);
      inst.proc = proc;

      proc.stdout?.on('data', (chunk: Buffer) => appendLog(inst, 'stdout', chunk.toString('utf8')));
      proc.stderr?.on('data', (chunk: Buffer) => appendLog(inst, 'stderr', chunk.toString('utf8')));
      proc.once('exit', (code, signal) => {
        if (inst.status !== 'stopped') {
          inst.status = code === 0 ? 'stopped' : 'error';
          inst.errorMessage =
            code === 0 ? null : `后端进程已退出（code=${code ?? 'null'}, signal=${signal ?? 'none'}）`;
          appendLog(inst, 'system', inst.errorMessage ?? '后端进程正常结束');
        }
      });
      proc.once('error', (err) => {
        inst.status = 'error';
        inst.errorMessage = err.message;
        appendLog(inst, 'stderr', `启动后端进程失败：${err.message}`);
      });

      const listening = await waitForPortListening(port, STARTUP_WAIT_TIMEOUT_MS);
      if (!listening) {
        if (inst.status === 'starting') {
          inst.status = 'error';
          inst.errorMessage = `后端服务在 ${STARTUP_WAIT_TIMEOUT_MS / 1000}s 内未监听端口 ${port}，请检查下方日志输出`;
          appendLog(inst, 'system', inst.errorMessage);
        }
      } else if (inst.status === 'starting') {
        inst.status = 'running';
        appendLog(inst, 'system', `后端服务已就绪：127.0.0.1:${port}（受控代理通道已激活）`);
      }

      return this.toStatusView(inst, enabled);
    } catch (err) {
      inst.status = 'error';
      inst.errorMessage = err instanceof Error ? err.message : String(err);
      appendLog(inst, 'stderr', inst.errorMessage);
      return this.toStatusView(inst, enabled);
    }
  }

  private spawnBackendProcess(inst: ManagedRuntimeInstance, backendDir: string): ChildProcess {
    const portStr = String(inst.port);

    if (inst.providerKind === 'docker') {
      const containerName = `snapbuild-${inst.id}`;
      inst.dockerContainerName = containerName;
      let image = 'node:22-alpine';
      let cmdArgs = ['sh', '-c', 'npx -y tsx src/index.ts'];
      if (inst.backendStack === 'python-fastapi') {
        image = 'python:3.12-slim';
        cmdArgs = ['sh', '-c', `uvicorn main:app --host 0.0.0.0 --port ${portStr}`];
      } else if (inst.backendStack === 'go-gin') {
        image = 'golang:1.23-alpine';
        cmdArgs = ['sh', '-c', 'go run main.go'];
      }
      return spawn(
        'docker',
        [
          'run',
          '--rm',
          '--name',
          containerName,
          '--memory=256m',
          '--cpus=0.5',
          '-p',
          `127.0.0.1:${portStr}:${portStr}`,
          '-e',
          `PORT=${portStr}`,
          '-v',
          `${backendDir}:/app`,
          '-w',
          '/app',
          image,
          ...cmdArgs,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
    }

    // 本地隔离进程模式（绑定 127.0.0.1，支持纯 JS/TS Node、FastAPI 与 Go Gin）
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: portStr,
      HOST: '127.0.0.1',
      NODE_ENV: 'development',
    };

    if (inst.backendStack === 'node-ts') {
      const entryCandidates = ['src/index.ts', 'src/index.mjs', 'src/index.js', 'index.ts', 'index.mjs', 'index.js'];
      const entry = entryCandidates.find((c) => fs.existsSync(path.join(backendDir, c))) ?? 'src/index.ts';
      const isPlainJs = entry.endsWith('.js') || entry.endsWith('.mjs');
      if (isPlainJs) {
        return spawn(process.execPath, [entry], {
          cwd: backendDir,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
      }
      const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      return spawn(npxCmd, ['tsx', entry], {
        cwd: backendDir,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }

    if (inst.backendStack === 'python-fastapi') {
      const pyCmd = checkCommandExists('python', ['--version']) ? 'python' : 'python3';
      return spawn(pyCmd, ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', portStr], {
        cwd: backendDir,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }

    // go-gin
    return spawn('go', ['run', 'main.go'], {
      cwd: backendDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  async proxyRequest(params: {
    sessionId: string;
    ownerId?: string;
    proxyToken?: string;
    subPath: string;
    method: string;
    headers: Headers;
    body?: ArrayBuffer;
    signal?: AbortSignal;
  }): Promise<{ status: number; headers: Record<string, string>; body: ArrayBuffer }> {
    const inst = this.instancesBySession.get(params.sessionId);
    if (!inst) {
      throw new AppError(404, 'RUNTIME_NOT_RUNNING', '该会话未启动全栈后端运行态或无访问权限');
    }
    const tokenMatches = (() => {
      if (!params.proxyToken || params.proxyToken.length !== inst.proxyToken.length) return false;
      try {
        return crypto.timingSafeEqual(
          Buffer.from(params.proxyToken, 'utf8'),
          Buffer.from(inst.proxyToken, 'utf8'),
        );
      } catch {
        return false;
      }
    })();
    const ownerMatches = Boolean(params.ownerId && inst.ownerId === params.ownerId);
    if (!tokenMatches && !ownerMatches) {
      throw new AppError(404, 'RUNTIME_NOT_RUNNING', '该会话未启动全栈后端运行态或无访问权限');
    }
    if (inst.status !== 'running') {
      throw new AppError(503, 'RUNTIME_UNAVAILABLE', `后端运行态当前状态为 ${inst.status}`);
    }

    inst.lastAccessAt = Date.now();
    inst.expiresAt = inst.lastAccessAt + RUNTIME_IDLE_TTL_MS;

    const cleanSub = params.subPath.startsWith('/') ? params.subPath : `/${params.subPath}`;
    const targetUrl = `http://127.0.0.1:${inst.port}${cleanSub}`;

    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of params.headers.entries()) {
      const lower = k.toLowerCase();
      if (
        lower === 'host' ||
        lower === 'cookie' ||
        lower === 'authorization' ||
        lower === 'connection' ||
        lower === 'content-length'
      ) {
        continue;
      }
      forwardHeaders[k] = v;
    }

    const startedAt = Date.now();
    const timeoutSignal = AbortSignal.timeout(PROXY_TIMEOUT_MS);
    const combinedSignal = params.signal
      ? AbortSignal.any([params.signal, timeoutSignal])
      : timeoutSignal;

    const res = await fetch(targetUrl, {
      method: params.method,
      headers: forwardHeaders,
      body:
        params.method !== 'GET' && params.method !== 'HEAD' && params.body && params.body.byteLength > 0
          ? params.body
          : undefined,
      redirect: 'manual',
      signal: combinedSignal,
    });

    const respBuf = await res.arrayBuffer();
    const durationMs = Date.now() - startedAt;

    inst.traces.push({
      id: `tr_${crypto.randomBytes(4).toString('hex')}`,
      ts: Date.now(),
      method: params.method.toUpperCase(),
      path: cleanSub.slice(0, 180),
      status: res.status,
      durationMs,
    });
    if (inst.traces.length > MAX_TRACE_ITEMS) {
      inst.traces.shift();
    }

    const outHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
    };
    const ct = res.headers.get('content-type');
    if (ct) outHeaders['Content-Type'] = ct;

    return { status: res.status, headers: outHeaders, body: respBuf };
  }
}

export const fullstackRuntimeManager = new FullstackRuntimeManager();
