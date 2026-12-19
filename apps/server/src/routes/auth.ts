import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AuthMeResponse } from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { isAdminRequest } from '../security/adminRoleGuard.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import {
  USER_PASSWORD_MAX_LEN,
  USER_PASSWORD_MIN_LEN,
  getCurrentUser,
  getEffectiveOwnerId,
} from '../security/userAuth.js';
import {
  getAuthMe,
  loginUser,
  logoutUser,
  readUserAvatarBitmap,
  registerUser,
  requestPasswordReset,
  resetUserPassword,
  sendEmailVerificationCode,
  verifyUserEmail,
} from '../services/authService.js';
import {
  buildOAuthStartRedirect,
  handleOAuthCallback,
  parseOAuthProviderParam,
} from '../services/oauthService.js';
import { getGuestTrialRemaining, getUserQuotaSummary } from '../services/quotaService.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';

const registerSchema = z.object({
  email: z.string().trim().min(1, '请输入邮箱地址').max(254, '邮箱地址过长'),
  password: z
    .string()
    .min(USER_PASSWORD_MIN_LEN, `密码长度需为 ${USER_PASSWORD_MIN_LEN}~${USER_PASSWORD_MAX_LEN} 位`)
    .max(USER_PASSWORD_MAX_LEN, `密码长度需为 ${USER_PASSWORD_MIN_LEN}~${USER_PASSWORD_MAX_LEN} 位`),
  displayName: z.string().trim().max(60, '昵称不能超过 60 个字符').optional(),
  username: z.string().trim().max(32, '用户名不能超过 32 个字符').optional(),
});

const loginSchema = z
  .object({
    account: z.string().trim().max(254).optional(),
    email: z.string().trim().max(254).optional(),
    password: z.string().min(1, '请输入登录密码').max(USER_PASSWORD_MAX_LEN),
  })
  .refine((v) => Boolean(v.account || v.email), {
    message: '请输入邮箱或用户名',
    path: ['account'],
  });

const sendVerificationCodeSchema = z
  .object({
    email: z.string().trim().max(254).optional(),
  })
  .optional();

const verifyEmailSchema = z.object({
  email: z.string().trim().max(254).optional(),
  code: z.string().trim().min(1, '请输入 6 位验证码').max(12),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().min(1, '请输入注册邮箱').max(254),
});

const resetPasswordSchema = z.object({
  email: z.string().trim().min(1, '请输入注册邮箱').max(254),
  code: z.string().trim().min(1, '请输入 6 位验证码').max(12),
  newPassword: z
    .string()
    .min(USER_PASSWORD_MIN_LEN, `新密码长度需为 ${USER_PASSWORD_MIN_LEN}~${USER_PASSWORD_MAX_LEN} 位`)
    .max(USER_PASSWORD_MAX_LEN, `新密码长度需为 ${USER_PASSWORD_MIN_LEN}~${USER_PASSWORD_MAX_LEN} 位`),
});

async function parseBody<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
  }
  return schema.parse(raw);
}

async function parseOptionalBody<T extends z.ZodTypeAny>(
  c: Context,
  schema: T,
): Promise<z.infer<T>> {
  const text = await c.req.text();
  if (!text.trim()) {
    return schema.parse(undefined);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
  }
  return schema.parse(raw);
}

export function createAuthRoutes(): Hono {
  const router = new Hono();

  router.get('/auth/me', (c) => {
    const db = getDb();
    const baseMe = getAuthMe(db, c);
    const siteConfig = siteConfigService.getConfig(db);
    const user = getCurrentUser(c);
    const ownerId = getEffectiveOwnerId(c);
    const ipHash = hashIp(getClientIp(c));
    const quota = user ? getUserQuotaSummary(db, ownerId, user) : null;
    const guestTrialRemaining = user ? null : getGuestTrialRemaining(db, ownerId, ipHash);

    const body: AuthMeResponse = {
      ...baseMe,
      authConfig: {
        ...baseMe.authConfig,
        allowUserByok: siteConfig.allowUserByok,
        allowGuestTrialRuns: siteConfig.allowGuestTrialRuns,
      },
      isAdminSession: isAdminRequest(c),
      quota,
      guestTrialRemaining,
    };
    return c.json(body);
  });

  router.get('/auth/quota', (c) => {
    const db = getDb();
    const user = getCurrentUser(c);
    const ownerId = getEffectiveOwnerId(c);
    const ipHash = hashIp(getClientIp(c));
    const quota = user ? getUserQuotaSummary(db, ownerId, user) : null;
    const guestTrialRemaining = user ? null : getGuestTrialRemaining(db, ownerId, ipHash);
    return c.json({ quota, guestTrialRemaining });
  });

  router.post('/auth/register', async (c) => {
    const input = await parseBody(c, registerSchema);
    const db = getDb();
    const result = await registerUser(db, c, input);
    return c.json(result, 201);
  });

  router.post('/auth/login', async (c) => {
    const input = await parseBody(c, loginSchema);
    const db = getDb();
    const result = loginUser(db, c, {
      account: (input.account || input.email || '').trim(),
      password: input.password,
    });
    return c.json(result);
  });

  router.post('/auth/logout', (c) => {
    const db = getDb();
    logoutUser(db, c);
    return c.json({ ok: true });
  });

  router.post('/auth/send-verification-code', async (c) => {
    const input = await parseOptionalBody(c, sendVerificationCodeSchema);
    const db = getDb();
    const result = await sendEmailVerificationCode(db, c, input?.email);
    return c.json(result);
  });

  router.post('/auth/verify-email', async (c) => {
    const input = await parseBody(c, verifyEmailSchema);
    const db = getDb();
    const result = verifyUserEmail(db, c, input);
    return c.json(result);
  });

  router.post('/auth/forgot-password', async (c) => {
    const input = await parseBody(c, forgotPasswordSchema);
    const db = getDb();
    const result = await requestPasswordReset(db, c, input.email);
    return c.json(result);
  });

  router.post('/auth/reset-password', async (c) => {
    const input = await parseBody(c, resetPasswordSchema);
    const db = getDb();
    const result = resetUserPassword(db, c, input);
    return c.json(result);
  });

  router.get('/auth/oauth/:provider/start', (c) => {
    const provider = parseOAuthProviderParam(c.req.param('provider'));
    const db = getDb();
    const redirectUrl = buildOAuthStartRedirect(db, c, provider);
    return c.redirect(redirectUrl, 302);
  });

  router.get('/auth/oauth/:provider/callback', async (c) => {
    const provider = parseOAuthProviderParam(c.req.param('provider'));
    const db = getDb();
    const targetPath = await handleOAuthCallback(db, c, provider);
    return c.redirect(targetPath, 302);
  });

  router.get('/auth/avatars/:userId', (c) => {
    const userId = c.req.param('userId');
    const db = getDb();
    const { buffer, mimeType } = readUserAvatarBitmap(db, userId);

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(buffer.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'public, max-age=3600',
      },
    });
  });

  return router;
}
