import dns from 'node:dns';
import net from 'node:net';
import { AppError } from '../utils/httpError.js';

export interface ValidateUrlOptions {
  allowLoopback: boolean;
  strictNoLoopback?: boolean;
}

export interface SafeFetchTextOptions {
  allowLoopback?: boolean;
  maxBytes: number;
  timeoutMs: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SafeFetchTextResult {
  text: string;
  finalUrl: string;
  byteLength: number;
  contentType: string;
}

const MAX_REDIRECT_HOPS = 3;

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isBlockedIpv4Octets(
  octets: [number, number, number, number],
  allowLoopback: boolean,
): string | null {
  const [a, b] = octets;
  if (a === 0) return '0.0.0.0/8';
  if (a === 10) return '10.0.0.0/8';
  if (a === 100 && b >= 64 && b <= 127) return '100.64.0.0/10';
  if (a === 127) return allowLoopback ? null : '127.0.0.0/8';
  if (a === 169 && b === 254) return '169.254.0.0/16';
  if (a === 172 && b >= 16 && b <= 31) return '172.16.0.0/12';
  if (a === 192 && b === 168) return '192.168.0.0/16';
  if (a >= 224) return 'multicast/reserved';
  return null;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  const ip = rawIp.split('%')[0].toLowerCase();
  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const ipv4 = parseIpv4Octets(token);
        if (!ipv4) return null;
        groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = parsePart(doubleColonParts[0]);
  if (!left) return null;

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parsePart(doubleColonParts[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpAddress(address: string, allowLoopback: boolean): string | null {
  const family = net.isIP(address);
  if (family === 4) {
    const octets = parseIpv4Octets(address);
    return octets ? isBlockedIpv4Octets(octets, allowLoopback) : 'invalid-ipv4';
  }
  if (family === 6) {
    const groups = parseIpv6Groups(address);
    if (!groups) {
      return 'invalid-ipv6';
    }
    const isAllZero = groups.every((g) => g === 0);
    if (isAllZero) return '::/128';

    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback) {
      return allowLoopback ? null : '::1/128';
    }

    // 处理 IPv4 映射地址 ::ffff:a.b.c.d
    const isIpv4Mapped =
      groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
    if (isIpv4Mapped) {
      const octets: [number, number, number, number] = [
        (groups[6] >> 8) & 0xff,
        groups[6] & 0xff,
        (groups[7] >> 8) & 0xff,
        groups[7] & 0xff,
      ];
      return isBlockedIpv4Octets(octets, allowLoopback);
    }

    if ((groups[0] & 0xfe00) === 0xfc00) return 'fc00::/7';
    if ((groups[0] & 0xffc0) === 0xfe80) return 'fe80::/10';
    if ((groups[0] & 0xff00) === 0xff00) return 'ff00::/8';
    return null;
  }
  return 'unknown-ip';
}

/**
 * 校验外部 HTTP/HTTPS URL 并通过 DNS 全量解析拦截内网、链路本地与云元数据 SSRF 地址。
 */
export async function validateExternalUrl(
  rawUrl: string,
  options: ValidateUrlOptions,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError(400, 'INVALID_URL', `URL 格式无效：${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError(400, 'URL_PROTOCOL_FORBIDDEN', '仅允许 http:// 或 https:// 协议地址');
  }

  const allowLoopback = options.strictNoLoopback
    ? false
    : options.allowLoopback || process.env.SNAPBUILD_ALLOW_LOCAL_PLUGIN_URL === 'true';

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new AppError(400, 'INVALID_URL', 'URL 缺少有效主机名');
  }

  const normalizedHost = hostname.replace(/\.+$/, '');
  if (
    !allowLoopback &&
    (normalizedHost === 'localhost' || normalizedHost.endsWith('.localhost'))
  ) {
    throw new AppError(
      400,
      'URL_BLOCKED',
      options.strictNoLoopback
        ? '安全策略禁止访问本机回环地址（localhost）'
        : '安全策略禁止访问本机回环地址（localhost），如需本地联调请配置 SNAPBUILD_ALLOW_LOCAL_PLUGIN_URL=true',
    );
  }

  const directIpFamily = net.isIP(hostname);
  let resolvedIps: string[];
  if (directIpFamily !== 0) {
    resolvedIps = [hostname];
  } else {
    try {
      const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
      resolvedIps = records.map((r) => r.address);
    } catch (err) {
      throw new AppError(
        400,
        'URL_DNS_FAILED',
        `域名解析失败（${hostname}）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (resolvedIps.length === 0) {
    throw new AppError(400, 'URL_DNS_FAILED', `域名 ${hostname} 未解析到有效 IP 地址`);
  }

  for (const ip of resolvedIps) {
    const blockedReason = isBlockedIpAddress(ip, allowLoopback);
    if (blockedReason) {
      throw new AppError(
        400,
        'URL_BLOCKED',
        `目标地址 ${hostname} 解析至受限网段（${blockedReason}），已被 SSRF 防护拦截`,
      );
    }
  }

  return parsed;
}

/**
 * 安全远程文本下载器：禁用自动跳转，每跳重走 SSRF 校验（最多 3 跳），流式计量字节数超限即中止。
 */
export async function safeFetchText(
  rawUrl: string,
  options: SafeFetchTextOptions,
): Promise<SafeFetchTextResult> {
  const allowLoopback = Boolean(options.allowLoopback);
  const controller = new AbortController();

  const onExternalAbort = () => controller.abort(options.signal?.reason ?? 'aborted');
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason ?? 'aborted');
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timeoutTimer = setTimeout(() => {
    controller.abort('timeout');
  }, options.timeoutMs);

  try {
    let currentUrl = rawUrl;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const validated = await validateExternalUrl(currentUrl, { allowLoopback });

      let response: Response;
      try {
        response = await fetch(validated.href, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            Accept: 'application/json, text/plain, application/javascript, */*',
            ...(options.headers ?? {}),
          },
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.signal.aborted) {
          throw new AppError(
            408,
            'REMOTE_FETCH_TIMEOUT',
            `远程下载超时（${Math.round(options.timeoutMs / 1000)}秒）或已被中止`,
          );
        }
        throw new AppError(
          400,
          'REMOTE_FETCH_FAILED',
          `无法请求远程地址：${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const location = response.headers.get('location');
        void response.body?.cancel().catch(() => {});
        if (!location) {
          throw new AppError(400, 'REMOTE_FETCH_FAILED', `远程服务返回重定向（${response.status}）但缺少 Location 头`);
        }
        if (hop >= MAX_REDIRECT_HOPS) {
          throw new AppError(
            400,
            'TOO_MANY_REDIRECTS',
            `远程地址重定向超过 ${MAX_REDIRECT_HOPS} 跳上限，已中止下载`,
          );
        }
        currentUrl = new URL(location, validated.href).href;
        continue;
      }

      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new AppError(
          400,
          'REMOTE_FETCH_FAILED',
          `远程下载失败（HTTP ${response.status}）`,
        );
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
        const declaredSize = Number(contentLengthHeader);
        if (declaredSize > options.maxBytes) {
          void response.body?.cancel().catch(() => {});
          throw new AppError(
            400,
            'REMOTE_CONTENT_TOO_LARGE',
            `远程文件大小为 ${Math.ceil(declaredSize / 1024)}KB，超过 ${Math.ceil(options.maxBytes / 1024)}KB 上限`,
          );
        }
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (!response.body) {
        return { text: '', finalUrl: validated.href, byteLength: 0, contentType };
      }

      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > options.maxBytes) {
              await reader.cancel().catch(() => {});
              throw new AppError(
                400,
                'REMOTE_CONTENT_TOO_LARGE',
                `远程内容体积超过 ${Math.ceil(options.maxBytes / 1024)}KB 安全上限`,
              );
            }
            chunks.push(Buffer.from(value));
          }
        }
      } finally {
        reader.releaseLock();
      }

      const text = Buffer.concat(chunks, totalBytes).toString('utf8');
      return {
        text,
        finalUrl: validated.href,
        byteLength: totalBytes,
        contentType,
      };
    }

    throw new AppError(400, 'TOO_MANY_REDIRECTS', '远程地址重定向次数超限');
  } finally {
    clearTimeout(timeoutTimer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
