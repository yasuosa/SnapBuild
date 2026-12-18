import crypto from 'node:crypto';
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { Context } from 'hono';
import type {
  AuthMeResponse,
  ClaimedAssetsSummary,
  EmailCodePurpose,
  ForgotPasswordResponse,
  LoginResponse,
  PublicAuthConfig,
  RegisterRequest,
  RegisterResponse,
  ResetPasswordResponse,
  SendVerificationCodeResponse,
  VerifyEmailResponse,
} from '@snapbuild/shared';
import { withTransaction } from '../db/index.js';
import {
  consumeEmailVerificationCode,
  countRecentEmailCodesByEmail,
  countRecentEmailCodesByIpHash,
  createEmailVerificationCode,
  createUser,
  deleteAllUserSessionsByUserId,
  deleteUserById,
  deleteUserSessionByTokenHash,
  getLatestActiveEmailCode,
  getLatestEmailCodeCreatedAt,
  getUserByEmail,
  getUserByEmailOrUsername,
  getUserById,
  getUserByUsername,
  incrementEmailCodeAttempts,
  invalidatePendingEmailCodes,
  migrateAnonAssetsToUserAtomic,
  toAuthUser,
  touchUserLastLogin,
  updateUser,
} from '../db/repositories.js';
import { getAnonId } from '../security/anonIdentity.js';
import { getClientIp, hashIp, isDirectLoopbackRequest } from '../security/clientIp.js';
import { deriveSubKey } from '../security/keyVault.js';
import {
  clearUserSessionCookie,
  extractUserTokenFromCookie,
  getCurrentUser,
  getCurrentUserSession,
  hashUserPassword,
  issueUserSessionCookie,
  sha256Hex,
  validateUserPasswordLength,
  verifyUserPasswordHash,
} from '../security/userAuth.js';
import {
  EMAIL_CODE_RE,
  normalizeAndValidateEmail,
  normalizeAndValidateUsername,
  normalizeDisplayName,
} from '../security/userValidation.js';
import { AppError } from '../utils/httpError.js';
import {
  getAvatarsDir,
  isPathInsideDir,
  resolveStoredProjectPath,
} from '../utils/paths.js';
import { detectImageMagic } from './attachmentService.js';
import {
  getEffectiveMailMode,
  sendPasswordResetEmail,
  sendVerificationCodeEmail,
} from './mailService.js';
import { isOAuthProviderEffectiveEnabled } from './oauthService.js';
import { siteConfigService } from './siteConfigService.js';

const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

export const EMAIL_CODE_COOLDOWN_SECONDS = 60;
const EMAIL_CODE_COOLDOWN_MS = EMAIL_CODE_COOLDOWN_SECONDS * 1000;
const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const EMAIL_CODE_HOUR_WINDOW_MS = 60 * 60 * 1000;
const EMAIL_CODE_MAX_PER_EMAIL_PER_HOUR = 8;
const EMAIL_CODE_MAX_PER_IP_PER_HOUR = 20;
const EMAIL_CODE_DOMAIN_KEY_PURPOSE = 'snapbuild-email-code-v1';

const loginFailureBuckets = new Map<string, number[]>();
const emailCodeCooldownBuckets = new Map<string, number>();
const emailCodeHourByEmailBuckets = new Map<string, number[]>();
const emailCodeHourByIpBuckets = new Map<string, number[]>();

function pruneTimestampBuckets(map: Map<string, number[]>, windowMs: number, now: number): void {
  if (map.size <= 1000) {
    return;
  }
  for (const [key, timestamps] of map.entries()) {
    const valid = timestamps.filter((ts) => now - ts < windowMs);
    if (valid.length === 0) {
      map.delete(key);
    } else {
      map.set(key, valid);
    }
  }
}

function assertLoginNotRateLimited(clientIp: string, accountKey?: string): void {
  const now = Date.now();
  const keys = accountKey ? [clientIp, `${clientIp}:${accountKey}`] : [clientIp];
  for (const key of keys) {
    const list = (loginFailureBuckets.get(key) ?? []).filter(
      (ts) => now - ts < LOGIN_FAIL_WINDOW_MS,
    );
    if (list.length > 0) {
      loginFailureBuckets.set(key, list);
    } else {
      loginFailureBuckets.delete(key);
    }
    if (list.length >= LOGIN_MAX_FAILURES) {
      throw new AppError(
        429,
        'AUTH_RATE_LIMITED',
        '登录失败次数过多，请 15 分钟后再试',
      );
    }
  }
}

function recordLoginFailure(clientIp: string, accountKey?: string): void {
  const now = Date.now();
  pruneTimestampBuckets(loginFailureBuckets, LOGIN_FAIL_WINDOW_MS, now);
  const keys = accountKey ? [clientIp, `${clientIp}:${accountKey}`] : [clientIp];
  for (const key of keys) {
    const list = (loginFailureBuckets.get(key) ?? []).filter(
      (ts) => now - ts < LOGIN_FAIL_WINDOW_MS,
    );
    list.push(now);
    loginFailureBuckets.set(key, list);
  }
}

function clearLoginFailures(clientIp: string, accountKey?: string): void {
  loginFailureBuckets.delete(clientIp);
  if (accountKey) {
    loginFailureBuckets.delete(`${clientIp}:${accountKey}`);
  }
}

function generateSixDigitCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function hashEmailVerificationCode(
  email: string,
  purpose: EmailCodePurpose,
  code: string,
): string {
  const subKey = deriveSubKey(EMAIL_CODE_DOMAIN_KEY_PURPOSE);
  return crypto
    .createHmac('sha256', subKey)
    .update(`${purpose}|${email.trim().toLowerCase()}|${code}`, 'utf8')
    .digest('hex');
}

function verifyEmailCodeHashTimingSafe(
  email: string,
  purpose: EmailCodePurpose,
  code: string,
  expectedHash: string,
): boolean {
  const actualHash = hashEmailVerificationCode(email, purpose, code);
  const a = Buffer.from(actualHash, 'utf8');
  const b = Buffer.from(expectedHash, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function assertEmailCodeSendRateLimits(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
  clientIp: string,
  ipHash: string,
): void {
  const now = Date.now();
  const hourAgo = now - EMAIL_CODE_HOUR_WINDOW_MS;
  const cooldownKey = `${purpose}:${email}`;

  // 1. 同邮箱同用途 60 秒冷却（同时校验内存与 DB，覆盖进程重启与防枚举空发）
  const memLastSent = emailCodeCooldownBuckets.get(cooldownKey) ?? 0;
  const dbLastSent = getLatestEmailCodeCreatedAt(db, email, purpose) ?? 0;
  const lastSent = Math.max(memLastSent, dbLastSent);
  if (lastSent > 0 && now - lastSent < EMAIL_CODE_COOLDOWN_MS) {
    const remainingSec = Math.max(1, Math.ceil((EMAIL_CODE_COOLDOWN_MS - (now - lastSent)) / 1000));
    throw new AppError(
      429,
      'EMAIL_CODE_RATE_LIMITED',
      `验证码发送过于频繁，请在 ${remainingSec} 秒后再试`,
    );
  }

  // 2. 同邮箱每小时最多 8 次
  const memEmailTimes = (emailCodeHourByEmailBuckets.get(email) ?? []).filter(
    (ts) => ts >= hourAgo,
  );
  const dbEmailCount = countRecentEmailCodesByEmail(db, email, hourAgo);
  if (Math.max(memEmailTimes.length, dbEmailCount) >= EMAIL_CODE_MAX_PER_EMAIL_PER_HOUR) {
    throw new AppError(
      429,
      'EMAIL_CODE_RATE_LIMITED',
      '该邮箱本小时获取验证码次数已达上限，请稍后再试',
    );
  }

  // 3. 同 IP 每小时最多 20 次
  const memIpTimes = (emailCodeHourByIpBuckets.get(clientIp) ?? []).filter((ts) => ts >= hourAgo);
  const dbIpCount = countRecentEmailCodesByIpHash(db, ipHash, hourAgo);
  if (Math.max(memIpTimes.length, dbIpCount) >= EMAIL_CODE_MAX_PER_IP_PER_HOUR) {
    throw new AppError(
      429,
      'EMAIL_CODE_RATE_LIMITED',
      '当前网络本小时获取验证码次数已达上限，请稍后再试',
    );
  }
}

function recordEmailCodeSendSlot(
  email: string,
  purpose: EmailCodePurpose,
  clientIp: string,
): void {
  const now = Date.now();
  const hourAgo = now - EMAIL_CODE_HOUR_WINDOW_MS;

  if (emailCodeCooldownBuckets.size > 2000) {
    for (const [k, ts] of emailCodeCooldownBuckets.entries()) {
      if (now - ts >= EMAIL_CODE_COOLDOWN_MS) {
        emailCodeCooldownBuckets.delete(k);
      }
    }
  }
  emailCodeCooldownBuckets.set(`${purpose}:${email}`, now);

  pruneTimestampBuckets(emailCodeHourByEmailBuckets, EMAIL_CODE_HOUR_WINDOW_MS, now);
  const emailList = (emailCodeHourByEmailBuckets.get(email) ?? []).filter((ts) => ts >= hourAgo);
  emailList.push(now);
  emailCodeHourByEmailBuckets.set(email, emailList);

  pruneTimestampBuckets(emailCodeHourByIpBuckets, EMAIL_CODE_HOUR_WINDOW_MS, now);
  const ipList = (emailCodeHourByIpBuckets.get(clientIp) ?? []).filter((ts) => ts >= hourAgo);
  ipList.push(now);
  emailCodeHourByIpBuckets.set(clientIp, ipList);
}

function isUniqueConstraintError(err: unknown, columnHint: string): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('UNIQUE constraint failed') && msg.includes(columnHint);
}

export function getPublicAuthConfig(db: DatabaseSync): PublicAuthConfig {
  const siteConfig = siteConfigService.getConfig(db);
  return {
    githubOAuthEnabled: isOAuthProviderEffectiveEnabled(db, 'github'),
    googleOAuthEnabled: isOAuthProviderEffectiveEnabled(db, 'google'),
    mailMode: getEffectiveMailMode(db),
    requireLogin: siteConfig.requireLogin,
    allowUserRegistration: siteConfig.allowUserRegistration,
    requireEmailVerification: siteConfig.requireEmailVerification,
  };
}

export function getAuthMe(db: DatabaseSync, c: Context): AuthMeResponse {
  const user = getCurrentUser(c);
  const session = getCurrentUserSession(c);
  const bannedNotice = c.get('authBannedNotice');

  return {
    authenticated: Boolean(user),
    user: user ? toAuthUser(user) : null,
    currentSessionId: session?.id ?? null,
    authConfig: getPublicAuthConfig(db),
    ...(bannedNotice ? { bannedNotice } : {}),
  };
}

export async function registerUser(
  db: DatabaseSync,
  c: Context,
  input: RegisterRequest,
): Promise<RegisterResponse> {
  const siteConfig = siteConfigService.getConfig(db);
  if (!siteConfig.allowUserRegistration) {
    throw new AppError(403, 'REGISTRATION_DISABLED', '当前站点已关闭新用户注册');
  }

  const email = normalizeAndValidateEmail(input.email);
  validateUserPasswordLength(input.password);
  const username =
    input.username !== undefined && input.username.trim() !== ''
      ? normalizeAndValidateUsername(input.username)
      : null;
  const displayName = normalizeDisplayName(
    input.displayName,
    username || email.split('@')[0] || '用户',
  );

  if (getUserByEmail(db, email)) {
    throw new AppError(
      409,
      'EMAIL_ALREADY_EXISTS',
      '该邮箱已被注册，请直接登录或使用找回密码功能',
    );
  }
  if (username && getUserByUsername(db, username)) {
    throw new AppError(409, 'USERNAME_ALREADY_EXISTS', `用户名「${username}」已被占用，请更换`);
  }

  const clientIp = getClientIp(c);
  const ipHash = hashIp(clientIp);
  if (siteConfig.requireEmailVerification) {
    assertEmailCodeSendRateLimits(db, email, 'verify_email', clientIp, ipHash);
  }

  const passwordHash = hashUserPassword(input.password);
  let createdUser;
  try {
    // 无论是否强制注册验码，未通过真实邮箱验证前一律保持 emailVerified = false，防 OAuth 预占劫持并保证个人中心补验闭环
    createdUser = createUser(db, {
      email,
      emailVerified: false,
      username,
      displayName,
      passwordHash,
      role: 'user',
      status: 'active',
    });
  } catch (err) {
    if (isUniqueConstraintError(err, 'users.email')) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', '该邮箱已被注册，请直接登录');
    }
    if (isUniqueConstraintError(err, 'users.username')) {
      throw new AppError(409, 'USERNAME_ALREADY_EXISTS', '该用户名已被占用，请更换');
    }
    throw err;
  }

  if (siteConfig.requireEmailVerification) {
    const code = generateSixDigitCode();
    const now = Date.now();
    invalidatePendingEmailCodes(db, email, 'verify_email', now);
    createEmailVerificationCode(db, {
      userId: createdUser.id,
      email,
      purpose: 'verify_email',
      codeHash: hashEmailVerificationCode(email, 'verify_email', code),
      maxAttempts: EMAIL_CODE_MAX_ATTEMPTS,
      ipHash,
      expiresAt: now + EMAIL_CODE_TTL_MS,
      now,
    });

    try {
      const { mode } = await sendVerificationCodeEmail(db, {
        toEmail: email,
        code,
        displayName,
        expiresMinutes: 10,
      });
      recordEmailCodeSendSlot(email, 'verify_email', clientIp);

      return {
        requiresEmailVerification: true,
        email,
        user: null,
        mailMode: mode,
        cooldownSeconds: EMAIL_CODE_COOLDOWN_SECONDS,
        ...(mode === 'local_preview' && isDirectLoopbackRequest(c) ? { devPreviewCode: code } : {}),
      };
    } catch (err) {
      // 首次注册发信失败时回滚未激活账号，防止留下无法重注册的僵尸记录
      deleteUserById(db, createdUser.id);
      throw err;
    }
  }

  touchUserLastLogin(db, createdUser.id);
  const claimedAssets = migrateAnonAssetsToUserAtomic(db, getAnonId(c), createdUser.id);
  issueUserSessionCookie(db, c, createdUser.id);
  const refreshed = getUserById(db, createdUser.id) ?? createdUser;

  return {
    requiresEmailVerification: false,
    email,
    user: toAuthUser(refreshed),
    claimedAssets,
  };
}

export function loginUser(
  db: DatabaseSync,
  c: Context,
  input: { account: string; password: string },
): LoginResponse {
  const clientIp = getClientIp(c);
  const account = input.account.trim();
  const normalizedAccount = account.toLowerCase();
  assertLoginNotRateLimited(clientIp, normalizedAccount || undefined);

  if (!account || !input.password) {
    throw new AppError(400, 'INVALID_CREDENTIALS', '请输入账号与密码');
  }

  const user = getUserByEmailOrUsername(db, account);
  if (!user || !user.passwordHash || !verifyUserPasswordHash(input.password, user.passwordHash)) {
    recordLoginFailure(clientIp, normalizedAccount);
    throw new AppError(401, 'INVALID_CREDENTIALS', '邮箱/用户名或密码错误');
  }

  if (user.status === 'banned') {
    const reason = user.banReason?.trim();
    const message = reason
      ? `该账号已被管理员封禁（原因：${reason}）`
      : '该账号已被管理员封禁，如有疑问请联系站点管理员';
    throw new AppError(403, 'USER_BANNED', message);
  }

  const siteConfig = siteConfigService.getConfig(db);
  if (siteConfig.requireEmailVerification && !user.emailVerified) {
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', '该账号邮箱尚未验证，请先完成邮箱验证后再登录');
  }

  clearLoginFailures(clientIp, normalizedAccount);
  touchUserLastLogin(db, user.id);
  const claimedAssets = migrateAnonAssetsToUserAtomic(db, getAnonId(c), user.id);
  issueUserSessionCookie(db, c, user.id);
  const refreshed = getUserById(db, user.id) ?? user;

  return {
    user: toAuthUser(refreshed),
    claimedAssets,
  };
}

export function logoutUser(db: DatabaseSync, c: Context): void {
  const rawToken = extractUserTokenFromCookie(c);
  if (rawToken) {
    deleteUserSessionByTokenHash(db, sha256Hex(rawToken));
  }
  clearUserSessionCookie(c);
}

export async function sendEmailVerificationCode(
  db: DatabaseSync,
  c: Context,
  rawEmail?: string,
): Promise<SendVerificationCodeResponse> {
  const currentUser = getCurrentUser(c);
  const candidateEmail = rawEmail?.trim() || currentUser?.email || '';
  if (!candidateEmail) {
    throw new AppError(400, 'INVALID_EMAIL', '请填写需要验证的电子邮箱地址');
  }
  const email = normalizeAndValidateEmail(candidateEmail);

  if (currentUser && currentUser.email && email !== currentUser.email) {
    throw new AppError(403, 'EMAIL_MISMATCH', '已登录账号仅可为本人邮箱发送验证码');
  }

  // 先执行速率限制再查库，杜绝未登录公网高速枚举注册邮箱与状态
  const clientIp = getClientIp(c);
  const ipHash = hashIp(clientIp);
  assertEmailCodeSendRateLimits(db, email, 'verify_email', clientIp, ipHash);

  const currentMailMode = getEffectiveMailMode(db);
  const user =
    currentUser && currentUser.email === email ? currentUser : getUserByEmail(db, email);

  if (currentUser) {
    if (!user || user.id !== currentUser.id) {
      throw new AppError(403, 'EMAIL_MISMATCH', '已登录账号仅可验证本人绑定的邮箱');
    }
    if (user.emailVerified) {
      throw new AppError(400, 'EMAIL_ALREADY_VERIFIED', '该邮箱已完成验证，无需重复获取验证码');
    }
  } else if (!user || user.status === 'banned' || user.emailVerified) {
    if (currentMailMode === 'smtp') {
      recordEmailCodeSendSlot(email, 'verify_email', clientIp);
      return {
        ok: true,
        email,
        mailMode: currentMailMode,
        cooldownSeconds: EMAIL_CODE_COOLDOWN_SECONDS,
        message: '如果该邮箱存在且尚未验证，验证码已发送至您的邮箱，10 分钟内有效',
      };
    }
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', '该邮箱尚未注册，请先注册账号');
    }
    if (user.status === 'banned') {
      throw new AppError(403, 'USER_BANNED', '该账号已被管理员封禁，无法发送验证码');
    }
    throw new AppError(400, 'EMAIL_ALREADY_VERIFIED', '该邮箱已完成验证，无需重复获取验证码');
  }

  const code = generateSixDigitCode();
  const now = Date.now();
  invalidatePendingEmailCodes(db, email, 'verify_email', now);
  createEmailVerificationCode(db, {
    userId: user.id,
    email,
    purpose: 'verify_email',
    codeHash: hashEmailVerificationCode(email, 'verify_email', code),
    maxAttempts: EMAIL_CODE_MAX_ATTEMPTS,
    ipHash,
    expiresAt: now + EMAIL_CODE_TTL_MS,
    now,
  });

  const { mode } = await sendVerificationCodeEmail(db, {
    toEmail: email,
    code,
    displayName: user.displayName,
    expiresMinutes: 10,
  });
  recordEmailCodeSendSlot(email, 'verify_email', clientIp);

  return {
    ok: true,
    email,
    mailMode: mode,
    cooldownSeconds: EMAIL_CODE_COOLDOWN_SECONDS,
    ...(mode === 'local_preview' && isDirectLoopbackRequest(c) ? { devPreviewCode: code } : {}),
    message:
      mode === 'smtp'
        ? '验证码已发送至您的邮箱，10 分钟内有效'
        : '本地演示模式：验证码已生成（10 分钟内有效）',
  };
}

function validateAndConsumeEmailCode(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
  rawCode: string,
): { codeId: string; userId: string | null } {
  const code = rawCode.trim();
  if (!EMAIL_CODE_RE.test(code)) {
    throw new AppError(400, 'INVALID_VERIFICATION_CODE', '验证码格式不正确，请输入 6 位数字验证码');
  }

  const record = getLatestActiveEmailCode(db, email, purpose);
  const now = Date.now();
  if (!record || record.expiresAt <= now) {
    throw new AppError(400, 'INVALID_VERIFICATION_CODE', '验证码无效或已过期，请重新获取');
  }
  if (record.attempts >= record.maxAttempts) {
    throw new AppError(400, 'VERIFICATION_CODE_EXHAUSTED', '验证码尝试次数已达上限，请重新获取');
  }

  const matched = verifyEmailCodeHashTimingSafe(email, purpose, code, record.codeHash);
  if (!matched) {
    const nextAttempts = incrementEmailCodeAttempts(db, record.id);
    if (nextAttempts >= record.maxAttempts) {
      throw new AppError(
        400,
        'VERIFICATION_CODE_EXHAUSTED',
        '验证码连续错误次数过多已失效，请重新获取新验证码',
      );
    }
    throw new AppError(
      400,
      'INVALID_VERIFICATION_CODE',
      `验证码不正确（还可重试 ${Math.max(0, record.maxAttempts - nextAttempts)} 次）`,
    );
  }

  return { codeId: record.id, userId: record.userId };
}

export function verifyUserEmail(
  db: DatabaseSync,
  c: Context,
  input: { email?: string; code: string },
): VerifyEmailResponse {
  const currentUser = getCurrentUser(c);
  const candidateEmail = input.email?.trim() || currentUser?.email || '';
  if (!candidateEmail) {
    throw new AppError(400, 'INVALID_EMAIL', '请填写要验证的邮箱地址');
  }
  const email = normalizeAndValidateEmail(candidateEmail);
  if (currentUser && (!currentUser.email || email !== currentUser.email)) {
    throw new AppError(403, 'EMAIL_MISMATCH', '已登录账号仅可验证本人绑定的邮箱');
  }

  const { codeId, userId } = validateAndConsumeEmailCode(db, email, 'verify_email', input.code);
  const targetUser = (userId ? getUserById(db, userId) : null) ?? getUserByEmail(db, email);
  if (!targetUser) {
    throw new AppError(404, 'USER_NOT_FOUND', '关联账号不存在');
  }
  if (currentUser && targetUser.id !== currentUser.id) {
    throw new AppError(403, 'EMAIL_MISMATCH', '验证码归属与当前登录账号不一致');
  }
  if (targetUser.status === 'banned') {
    throw new AppError(403, 'USER_BANNED', '该账号已被管理员封禁');
  }

  const now = Date.now();
  const updatedUser = withTransaction(db, () => {
    consumeEmailVerificationCode(db, codeId, now);
    return updateUser(db, targetUser.id, {
      emailVerified: true,
      emailVerifiedAt: now,
      lastLoginAt: currentUser ? targetUser.lastLoginAt : now,
    })!;
  });

  if (!currentUser) {
    const claimedAssets: ClaimedAssetsSummary = migrateAnonAssetsToUserAtomic(
      db,
      getAnonId(c),
      updatedUser.id,
    );
    issueUserSessionCookie(db, c, updatedUser.id);
    return {
      ok: true,
      user: toAuthUser(updatedUser),
      claimedAssets,
    };
  }

  return {
    ok: true,
    user: toAuthUser(updatedUser),
  };
}

export async function requestPasswordReset(
  db: DatabaseSync,
  c: Context,
  rawEmail: string,
): Promise<ForgotPasswordResponse> {
  const email = normalizeAndValidateEmail(rawEmail);
  const clientIp = getClientIp(c);
  const ipHash = hashIp(clientIp);

  assertEmailCodeSendRateLimits(db, email, 'reset_password', clientIp, ipHash);

  const genericMessage = '如果该邮箱已注册且状态正常，我们已向其发送密码重置验证码，请注意查收';
  const currentMailMode = getEffectiveMailMode(db);
  const user = getUserByEmail(db, email);

  // 防枚举：无论邮箱是否存在或被封禁均返回 200 泛化文案，不存在/封禁时不落库不发码不返预览码
  if (!user || user.status === 'banned') {
    recordEmailCodeSendSlot(email, 'reset_password', clientIp);
    return {
      ok: true,
      mailMode: currentMailMode,
      cooldownSeconds: EMAIL_CODE_COOLDOWN_SECONDS,
      message: genericMessage,
    };
  }

  const code = generateSixDigitCode();
  const now = Date.now();
  invalidatePendingEmailCodes(db, email, 'reset_password', now);
  createEmailVerificationCode(db, {
    userId: user.id,
    email,
    purpose: 'reset_password',
    codeHash: hashEmailVerificationCode(email, 'reset_password', code),
    maxAttempts: EMAIL_CODE_MAX_ATTEMPTS,
    ipHash,
    expiresAt: now + EMAIL_CODE_TTL_MS,
    now,
  });

  const { mode } = await sendPasswordResetEmail(db, {
    toEmail: email,
    code,
    displayName: user.displayName,
    expiresMinutes: 10,
  });
  recordEmailCodeSendSlot(email, 'reset_password', clientIp);

  return {
    ok: true,
    mailMode: mode,
    cooldownSeconds: EMAIL_CODE_COOLDOWN_SECONDS,
    ...(mode === 'local_preview' && isDirectLoopbackRequest(c) ? { devPreviewCode: code } : {}),
    message: genericMessage,
  };
}

export function resetUserPassword(
  db: DatabaseSync,
  c: Context,
  input: { email: string; code: string; newPassword: string },
): ResetPasswordResponse {
  const email = normalizeAndValidateEmail(input.email);
  validateUserPasswordLength(input.newPassword);

  const { codeId, userId } = validateAndConsumeEmailCode(db, email, 'reset_password', input.code);
  const user = (userId ? getUserById(db, userId) : null) ?? getUserByEmail(db, email);
  if (!user) {
    throw new AppError(400, 'INVALID_VERIFICATION_CODE', '验证码无效或已过期');
  }
  if (user.status === 'banned') {
    throw new AppError(403, 'USER_BANNED', '该账号已被管理员封禁，无法重置密码');
  }

  const nextHash = hashUserPassword(input.newPassword);
  const now = Date.now();
  const revokedSessions = withTransaction(db, () => {
    consumeEmailVerificationCode(db, codeId, now);
    updateUser(db, user.id, {
      passwordHash: nextHash,
      emailVerified: true,
      emailVerifiedAt: user.emailVerifiedAt ?? now,
    });
    return deleteAllUserSessionsByUserId(db, user.id);
  });

  clearUserSessionCookie(c);
  return {
    ok: true,
    revokedSessions,
  };
}

export function readUserAvatarBitmap(
  db: DatabaseSync,
  userId: string,
): { buffer: Buffer; mimeType: string } {
  const user = getUserById(db, userId);
  if (!user || !user.avatarPath) {
    throw new AppError(404, 'AVATAR_NOT_FOUND', '用户头像不存在');
  }

  const avatarsRoot = getAvatarsDir();
  const absPath = resolveStoredProjectPath(user.avatarPath);
  if (!isPathInsideDir(absPath, avatarsRoot)) {
    throw new AppError(403, 'AVATAR_FORBIDDEN', '头像文件路径超出受控目录范围');
  }
  if (!fs.existsSync(absPath)) {
    throw new AppError(404, 'AVATAR_NOT_FOUND', '用户头像文件不存在或已被清理');
  }

  const realRoot = fs.realpathSync(avatarsRoot);
  const realFile = fs.realpathSync(absPath);
  if (!isPathInsideDir(realFile, realRoot)) {
    throw new AppError(403, 'AVATAR_FORBIDDEN', '禁止通过符号链接读取受控目录外文件');
  }

  const buffer = fs.readFileSync(realFile);
  const detected = detectImageMagic(buffer);
  if (!detected) {
    throw new AppError(404, 'AVATAR_INVALID', '头像文件格式异常');
  }

  return {
    buffer,
    mimeType: detected.mimeType,
  };
}
