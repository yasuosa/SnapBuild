import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import {
  USER_PASSWORD_MAX_LEN,
  USER_PASSWORD_MIN_LEN,
  clearUserSessionCookie,
  requireAuthenticatedUser,
} from '../security/userAuth.js';
import { parseOAuthProviderParam } from '../services/oauthService.js';
import {
  MAX_AVATAR_BYTES,
  MAX_AVATAR_CONTENT_LENGTH_BYTES,
  changeUserPassword,
  claimProfileLegacyAssets,
  deleteUserAvatar,
  getLegacyAssetsStatus,
  getProfileDetail,
  listProfileSessions,
  revokeOtherProfileSessions,
  revokeProfileSessionById,
  unlinkProfileOAuthProvider,
  updateProfileInfo,
  uploadUserAvatar,
} from '../services/profileService.js';
import { AppError } from '../utils/httpError.js';

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1, '昵称不能为空').max(60, '昵称不能超过 60 个字符').optional(),
  username: z.string().trim().max(32, '用户名不能超过 32 个字符').nullable().optional(),
  bio: z.string().max(300, '个人简介不能超过 300 个字符').optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().max(USER_PASSWORD_MAX_LEN).optional(),
  newPassword: z
    .string()
    .min(USER_PASSWORD_MIN_LEN, `新密码长度需为 ${USER_PASSWORD_MIN_LEN}~${USER_PASSWORD_MAX_LEN} 位`)
    .max(USER_PASSWORD_MAX_LEN, `新密码长度需为 ${USER_PASSWORD_MIN_LEN}~${USER_PASSWORD_MAX_LEN} 位`),
});

const claimLegacyAssetsSchema = z
  .object({
    claimSessions: z.boolean().optional(),
    claimShares: z.boolean().optional(),
    claimAttachments: z.boolean().optional(),
  })
  .optional();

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

export function createProfileRoutes(): Hono {
  const router = new Hono();

  router.get('/profile', (c) => {
    const { user } = requireAuthenticatedUser(c);
    const db = getDb();
    return c.json(getProfileDetail(db, user));
  });

  router.patch('/profile', async (c) => {
    const { user } = requireAuthenticatedUser(c);
    const input = await parseBody(c, updateProfileSchema);
    const db = getDb();
    return c.json(updateProfileInfo(db, user, input));
  });

  router.post('/profile/avatar', async (c) => {
    const { user } = requireAuthenticatedUser(c);

    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
      throw new AppError(400, 'INVALID_MULTIPART', '上传头像必须使用 multipart/form-data 格式提交');
    }

    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_AVATAR_CONTENT_LENGTH_BYTES) {
        throw new AppError(413, 'PAYLOAD_TOO_LARGE', '头像请求体超过 4MB 上限');
      }
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new AppError(400, 'INVALID_MULTIPART', '无法解析 multipart/form-data 头像上传表单');
    }

    const rawEntry = formData.get('avatar') ?? formData.get('file');
    if (!rawEntry || typeof rawEntry === 'string' || typeof rawEntry.arrayBuffer !== 'function') {
      throw new AppError(400, 'MISSING_AVATAR_FILE', '请通过 avatar 或 file 字段上传头像图片');
    }
    if (rawEntry.size > MAX_AVATAR_BYTES) {
      throw new AppError(
        400,
        'AVATAR_TOO_LARGE',
        `头像图片大小为 ${Math.ceil(rawEntry.size / 1024)}KB，超过单张 2MB 上限`,
      );
    }

    const buffer = Buffer.from(await rawEntry.arrayBuffer());
    const db = getDb();
    const result = uploadUserAvatar(db, user, {
      name: rawEntry.name || 'avatar',
      mimeType: rawEntry.type || '',
      buffer,
    });
    return c.json(result);
  });

  router.delete('/profile/avatar', (c) => {
    const { user } = requireAuthenticatedUser(c);
    const db = getDb();
    return c.json(deleteUserAvatar(db, user));
  });

  router.post('/profile/password', async (c) => {
    const { user, session } = requireAuthenticatedUser(c);
    const input = await parseBody(c, changePasswordSchema);
    const db = getDb();
    return c.json(changeUserPassword(db, user, session, input));
  });

  router.get('/profile/sessions', (c) => {
    const { user, session } = requireAuthenticatedUser(c);
    const db = getDb();
    return c.json(listProfileSessions(db, user, session));
  });

  router.delete('/profile/sessions/:sessionId', (c) => {
    const { user, session } = requireAuthenticatedUser(c);
    const targetSessionId = c.req.param('sessionId');
    const db = getDb();
    revokeProfileSessionById(db, user, targetSessionId);
    const revokedCurrent = targetSessionId === session.id;
    if (revokedCurrent) {
      clearUserSessionCookie(c);
    }
    return c.json({ ok: true, revokedCurrent });
  });

  router.post('/profile/sessions/revoke-others', (c) => {
    const { user, session } = requireAuthenticatedUser(c);
    const db = getDb();
    const revokedCount = revokeOtherProfileSessions(db, user, session);
    return c.json({ ok: true, revokedCount });
  });

  router.delete('/profile/oauth/:provider', (c) => {
    const { user } = requireAuthenticatedUser(c);
    const provider = parseOAuthProviderParam(c.req.param('provider'));
    const db = getDb();
    return c.json(unlinkProfileOAuthProvider(db, user, provider));
  });

  router.get('/profile/legacy-assets', (c) => {
    const { user } = requireAuthenticatedUser(c);
    const db = getDb();
    return c.json(getLegacyAssetsStatus(db, user));
  });

  router.post('/profile/claim-legacy-assets', async (c) => {
    const { user } = requireAuthenticatedUser(c);
    const input = (await parseOptionalBody(c, claimLegacyAssetsSchema)) ?? {};
    const db = getDb();
    const ipHash = hashIp(getClientIp(c));
    return c.json(claimProfileLegacyAssets(db, user, input, ipHash));
  });

  return router;
}
