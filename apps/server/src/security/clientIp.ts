import crypto from 'node:crypto';
import type { Context } from 'hono';

export function normalizeIp(raw: string | undefined): string {
  if (!raw) {
    return '';
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

/**
 * 默认读取真实套接字远端地址防止请求头伪造；仅在显式配置 SNAPBUILD_TRUST_PROXY=true 时信任代理头。
 */
export function getClientIp(c: Context): string {
  if (process.env.SNAPBUILD_TRUST_PROXY === 'true') {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      const first = normalizeIp(xff.split(',')[0]);
      if (first) {
        return first;
      }
    }
    const realIp = normalizeIp(c.req.header('x-real-ip'));
    if (realIp) {
      return realIp;
    }
  }

  const env = c.env as
    | { incoming?: { socket?: { remoteAddress?: string } } }
    | undefined;
  const remoteAddr = normalizeIp(env?.incoming?.socket?.remoteAddress);
  return remoteAddr || '127.0.0.1';
}

export function hashIp(ip: string): string {
  const normalized = normalizeIp(ip) || '127.0.0.1';
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * 严格 Fail-Closed 判断请求是否来自本机直接回环连接（专用于 local_preview 验证码安全闸门）：
 * - 只要存在任意代理转发头（x-forwarded-for / x-real-ip / forwarded），一律视为非直连并返回 false；
 * - 仅采信真实底层套接字地址且无默认值回退，仅当明确为 127.0.0.1 或 ::1 时返回 true。
 */
export function isDirectLoopbackRequest(c: Context): boolean {
  if (
    c.req.header('x-forwarded-for') ||
    c.req.header('x-real-ip') ||
    c.req.header('forwarded')
  ) {
    return false;
  }

  const env = c.env as
    | { incoming?: { socket?: { remoteAddress?: string } } }
    | undefined;
  const remoteAddr = normalizeIp(env?.incoming?.socket?.remoteAddress);
  if (!remoteAddr) {
    return false;
  }
  return remoteAddr === '127.0.0.1' || remoteAddr === '::1';
}
