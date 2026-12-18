import type { Context } from 'hono';
import { AppError } from '../utils/httpError.js';
import { getClientIp, normalizeIp } from './clientIp.js';

export function isLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower === '127.0.0.1' ||
    lower.startsWith('127.0.0.1:') ||
    lower === 'localhost' ||
    lower.startsWith('localhost:') ||
    lower === '[::1]' ||
    lower.startsWith('[::1]:')
  );
}

export function isLoopbackIp(ip: string): boolean {
  const normalized = normalizeIp(ip);
  return normalized === '127.0.0.1' || normalized === '::1';
}

/**
 * 统一跨站请求（CSRF）来源校验：
 * - 非 GET/HEAD/OPTIONS 请求若携带 Origin 或 Referer 头，必须与当前 Host 匹配；
 * - 仅在显式开发态（NODE_ENV=development）对本机回环的 Vite 开发代理端口放行。
 */
export function assertCsrfOriginMatchesHost(c: Context): void {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return;
  }

  const origin = c.req.header('origin');
  const referer = !origin ? c.req.header('referer') : undefined;
  const sourceHeaderName = origin ? 'Origin' : referer ? 'Referer' : null;
  const sourceHeaderValue = origin || referer;
  if (!sourceHeaderName || !sourceHeaderValue) {
    return;
  }

  let sourceUrl: URL;
  try {
    sourceUrl = new URL(sourceHeaderValue);
  } catch {
    throw new AppError(
      403,
      'CSRF_ORIGIN_MISMATCH',
      `请求来源 ${sourceHeaderName} 非法，已被拒绝`,
    );
  }

  const forwardedHost =
    process.env.SNAPBUILD_TRUST_PROXY === 'true'
      ? c.req.header('x-forwarded-host')?.split(',')[0]?.trim()
      : undefined;
  let expectedHost = (forwardedHost || c.req.header('host') || '').trim();
  if (!expectedHost) {
    try {
      expectedHost = new URL(c.req.url).host;
    } catch {
      expectedHost = '';
    }
  }

  const sourceHost = sourceUrl.host.toLowerCase();
  const targetHost = expectedHost.toLowerCase();
  if (sourceHost && targetHost && sourceHost === targetHost) {
    return;
  }

  const devWebPort = process.env.VITE_DEV_PORT?.trim() || '5173';
  if (
    process.env.NODE_ENV === 'development' &&
    isLoopbackIp(getClientIp(c)) &&
    isLoopbackHost(targetHost) &&
    sourceUrl.protocol === 'http:' &&
    (sourceUrl.hostname.toLowerCase() === '127.0.0.1' ||
      sourceUrl.hostname.toLowerCase() === 'localhost') &&
    sourceUrl.port === devWebPort
  ) {
    return;
  }

  throw new AppError(
    403,
    'CSRF_ORIGIN_MISMATCH',
    `跨站请求已被拦截（${sourceHeaderName} ${sourceUrl.host} 与 Host ${expectedHost || 'unknown'} 不一致）`,
  );
}
