import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';

declare module 'hono' {
  interface ContextVariableMap {
    anonId: string;
  }
}

export const ANON_COOKIE_NAME = 'sb_anon_id';
const ANON_ID_RE = /^anon_[0-9a-f]{32}$/;
const ANON_COOKIE_MAX_AGE = 31_536_000;

export function parseCookieHeader(headerValue: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headerValue) {
    return result;
  }
  for (const part of headerValue.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim();
    if (!key) {
      continue;
    }
    let val = part.slice(eqIdx + 1).trim();
    try {
      val = decodeURIComponent(val);
    } catch {
      // 保留原始值，避免畸形百分号编码触发异常
    }
    result[key] = val;
  }
  return result;
}

export function isHttpsRequest(c: Context): boolean {
  const forwardedProto = c.req.header('x-forwarded-proto');
  if (forwardedProto) {
    const firstProto = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (firstProto === 'https') {
      return true;
    }
  }
  try {
    return new URL(c.req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidAnonId(value: string | undefined): value is string {
  return typeof value === 'string' && ANON_ID_RE.test(value);
}

function generateAnonId(): string {
  return `anon_${crypto.randomBytes(16).toString('hex')}`;
}

export function buildSetCookieString(
  name: string,
  value: string,
  options: {
    maxAge: number;
    path?: string;
    httpOnly?: boolean;
    sameSite?: 'Lax' | 'Strict' | 'None';
    secure?: boolean;
  },
): string {
  const parts = [
    `${name}=${value}`,
    options.httpOnly !== false ? 'HttpOnly' : '',
    `SameSite=${options.sameSite ?? 'Lax'}`,
    `Path=${options.path ?? '/'}`,
    `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`,
    options.secure ? 'Secure' : '',
  ].filter(Boolean);
  return parts.join('; ');
}

/**
 * 匿名创作者身份中间件：挂载在所有 /api/* 路由之前，确保每个浏览器拥有稳定的 HttpOnly 匿名身份。
 */
export const anonIdentityMiddleware: MiddlewareHandler = async (c, next) => {
  const cookies = parseCookieHeader(c.req.header('cookie'));
  const existing = cookies[ANON_COOKIE_NAME];
  let anonId: string;
  let shouldSetCookie = false;

  if (isValidAnonId(existing)) {
    anonId = existing;
  } else {
    anonId = generateAnonId();
    shouldSetCookie = true;
  }

  c.set('anonId', anonId);

  const cookieStr = shouldSetCookie
    ? buildSetCookieString(ANON_COOKIE_NAME, anonId, {
        maxAge: ANON_COOKIE_MAX_AGE,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
        secure: isHttpsRequest(c),
      })
    : null;

  if (cookieStr) {
    c.header('Set-Cookie', cookieStr, { append: true });
  }

  await next();

  // 若下游路由直接返回 raw Response（如 ZIP 导出），确保新签发的匿名 Cookie 不会丢失
  if (cookieStr && c.res) {
    const existingSetCookies =
      typeof c.res.headers.getSetCookie === 'function' ? c.res.headers.getSetCookie() : [];
    const alreadyPresent = existingSetCookies.some((item) =>
      item.startsWith(`${ANON_COOKIE_NAME}=`),
    );
    if (!alreadyPresent) {
      c.res.headers.append('Set-Cookie', cookieStr);
    }
  }
};

export function getAnonId(c: Context): string {
  const anonId = c.get('anonId');
  if (isValidAnonId(anonId)) {
    return anonId;
  }
  const fallback = generateAnonId();
  c.set('anonId', fallback);
  return fallback;
}
