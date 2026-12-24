import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import tls from 'node:tls';
import zlib from 'node:zlib';

export const CONNECT_TIMEOUT_MS = 30_000;
export const FIRST_BYTE_TIMEOUT_MS = 60_000;
export const IDLE_CHUNK_TIMEOUT_MS = 60_000;
export const TOTAL_STREAM_TIMEOUT_MS = 300_000;
export const TEST_CONNECTION_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_FETCH_RETRIES = 2;
export const DEFAULT_RETRY_BASE_DELAY_MS = 900;

export const RETRYABLE_HTTP_STATUS_CODES = new Set([408, 502, 503, 504, 520, 522, 524, 529]);
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUS_CODES = new Set([204, 205, 304]);

const NON_RETRYABLE_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'PROVIDER_REDIRECT_BLOCKED',
  'INVALID_BASE_URL',
]);

// 复用连接池减少多步 Agent 连续建连开销；遇到重试时通过 forceNewConnection=true 强制新建连接，避免复用上游已关闭的陈旧长连接
const sharedHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 64,
  maxFreeSockets: 16,
});

const sharedHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15_000,
  maxSockets: 64,
  maxFreeSockets: 16,
});

export class ProviderRequestError extends Error {
  public readonly code: string;
  public readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'ProviderRequestError';
    this.code = code;
    this.status = status;
  }
}

export function normalizeBaseUrl(raw: unknown, fallback: string): string {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ProviderRequestError('INVALID_BASE_URL', `接口地址格式无效：${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProviderRequestError('INVALID_BASE_URL', '接口地址仅支持 http:// 或 https:// 协议');
  }
  return value.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
}

export function isLocalhostUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.localhost')
  );
}

/**
 * 脱敏日志 URL：仅保留协议、主机和路径，严禁打印 query string 或凭据（避免网关 key 泄漏到日志）。
 */
export function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl.split('?')[0].slice(0, 120);
  }
}

function parsePositiveIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function getConfiguredConnectTimeoutMs(overrideMs?: number): number {
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.max(500, Math.min(120_000, Math.round(overrideMs)));
  }
  return parsePositiveIntEnv('SNAPBUILD_LLM_CONNECT_TIMEOUT_MS', CONNECT_TIMEOUT_MS, 2_000, 120_000);
}

export function getConfiguredMaxFetchRetries(overrideCount?: number): number {
  if (typeof overrideCount === 'number' && Number.isFinite(overrideCount) && overrideCount >= 0) {
    return Math.max(0, Math.min(5, Math.round(overrideCount)));
  }
  return parsePositiveIntEnv('SNAPBUILD_LLM_MAX_RETRIES', DEFAULT_MAX_FETCH_RETRIES, 0, 5);
}

export interface NetworkErrorDetail {
  code: string | null;
  summary: string;
  rawChain: string;
  retryable: boolean;
}

/**
 * 沿 Error.cause 与 AggregateError 链提取底层网络错误码与可读中文诊断，
 * 避免仅展示无信息的 "fetch failed" 或 "terminated"。
 */
export function extractNetworkErrorDetail(err: unknown): NetworkErrorDetail {
  const codes: string[] = [];
  const parts: string[] = [];
  const visited = new Set<unknown>();

  const visit = (node: unknown, depth: number) => {
    if (node == null || depth > 4 || visited.has(node)) return;
    visited.add(node);

    if (typeof node === 'object') {
      const rec = node as {
        code?: unknown;
        errno?: unknown;
        syscall?: unknown;
        address?: unknown;
        port?: unknown;
        message?: unknown;
        cause?: unknown;
        errors?: unknown[];
      };

      const code =
        typeof rec.code === 'string' && rec.code.trim()
          ? rec.code.trim()
          : typeof rec.errno === 'string' && rec.errno.trim()
            ? rec.errno.trim()
            : null;
      if (code && !codes.includes(code)) {
        codes.push(code);
      }

      const msg = typeof rec.message === 'string' ? rec.message.trim() : '';
      const meta: string[] = [];
      if (code) meta.push(code);
      if (typeof rec.syscall === 'string' && rec.syscall) meta.push(rec.syscall);
      if (typeof rec.address === 'string' && rec.address) {
        meta.push(
          typeof rec.port === 'number' ? `${rec.address}:${rec.port}` : rec.address,
        );
      }
      const line =
        meta.length > 0 && msg && !msg.includes(meta[0])
          ? `${meta.join(' ')}: ${msg}`
          : msg || meta.join(' ');
      if (line && !parts.includes(line)) {
        parts.push(line);
      }

      if (Array.isArray(rec.errors)) {
        for (const inner of rec.errors.slice(0, 2)) {
          visit(inner, depth + 1);
        }
      }
      if (rec.cause !== undefined) {
        visit(rec.cause, depth + 1);
      }
      return;
    }

    const str = String(node).trim();
    if (str && !parts.includes(str)) {
      parts.push(str);
    }
  };

  visit(err, 0);

  const primaryCode = codes[0] ?? null;
  const rawChain = parts.join(' <- ').slice(0, 420) || 'unknown network error';
  const lowerChain = rawChain.toLowerCase();

  let reasonLabel = '';
  let retryable = true;

  if (
    primaryCode === 'SNAPBUILD_CONNECT_TIMEOUT' ||
    primaryCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    lowerChain.includes('connect timeout') ||
    lowerChain.includes('建连超时')
  ) {
    reasonLabel = 'TCP/TLS 建连超时';
  } else if (
    primaryCode &&
    (NON_RETRYABLE_ERROR_CODES.has(primaryCode) ||
      primaryCode.startsWith('CERT_') ||
      primaryCode.startsWith('ERR_TLS_') ||
      primaryCode.startsWith('ERR_SSL_'))
  ) {
    reasonLabel = 'TLS 证书或安全握手失败';
    retryable = false;
  } else if (
    primaryCode === 'ECONNRESET' ||
    primaryCode === 'UND_ERR_SOCKET' ||
    primaryCode === 'ERR_STREAM_PREMATURE_CLOSE' ||
    lowerChain.includes('socket hang up') ||
    lowerChain.includes('other side closed') ||
    lowerChain.includes('terminated') ||
    lowerChain.includes('premature close') ||
    lowerChain.includes('aborted')
  ) {
    reasonLabel = '上游连接被提前关闭或重置';
  } else if (primaryCode === 'ENOTFOUND' || primaryCode === 'EAI_AGAIN') {
    reasonLabel = '域名解析失败';
  } else if (primaryCode === 'ECONNREFUSED') {
    reasonLabel = '目标端口拒绝连接';
  } else if (primaryCode === 'ETIMEDOUT' || primaryCode === 'EHOSTUNREACH' || primaryCode === 'ENETUNREACH') {
    reasonLabel = '网络传输超时或不可达';
  } else if (primaryCode === 'EPIPE') {
    reasonLabel = '连接写入中断';
  } else if (primaryCode === 'SNAPBUILD_PROXY_CONNECT_FAILED') {
    reasonLabel = '代理服务器建连失败';
  }

  let summary: string;
  if (reasonLabel) {
    summary = primaryCode ? `${reasonLabel}，${primaryCode}` : reasonLabel;
  } else if (primaryCode) {
    summary = `${primaryCode}: ${parts[0] ?? '网络请求失败'}`.slice(0, 180);
  } else {
    summary = (parts[parts.length - 1] || parts[0] || '网络请求失败').slice(0, 180);
  }

  return {
    code: primaryCode,
    summary,
    rawChain,
    retryable,
  };
}

function matchesNoProxy(targetUrl: URL, noProxyRaw: string | undefined): boolean {
  if (!noProxyRaw || !noProxyRaw.trim()) return false;
  const host = targetUrl.hostname.toLowerCase();
  const port = targetUrl.port || (targetUrl.protocol === 'https:' ? '443' : '80');
  for (const rawEntry of noProxyRaw.split(',')) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const [entryHostRaw, entryPort] = entry.includes(':') && !entry.startsWith('[')
      ? entry.split(':')
      : [entry, undefined];
    if (entryPort && entryPort !== port) continue;
    const entryHost = entryHostRaw.replace(/^\./, '');
    if (host === entryHost || host.endsWith(`.${entryHost}`)) {
      return true;
    }
  }
  return false;
}

/**
 * 解析上游模型请求应使用的 HTTP/HTTPS 代理：
 * - 优先使用显式 SNAPBUILD_LLM_PROXY；
 * - 否则按协议读取 HTTPS_PROXY / HTTP_PROXY / ALL_PROXY（遵循 NO_PROXY 且默认跳过回环地址）。
 */
export function resolveProxyUrlForTarget(
  targetUrl: URL,
  env: NodeJS.ProcessEnv = process.env,
): URL | null {
  const noProxy = env.NO_PROXY ?? env.no_proxy;
  if (matchesNoProxy(targetUrl, noProxy)) {
    return null;
  }

  const explicitProxy = env.SNAPBUILD_LLM_PROXY?.trim();
  const rawProxy =
    explicitProxy ||
    (!isLoopbackHost(targetUrl.hostname)
      ? targetUrl.protocol === 'https:'
        ? env.HTTPS_PROXY?.trim() ||
          env.https_proxy?.trim() ||
          env.ALL_PROXY?.trim() ||
          env.all_proxy?.trim()
        : env.HTTP_PROXY?.trim() ||
          env.http_proxy?.trim() ||
          env.ALL_PROXY?.trim() ||
          env.all_proxy?.trim()
      : '');

  if (!rawProxy) {
    return null;
  }

  try {
    const parsed = new URL(rawProxy);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function normalizeRequestHeaders(
  headersInit: RequestInit['headers'] | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (headersInit instanceof Headers) {
    headersInit.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headersInit as Record<string, string | undefined>)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

function encodeRequestBody(body: RequestInit['body'] | null | undefined): Buffer | null {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) {
    return Buffer.from(body);
  }
  if (body instanceof URLSearchParams) {
    return Buffer.from(body.toString(), 'utf8');
  }
  throw new Error('upstreamHttpFetch 暂不支持流式请求体类型');
}

function buildProxyAuthHeader(proxyUrl: URL): string | null {
  if (!proxyUrl.username && !proxyUrl.password) return null;
  const raw = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
  return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
}

function openHttpConnectTunnel(
  proxyUrl: URL,
  targetUrl: URL,
  connectTimeoutMs: number,
  signal: AbortSignal | null | undefined,
): Promise<tls.TLSSocket> {
  return new Promise<tls.TLSSocket>((resolve, reject) => {
    let settled = false;
    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const finishOk = (tlsSocket: tls.TLSSocket) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(tlsSocket);
    };

    const targetPort = targetUrl.port || '443';
    const authority = `${targetUrl.hostname}:${targetPort}`;
    const proxyAuth = buildProxyAuthHeader(proxyUrl);
    const proxyMod = proxyUrl.protocol === 'https:' ? https : http;
    const proxyPort = proxyUrl.port
      ? Number.parseInt(proxyUrl.port, 10)
      : proxyUrl.protocol === 'https:'
        ? 443
        : 80;

    let tlsSocket: tls.TLSSocket | null = null;
    const connectReq = proxyMod.request({
      host: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: {
        Host: authority,
        ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
      },
      agent: false,
    });

    const onAbort = () => {
      const reason =
        signal?.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
      connectReq.destroy(reason);
      tlsSocket?.destroy(reason);
      finishError(reason);
    };

    const timer = setTimeout(() => {
      const timeoutErr = Object.assign(
        new Error(`通过代理建连超时（${Math.round(connectTimeoutMs / 1000)}秒）`),
        { code: 'SNAPBUILD_CONNECT_TIMEOUT' },
      );
      connectReq.destroy(timeoutErr);
      tlsSocket?.destroy(timeoutErr);
      finishError(timeoutErr);
    }, connectTimeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    connectReq.once('error', finishError);
    connectReq.once('connect', (proxyRes, socket, head) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (proxyRes.statusCode !== 200) {
        socket.destroy();
        finishError(
          Object.assign(
            new Error(`代理 CONNECT 建连被拒绝（HTTP ${proxyRes.statusCode ?? 0}）`),
            { code: 'SNAPBUILD_PROXY_CONNECT_FAILED', statusCode: proxyRes.statusCode },
          ),
        );
        return;
      }
      if (head && head.length > 0) {
        socket.unshift(head);
      }
      const upgraded = tls.connect({
        socket,
        servername: net.isIP(targetUrl.hostname) ? undefined : targetUrl.hostname,
        ALPNProtocols: ['http/1.1'],
      });
      tlsSocket = upgraded;
      upgraded.once('error', finishError);
      upgraded.once('secureConnect', () => finishOk(upgraded));
    });

    connectReq.end();
  });
}

/**
 * 基于 Node 原生 http/https 的上游请求封装：
 * - 零新增外部依赖，支持自定义 TCP/TLS 建连超时（默认 30s，突破 undici 硬编码 10s 上限）；
 * - 原生支持 SNAPBUILD_LLM_PROXY / HTTPS_PROXY / HTTP_PROXY / NO_PROXY；
 * - 严格禁止自动跟随重定向（301/302/303/307/308 直接拦截报错，防止 SSRF 跳转内网）；
 * - 返回标准 Web Response 与无缓冲 SSE ReadableStream，自动透明解压 gzip/deflate/br。
 */
export async function upstreamHttpFetch(
  url: string,
  init: RequestInit = {},
  options?: {
    connectTimeoutMs?: number;
    forceNewConnection?: boolean;
    env?: NodeJS.ProcessEnv;
  },
): Promise<Response> {
  const targetUrl = new URL(url);
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    throw new ProviderRequestError('INVALID_BASE_URL', `不支持的协议：${targetUrl.protocol}`);
  }

  const signal = init.signal ?? undefined;
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
  }

  const connectTimeoutMs = getConfiguredConnectTimeoutMs(options?.connectTimeoutMs);
  const proxyUrl = resolveProxyUrlForTarget(targetUrl, options?.env);
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = normalizeRequestHeaders(init.headers);
  const bodyBuf = encodeRequestBody(init.body);

  if (bodyBuf && !hasHeaderCaseInsensitive(headers, 'content-length')) {
    headers['Content-Length'] = String(bodyBuf.byteLength);
  }
  if (!hasHeaderCaseInsensitive(headers, 'accept-encoding')) {
    headers['Accept-Encoding'] = 'gzip, deflate, br';
  }

  const isHttpsTarget = targetUrl.protocol === 'https:';
  let tunnelSocket: tls.TLSSocket | null = null;
  if (proxyUrl && isHttpsTarget) {
    tunnelSocket = await openHttpConnectTunnel(proxyUrl, targetUrl, connectTimeoutMs, signal);
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    let activeRes: http.IncomingMessage | null = null;

    const clearConnectTimer = () => {
      if (connectTimer !== undefined) {
        clearTimeout(connectTimer);
        connectTimer = undefined;
      }
    };

    const rejectOnce = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearConnectTimer();
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    };

    const useHttpProxyForward = Boolean(proxyUrl && !isHttpsTarget);
    const requestMod = isHttpsTarget
      ? https
      : useHttpProxyForward && proxyUrl?.protocol === 'https:'
        ? https
        : http;

    const requestHeaders: Record<string, string> = { ...headers };
    if (useHttpProxyForward && proxyUrl) {
      if (!hasHeaderCaseInsensitive(requestHeaders, 'host')) {
        requestHeaders.Host = targetUrl.host;
      }
      const proxyAuth = buildProxyAuthHeader(proxyUrl);
      if (proxyAuth && !hasHeaderCaseInsensitive(requestHeaders, 'proxy-authorization')) {
        requestHeaders['Proxy-Authorization'] = proxyAuth;
      }
    }

    const reqOptions: https.RequestOptions = useHttpProxyForward && proxyUrl
      ? {
          host: proxyUrl.hostname,
          port: proxyUrl.port
            ? Number.parseInt(proxyUrl.port, 10)
            : proxyUrl.protocol === 'https:'
              ? 443
              : 80,
          method,
          path: targetUrl.toString(),
          headers: requestHeaders,
          agent: false,
        }
      : {
          hostname: targetUrl.hostname,
          port: targetUrl.port
            ? Number.parseInt(targetUrl.port, 10)
            : isHttpsTarget
              ? 443
              : 80,
          method,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers: requestHeaders,
          ...(tunnelSocket
            ? {
                agent: false,
                createConnection: () => tunnelSocket!,
              }
            : {
                agent: options?.forceNewConnection
                  ? false
                  : isHttpsTarget
                    ? sharedHttpsAgent
                    : sharedHttpAgent,
              }),
        };

    const req = requestMod.request(reqOptions, (res) => {
      clearConnectTimer();
      activeRes = res;
      const status = res.statusCode ?? 0;

      // 强制禁用自动重定向，防止自定义端点通过 302/307 跳转到云元数据或内网回环地址
      if (REDIRECT_STATUS_CODES.has(status)) {
        res.resume();
        req.destroy();
        rejectOnce(
          new ProviderRequestError(
            'PROVIDER_REDIRECT_BLOCKED',
            `上游模型接口返回重定向（HTTP ${status}），出于安全策略已拒绝自动跟随`,
            status,
          ),
        );
        return;
      }

      const respHeaders = new Headers();
      for (const [key, rawValue] of Object.entries(res.headers)) {
        if (rawValue === undefined) continue;
        if (Array.isArray(rawValue)) {
          for (const item of rawValue) {
            respHeaders.append(key, item);
          }
        } else {
          respHeaders.set(key, rawValue);
        }
      }

      if (NULL_BODY_STATUS_CODES.has(status) || method === 'HEAD') {
        res.resume();
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(new Response(null, { status, statusText: res.statusMessage ?? '', headers: respHeaders }));
        return;
      }

      const contentEncoding = (res.headers['content-encoding'] ?? '').toLowerCase().trim();
      let outputStream: Readable = res;
      if (contentEncoding === 'gzip' || contentEncoding === 'x-gzip') {
        const gunzip = zlib.createGunzip();
        res.on('error', (err) => gunzip.destroy(err));
        outputStream = res.pipe(gunzip);
      } else if (contentEncoding === 'deflate') {
        const inflate = zlib.createInflate();
        res.on('error', (err) => inflate.destroy(err));
        outputStream = res.pipe(inflate);
      } else if (contentEncoding === 'br') {
        const brotli = zlib.createBrotliDecompress();
        res.on('error', (err) => brotli.destroy(err));
        outputStream = res.pipe(brotli);
      }

      const cleanupAfterStream = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      outputStream.once('end', cleanupAfterStream);
      outputStream.once('close', cleanupAfterStream);
      outputStream.once('error', cleanupAfterStream);

      const webStream = Readable.toWeb(outputStream) as ReadableStream<Uint8Array>;
      settled = true;
      resolve(
        new Response(webStream, {
          status,
          statusText: res.statusMessage ?? '',
          headers: respHeaders,
        }),
      );
    });

    const onAbort = () => {
      const reason =
        signal?.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
      clearConnectTimer();
      req.destroy(reason);
      if (activeRes && !activeRes.destroyed) {
        activeRes.destroy(reason);
      }
      rejectOnce(reason);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    // 仅在尚未建立底层连接时启动建连超时（复用 keep-alive 套接字或已完成的代理隧道无需重复计时）
    if (!tunnelSocket) {
      req.on('socket', (socket) => {
        if (!socket.connecting || settled) return;
        clearConnectTimer();
        connectTimer = setTimeout(() => {
          const timeoutErr = Object.assign(
            new Error(`TCP/TLS 建连超时（${Math.round(connectTimeoutMs / 1000)}秒）`),
            { code: 'SNAPBUILD_CONNECT_TIMEOUT' },
          );
          req.destroy(timeoutErr);
        }, connectTimeoutMs);

        const doneEvent = isHttpsTarget && !useHttpProxyForward ? 'secureConnect' : 'connect';
        socket.once(doneEvent, clearConnectTimer);
        socket.once('error', clearConnectTimer);
        socket.once('close', clearConnectTimer);
      });
    }

    req.once('error', (err) => {
      rejectOnce(err);
    });

    if (bodyBuf && bodyBuf.byteLength > 0) {
      req.end(bodyBuf);
    } else {
      req.end();
    }
  });
}

export function formatHttpErrorFromText(
  status: number,
  rawText: string,
  providerLabel: string,
): string {
  let detail = '';
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string') {
        detail = parsed.error;
      } else if (parsed.error?.message) {
        detail = parsed.error.message;
      } else if (parsed.message) {
        detail = parsed.message;
      } else {
        detail = rawText.slice(0, 240);
      }
    } catch {
      detail = rawText.slice(0, 240);
    }
  }

  if (status === 401 || status === 403) {
    return `${providerLabel} 鉴权失败（HTTP ${status}），请检查 API Key 是否有效${detail ? `：${detail}` : ''}`;
  }
  if (status === 404) {
    return `${providerLabel} 接口或模型不存在（HTTP ${status}），请检查 Base URL 与模型名称${detail ? `：${detail}` : ''}`;
  }
  if (status === 429) {
    return `${providerLabel} 触发限流或配额不足（HTTP 429）${detail ? `：${detail}` : ''}`;
  }
  return `${providerLabel} 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`;
}

export async function formatHttpErrorMessage(res: Response, providerLabel: string): Promise<string> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    // 忽略读取响应体失败
  }
  return formatHttpErrorFromText(res.status, rawText, providerLabel);
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }),
      );
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }),
      );
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 带建连超时、首字节超时、总超时、外部取消绑定及首包前瞬态自动重试的上游流式请求封装。
 */
export async function fetchWithStreamTimeouts(
  url: string,
  init: RequestInit,
  externalSignal: AbortSignal,
  options?: {
    connectTimeoutMs?: number;
    firstByteTimeoutMs?: number;
    totalTimeoutMs?: number;
    maxRetries?: number;
    retryDelayBaseMs?: number;
  },
): Promise<{
  response: Response;
  controller: AbortController;
  cleanupTotalTimer: () => void;
}> {
  const connectTimeoutMs = getConfiguredConnectTimeoutMs(options?.connectTimeoutMs);
  const firstByteMs = options?.firstByteTimeoutMs ?? FIRST_BYTE_TIMEOUT_MS;
  const totalMs = options?.totalTimeoutMs ?? TOTAL_STREAM_TIMEOUT_MS;
  const maxRetries = getConfiguredMaxFetchRetries(options?.maxRetries);
  const retryDelayBaseMs = Math.max(0, options?.retryDelayBaseMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
  const safeUrl = sanitizeUrlForLog(url);

  const overallController = new AbortController();
  const overallStartedAt = Date.now();
  let totalTimedOut = false;

  const onExternalAbort = () => {
    overallController.abort(externalSignal.reason ?? 'aborted');
  };
  if (externalSignal.aborted) {
    overallController.abort(externalSignal.reason ?? 'aborted');
  } else {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const totalTimer = setTimeout(() => {
    totalTimedOut = true;
    overallController.abort(
      new ProviderRequestError(
        'PROVIDER_TIMEOUT',
        `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒），可尝试将思考深度调低或切换更快模型`,
      ),
    );
  }, totalMs);

  const cleanupOverall = () => {
    clearTimeout(totalTimer);
    externalSignal.removeEventListener('abort', onExternalAbort);
  };

  const computeBackoffMs = (attemptIndex: number): number => {
    if (retryDelayBaseMs <= 0) return 0;
    const exp = retryDelayBaseMs * Math.pow(2, attemptIndex);
    const jitter = Math.floor(Math.random() * Math.max(10, Math.round(retryDelayBaseMs * 0.35)));
    return Math.min(8_000, exp + jitter);
  };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const attemptStartedAt = Date.now();
    const remainingTotalMs = Math.max(0, totalMs - (attemptStartedAt - overallStartedAt));
    if (externalSignal.aborted) {
      cleanupOverall();
      throw externalSignal.reason instanceof Error
        ? externalSignal.reason
        : Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    }
    if (totalTimedOut || remainingTotalMs <= 0) {
      cleanupOverall();
      throw new ProviderRequestError(
        'PROVIDER_TIMEOUT',
        `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒），可尝试将思考深度调低或切换更快模型`,
      );
    }

    const attemptController = new AbortController();
    const onOverallAbort = () => {
      attemptController.abort(overallController.signal.reason ?? 'aborted');
    };
    if (overallController.signal.aborted) {
      attemptController.abort(overallController.signal.reason ?? 'aborted');
    } else {
      overallController.signal.addEventListener('abort', onOverallAbort, { once: true });
    }

    let firstByteTimedOut = false;
    const effectiveFirstByteMs = Math.min(firstByteMs, remainingTotalMs);
    const firstByteTimer = setTimeout(() => {
      firstByteTimedOut = true;
      attemptController.abort(
        new ProviderRequestError(
          'PROVIDER_TIMEOUT',
          `上游模型首字节响应超时（${Math.round(firstByteMs / 1000)}秒）`,
        ),
      );
    }, effectiveFirstByteMs);

    try {
      const response = await upstreamHttpFetch(
        url,
        {
          ...init,
          signal: attemptController.signal,
        },
        {
          connectTimeoutMs: Math.min(connectTimeoutMs, effectiveFirstByteMs),
          forceNewConnection: attempt > 0,
        },
      );
      clearTimeout(firstByteTimer);

      const postHeadersRemaining = Math.max(0, totalMs - (Date.now() - overallStartedAt));
      if (
        RETRYABLE_HTTP_STATUS_CODES.has(response.status) &&
        attempt < maxRetries &&
        !overallController.signal.aborted &&
        postHeadersRemaining >= Math.min(5_000, Math.max(500, retryDelayBaseMs * 2))
      ) {
        await response.body?.cancel().catch(() => {});
        overallController.signal.removeEventListener('abort', onOverallAbort);
        const delayMs = computeBackoffMs(attempt);
        console.warn(
          `[llm-upstream] ${safeUrl} 返回 HTTP ${response.status}（耗时 ${Date.now() - attemptStartedAt}ms），${delayMs}ms 后自动重试（${attempt + 1}/${maxRetries}）`,
        );
        try {
          await sleepWithAbort(delayMs, overallController.signal);
        } catch (sleepErr) {
          cleanupOverall();
          if (totalTimedOut) {
            throw new ProviderRequestError(
              'PROVIDER_TIMEOUT',
              `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒）`,
            );
          }
          throw sleepErr;
        }
        continue;
      }

      const cleanupTotalTimer = () => {
        clearTimeout(firstByteTimer);
        overallController.signal.removeEventListener('abort', onOverallAbort);
        cleanupOverall();
      };
      return { response, controller: attemptController, cleanupTotalTimer };
    } catch (err) {
      clearTimeout(firstByteTimer);
      overallController.signal.removeEventListener('abort', onOverallAbort);

      if (externalSignal.aborted) {
        cleanupOverall();
        throw err;
      }
      if (totalTimedOut) {
        cleanupOverall();
        throw new ProviderRequestError(
          'PROVIDER_TIMEOUT',
          `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒）`,
        );
      }
      if (err instanceof ProviderRequestError && !firstByteTimedOut) {
        cleanupOverall();
        throw err;
      }

      const elapsedAttemptMs = Date.now() - attemptStartedAt;
      const postErrRemaining = Math.max(0, totalMs - (Date.now() - overallStartedAt));

      if (firstByteTimedOut) {
        const canRetryFirstByte =
          attempt === 0 &&
          maxRetries > 0 &&
          postErrRemaining >= Math.min(firstByteMs, 25_000);
        console.warn(
          `[llm-upstream] ${safeUrl} 首字节超时（${elapsedAttemptMs}ms，第 ${attempt + 1} 次尝试）${canRetryFirstByte ? '，准备自动重试' : ''}`,
        );
        if (canRetryFirstByte) {
          const delayMs = computeBackoffMs(attempt);
          try {
            await sleepWithAbort(delayMs, overallController.signal);
          } catch (sleepErr) {
            cleanupOverall();
            if (totalTimedOut) {
              throw new ProviderRequestError(
                'PROVIDER_TIMEOUT',
                `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒）`,
              );
            }
            throw sleepErr;
          }
          continue;
        }
        cleanupOverall();
        throw new ProviderRequestError(
          'PROVIDER_TIMEOUT',
          `上游模型首字节响应超时（${Math.round(firstByteMs / 1000)}秒${attempt > 0 ? `，已自动重试 ${attempt} 次` : ''}）`,
        );
      }

      const detail = extractNetworkErrorDetail(err);
      const canRetryNetwork =
        detail.retryable &&
        attempt < maxRetries &&
        postErrRemaining >= Math.min(3_000, Math.max(200, retryDelayBaseMs * 2));

      console.warn(
        `[llm-upstream] ${safeUrl} 网络请求失败（第 ${attempt + 1}/${maxRetries + 1} 次，耗时 ${elapsedAttemptMs}ms，code=${detail.code ?? 'NONE'}）：${detail.rawChain}`,
      );

      if (canRetryNetwork) {
        const delayMs = computeBackoffMs(attempt);
        try {
          await sleepWithAbort(delayMs, overallController.signal);
        } catch (sleepErr) {
          cleanupOverall();
          if (totalTimedOut) {
            throw new ProviderRequestError(
              'PROVIDER_TIMEOUT',
              `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒）`,
            );
          }
          throw sleepErr;
        }
        continue;
      }

      cleanupOverall();
      const retrySuffix = attempt > 0 ? `，已自动重试 ${attempt} 次` : '';
      throw new ProviderRequestError(
        'PROVIDER_NETWORK_ERROR',
        `无法连接到上游模型接口（${detail.summary}${retrySuffix}）`,
      );
    }
  }

  cleanupOverall();
  throw new ProviderRequestError('PROVIDER_NETWORK_ERROR', '无法连接到上游模型接口：已超过最大重试次数');
}

/**
 * 逐行读取 SSE 响应流，内置单段静默超时保护与中途断连归类。
 */
export async function* iterateSSELines(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  idleTimeoutMs = IDLE_CHUNK_TIMEOUT_MS,
): AsyncGenerator<string, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      if (signal.aborted) {
        if (signal.reason instanceof ProviderRequestError) {
          throw signal.reason;
        }
        break;
      }

      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const readPromise = reader.read();
      // 防止静默超时退出后挂起的 readPromise 后续 reject 引发 Node 进程 UnhandledPromiseRejection
      readPromise.catch(() => {});
      const timeoutPromise = new Promise<never>((_, reject) => {
        idleTimer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(
            new ProviderRequestError(
              'PROVIDER_IDLE_TIMEOUT',
              `上游模型流式响应静默超时（${Math.round(idleTimeoutMs / 1000)}秒）`,
            ),
          );
        }, idleTimeoutMs);
      });

      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await Promise.race([readPromise, timeoutPromise]);
      } catch (readErr) {
        if (readErr instanceof ProviderRequestError) {
          throw readErr;
        }
        if (signal.aborted) {
          if (signal.reason instanceof ProviderRequestError) {
            throw signal.reason;
          }
          break;
        }
        const detail = extractNetworkErrorDetail(readErr);
        console.warn(
          `[llm-upstream] SSE 流式传输中途断开（code=${detail.code ?? 'NONE'}）：${detail.rawChain}`,
        );
        throw new ProviderRequestError(
          'PROVIDER_STREAM_INTERRUPTED',
          `上游模型流式传输中途断开（${detail.summary}）`,
        );
      } finally {
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
        }
      }

      if (result.done) {
        break;
      }

      buffer += decoder.decode(result.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        yield line;
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split(/\r?\n/)) {
        yield line;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // 忽略取消流时的冗余错误
    }
    reader.releaseLock();
  }
}

export function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
  const onAbort = () => controller.abort(externalSignal?.reason ?? 'aborted');

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason ?? 'aborted');
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    },
  };
}

export function safeParseToolArguments(raw: string | undefined | null): Record<string, unknown> {
  if (!raw || !raw.trim()) {
    return {};
  }
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    // 兼容部分代理在流末尾拼入多余字符或包裹代码块的情况
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        const sliced = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        // 回退为空对象，交由工具执行层返回参数校验错误引导模型自纠
      }
    }
    return {};
  }
}
