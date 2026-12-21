import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
  McpServerItem,
  McpTestResponse,
  McpToolSummary,
  McpTransportType,
} from '@snapbuild/shared';
import {
  getMcpServerRecordById,
  listMcpServerRecords,
  normalizePersonalOwnerId,
  updateMcpServerProbeResult,
  type McpServerRecord,
} from '../db/repositories.js';
import type { LLMToolDefinition } from '../llm/plugin.js';
import { decryptSecrets } from '../security/keyVault.js';
import { buildMinimalChildEnv } from '../security/minimalEnv.js';
import { validateExternalUrl } from '../security/urlGuard.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';

export const MCP_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const MAX_PERSONAL_MCP_PER_USER = 10;

const ALLOWED_STDIO_COMMANDS = new Set([
  'node',
  'npx',
  'python',
  'python3',
  'uvx',
  'node.exe',
  'npx.cmd',
  'python.exe',
]);

const MCP_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MCP_TEST_TIMEOUT_MS = 15_000;
const MCP_TOOL_CALL_TIMEOUT_MS = 20_000;
const MCP_DISCOVER_TIMEOUT_MS = 6_000;
const MCP_MAX_OUTPUT_BYTES = 24 * 1024;
const MAX_MCP_REDIRECT_HOPS = 3;
const SENSITIVE_REDIRECT_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

const READONLY_MCP_TOOL_NAME_RE =
  /^(get|list|read|search|query|find|fetch|describe|inspect|show|check|count|ping|resolve|lookup)($|[_-]|[A-Z])/;
const WRITE_VERB_MCP_TOOL_NAME_RE =
  /(^|[_-])(create|update|delete|remove|write|set|put|post|exec|execute|run|send|drop|patch|modify|insert|upsert|append|upload|publish|deploy|commit|push|merge|grant|revoke|kill|restart)($|[_-])/i;

export function validateMcpStdioCommand(rawCommand: string): string {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    throw new AppError(400, 'INVALID_MCP_COMMAND', 'stdio 模式必须指定可执行命令');
  }
  if (
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    /[\s;&|$`><\0\r\n]/.test(trimmed)
  ) {
    throw new AppError(
      400,
      'MCP_COMMAND_FORBIDDEN',
      `stdio 命令禁止包含路径分隔符或 Shell 特殊字符：${trimmed}`,
    );
  }
  const lower = trimmed.toLowerCase();
  if (!ALLOWED_STDIO_COMMANDS.has(lower)) {
    throw new AppError(
      400,
      'MCP_COMMAND_FORBIDDEN',
      `stdio 命令 "${trimmed}" 不在安全白名单内（仅允许：node, npx, python, python3, uvx）`,
    );
  }
  return trimmed;
}

export function validateMcpStdioArgs(rawArgs?: string[]): string[] {
  if (!rawArgs) {
    return [];
  }
  if (rawArgs.length > 32) {
    throw new AppError(400, 'INVALID_MCP_ARGS', 'stdio 参数数量不能超过 32 项');
  }
  return rawArgs.map((arg) => {
    if (typeof arg !== 'string' || arg.length > 1024 || arg.includes('\0')) {
      throw new AppError(400, 'INVALID_MCP_ARGS', 'stdio 参数包含非法字符或超过 1024 字符上限');
    }
    return arg;
  });
}

/**
 * 构造暴露给大模型的 MCP 工具命名空间：
 * 常规格式 mcp__<slug>__<sanitizedTool>；超过 64 字符时按 mcp__<slug18>__<tool26>_<sha8> 截断。
 */
export function buildMcpExposedToolName(slug: string, toolName: string): string {
  const sSlug =
    slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '') || 'server';

  const sTool =
    toolName
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '') || 'tool';

  const full = `mcp__${sSlug}__${sTool}`;
  if (full.length <= 64) {
    return full;
  }

  const sha8 = crypto.createHash('sha256').update(`${slug}:${toolName}`).digest('hex').slice(0, 8);
  return `mcp__${sSlug.slice(0, 18)}__${sTool.slice(0, 26)}_${sha8}`;
}

function hasMcpWriteVerb(toolName: string): boolean {
  const camelSplit = toolName.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
  return WRITE_VERB_MCP_TOOL_NAME_RE.test(toolName) || WRITE_VERB_MCP_TOOL_NAME_RE.test(camelSplit);
}

export function needsMcpToolApproval(
  server: Pick<McpServerItem, 'approvalPolicy'>,
  tool: Pick<McpToolSummary, 'name' | 'readOnlyHint'>,
): boolean {
  if (server.approvalPolicy === 'never') {
    return false;
  }
  if (server.approvalPolicy === 'always') {
    return true;
  }
  // write_only：命中写动词一律要求审批，仅未命中写动词且显式声明只读或命中只读前缀时免审批
  if (hasMcpWriteVerb(tool.name)) {
    return true;
  }
  if (tool.readOnlyHint === true) {
    return false;
  }
  if (READONLY_MCP_TOOL_NAME_RE.test(tool.name)) {
    return false;
  }
  return true;
}

function normalizeInputSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type === 'object') {
    return {
      ...obj,
      properties:
        obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
          ? obj.properties
          : {},
    };
  }
  return {
    type: 'object',
    properties: {},
  };
}

function resolveHttpHeaders(
  rawHeaders: Record<string, string>,
  secrets: Record<string, string>,
): Record<string, string> {
  const usedSecretKeys = new Set<string>();
  const resolved: Record<string, string> = {};

  for (const [headerName, headerVal] of Object.entries(rawHeaders)) {
    const cleanName = headerName.trim();
    if (!cleanName || /[\r\n]/.test(cleanName)) {
      continue;
    }
    const interpolated = headerVal.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, key) => {
      const secretVal = secrets[key];
      if (secretVal !== undefined) {
        usedSecretKeys.add(key);
        return secretVal;
      }
      return '';
    });
    if (interpolated && !/[\r\n]/.test(interpolated)) {
      resolved[cleanName] = interpolated;
    }
  }

  const hasAuthHeader = Object.keys(resolved).some((k) => k.toLowerCase() === 'authorization');
  for (const [key, value] of Object.entries(secrets)) {
    if (usedSecretKeys.has(key) || !value || /[\r\n]/.test(value)) {
      continue;
    }
    const lower = key.toLowerCase();
    if ((lower === 'apikey' || lower === 'api_key' || lower === 'token') && !hasAuthHeader) {
      resolved.Authorization = value.startsWith('Bearer ') ? value : `Bearer ${value}`;
    } else if (/^[A-Za-z0-9-]+$/.test(key) && resolved[key] === undefined) {
      resolved[key] = value;
    }
  }

  return resolved;
}

function computeServerConfigHash(server: McpServerRecord): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        ownerId: server.ownerId ?? null,
        transport: server.transport,
        endpointUrl: server.endpointUrl,
        command: server.command,
        args: server.args,
        headers: server.headers,
        encryptedSecrets: server.encryptedSecrets,
      }),
    )
    .digest('hex');
}

export function createGuardedMcpFetch(options?: { strictNoLoopback?: boolean }): typeof fetch {
  const urlOptions = options?.strictNoLoopback
    ? { allowLoopback: false, strictNoLoopback: true }
    : { allowLoopback: true };

  return async (input, init) => {
    let currentUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    let currentMethod = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    let currentHeaders = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    let currentBody: RequestInit['body'] | null | undefined =
      init?.body !== undefined
        ? init.body
        : input instanceof Request
          ? input.body
          : undefined;
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);

    let validated = await validateExternalUrl(currentUrl, urlOptions);

    for (let hop = 0; hop <= MAX_MCP_REDIRECT_HOPS; hop++) {
      const nextInit: RequestInit = {
        ...init,
        method: currentMethod,
        headers: currentHeaders,
        redirect: 'manual',
        signal,
      };
      if (currentMethod === 'GET' || currentMethod === 'HEAD' || currentBody == null) {
        delete nextInit.body;
      } else {
        nextInit.body = currentBody;
      }

      const response = await fetch(validated.href, nextInit);

      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const location = response.headers.get('location');
        if (!location) {
          return response;
        }
        void response.body?.cancel().catch(() => {});

        if (hop >= MAX_MCP_REDIRECT_HOPS) {
          throw new AppError(
            400,
            'MCP_TOO_MANY_REDIRECTS',
            `MCP 请求重定向超过 ${MAX_MCP_REDIRECT_HOPS} 跳上限，已中止`,
          );
        }

        let nextParsed: URL;
        try {
          nextParsed = new URL(location, validated.href);
        } catch {
          throw new AppError(400, 'INVALID_URL', `MCP 重定向目标地址无效：${location}`);
        }

        // 每跳跟进前重走 SSRF 校验，阻断借 3xx 跳转探测内网或云元数据地址
        const nextValidated = await validateExternalUrl(nextParsed.href, urlOptions);

        // 跨源跳转剥离敏感认证头，防止凭据泄露给第三方域
        if (nextValidated.origin !== validated.origin) {
          const stripped = new Headers(currentHeaders);
          for (const headerName of SENSITIVE_REDIRECT_HEADERS) {
            stripped.delete(headerName);
          }
          currentHeaders = stripped;
        }

        if (response.status === 303) {
          currentMethod = 'GET';
          currentBody = undefined;
          const cleaned = new Headers(currentHeaders);
          cleaned.delete('content-length');
          cleaned.delete('content-type');
          cleaned.delete('transfer-encoding');
          currentHeaders = cleaned;
        }

        validated = nextValidated;
        continue;
      }

      return response;
    }

    throw new AppError(
      400,
      'MCP_TOO_MANY_REDIRECTS',
      `MCP 请求重定向超过 ${MAX_MCP_REDIRECT_HOPS} 跳上限，已中止`,
    );
  };
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('操作已被中止'));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const sliced = buf.subarray(0, maxBytes).toString('utf8');
  return {
    text: `${sliced}\n...[MCP 返回内容超过 24KB 上限，已自动截断]...`,
    truncated: true,
  };
}

function formatMcpCallResultContent(result: unknown): { isError: boolean; text: string } {
  if (!result || typeof result !== 'object') {
    return { isError: false, text: String(result ?? '') };
  }
  const resObj = result as {
    isError?: boolean;
    content?: Array<Record<string, unknown>>;
    structuredContent?: unknown;
  };
  const parts: string[] = [];
  if (Array.isArray(resObj.content)) {
    for (const block of resObj.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block.type === 'image') {
        parts.push(`[image: ${String(block.mimeType ?? 'unknown')}]`);
      } else if (block.type === 'resource' && block.resource && typeof block.resource === 'object') {
        const r = block.resource as Record<string, unknown>;
        parts.push(
          typeof r.text === 'string'
            ? r.text
            : `[resource: ${String(r.uri ?? 'unknown')}]`,
        );
      } else {
        try {
          parts.push(JSON.stringify(block));
        } catch {
          parts.push(String(block));
        }
      }
    }
  }
  if (parts.length === 0 && resObj.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(resObj.structuredContent, null, 2));
    } catch {
      parts.push(String(resObj.structuredContent));
    }
  }
  const text = parts.join('\n').trim() || (resObj.isError ? 'MCP 工具返回错误（无详情）' : '（执行成功，无文本输出）');
  return { isError: Boolean(resObj.isError), text };
}

interface PooledMcpEntry {
  serverId: string;
  transportType: McpTransportType;
  configHash: string;
  client: Client;
  transport: Transport;
  idleTimer: ReturnType<typeof setTimeout>;
}

export interface AgentMcpToolRoute {
  server: McpServerRecord;
  tool: McpToolSummary;
}

class McpConnectionManager {
  private readonly pool = new Map<string, PooledMcpEntry>();

  private resetIdleTimer(entry: PooledMcpEntry): void {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      void this.invalidate(entry.serverId);
    }, MCP_IDLE_TIMEOUT_MS);
  }

  private async closeEntry(entry: PooledMcpEntry): Promise<void> {
    clearTimeout(entry.idleTimer);
    try {
      await entry.client.close();
    } catch {
      // 忽略关闭异常
    }
    try {
      await entry.transport.close();
    } catch {
      // 忽略关闭异常
    }
  }

  isServerPooled(serverId: string): boolean {
    return this.pool.has(serverId);
  }

  async disconnectAllStdio(): Promise<number> {
    const stdioEntries: PooledMcpEntry[] = [];
    for (const [serverId, entry] of this.pool.entries()) {
      if (entry.transportType === 'stdio') {
        this.pool.delete(serverId);
        stdioEntries.push(entry);
      }
    }
    if (stdioEntries.length > 0) {
      await Promise.allSettled(stdioEntries.map((entry) => this.closeEntry(entry)));
    }
    return stdioEntries.length;
  }

  async invalidate(serverId: string): Promise<void> {
    const existing = this.pool.get(serverId);
    if (!existing) {
      return;
    }
    this.pool.delete(serverId);
    await this.closeEntry(existing);
  }

  async shutdownAll(): Promise<void> {
    const entries = Array.from(this.pool.values());
    this.pool.clear();
    await Promise.allSettled(entries.map((entry) => this.closeEntry(entry)));
  }

  private async createConnectedClient(
    server: McpServerRecord,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ client: Client; transport: Transport }> {
    const decryptedSecrets = decryptSecrets(server.encryptedSecrets);
    const isPersonal = Boolean(server.ownerId);
    let transport: Transport;

    if (server.transport === 'streamable-http' || server.transport === 'sse') {
      if (!server.endpointUrl?.trim()) {
        throw new Error('MCP 服务缺少远程 Endpoint URL');
      }
      const urlOptions = isPersonal
        ? { allowLoopback: false, strictNoLoopback: true }
        : { allowLoopback: true };
      const validatedUrl = await validateExternalUrl(server.endpointUrl, urlOptions);
      const headers = resolveHttpHeaders(server.headers, decryptedSecrets);
      const guardedFetch = createGuardedMcpFetch({ strictNoLoopback: isPersonal });

      if (server.transport === 'streamable-http') {
        transport = new StreamableHTTPClientTransport(validatedUrl, {
          requestInit: { headers },
          fetch: guardedFetch,
        });
      } else {
        transport = new SSEClientTransport(validatedUrl, {
          requestInit: { headers },
          fetch: guardedFetch,
        });
      }
    } else {
      if (isPersonal) {
        throw new AppError(
          403,
          'PERSONAL_MCP_STDIO_FORBIDDEN',
          '个人 MCP 仅支持远程 streamable-http / sse 协议，禁止运行本地 stdio 进程',
        );
      }
      if (!siteConfigService.getConfig().allowStdioMcp) {
        throw new AppError(403, 'STDIO_MCP_DISABLED', '站点管理员已禁用本地 stdio 类型 MCP 服务');
      }
      const command = validateMcpStdioCommand(server.command ?? '');
      const args = validateMcpStdioArgs(server.args);
      const stdioTransport = new StdioClientTransport({
        command,
        args,
        env: buildMinimalChildEnv(decryptedSecrets),
        stderr: 'pipe',
      });
      // 及时排空子进程 stderr，防止管道写满阻塞
      stdioTransport.stderr?.on('data', () => {});
      transport = stdioTransport;
    }

    const client = new Client(
      { name: 'snapbuild-mcp-client', version: '2.2.0' },
      { capabilities: {} },
    );

    try {
      await withTimeout(
        client.connect(transport),
        timeoutMs,
        `连接 MCP 服务「${server.name}」超时（${Math.round(timeoutMs / 1000)}秒）`,
        signal,
      );
      return { client, transport };
    } catch (err) {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
      throw err;
    }
  }

  private async getOrConnect(
    server: McpServerRecord,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<PooledMcpEntry> {
    const configHash = computeServerConfigHash(server);
    const existing = this.pool.get(server.id);
    if (existing && existing.configHash === configHash) {
      this.resetIdleTimer(existing);
      return existing;
    }
    if (existing) {
      await this.invalidate(server.id);
    }

    const { client, transport } = await this.createConnectedClient(server, timeoutMs, signal);
    const entry: PooledMcpEntry = {
      serverId: server.id,
      transportType: server.transport,
      configHash,
      client,
      transport,
      idleTimer: setTimeout(() => {
        void this.invalidate(server.id);
      }, MCP_IDLE_TIMEOUT_MS),
    };

    transport.onclose = () => {
      if (this.pool.get(server.id) === entry) {
        clearTimeout(entry.idleTimer);
        this.pool.delete(server.id);
      }
    };

    this.pool.set(server.id, entry);
    return entry;
  }

  private mapRawTools(slug: string, rawTools: Array<Record<string, unknown>>): McpToolSummary[] {
    return rawTools
      .filter((t) => typeof t.name === 'string' && t.name.trim().length > 0)
      .map((t) => {
        const name = String(t.name);
        const annotations =
          t.annotations && typeof t.annotations === 'object'
            ? (t.annotations as Record<string, unknown>)
            : undefined;
        return {
          name,
          exposedName: buildMcpExposedToolName(slug, name),
          description: typeof t.description === 'string' ? t.description : '',
          readOnlyHint: annotations?.readOnlyHint === true ? true : undefined,
          inputSchema: normalizeInputSchema(t.inputSchema),
        };
      });
  }

  /**
   * 15 秒超时探活 MCP 服务并拉取工具清单，结果持久化到 mcp_servers 表。
   */
  async testServer(
    db: DatabaseSync,
    serverId: string,
    signal?: AbortSignal,
  ): Promise<McpTestResponse> {
    const server = getMcpServerRecordById(db, serverId);
    if (!server) {
      throw new AppError(404, 'MCP_SERVER_NOT_FOUND', 'MCP 服务不存在');
    }

    const startedAt = Date.now();
    await this.invalidate(serverId);

    try {
      const entry = await this.getOrConnect(server, MCP_TEST_TIMEOUT_MS, signal);
      const listRes = await withTimeout(
        entry.client.listTools(),
        MCP_TEST_TIMEOUT_MS,
        `拉取 MCP 工具清单超时（${MCP_TEST_TIMEOUT_MS / 1000}秒）`,
        signal,
      );
      const tools = this.mapRawTools(
        server.slug,
        (listRes.tools ?? []) as Array<Record<string, unknown>>,
      );
      const checkedAt = Date.now();
      updateMcpServerProbeResult(db, serverId, {
        cachedTools: tools,
        lastStatus: 'connected',
        lastError: null,
        lastCheckedAt: checkedAt,
      });

      return {
        ok: true,
        message: `连接成功，发现 ${tools.length} 个 MCP 工具`,
        latencyMs: checkedAt - startedAt,
        tools,
      };
    } catch (err) {
      await this.invalidate(serverId);
      const message = err instanceof Error ? err.message : String(err);
      const checkedAt = Date.now();
      updateMcpServerProbeResult(db, serverId, {
        cachedTools: server.cachedTools,
        lastStatus: 'error',
        lastError: message.slice(0, 500),
        lastCheckedAt: checkedAt,
      });
      return {
        ok: false,
        message,
        latencyMs: checkedAt - startedAt,
        tools: [],
      };
    }
  }

  /**
   * 为本轮 Agent 生成收集已启用 MCP 服务的工具定义与双向路由表（多租户隔离：全站公共 + 当前用户个人项，同名 slug 个人优先）。
   * 单个 MCP 不可达时自动降级跳过，不阻塞主生成链路。
   */
  async resolveAgentTools(
    db: DatabaseSync,
    enabledSlugs?: string[],
    signal?: AbortSignal,
    ownerId?: string | null,
  ): Promise<{
    toolDefinitions: LLMToolDefinition[];
    routeMap: Map<string, AgentMcpToolRoute>;
  }> {
    const siteCfg = siteConfigService.getConfig(db);
    const allowStdioMcp = siteCfg.allowStdioMcp;
    const effectiveOwnerId = siteCfg.allowUserCustomMcp
      ? normalizePersonalOwnerId(ownerId)
      : null;

    const visibleRecords = listMcpServerRecords(db, {
      ownerId: effectiveOwnerId,
      scope: 'workspace',
    });

    const effectiveBySlug = new Map<string, McpServerRecord>();
    for (const server of visibleRecords) {
      if (!server.enabled) {
        continue;
      }
      // 个人 MCP 强制禁止 stdio 协议；全局 MCP 受站点 allowStdioMcp 策略约束
      if (server.ownerId && server.transport === 'stdio') {
        continue;
      }
      if (!server.ownerId && server.transport === 'stdio' && !allowStdioMcp) {
        continue;
      }
      const prev = effectiveBySlug.get(server.slug);
      // 同名 slug 优先采用用户个人 MCP 覆盖全站公共 MCP
      if (!prev || (server.ownerId && !prev.ownerId)) {
        effectiveBySlug.set(server.slug, server);
      }
    }

    const allEnabled = Array.from(effectiveBySlug.values());
    const slugFilter =
      Array.isArray(enabledSlugs)
        ? new Set(enabledSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean))
        : null;

    const selected = slugFilter
      ? allEnabled.filter((s) => slugFilter.has(s.slug))
      : allEnabled;

    const toolDefinitions: LLMToolDefinition[] = [];
    const routeMap = new Map<string, AgentMcpToolRoute>();

    for (const server of selected) {
      if (signal?.aborted) {
        break;
      }

      let tools = server.cachedTools;
      if (tools.length === 0 && server.lastStatus !== 'error') {
        try {
          const entry = await this.getOrConnect(server, MCP_DISCOVER_TIMEOUT_MS, signal);
          const listRes = await withTimeout(
            entry.client.listTools(),
            MCP_DISCOVER_TIMEOUT_MS,
            'MCP 工具发现超时',
            signal,
          );
          tools = this.mapRawTools(
            server.slug,
            (listRes.tools ?? []) as Array<Record<string, unknown>>,
          );
          updateMcpServerProbeResult(db, server.id, {
            cachedTools: tools,
            lastStatus: 'connected',
            lastError: null,
            lastCheckedAt: Date.now(),
          });
        } catch (err) {
          console.warn(
            `[mcp] 跳过不可达 MCP 服务 ${server.slug}:`,
            err instanceof Error ? err.message : err,
          );
          continue;
        }
      }

      for (const tool of tools) {
        if (routeMap.has(tool.exposedName)) {
          continue;
        }
        routeMap.set(tool.exposedName, { server, tool });
        toolDefinitions.push({
          name: tool.exposedName,
          description: `[MCP:${server.name}] ${tool.description || tool.name}`,
          parameters: normalizeInputSchema(tool.inputSchema),
        });
      }
    }

    return { toolDefinitions, routeMap };
  }

  /**
   * 调用指定 MCP 工具（20s 超时、24KB 输出截断、报错封装回喂不崩主链路）。
   */
  async callTool(
    server: McpServerRecord,
    originalToolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    summary: string;
    output: string;
    durationMs: number;
  }> {
    const startedAt = Date.now();
    try {
      const entry = await this.getOrConnect(server, MCP_TOOL_CALL_TIMEOUT_MS, signal);
      const rawResult = await withTimeout(
        entry.client.callTool({
          name: originalToolName,
          arguments: args,
        }),
        MCP_TOOL_CALL_TIMEOUT_MS,
        `调用 MCP 工具 ${server.slug}/${originalToolName} 超时（${MCP_TOOL_CALL_TIMEOUT_MS / 1000}秒）`,
        signal,
      );
      this.resetIdleTimer(entry);

      const formatted = formatMcpCallResultContent(rawResult);
      const clipped = truncateUtf8(formatted.text, MCP_MAX_OUTPUT_BYTES);
      const ok = !formatted.isError;
      return {
        ok,
        summary: ok
          ? `MCP ${server.slug}/${originalToolName} 执行成功`
          : `MCP ${server.slug}/${originalToolName} 返回错误`,
        output: clipped.text,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      await this.invalidate(server.id);
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        summary: `MCP ${server.slug}/${originalToolName} 调用失败：${errMsg.slice(0, 80)}`,
        output: JSON.stringify({ ok: false, error: errMsg }),
        durationMs: Date.now() - startedAt,
      };
    }
  }
}

export const mcpManager = new McpConnectionManager();
