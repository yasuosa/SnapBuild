import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, MiddlewareHandler } from 'hono';
import type { AdminAuthStatusResponse } from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  createAdminSession,
  createAuditLog,
  deleteAdminSessionByTokenHash,
  deleteAllAdminSessions,
  deleteExpiredAdminSessions,
  getAdminSessionByTokenHash,
  getAppSetting,
  setAppSetting,
  type AdminSessionRecord,
} from '../db/repositories.js';
import { AppError } from '../utils/httpError.js';
import {
  buildSetCookieString,
  isHttpsRequest,
  parseCookieHeader,
} from './anonIdentity.js';
import { getClientIp, hashIp } from './clientIp.js';
import { assertCsrfOriginMatchesHost } from './csrf.js';

declare module 'hono' {
  interface ContextVariableMap {
    adminSession?: AdminSessionRecord;
  }
}

export const ADMIN_SESSION_COOKIE_NAME = 'sb_admin_session';
export const ADMIN_PASSWORD_SETTING_KEY = 'admin_password_hash';
export const ADMIN_PASSWORD_MIN_LEN = 8;
export const ADMIN_PASSWORD_MAX_LEN = 128;

const ADMIN_SESSION_MAX_AGE_SECONDS = 86_400;
const ADMIN_SESSION_TTL_MS = ADMIN_SESSION_MAX_AGE_SECONDS * 1000;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const ADMIN_TOKEN_RE = /^[0-9a-f]{64}$/i;
const SCRYPT_HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{64}$/i;

const loginFailureBuckets = new Map<string, number[]>();

const PUBLIC_ADMIN_AUTH_PATHS = new Set([
  '/api/admin/auth/status',
  '/api/admin/auth/setup',
  '/api/admin/auth/login',
]);

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function validateAdminPasswordLength(password: string): void {
  if (
    typeof password !== 'string' ||
    password.length < ADMIN_PASSWORD_MIN_LEN ||
    password.length > ADMIN_PASSWORD_MAX_LEN
  ) {
    throw new AppError(
      400,
      'INVALID_ADMIN_PASSWORD',
      `管理员密码长度必须为 ${ADMIN_PASSWORD_MIN_LEN}~${ADMIN_PASSWORD_MAX_LEN} 位字符`,
    );
  }
}

export function hashAdminPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 32);
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyAdminPasswordHash(password: string, storedHash: string): boolean {
  if (!SCRYPT_HASH_RE.test(storedHash)) {
    return false;
  }
  const [saltHex, expectedHex] = storedHash.split(':');
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = crypto.scryptSync(password, salt, 32);
    if (actual.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function verifyEnvPasswordTimingSafe(input: string, expected: string): boolean {
  const inputDigest = crypto.createHash('sha256').update(input, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(inputDigest, expectedDigest);
}

export interface AdminPasswordState {
  passwordSource: 'env' | 'db' | 'unset';
  needsSetup: boolean;
  envPassword: string | null;
  dbHash: string | null;
}

export function getAdminPasswordState(db: DatabaseSync): AdminPasswordState {
  const envPwd = process.env.ADMIN_PASSWORD?.trim();
  if (envPwd) {
    return {
      passwordSource: 'env',
      needsSetup: false,
      envPassword: envPwd,
      dbHash: null,
    };
  }

  const stored = getAppSetting<unknown>(db, ADMIN_PASSWORD_SETTING_KEY, null);
  if (typeof stored === 'string' && SCRYPT_HASH_RE.test(stored)) {
    return {
      passwordSource: 'db',
      needsSetup: false,
      envPassword: null,
      dbHash: stored,
    };
  }

  return {
    passwordSource: 'unset',
    needsSetup: true,
    envPassword: null,
    dbHash: null,
  };
}

function pruneLoginBuckets(now: number): void {
  if (loginFailureBuckets.size <= 500) {
    return;
  }
  for (const [ip, timestamps] of loginFailureBuckets.entries()) {
    const valid = timestamps.filter((ts) => now - ts < LOGIN_FAIL_WINDOW_MS);
    if (valid.length === 0) {
      loginFailureBuckets.delete(ip);
    } else {
      loginFailureBuckets.set(ip, valid);
    }
  }
}

function assertLoginNotRateLimited(clientIp: string): void {
  const now = Date.now();
  const list = (loginFailureBuckets.get(clientIp) ?? []).filter(
    (ts) => now - ts < LOGIN_FAIL_WINDOW_MS,
  );
  if (list.length > 0) {
    loginFailureBuckets.set(clientIp, list);
  } else {
    loginFailureBuckets.delete(clientIp);
  }
  if (list.length >= LOGIN_MAX_FAILURES) {
    throw new AppError(
      429,
      'ADMIN_LOGIN_RATE_LIMITED',
      '登录失败次数过多，该 IP 已被临时锁定，请 15 分钟后再试',
    );
  }
}

function recordLoginFailure(clientIp: string): void {
  const now = Date.now();
  pruneLoginBuckets(now);
  const list = (loginFailureBuckets.get(clientIp) ?? []).filter(
    (ts) => now - ts < LOGIN_FAIL_WINDOW_MS,
  );
  list.push(now);
  loginFailureBuckets.set(clientIp, list);
}

function clearLoginFailures(clientIp: string): void {
  loginFailureBuckets.delete(clientIp);
}

function extractAdminTokenFromCookie(c: Context): string | null {
  const cookies = parseCookieHeader(c.req.header('cookie'));
  const token = cookies[ADMIN_SESSION_COOKIE_NAME];
  if (!token || !ADMIN_TOKEN_RE.test(token)) {
    return null;
  }
  return token;
}

export function issueAdminSessionCookie(db: DatabaseSync, c: Context): AdminSessionRecord {
  deleteExpiredAdminSessions(db);
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const clientIp = getClientIp(c);
  const ipHash = hashIp(clientIp);
  const userAgent = (c.req.header('user-agent') ?? '').slice(0, 300);
  const expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;

  const session = createAdminSession(db, {
    tokenHash,
    ipHash,
    userAgent,
    expiresAt,
  });

  // 清理旧版本遗留的 /api/admin 路径 Cookie，避免同名双 Cookie 覆盖新会话
  const clearLegacyStr = buildSetCookieString(ADMIN_SESSION_COOKIE_NAME, '', {
    maxAge: 0,
    path: '/api/admin',
    httpOnly: true,
    sameSite: 'Strict',
    secure: isHttpsRequest(c),
  });
  c.header('Set-Cookie', clearLegacyStr, { append: true });

  const cookieStr = buildSetCookieString(ADMIN_SESSION_COOKIE_NAME, rawToken, {
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
    path: '/api',
    httpOnly: true,
    sameSite: 'Strict',
    secure: isHttpsRequest(c),
  });
  c.header('Set-Cookie', cookieStr, { append: true });

  return session;
}

export function clearAdminSessionCookie(c: Context): void {
  const secure = isHttpsRequest(c);
  for (const cookiePath of ['/api', '/api/admin']) {
    const cookieStr = buildSetCookieString(ADMIN_SESSION_COOKIE_NAME, '', {
      maxAge: 0,
      path: cookiePath,
      httpOnly: true,
      sameSite: 'Strict',
      secure,
    });
    c.header('Set-Cookie', cookieStr, { append: true });
  }
}

export function resolveActiveAdminSession(db: DatabaseSync, c: Context): AdminSessionRecord | null {
  const token = extractAdminTokenFromCookie(c);
  if (!token) {
    return null;
  }
  const tokenHash = sha256Hex(token);
  const session = getAdminSessionByTokenHash(db, tokenHash);
  if (!session) {
    return null;
  }
  if (session.expiresAt <= Date.now()) {
    deleteAdminSessionByTokenHash(db, tokenHash);
    return null;
  }
  return session;
}

/**
 * 管理员鉴权与 CSRF 防护中间件：
 * - 非 GET/HEAD/OPTIONS 请求如携带 Origin 头必须与 Host 匹配；
 * - 除 auth/status、auth/setup、auth/login 外全部 /api/admin/* 均强制校验有效会话 Cookie。
 */
export const adminAuthMiddleware: MiddlewareHandler = async (c, next) => {
  assertCsrfOriginMatchesHost(c);

  const normalizedPath = c.req.path.replace(/\/+$/, '');
  if (PUBLIC_ADMIN_AUTH_PATHS.has(normalizedPath)) {
    await next();
    return;
  }

  const db = getDb();
  const session = resolveActiveAdminSession(db, c);
  if (!session) {
    throw new AppError(401, 'ADMIN_UNAUTHORIZED', '管理员未登录或会话已过期，请重新登录');
  }

  c.set('adminSession', session);
  await next();
};

export function getAdminAuthStatus(db: DatabaseSync, c: Context): AdminAuthStatusResponse {
  const pwdState = getAdminPasswordState(db);
  const session = resolveActiveAdminSession(db, c);
  return {
    authenticated: Boolean(session),
    needsSetup: pwdState.needsSetup,
    passwordSource: pwdState.passwordSource,
    expiresAt: session ? session.expiresAt : null,
  };
}

export function setupAdminPassword(
  db: DatabaseSync,
  c: Context,
  password: string,
): AdminAuthStatusResponse {
  const pwdState = getAdminPasswordState(db);
  if (pwdState.passwordSource === 'env') {
    throw new AppError(
      400,
      'ADMIN_ENV_PASSWORD_LOCKED',
      '管理员密码已由环境变量 ADMIN_PASSWORD 托管，禁止通过接口初始化',
    );
  }
  if (!pwdState.needsSetup) {
    throw new AppError(409, 'ADMIN_ALREADY_CONFIGURED', '管理员密码已完成初始化，请直接登录');
  }

  validateAdminPasswordLength(password);
  const hash = hashAdminPassword(password);
  setAppSetting(db, ADMIN_PASSWORD_SETTING_KEY, hash);

  const session = issueAdminSessionCookie(db, c);
  const ipHash = hashIp(getClientIp(c));
  createAuditLog(db, {
    actorType: 'admin',
    actorId: session.id,
    action: 'admin.setup',
    targetType: 'admin_auth',
    targetId: 'admin_password_hash',
    detail: { passwordSource: 'db' },
    ipHash,
  });

  return {
    authenticated: true,
    needsSetup: false,
    passwordSource: 'db',
    expiresAt: session.expiresAt,
  };
}

export function loginAdmin(
  db: DatabaseSync,
  c: Context,
  password: string,
): AdminAuthStatusResponse {
  const clientIp = getClientIp(c);
  const ipHash = hashIp(clientIp);
  assertLoginNotRateLimited(clientIp);

  const pwdState = getAdminPasswordState(db);
  if (pwdState.needsSetup) {
    throw new AppError(400, 'ADMIN_NOT_CONFIGURED', '管理员密码尚未初始化，请先设置初始密码');
  }

  const matched =
    pwdState.passwordSource === 'env'
      ? verifyEnvPasswordTimingSafe(password, pwdState.envPassword!)
      : verifyAdminPasswordHash(password, pwdState.dbHash!);

  if (!matched) {
    recordLoginFailure(clientIp);
    createAuditLog(db, {
      actorType: 'admin',
      actorId: 'anonymous',
      action: 'admin.login_failed',
      targetType: 'admin_auth',
      detail: { reason: 'invalid_password', passwordSource: pwdState.passwordSource },
      ipHash,
    });
    throw new AppError(401, 'INVALID_ADMIN_PASSWORD', '管理员密码错误，请重试');
  }

  clearLoginFailures(clientIp);
  const session = issueAdminSessionCookie(db, c);
  createAuditLog(db, {
    actorType: 'admin',
    actorId: session.id,
    action: 'admin.login',
    targetType: 'admin_session',
    targetId: session.id,
    detail: { passwordSource: pwdState.passwordSource },
    ipHash,
  });

  return {
    authenticated: true,
    needsSetup: false,
    passwordSource: pwdState.passwordSource,
    expiresAt: session.expiresAt,
  };
}

export function logoutAdmin(db: DatabaseSync, c: Context): void {
  const session = c.get('adminSession');
  const token = extractAdminTokenFromCookie(c);
  if (token) {
    deleteAdminSessionByTokenHash(db, sha256Hex(token));
  }
  clearAdminSessionCookie(c);

  createAuditLog(db, {
    actorType: 'admin',
    actorId: session?.id ?? 'admin',
    action: 'admin.logout',
    targetType: 'admin_session',
    targetId: session?.id ?? null,
    ipHash: hashIp(getClientIp(c)),
  });
}

export function changeAdminPassword(
  db: DatabaseSync,
  c: Context,
  currentPassword: string,
  newPassword: string,
): AdminAuthStatusResponse {
  const pwdState = getAdminPasswordState(db);
  if (pwdState.passwordSource === 'env') {
    throw new AppError(
      400,
      'ADMIN_ENV_PASSWORD_LOCKED',
      '管理员密码由环境变量 ADMIN_PASSWORD 托管，不可在线修改',
    );
  }
  if (!pwdState.dbHash) {
    throw new AppError(400, 'ADMIN_NOT_CONFIGURED', '管理员密码尚未初始化');
  }

  validateAdminPasswordLength(newPassword);

  const ipHash = hashIp(getClientIp(c));
  const prevSession = c.get('adminSession');

  if (!verifyAdminPasswordHash(currentPassword, pwdState.dbHash)) {
    createAuditLog(db, {
      actorType: 'admin',
      actorId: prevSession?.id ?? 'admin',
      action: 'admin.change_password_failed',
      targetType: 'admin_auth',
      detail: { reason: 'invalid_current_password' },
      ipHash,
    });
    throw new AppError(401, 'INVALID_ADMIN_PASSWORD', '当前密码不正确');
  }

  const nextHash = hashAdminPassword(newPassword);
  setAppSetting(db, ADMIN_PASSWORD_SETTING_KEY, nextHash);
  const revokedCount = deleteAllAdminSessions(db);
  const newSession = issueAdminSessionCookie(db, c);

  createAuditLog(db, {
    actorType: 'admin',
    actorId: newSession.id,
    action: 'admin.change_password',
    targetType: 'admin_auth',
    targetId: 'admin_password_hash',
    detail: { revokedSessions: revokedCount },
    ipHash,
  });

  return {
    authenticated: true,
    needsSetup: false,
    passwordSource: 'db',
    expiresAt: newSession.expiresAt,
  };
}
