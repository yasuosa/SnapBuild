import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, MiddlewareHandler } from 'hono';
import { getDb } from '../db/index.js';
import {
  createAuditLog,
  getAdminSessionByTokenHash,
  type AdminSessionRecord,
} from '../db/repositories.js';
import { AppError } from '../utils/httpError.js';
import { ADMIN_SESSION_COOKIE_NAME } from './adminAuth.js';
import { parseCookieHeader } from './anonIdentity.js';
import { getClientIp, hashIp } from './clientIp.js';

export const ADMIN_CONSOLE_HEADER = 'x-snapbuild-admin-console';

const ADMIN_TOKEN_RE = /^[0-9a-f]{64}$/i;

const FORBIDDEN_AUDIT_DETAIL_KEYS = new Set([
  'apikey',
  'api_key',
  'secret',
  'secrets',
  'encryptedsecrets',
  'encrypted_secrets',
  'maskedsecrets',
  'masked_secrets',
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'authorization',
  'headers',
  'code',
  'content',
  'contentmd',
  'content_md',
]);

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function isAdminConsoleRequest(c: Context): boolean {
  return (c.req.header(ADMIN_CONSOLE_HEADER) ?? '').trim() === '1';
}

export function hasAdminSessionCookie(c: Context): boolean {
  const cookies = parseCookieHeader(c.req.header('cookie'));
  const rawToken = cookies[ADMIN_SESSION_COOKIE_NAME];
  return typeof rawToken === 'string' && rawToken.trim().length > 0;
}

function resolveValidAdminSession(
  c: Context,
  db: DatabaseSync = getDb(),
): AdminSessionRecord | null {
  const now = Date.now();
  const ctxAdminSession = c.get('adminSession');
  if (ctxAdminSession && ctxAdminSession.expiresAt > now) {
    return ctxAdminSession;
  }

  const cookies = parseCookieHeader(c.req.header('cookie'));
  const rawToken = cookies[ADMIN_SESSION_COOKIE_NAME];
  if (!rawToken || !ADMIN_TOKEN_RE.test(rawToken)) {
    return null;
  }

  const session = getAdminSessionByTokenHash(db, sha256Hex(rawToken));
  if (!session || session.expiresAt <= now) {
    return null;
  }
  return session;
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
  return Boolean(resolveValidAdminSession(c));
}

/**
 * 精准分流 401 / 403 的管理员权限断言：
 * - 携带管理后台标记头 X-SnapBuild-Admin-Console: 1、或携带无效/过期 sb_admin_session Cookie、
 *   或未登录任何 C 端账号（!currentUser）时，一律抛出 401 ADMIN_UNAUTHORIZED（便于 /admin 自动跳回登录页）；
 * - 仅当已登录普通 C 端用户（currentUser.role !== 'admin'）越权调用全局管理接口时抛出 403 ADMIN_REQUIRED。
 */
export function assertAdminRole(c: Context): void {
  if (isAdminRequest(c)) {
    return;
  }

  const currentUser = c.get('currentUser');
  if (isAdminConsoleRequest(c) || hasAdminSessionCookie(c) || !currentUser) {
    throw new AppError(401, 'ADMIN_UNAUTHORIZED', '管理员未登录或会话已过期，请重新登录');
  }

  throw new AppError(403, 'ADMIN_REQUIRED', '该全局配置仅限站点管理员操作');
}

/**
 * 全局写操作管理员守卫中间件：拦截未授权或普通用户修改全局模型、MCP、技能与插件市场。
 */
export const requireAdminRoleMiddleware: MiddlewareHandler = async (c, next) => {
  assertAdminRole(c);
  await next();
};

function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 4) {
    return '[depth_truncated]';
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > 300 ? `${value.slice(0, 300)}...` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeAuditValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (FORBIDDEN_AUDIT_DETAIL_KEYS.has(k.toLowerCase())) continue;
      out[k] = sanitizeAuditValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/**
 * 统一记录全局配置与后台治理写操作审计日志：
 * 自动解析操作者标识（优先管理员会话 ID，其次管理员账号 ID）与脱敏 IP 哈希，
 * 并强制过滤任何密钥、凭证头与插件/技能源码正文，杜绝敏感信息落盘。
 */
export function recordAdminConfigAudit(
  c: Context,
  action: string,
  targetType: string | null,
  targetId: string | null,
  detail: Record<string, unknown> = {},
  db: DatabaseSync = getDb(),
): void {
  const adminSession = resolveValidAdminSession(c, db);
  const currentUser = c.get('currentUser');
  const actorId = adminSession
    ? adminSession.id
    : currentUser?.role === 'admin'
      ? `user:${currentUser.id}`
      : 'admin';

  const safeDetail = sanitizeAuditValue(detail) as Record<string, unknown>;
  createAuditLog(db, {
    actorType: 'admin',
    actorId,
    action,
    targetType,
    targetId,
    detail: safeDetail,
    ipHash: hashIp(getClientIp(c)),
  });
}
