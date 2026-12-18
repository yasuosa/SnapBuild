import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  PluginPermission,
  PluginRuntimeToolSummary,
  ProviderPluginMeta,
  TestProviderResponse,
} from '@snapbuild/shared';
import { getInstalledPluginRecord, listInstalledPluginRecords } from '../db/repositories.js';
import type {
  LLMAgentChunk,
  LLMAgentTurnRequest,
  LLMGenerateRequest,
  LLMProviderPlugin,
  LLMStreamChunk,
  LLMToolDefinition,
} from '../llm/plugin.js';
import { ProviderRequestError } from '../llm/providers/streamHelpers.js';
import { providerRegistry } from '../llm/registry.js';
import { decryptSecrets } from '../security/keyVault.js';
import { buildMinimalChildEnv } from '../security/minimalEnv.js';
import { AppError } from '../utils/httpError.js';
import { getPluginWorkerHostPath, resolveStoredProjectPath } from '../utils/paths.js';

const WORKER_INIT_TIMEOUT_MS = 10_000;
const WORKER_TOOL_TIMEOUT_MS = 25_000;
const WORKER_PROVIDER_TEST_TIMEOUT_MS = 25_000;
const WORKER_PROVIDER_STREAM_IDLE_TIMEOUT_MS = 60_000;
const WORKER_PROVIDER_STREAM_TOTAL_TIMEOUT_MS = 300_000;
const WORKER_MAX_OUTPUT_BYTES = 24 * 1024;

export interface WorkerToolMeta {
  name: string;
  exposedName: string;
  description: string;
  readOnly: boolean;
  parameters: Record<string, unknown>;
}

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
}

interface ActiveStreamChannel {
  push: (item: { done: true; error?: Error } | { done: false; chunk: unknown }) => void;
}

interface ManagedWorker {
  pluginId: string;
  entryPath: string;
  pluginDir: string;
  kind: 'tool' | 'provider';
  child: ChildProcess;
  tools: WorkerToolMeta[];
  providerMeta?: ProviderPluginMeta;
  supportsAgentTurn?: boolean;
  pendingRpcs: Map<string, PendingRpc>;
  activeStreams: Map<string, ActiveStreamChannel>;
  alive: boolean;
}

export interface AgentPluginToolRoute {
  pluginId: string;
  toolName: string;
  readOnly: boolean;
  permissions: PluginPermission[];
  description: string;
  config: Record<string, string | number | boolean>;
  secrets: Record<string, string>;
}

export function buildPluginExposedToolName(pluginId: string, toolName: string): string {
  const sPlugin =
    pluginId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '') || 'plugin';
  const sTool =
    toolName
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '') || 'tool';

  const full = `plugin__${sPlugin}__${sTool}`;
  if (full.length <= 64) {
    return full;
  }

  const sha8 = crypto
    .createHash('sha256')
    .update(`${pluginId}:${toolName}`)
    .digest('hex')
    .slice(0, 8);
  return `plugin__${sPlugin.slice(0, 18)}__${sTool.slice(0, 24)}_${sha8}`;
}

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return text;
  }
  return `${buf.subarray(0, maxBytes).toString('utf8')}\n...[插件输出超过 24KB 上限，已自动截断]...`;
}

function killProcessHard(child: ChildProcess): void {
  try {
    child.disconnect();
  } catch {
    // 忽略未连接状态
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // 忽略已退出进程
  }
  const timer = setTimeout(() => {
    try {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    } catch {
      // 忽略
    }
  }, 1500);
  timer.unref?.();
}

/**
 * 终止子进程并等待进程句柄完全退出，避免 Windows 下 cwd 句柄未释放导致立即删除插件目录报 EPERM。
 */
function killProcessAndWait(child: ChildProcess, maxWaitMs = 2000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(sigkillTimer);
      clearTimeout(giveUpTimer);
      child.off('exit', finish);
      child.off('close', finish);
      resolve();
    };

    child.once('exit', finish);
    child.once('close', finish);

    try {
      child.disconnect();
    } catch {
      // 忽略未连接状态
    }
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }

    const sigkillTimer = setTimeout(() => {
      try {
        if (child.exitCode === null) {
          child.kill('SIGKILL');
        }
      } catch {
        // 忽略
      }
    }, Math.min(800, maxWaitMs));

    const giveUpTimer = setTimeout(finish, maxWaitMs);
    sigkillTimer.unref?.();
    giveUpTimer.unref?.();
  });
}

class PluginWorkerRunner {
  private readonly workers = new Map<string, ManagedWorker>();

  isWorkerAlive(pluginId: string): boolean {
    const worker = this.workers.get(pluginId);
    return Boolean(
      worker && worker.alive && worker.child.connected && worker.child.exitCode === null,
    );
  }

  getWorkerToolCount(pluginId: string): number {
    const worker = this.workers.get(pluginId);
    if (!worker || !this.isWorkerAlive(pluginId)) {
      return 0;
    }
    return worker.tools.length;
  }

  async restartPluginWorker(
    db: DatabaseSync,
    pluginId: string,
  ): Promise<{ workerAlive: boolean; toolCount: number }> {
    const rec = getInstalledPluginRecord(db, pluginId);
    if (!rec) {
      throw new AppError(404, 'PLUGIN_NOT_FOUND', `未找到已安装插件：${pluginId}`);
    }
    if (!rec.hasCode || !rec.codePath || (rec.kind !== 'tool' && rec.kind !== 'provider')) {
      throw new AppError(
        400,
        'PLUGIN_NOT_CODE_WORKER',
        `插件「${rec.manifest.name}」不包含独立代码 Worker，无需重启`,
      );
    }
    if (!rec.codeApproved) {
      throw new AppError(403, 'PLUGIN_CODE_NOT_APPROVED', '该插件代码尚未获准执行');
    }
    if (!rec.enabled) {
      throw new AppError(400, 'PLUGIN_DISABLED', '该插件当前已停用，请先启用后再重启 Worker');
    }

    const absCodePath = resolveStoredProjectPath(rec.codePath);
    const started = await this.startPluginWorker(
      rec.pluginId,
      absCodePath,
      path.dirname(absCodePath),
      rec.kind,
    );
    return {
      workerAlive: this.isWorkerAlive(rec.pluginId),
      toolCount: started.tools.length,
    };
  }

  getRuntimeToolsSummary(pluginId: string): PluginRuntimeToolSummary[] | undefined {
    const worker = this.workers.get(pluginId);
    if (!worker || worker.kind !== 'tool') {
      return undefined;
    }
    return worker.tools.map((t) => ({
      name: t.name,
      exposedName: t.exposedName,
      description: t.description,
      readOnly: t.readOnly,
    }));
  }

  private rejectAllPending(worker: ManagedWorker, reason: string): void {
    const err = new Error(reason);
    for (const [reqId, rpc] of worker.pendingRpcs.entries()) {
      clearTimeout(rpc.timer);
      if (rpc.signal && rpc.onAbort) {
        rpc.signal.removeEventListener('abort', rpc.onAbort);
      }
      worker.pendingRpcs.delete(reqId);
      rpc.reject(err);
    }
    for (const [reqId, stream] of worker.activeStreams.entries()) {
      worker.activeStreams.delete(reqId);
      stream.push({ done: true, error: err });
    }
  }

  async stopPluginWorker(pluginId: string): Promise<void> {
    const existing = this.workers.get(pluginId);
    if (!existing) {
      return;
    }
    existing.alive = false;
    this.workers.delete(pluginId);
    if (existing.kind === 'provider') {
      providerRegistry.unregisterDynamicPlugin(pluginId);
    }
    this.rejectAllPending(existing, '插件工作进程已停用');
    await killProcessAndWait(existing.child);
  }

  async shutdownAll(): Promise<void> {
    const ids = Array.from(this.workers.keys());
    await Promise.allSettled(ids.map((id) => this.stopPluginWorker(id)));
  }

  /**
   * 在独立隔离 Node 子进程中启动并验证第三方 JS 插件（支持 tool 与 provider）。
   */
  async startPluginWorker(
    pluginId: string,
    entryPath: string,
    pluginDir: string,
    expectedKind?: 'tool' | 'provider',
  ): Promise<{
    kind: 'tool' | 'provider';
    tools: WorkerToolMeta[];
    providerMeta?: ProviderPluginMeta;
  }> {
    await this.stopPluginWorker(pluginId);

    const absEntryPath = resolveStoredProjectPath(entryPath);
    const absPluginDir = resolveStoredProjectPath(pluginDir);

    const hostPath = getPluginWorkerHostPath();
    if (!fs.existsSync(hostPath)) {
      throw new Error(`未找到插件隔离宿主脚本：${hostPath}`);
    }
    if (!fs.existsSync(absEntryPath)) {
      throw new Error(`插件入口文件不存在：${absEntryPath}`);
    }

    const child = spawn(process.execPath, [hostPath, absEntryPath], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      cwd: absPluginDir,
      windowsHide: true,
      env: buildMinimalChildEnv({
        SNAPBUILD_PLUGIN_ID: pluginId,
      }),
    });

    let stderrTail = '';
    child.stdout?.on('data', () => {
      // 排空 stdout 防止管道满阻塞
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
    });

    let readyPayload: Record<string, unknown>;
    try {
      readyPayload = await new Promise<Record<string, unknown>>((resolve, reject) => {
        let settled = false;
        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.off('message', onInitMessage);
          child.off('error', onInitError);
          child.off('exit', onInitExit);
          fn();
        };

        const timer = setTimeout(() => {
          done(() =>
            reject(new Error(`插件 ${pluginId} 初始化超时（${WORKER_INIT_TIMEOUT_MS / 1000}秒）`)),
          );
        }, WORKER_INIT_TIMEOUT_MS);

        const onInitMessage = (msg: unknown) => {
          if (!msg || typeof msg !== 'object') return;
          const obj = msg as Record<string, unknown>;
          if (obj.type === 'ready') {
            done(() => resolve(obj));
          } else if (obj.type === 'init_error') {
            done(() => reject(new Error(String(obj.message || '插件初始化失败'))));
          }
        };

        const onInitError = (err: Error) => {
          done(() => reject(new Error(`无法启动插件子进程：${err.message}`)));
        };

        const onInitExit = (code: number | null) => {
          done(() =>
            reject(
              new Error(
                `插件子进程提前退出（code=${code}）${stderrTail.trim() ? `：${stderrTail.trim().slice(0, 300)}` : ''}`,
              ),
            ),
          );
        };

        child.on('message', onInitMessage);
        child.on('error', onInitError);
        child.on('exit', onInitExit);
      });
    } catch (initErr) {
      await killProcessAndWait(child);
      throw initErr;
    }

    const kind = readyPayload.kind === 'provider' ? 'provider' : 'tool';
    if (expectedKind && kind !== expectedKind) {
      await killProcessAndWait(child);
      throw new Error(`插件导出类型为 "${kind}"，与声明类型 "${expectedKind}" 不一致`);
    }

    const tools: WorkerToolMeta[] = [];
    if (kind === 'tool' && Array.isArray(readyPayload.tools)) {
      for (const rawTool of readyPayload.tools) {
        if (!rawTool || typeof rawTool !== 'object') continue;
        const t = rawTool as Record<string, unknown>;
        const name = String(t.name ?? '').trim();
        if (!name) continue;
        tools.push({
          name,
          exposedName: buildPluginExposedToolName(pluginId, name),
          description: String(t.description ?? name),
          readOnly: Boolean(t.readOnly),
          parameters:
            t.parameters && typeof t.parameters === 'object' && !Array.isArray(t.parameters)
              ? (t.parameters as Record<string, unknown>)
              : { type: 'object', properties: {} },
        });
      }
      if (tools.length === 0) {
        await killProcessAndWait(child);
        throw new Error('tool 类型插件未暴露任何有效工具');
      }
    }

    let providerMeta: ProviderPluginMeta | undefined;
    let supportsAgentTurn = false;
    if (kind === 'provider') {
      const rawMeta = readyPayload.meta as ProviderPluginMeta | undefined;
      if (!rawMeta || typeof rawMeta !== 'object') {
        await killProcessAndWait(child);
        throw new Error('provider 类型插件缺少 meta 描述');
      }
      if (providerRegistry.isBuiltinPlugin(pluginId) || providerRegistry.isBuiltinPlugin(rawMeta.id)) {
        await killProcessAndWait(child);
        throw new Error(`禁止第三方插件覆盖内置模型提供方（${rawMeta.id}）`);
      }
      providerMeta = {
        ...rawMeta,
        id: pluginId,
        isBuiltin: false,
      };
      supportsAgentTurn = Boolean(readyPayload.supportsAgentTurn);
    }

    const managed: ManagedWorker = {
      pluginId,
      entryPath: absEntryPath,
      pluginDir: absPluginDir,
      kind,
      child,
      tools,
      providerMeta,
      supportsAgentTurn,
      pendingRpcs: new Map(),
      activeStreams: new Map(),
      alive: true,
    };

    child.on('message', (msg: unknown) => {
      if (!msg || typeof msg !== 'object') return;
      const obj = msg as Record<string, unknown>;
      const reqId = typeof obj.requestId === 'string' ? obj.requestId : '';

      if (obj.type === 'tool_result' || obj.type === 'provider_test_result') {
        const rpc = managed.pendingRpcs.get(reqId);
        if (rpc) {
          clearTimeout(rpc.timer);
          if (rpc.signal && rpc.onAbort) {
            rpc.signal.removeEventListener('abort', rpc.onAbort);
          }
          managed.pendingRpcs.delete(reqId);
          rpc.resolve(obj);
        }
        return;
      }

      if (obj.type === 'stream_chunk') {
        const ch = managed.activeStreams.get(reqId);
        ch?.push({ done: false, chunk: obj.chunk });
        return;
      }

      if (obj.type === 'stream_end') {
        const ch = managed.activeStreams.get(reqId);
        if (ch) {
          managed.activeStreams.delete(reqId);
          if (obj.ok) {
            ch.push({ done: true });
          } else {
            ch.push({
              done: true,
              error: new ProviderRequestError(
                String(obj.code || 'PLUGIN_STREAM_ERROR'),
                String(obj.error || '第三方模型插件流式调用失败'),
              ),
            });
          }
        }
      }
    });

    child.on('exit', () => {
      managed.alive = false;
      this.rejectAllPending(managed, `插件 ${pluginId} 子进程意外退出`);
    });

    this.workers.set(pluginId, managed);

    if (kind === 'provider' && providerMeta) {
      const dynamicPlugin = this.createDynamicProviderAdapter(
        pluginId,
        providerMeta,
        supportsAgentTurn,
      );
      providerRegistry.registerDynamicPlugin(dynamicPlugin);
    }

    return { kind, tools, providerMeta };
  }

  private async ensureAliveWorker(pluginId: string): Promise<ManagedWorker> {
    const existing = this.workers.get(pluginId);
    if (!existing) {
      throw new Error(`插件 ${pluginId} 尚未启动`);
    }
    if (existing.alive && existing.child.connected && existing.child.exitCode === null) {
      return existing;
    }
    await this.startPluginWorker(
      existing.pluginId,
      existing.entryPath,
      existing.pluginDir,
      existing.kind,
    );
    return this.workers.get(pluginId)!;
  }

  private async restartWorkerAfterTimeout(worker: ManagedWorker): Promise<void> {
    const { pluginId, entryPath, pluginDir, kind } = worker;
    worker.alive = false;
    killProcessHard(worker.child);
    try {
      await this.startPluginWorker(pluginId, entryPath, pluginDir, kind);
    } catch (err) {
      console.warn(
        `[plugins] 超时后自动重启插件 ${pluginId} 失败:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  /**
   * 通过 IPC 在隔离进程内调用插件工具（单次 25s 超时自动强杀并重启进程）。
   */
  async invokeTool(
    pluginId: string,
    toolName: string,
    args: Record<string, unknown>,
    config: Record<string, string | number | boolean>,
    secrets: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    summary: string;
    output: string;
    durationMs: number;
  }> {
    const startedAt = Date.now();
    let worker: ManagedWorker;
    try {
      worker = await this.ensureAliveWorker(pluginId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        summary: `插件 ${pluginId} 未就绪：${msg.slice(0, 80)}`,
        output: JSON.stringify({ ok: false, error: msg }),
        durationMs: Date.now() - startedAt,
      };
    }

    const requestId = crypto.randomUUID();

    try {
      const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const onAbort = () => {
          const rpc = worker.pendingRpcs.get(requestId);
          if (!rpc) return;
          clearTimeout(rpc.timer);
          worker.pendingRpcs.delete(requestId);
          try {
            worker.child.send({ type: 'abort', requestId });
          } catch {
            // 忽略
          }
          reject(new Error('插件工具执行已中止'));
        };

        if (signal?.aborted) {
          reject(new Error('插件工具执行已中止'));
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
          worker.pendingRpcs.delete(requestId);
          signal?.removeEventListener('abort', onAbort);
          void this.restartWorkerAfterTimeout(worker);
          reject(
            new Error(
              `插件工具 ${pluginId}/${toolName} 执行超时（${WORKER_TOOL_TIMEOUT_MS / 1000}秒），已强杀并重启隔离进程`,
            ),
          );
        }, WORKER_TOOL_TIMEOUT_MS);

        worker.pendingRpcs.set(requestId, { resolve, reject, timer, onAbort, signal });
        worker.child.send({
          type: 'invoke_tool',
          requestId,
          toolName,
          args,
          config,
          secrets,
        });
      });

      const ok = Boolean(response.ok);
      const rawOutput =
        typeof response.output === 'string'
          ? response.output
          : typeof response.error === 'string'
            ? response.error
            : JSON.stringify(response);
      const summary =
        typeof response.summary === 'string' && response.summary.trim()
          ? response.summary
          : ok
            ? `插件 ${pluginId}/${toolName} 执行成功`
            : `插件 ${pluginId}/${toolName} 执行失败`;

      return {
        ok,
        summary,
        output: truncateUtf8(rawOutput, WORKER_MAX_OUTPUT_BYTES),
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        summary: `插件 ${pluginId}/${toolName} 执行失败：${msg.slice(0, 80)}`,
        output: JSON.stringify({ ok: false, error: msg }),
        durationMs: Date.now() - startedAt,
      };
    }
  }

  private createDynamicProviderAdapter(
    pluginId: string,
    meta: ProviderPluginMeta,
    supportsAgentTurn: boolean,
  ): LLMProviderPlugin {
    const runner = this;

    async function* runStreamIpc<TChunk>(
      mode: 'generate' | 'agent',
      payload: Record<string, unknown>,
      signal: AbortSignal,
    ): AsyncGenerator<TChunk, void, unknown> {
      const worker = await runner.ensureAliveWorker(pluginId);
      const requestId = crypto.randomUUID();

      const queue: Array<{ done: true; error?: Error } | { done: false; chunk: unknown }> = [];
      let wake: (() => void) | null = null;
      let finished = false;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let totalTimer: ReturnType<typeof setTimeout> | null = null;

      const clearWatchdogTimers = () => {
        if (idleTimer !== null) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        if (totalTimer !== null) {
          clearTimeout(totalTimer);
          totalTimer = null;
        }
      };

      const wakeConsumer = () => {
        if (wake) {
          const fn = wake;
          wake = null;
          fn();
        }
      };

      const triggerStreamTimeout = (reason: 'idle' | 'total') => {
        if (finished) {
          return;
        }
        finished = true;
        clearWatchdogTimers();
        worker.activeStreams.delete(requestId);

        const timeoutMessage =
          reason === 'idle'
            ? `第三方模型插件「${pluginId}」流式响应静默超时（${Math.round(WORKER_PROVIDER_STREAM_IDLE_TIMEOUT_MS / 1000)}秒），已终止隔离进程`
            : `第三方模型插件「${pluginId}」流式响应总耗时超时（${Math.round(WORKER_PROVIDER_STREAM_TOTAL_TIMEOUT_MS / 1000)}秒），已终止隔离进程`;
        const timeoutErr = new ProviderRequestError('PROVIDER_TIMEOUT', timeoutMessage);

        try {
          worker.child.send({ type: 'abort', requestId });
        } catch {
          // 忽略 IPC 已关闭
        }

        // 强杀异常子进程并清理句柄，同时保留已注册记录以便后续请求通过 ensureAliveWorker 拉起新进程
        worker.alive = false;
        runner.rejectAllPending(worker, timeoutMessage);
        void killProcessAndWait(worker.child);

        queue.length = 0;
        queue.push({ done: true, error: timeoutErr });
        wakeConsumer();
      };

      const resetIdleTimer = () => {
        if (finished) {
          return;
        }
        if (idleTimer !== null) {
          clearTimeout(idleTimer);
        }
        idleTimer = setTimeout(() => {
          triggerStreamTimeout('idle');
        }, WORKER_PROVIDER_STREAM_IDLE_TIMEOUT_MS);
      };

      const channel: ActiveStreamChannel = {
        push(item) {
          if (finished) {
            return;
          }
          if (!item.done) {
            resetIdleTimer();
          } else {
            finished = true;
            clearWatchdogTimers();
          }
          queue.push(item);
          wakeConsumer();
        },
      };

      const onAbort = () => {
        if (finished) {
          return;
        }
        finished = true;
        clearWatchdogTimers();
        try {
          worker.child.send({ type: 'abort', requestId });
        } catch {
          // 忽略
        }
        worker.activeStreams.delete(requestId);
        queue.length = 0;
        queue.push({ done: true });
        wakeConsumer();
      };

      if (signal.aborted) {
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      worker.activeStreams.set(requestId, channel);

      resetIdleTimer();
      totalTimer = setTimeout(() => {
        triggerStreamTimeout('total');
      }, WORKER_PROVIDER_STREAM_TOTAL_TIMEOUT_MS);

      try {
        worker.child.send({
          type: 'provider_stream',
          requestId,
          mode,
          payload,
        });

        while (true) {
          if (queue.length === 0) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
          while (queue.length > 0) {
            const next = queue.shift()!;
            if (next.done) {
              if (next.error) {
                throw next.error;
              }
              return;
            }
            yield next.chunk as TChunk;
          }
        }
      } finally {
        const stillActive = !finished && worker.activeStreams.has(requestId);
        finished = true;
        clearWatchdogTimers();
        signal.removeEventListener('abort', onAbort);
        worker.activeStreams.delete(requestId);
        if (stillActive) {
          try {
            worker.child.send({ type: 'abort', requestId });
          } catch {
            // 忽略
          }
        }
        queue.length = 0;
      }
    }

    const plugin: LLMProviderPlugin = {
      meta,
      async testConnection(
        config: Record<string, unknown>,
        signal?: AbortSignal,
      ): Promise<TestProviderResponse> {
        const start = Date.now();
        try {
          const worker = await runner.ensureAliveWorker(pluginId);
          const requestId = crypto.randomUUID();
          const res = await new Promise<Record<string, unknown>>((resolve, reject) => {
            const onAbort = () => {
              const rpc = worker.pendingRpcs.get(requestId);
              if (!rpc) return;
              clearTimeout(rpc.timer);
              worker.pendingRpcs.delete(requestId);
              try {
                worker.child.send({ type: 'abort', requestId });
              } catch {
                // 忽略
              }
              reject(new Error('连接测试已中止'));
            };
            signal?.addEventListener('abort', onAbort, { once: true });

            const timer = setTimeout(() => {
              worker.pendingRpcs.delete(requestId);
              signal?.removeEventListener('abort', onAbort);
              void runner.restartWorkerAfterTimeout(worker);
              reject(new Error('插件连接测试超时（25秒），已重启隔离进程'));
            }, WORKER_PROVIDER_TEST_TIMEOUT_MS);

            worker.pendingRpcs.set(requestId, { resolve, reject, timer, onAbort, signal });
            worker.child.send({ type: 'provider_test', requestId, config });
          });

          const result = res.result as TestProviderResponse | undefined;
          return (
            result ?? {
              ok: false,
              message: '插件未返回连接测试结果',
              latencyMs: Date.now() - start,
            }
          );
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : String(err),
            latencyMs: Date.now() - start,
          };
        }
      },

      async *streamGenerate(req: LLMGenerateRequest): AsyncGenerator<LLMStreamChunk, void, unknown> {
        const { signal, ...serializable } = req;
        yield* runStreamIpc<LLMStreamChunk>('generate', serializable, signal);
      },
    };

    if (supportsAgentTurn) {
      plugin.streamAgentTurn = async function* (
        req: LLMAgentTurnRequest,
      ): AsyncGenerator<LLMAgentChunk, void, unknown> {
        const { signal, ...serializable } = req;
        yield* runStreamIpc<LLMAgentChunk>('agent', serializable, signal);
      };
    }

    return plugin;
  }

  /**
   * 收集全部已启用的第三方 tool 代码插件的工具定义与路由表，供 Agent 循环注入。
   */
  async resolveAgentTools(db: DatabaseSync): Promise<{
    toolDefinitions: LLMToolDefinition[];
    routeMap: Map<string, AgentPluginToolRoute>;
  }> {
    const installed = listInstalledPluginRecords(db).filter(
      (p) => p.enabled && p.kind === 'tool' && p.hasCode && p.codeApproved && p.codePath,
    );

    const toolDefinitions: LLMToolDefinition[] = [];
    const routeMap = new Map<string, AgentPluginToolRoute>();

    for (const rec of installed) {
      let worker = this.workers.get(rec.pluginId);
      if (!worker || !worker.alive) {
        try {
          const absCodePath = resolveStoredProjectPath(rec.codePath!);
          await this.startPluginWorker(
            rec.pluginId,
            absCodePath,
            path.dirname(absCodePath),
            'tool',
          );
          worker = this.workers.get(rec.pluginId);
        } catch (err) {
          console.warn(
            `[plugins] 跳过异常工具插件 ${rec.pluginId}:`,
            err instanceof Error ? err.message : err,
          );
          continue;
        }
      }
      if (!worker || worker.kind !== 'tool') {
        continue;
      }

      const secrets = decryptSecrets(rec.encryptedSecrets);
      const permissions: PluginPermission[] = Array.from(
        new Set<PluginPermission>([
          ...(rec.permissions ?? []),
          ...(rec.manifest?.permissions ?? []),
        ]),
      );
      for (const tool of worker.tools) {
        if (routeMap.has(tool.exposedName)) {
          continue;
        }
        routeMap.set(tool.exposedName, {
          pluginId: rec.pluginId,
          toolName: tool.name,
          readOnly: tool.readOnly,
          permissions,
          description: tool.description,
          config: rec.config,
          secrets,
        });
        toolDefinitions.push({
          name: tool.exposedName,
          description: `[Plugin:${rec.manifest.name}] ${tool.description}`,
          parameters: tool.parameters,
        });
      }
    }

    return { toolDefinitions, routeMap };
  }
}

export const pluginWorkerRunner = new PluginWorkerRunner();
