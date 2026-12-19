import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getDb } from '../db/index.js';
import { getAdminSessionByTokenHash } from '../db/repositories.js';
import { AppError } from '../utils/httpError.js';
import { ADMIN_SESSION_COOKIE_NAME } from './adminAuth.js';
import { parseCookieHeader } from './anonIdentity.js';

const ADMIN_TOKEN_RE = /^[0-9a-f]{64}$/i;

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

/**
 * 判别当前请求是否具备站点管理员权限：
 * 1) 当前已登录 C 端用户 role === 'admin'；或
 * 2) 请求携带有效未过期的管理后台会话 Cookie（sb_admin_session），只读校验不消耗状态。
 */
export function isAdminRequest(c: Context): boolean {
  const currentUser = c.get('currentUser');
  if (currentUser?.role === 'admin') {
    return true;
  }

  const now = Date.now();
  const ctxAdminSession = c.get('adminSession');
  if (ctxAdminSession && ctxAdminSession.expiresAt > now) {
    return true;
  }

  const cookies = parseCookieHeader(c.req.header('cookie'));
  const rawToken = cookies[ADMIN_SESSION_COOKIE_NAME];
  if (!rawToken || !ADMIN_TOKEN_RE.test(rawToken)) {
    return false;
  }

  const session = getAdminSessionByTokenHash(getDb(), sha256Hex(rawToken));
  return Boolean(session && session.expiresAt > now);
}

/**
 * 全局写操作管理员守卫中间件：拦截普通用户修改全局模型、MCP、技能与插件市场。
 */
export const requireAdminRoleMiddleware: MiddlewareHandler = async (c, next) => {
  if (!isAdminRequest(c)) {
    throw new AppError(403, 'ADMIN_REQUIRED', '该全局配置仅限站点管理员操作');
  }
  await next();
};
