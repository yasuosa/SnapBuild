import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, MiddlewareHandler } from 'hono';
import { getDb } from '../db/index.js';
import {
  buildUserOwnerId,
  createUserSession,
  deleteAllUserSessionsByUserId,
  deleteUserSessionByTokenHash,
  getDailyUsage,
  getUserSessionWithUserByTokenHash,
  updateUserSessionActivity,
  type UserRecord,
  type UserSessionRecord,
} from '../db/repositories.js';
import { getGuestTrialRemaining, getTodayYmd } from '../services/quotaService.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';
import {
  hasAdminSessionCookie,
  isAdminConsoleRequest,
  isAdminRequest,
} from './adminRoleGuard.js';
import {
  buildSetCookieString,
  getAnonId,
  isHttpsRequest,
  parseCookieHeader,
} from './anonIdentity.js';
import { getClientIp, hashIp, normalizeIp } from './clientIp.js';
import { assertCsrfOriginMatchesHost } from './csrf.js';

declare module 'hono' {
  interface ContextVariableMap {
    currentUser?: UserRecord;
    currentUserSession?: UserSessionRecord;
    effectiveOwnerId?: string;
    authBannedNotice?: string;
  }
}

export const USER_SESSION_COOKIE_NAME = 'sb_user_session';
export const USER_SESSION_MAX_AGE_SECONDS = 1_209_600; // 14 天
export const USER_PASSWORD_MIN_LEN = 8;
export const USER_PASSWORD_MAX_LEN = 128;

const USER_SESSION_TTL_MS = USER_SESSION_MAX_AGE_SECONDS * 1000;
const USER_SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000; // 5 分钟
const USER_SESSION_RENEW_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000; // 剩不足 7 天自动续期
const USER_TOKEN_RE = /^[0-9a-f]{64}$/i;
const SCRYPT_HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{64}$/i;

// 管理员封禁用户并立即删表吊销会话后，保留短期 token_hash -> 封禁提示映射，
// 确保已登录端下次请求精确收到 403 USER_BANNED 或 /api/auth/me 的 bannedNotice
const BANNED_NOTICE_TTL_MS = 24 * 60 * 60 * 1000;
const BANNED_NOTICE_MAX_ENTRIES = 5000;
const bannedTokenNoticeMap = new Map<
  string,
  { userId: string; notice: string; expiresAt: number }
>();

function formatBanNotice(banReason: string | null | undefined): string {
  const reason = banReason?.trim();
  return reason
    ? `该账号已被管理员封禁（原因：${reason}）`
    : '该账号已被管理员封禁，如有疑问请联系站点管理员';
}

export function registerBannedTokenNotices(
  userId: string,
  tokenHashes: string[],
  banReason: string | null | undefined,
): void {
  if (tokenHashes.length === 0) return;
  const now = Date.now();
  const notice = formatBanNotice(banReason);
  const expiresAt = now + BANNED_NOTICE_TTL_MS;

  if (bannedTokenNoticeMap.size >= BANNED_NOTICE_MAX_ENTRIES) {
    for (const [key, item] of bannedTokenNoticeMap.entries()) {
      if (item.expiresAt <= now) {
        bannedTokenNoticeMap.delete(key);
      }
    }
    while (bannedTokenNoticeMap.size >= BANNED_NOTICE_MAX_ENTRIES) {
      const oldestKey = bannedTokenNoticeMap.keys().next().value;
      if (!oldestKey) break;
      bannedTokenNoticeMap.delete(oldestKey);
    }
  }

  for (const hash of tokenHashes) {
    if (hash) {
      bannedTokenNoticeMap.set(hash, { userId, notice, expiresAt });
    }
  }
}

export function clearBannedTokenNoticesByUserId(userId: string): void {
  for (const [key, item] of bannedTokenNoticeMap.entries()) {
    if (item.userId === userId) {
      bannedTokenNoticeMap.delete(key);
    }
  }
}

function consumeBannedTokenNotice(tokenHash: string): string | null {
  const entry = bannedTokenNoticeMap.get(tokenHash);
  if (!entry) return null;
  bannedTokenNoticeMap.delete(tokenHash);
  if (entry.expiresAt <= Date.now()) {
    return null;
  }
  return entry.notice;
}

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function validateUserPasswordLength(password: string): void {
  if (
    typeof password !== 'string' ||
    password.length < USER_PASSWORD_MIN_LEN ||
    password.length > USER_PASSWORD_MAX_LEN
  ) {
    throw new AppError(
      400,
      'INVALID_PASSWORD',
      `密码长度必须为 ${USER_PASSWORD_MIN_LEN}~${USER_PASSWORD_MAX_LEN} 位字符`,
    );
  }
}

export function hashUserPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 32);
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyUserPasswordHash(password: string, storedHash: string): boolean {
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

export function maskClientIpPreview(rawIp: string): string {
  const ip = normalizeIp(rawIp) || '127.0.0.1';
  if (ip === '127.0.0.1' || ip === '::1') {
    return ip;
  }
  const ipv4Parts = ip.split('.');
  if (ipv4Parts.length === 4) {
    return `${ipv4Parts[0]}.${ipv4Parts[1]}.${ipv4Parts[2]}.*`;
  }
  if (ip.includes(':')) {
    const groups = ip.split(':').filter(Boolean);
    return groups.length >= 3 ? `${groups.slice(0, 3).join(':')}:*` : `${ip.slice(0, 12)}*`;
  }
  return ip.slice(0, 24);
}

export function parseDeviceLabel(userAgent: string): string {
  const ua = userAgent || '';
  if (!ua.trim()) {
    return '未知设备';
  }

  let os = '未知系统';
  if (/iphone|ipad|ipod/i.test(ua)) {
    os = 'iOS';
  } else if (/android/i.test(ua)) {
    os = 'Android';
  } else if (/windows/i.test(ua)) {
    os = 'Windows';
  } else if (/mac os x|macintosh/i.test(ua)) {
    os = 'macOS';
  } else if (/linux/i.test(ua)) {
    os = 'Linux';
  }

  let browser = '浏览器';
  if (/edg\//i.test(ua)) {
    browser = 'Edge';
  } else if (/opr\/|opera/i.test(ua)) {
    browser = 'Opera';
  } else if (/chrome\/|crios\//i.test(ua)) {
    browser = 'Chrome';
  } else if (/firefox\/|fxios\//i.test(ua)) {
    browser = 'Firefox';
  } else if (/safari\//i.test(ua)) {
    browser = 'Safari';
  } else if (/curl\//i.test(ua)) {
    browser = 'curl';
  } else if (/node|undici/i.test(ua)) {
    browser = 'HTTP 客户端';
  }

  return `${browser} · ${os}`;
}

export function extractUserTokenFromCookie(c: Context): string | null {
  const cookies = parseCookieHeader(c.req.header('cookie'));
  const token = cookies[USER_SESSION_COOKIE_NAME];
  if (!token || !USER_TOKEN_RE.test(token)) {
    return null;
  }
  return token;
}

export function buildUserSessionCookieString(
  token: string,
  maxAgeSeconds: number,
  c: Context,
): string {
  return buildSetCookieString(USER_SESSION_COOKIE_NAME, token, {
    maxAge: maxAgeSeconds,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c),
  });
}

export function issueUserSessionCookie(
  db: DatabaseSync,
  c: Context,
  userId: string,
): UserSessionRecord {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const clientIp = getClientIp(c);
  const ipHash = hashIp(clientIp);
  const ipPreview = maskClientIpPreview(clientIp);
  const userAgent = (c.req.header('user-agent') ?? '').slice(0, 300);
  const deviceLabel = parseDeviceLabel(userAgent);
  const now = Date.now();
  const expiresAt = now + USER_SESSION_TTL_MS;

  const session = createUserSession(db, {
    userId,
    tokenHash,
    ipHash,
    ipPreview,
    userAgent,
    deviceLabel,
    expiresAt,
    now,
  });

  const cookieStr = buildUserSessionCookieString(rawToken, USER_SESSION_MAX_AGE_SECONDS, c);
  c.header('Set-Cookie', cookieStr, { append: true });
  c.set('currentUserSession', session);
  c.set('effectiveOwnerId', buildUserOwnerId(userId));

  return session;
}

export function clearUserSessionCookie(c: Context): void {
  const cookieStr = buildUserSessionCookieString('', 0, c);
  c.header('Set-Cookie', cookieStr, { append: true });
}

const RUNTIME_CAPABILITY_PROXY_RE = /^\/api\/runtime\/[^/]+\/proxy\/[0-9a-f]{32}(?:\/.*)?$/i;

function isPublicWhitelistedRoute(method: string, normalizedPath: string): boolean {
  const upperMethod = method.toUpperCase();

  if (normalizedPath === '/api/auth' || normalizedPath.startsWith('/api/auth/')) {
    return true;
  }

  // 128 位临时能力令牌鉴权的 L2 运行态代理端点（不读取任何 Cookie，供 null-origin 隔离沙箱 iframe 联调）
  if (RUNTIME_CAPABILITY_PROXY_RE.test(normalizedPath)) {
    return true;
  }

  if (upperMethod === 'GET') {
    if (
      normalizedPath === '/api/health' ||
      normalizedPath === '/api/stacks' ||
      normalizedPath === '/api/site/config' ||
      normalizedPath === '/api/audio/capabilities' ||
      normalizedPath === '/api/media/capabilities' ||
      normalizedPath === '/api/runtime/capabilities' ||
      normalizedPath === '/api/public/showcase' ||
      normalizedPath === '/api/public/explore'
    ) {
      return true;
    }
    if (/^\/api\/public\/shares\/[^/]+$/.test(normalizedPath)) {
      return true;
    }
    // 128 位 HMAC 签名校验的图片素材端点（供无 Cookie 的隔离 iframe 沙箱与公开分享页渲染真实上传图片）
    if (/^\/api\/public\/assets\/[^/]+\/[0-9a-f]{32}\.[a-z0-9]{2,6}$/i.test(normalizedPath)) {
      return true;
    }
    // 动态 npm 浏览器打包静态产物（供无 Cookie 的隔离 iframe 沙箱与公开分享页跨域加载）
    if (/^\/api\/public\/pkg\/[a-f0-9]{16,40}\/bundle\.(?:js|css)$/i.test(normalizedPath)) {
      return true;
    }
  }

  if (upperMethod === 'POST') {
    // 仅放行密码解锁、举报与点赞；POST /api/public/shares/:slug/fork 必须受 requireLogin 拦截
    if (/^\/api\/public\/shares\/[^/]+\/(?:unlock|report|like)$/.test(normalizedPath)) {
      return true;
    }
    // 公开按需解析已缓存或浏览器兼容动态 npm 依赖（受 CSRF 同源与严格包名白名单校验保护）
    if (normalizedPath === '/api/public/pkg/resolve') {
      return true;
    }
  }

  return false;
}

/**
 * 全局管理配置路由域：允许仅持有效 sb_admin_session 的站点管理员穿透 requireLogin 门禁，
 * 交由各路由自身的 requireAdminRoleMiddleware / requireAuthenticatedUser 独立鉴权；
 * 绝不包含 /api/profile/*。
 */
function isGlobalAdminConfigRoute(normalizedPath: string): boolean {
  return (
    normalizedPath === '/api/settings' ||
    normalizedPath.startsWith('/api/settings/') ||
    normalizedPath === '/api/audio/config' ||
    normalizedPath === '/api/audio/test' ||
    normalizedPath === '/api/media/config' ||
    normalizedPath === '/api/media/test' ||
    normalizedPath === '/api/mcp' ||
    normalizedPath.startsWith('/api/mcp/') ||
    normalizedPath === '/api/skills' ||
    normalizedPath.startsWith('/api/skills/') ||
    normalizedPath === '/api/marketplace' ||
    normalizedPath.startsWith('/api/marketplace/')
  );
}

type GuestTrialAccessDecision = 'allow' | 'trial_exceeded' | 'auth_required';

/**
 * 强制登录模式下若管理员开放游客体验配额（allowGuestTrialRuns > 0）：
 * - 新建会话、发起生成仅在剩余体验次数（anonId 与 IP 哈希双维最小值）> 0 时放行，否则返回 GUEST_TRIAL_EXCEEDED；
 * - 严禁放行 POST/DELETE /api/attachments（游客试跑仅允许纯文本，杜绝匿名循环上传打满磁盘）；
 * - 查询活跃任务、续流、取消、审批、反问回复、暂停提问续跑与查看工作区结果，在剩余次数 > 0 或当日已启动过体验任务时放行（其中 continue 路由在 prepareContinueGeneration 内严格兜底仅允许游客恢复 awaiting_question，禁止普通步数续跑）；
 * - 严禁放行 /api/admin/*、/api/profile/*、分享复刻及任何全局配置写接口。
 */
function evaluateGuestTrialRoute(
  db: DatabaseSync,
  anonId: string,
  ipHash: string,
  method: string,
  normalizedPath: string,
): GuestTrialAccessDecision {
  const upperMethod = method.toUpperCase();
  const remaining = getGuestTrialRemaining(db, anonId, ipHash) ?? 0;

  const isCreateOrGenerateRoute =
    upperMethod === 'POST' &&
    (normalizedPath === '/api/sessions' ||
      /^\/api\/sessions\/[^/]+\/generate$/.test(normalizedPath));

  if (isCreateOrGenerateRoute) {
    return remaining > 0 ? 'allow' : 'trial_exceeded';
  }

  const isSessionMutateRoute =
    (upperMethod === 'PATCH' || upperMethod === 'DELETE') &&
    /^\/api\/sessions\/[^/]+$/.test(normalizedPath);

  if (isSessionMutateRoute) {
    return remaining > 0 ? 'allow' : 'auth_required';
  }

  const isReadOrResumeRoute =
    (upperMethod === 'GET' &&
      (normalizedPath === '/api/sessions' ||
        /^\/api\/sessions\/[^/]+$/.test(normalizedPath) ||
        /^\/api\/sessions\/[^/]+\/runs$/.test(normalizedPath) ||
        /^\/api\/sessions\/[^/]+\/active-run$/.test(normalizedPath) ||
        /^\/api\/sessions\/[^/]+\/versions\/[^/]+$/.test(normalizedPath) ||
        /^\/api\/runs\/[^/]+\/stream$/.test(normalizedPath) ||
        /^\/api\/runs\/[^/]+\/steps$/.test(normalizedPath) ||
        normalizedPath === '/api/settings/providers' ||
        normalizedPath === '/api/settings/model-routing' ||
        normalizedPath === '/api/skills' ||
        normalizedPath === '/api/mcp/servers' ||
        normalizedPath === '/api/templates')) ||
    (upperMethod === 'POST' &&
      (/^\/api\/runs\/[^/]+\/cancel$/.test(normalizedPath) ||
        /^\/api\/sessions\/[^/]+\/active-run\/cancel$/.test(normalizedPath) ||
        /^\/api\/runs\/[^/]+\/approvals\/[^/]+$/.test(normalizedPath) ||
        /^\/api\/runs\/[^/]+\/questions\/[^/]+$/.test(normalizedPath) ||
        /^\/api\/sessions\/[^/]+\/runs\/[^/]+\/continue$/.test(normalizedPath)));

  if (!isReadOrResumeRoute) {
    return 'auth_required';
  }

  if (remaining > 0) {
    return 'allow';
  }

  const usage = getDailyUsage(db, anonId, getTodayYmd());
  return (usage?.runCount ?? 0) > 0 ? 'allow' : 'auth_required';
}

/**
 * C 端统一鉴权、CSRF 防护与强制登录门禁中间件：
 * 挂载在 anonIdentityMiddleware 之后，对 /api/admin/* 放行由独立 adminAuthMiddleware 接管。
 */
export const userAuthMiddleware: MiddlewareHandler = async (c, next) => {
  const normalizedPath = c.req.path.replace(/\/+$/, '') || '/';
  // 无 Cookie 依赖的 128 位临时能力令牌代理端点允许来自 null-origin 隔离沙箱 iframe 的跨域请求
  if (!RUNTIME_CAPABILITY_PROXY_RE.test(normalizedPath)) {
    assertCsrfOriginMatchesHost(c);
  }
  if (normalizedPath === '/api/admin' || normalizedPath.startsWith('/api/admin/')) {
    await next();
    return;
  }

  const db = getDb();
  const rawToken = extractUserTokenFromCookie(c);
  let renewedCookieStr: string | null = null;

  if (rawToken) {
    const tokenHash = sha256Hex(rawToken);
    const joined = getUserSessionWithUserByTokenHash(db, tokenHash);
    const now = Date.now();

    if (!joined) {
      clearUserSessionCookie(c);
      const revokedBanNotice = consumeBannedTokenNotice(tokenHash);
      if (revokedBanNotice) {
        c.set('authBannedNotice', revokedBanNotice);
        c.set('effectiveOwnerId', getAnonId(c));
        const upperMethod = c.req.method.toUpperCase();
        const isMeOrLogout =
          (upperMethod === 'GET' && normalizedPath === '/api/auth/me') ||
          (upperMethod === 'POST' && normalizedPath === '/api/auth/logout');
        if (!isMeOrLogout) {
          throw new AppError(403, 'USER_BANNED', revokedBanNotice);
        }
      }
    } else if (joined.session.expiresAt <= now) {
      deleteUserSessionByTokenHash(db, tokenHash);
      clearUserSessionCookie(c);
    } else if (joined.user.status === 'banned') {
      deleteAllUserSessionsByUserId(db, joined.user.id);
      clearUserSessionCookie(c);
      const notice = formatBanNotice(joined.user.banReason);
      c.set('authBannedNotice', notice);
      c.set('effectiveOwnerId', getAnonId(c));

      const upperMethod = c.req.method.toUpperCase();
      const isMeOrLogout =
        (upperMethod === 'GET' && normalizedPath === '/api/auth/me') ||
        (upperMethod === 'POST' && normalizedPath === '/api/auth/logout');
      if (!isMeOrLogout) {
        throw new AppError(403, 'USER_BANNED', notice);
      }
    } else {
      c.set('currentUser', joined.user);
      c.set('currentUserSession', joined.session);
      c.set('effectiveOwnerId', buildUserOwnerId(joined.user.id));

      const needsTouch = now - joined.session.lastActiveAt > USER_SESSION_TOUCH_INTERVAL_MS;
      const needsRenew = joined.session.expiresAt - now < USER_SESSION_RENEW_THRESHOLD_MS;
      if (needsTouch || needsRenew) {
        const nextExpiresAt = needsRenew ? now + USER_SESSION_TTL_MS : joined.session.expiresAt;
        updateUserSessionActivity(db, joined.session.id, now, nextExpiresAt);
        joined.session.lastActiveAt = now;
        joined.session.expiresAt = nextExpiresAt;
        if (needsRenew) {
          renewedCookieStr = buildUserSessionCookieString(
            rawToken,
            USER_SESSION_MAX_AGE_SECONDS,
            c,
          );
          c.header('Set-Cookie', renewedCookieStr, { append: true });
        }
      }
    }
  }

  if (!c.get('effectiveOwnerId')) {
    c.set('effectiveOwnerId', getAnonId(c));
  }

  // /api/profile 与 /api/profile/* 恒强制登录
  const siteConfig = siteConfigService.getConfig(db);
  if (normalizedPath === '/api/profile' || normalizedPath.startsWith('/api/profile/')) {
    if (!c.get('currentUser')) {
      throw new AppError(401, 'AUTH_REQUIRED', '请先登录后再访问个人中心');
    }
  } else if (!c.get('currentUser') && siteConfig.requireLogin) {
    if (
      !isPublicWhitelistedRoute(c.req.method, normalizedPath) &&
      !(isAdminRequest(c) && isGlobalAdminConfigRoute(normalizedPath))
    ) {
      if (
        isGlobalAdminConfigRoute(normalizedPath) &&
        (isAdminConsoleRequest(c) || hasAdminSessionCookie(c))
      ) {
        throw new AppError(401, 'ADMIN_UNAUTHORIZED', '管理员未登录或会话已过期，请重新登录');
      }
      if (siteConfig.allowGuestTrialRuns > 0) {
        const anonId = getAnonId(c);
        const ipHash = hashIp(getClientIp(c));
        const decision = evaluateGuestTrialRoute(db, anonId, ipHash, c.req.method, normalizedPath);
        if (decision === 'trial_exceeded') {
          throw new AppError(401, 'GUEST_TRIAL_EXCEEDED', '免费体验次数已用完，请登录后继续创作');
        }
        if (decision !== 'allow') {
          throw new AppError(
            401,
            'AUTH_REQUIRED',
            '游客体验次数已用完或该操作需要登录，请先登录账号',
          );
        }
      } else {
        throw new AppError(401, 'AUTH_REQUIRED', '当前站点已开启强制登录，请先登录账号');
      }
    }
  }

  await next();

  // 若下游路由直接返回 raw Response（如 ZIP 导出、图片读取），确保续期 Cookie 不丢失
  if (renewedCookieStr && c.res) {
    const existingSetCookies =
      typeof c.res.headers.getSetCookie === 'function' ? c.res.headers.getSetCookie() : [];
    const alreadyPresent = existingSetCookies.some((item) =>
      item.startsWith(`${USER_SESSION_COOKIE_NAME}=`),
    );
    if (!alreadyPresent) {
      c.res.headers.append('Set-Cookie', renewedCookieStr);
    }
  }
};

export function getEffectiveOwnerId(c: Context): string {
  const effective = c.get('effectiveOwnerId');
  if (typeof effective === 'string' && effective.length > 0) {
    return effective;
  }
  const user = c.get('currentUser');
  if (user) {
    return buildUserOwnerId(user.id);
  }
  return getAnonId(c);
}

export function getCurrentUser(c: Context): UserRecord | null {
  return c.get('currentUser') ?? null;
}

export function getCurrentUserSession(c: Context): UserSessionRecord | null {
  return c.get('currentUserSession') ?? null;
}

export function requireAuthenticatedUser(c: Context): {
  user: UserRecord;
  session: UserSessionRecord;
} {
  const user = c.get('currentUser');
  const session = c.get('currentUserSession');
  if (!user || !session) {
    throw new AppError(401, 'AUTH_REQUIRED', '请先登录账号后再执行此操作');
  }
  return { user, session };
}
