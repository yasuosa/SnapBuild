import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  PublicExploreResponse,
  PublicShowcaseResponse,
  ShareDetailResponse,
  ShareListResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  getShareRecordBySlug,
  listPublicExploreShares,
  listPublicShowcaseShares,
} from '../db/repositories.js';
import { buildStaticBundleForShare } from '../services/sandbox/shareStaticBuilder.js';
import { isAdminRequest } from '../security/adminRoleGuard.js';
import {
  buildSetCookieString,
  isHttpsRequest,
  parseCookieHeader,
} from '../security/anonIdentity.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import { getCurrentUser, getEffectiveOwnerId } from '../security/userAuth.js';
import {
  createShareForVersion,
  deleteShareByOwner,
  forkPublicShare,
  getPublicShare,
  getShareUnlockCookieName,
  listSessionShares,
  reportPublicShare,
  togglePublicShareLike,
  unlockPublicShare,
  updateShareByOwner,
} from '../services/shareService.js';
import { AppError } from '../utils/httpError.js';

const exploreCategorySchema = z.enum([
  'landing',
  'dashboard',
  'saas',
  'tool',
  'ai',
  'ecommerce',
  'other',
]);

const exploreTagsSchema = z
  .array(z.string().trim().min(1).max(24))
  .max(5, '最多设置 5 个广场标签');

const createShareSchema = z.object({
  title: z.string().trim().min(1, '分享标题不能为空').max(120, '分享标题不能超过 120 字').optional(),
  description: z.string().trim().max(300, '分享简介不能超过 300 字').optional(),
  allowCodeView: z.boolean().optional(),
  allowFork: z.boolean().optional(),
  password: z
    .string()
    .trim()
    .refine((v) => v.length === 0 || (v.length >= 4 && v.length <= 64), {
      message: '访问密码长度需为 4~64 位',
    })
    .optional(),
  expiresInDays: z
    .number()
    .int('有效期天数必须为整数')
    .min(1, '有效期至少为 1 天')
    .max(365, '有效期最长为 365 天')
    .nullable()
    .optional(),
  submitToExplore: z.boolean().optional(),
  exploreCategory: exploreCategorySchema.optional(),
  exploreTags: exploreTagsSchema.optional(),
});

const updateShareSchema = z.object({
  syncVersionId: z.string().min(1).optional(),
  title: z.string().trim().min(1, '分享标题不能为空').max(120, '分享标题不能超过 120 字').optional(),
  description: z.string().trim().max(300, '分享简介不能超过 300 字').optional(),
  allowCodeView: z.boolean().optional(),
  allowFork: z.boolean().optional(),
  password: z
    .string()
    .trim()
    .refine((v) => v.length === 0 || (v.length >= 4 && v.length <= 64), {
      message: '访问密码长度需为 4~64 位',
    })
    .optional(),
  clearPassword: z.boolean().optional(),
  expiresInDays: z
    .number()
    .int('有效期天数必须为整数')
    .min(1, '有效期至少为 1 天')
    .max(365, '有效期最长为 365 天')
    .nullable()
    .optional(),
  status: z.enum(['active', 'disabled']).optional(),
  submitToExplore: z.boolean().optional(),
  exploreCategory: exploreCategorySchema.optional(),
  exploreTags: exploreTagsSchema.optional(),
});

const unlockShareSchema = z.object({
  password: z.string().min(1, '请输入访问密码').max(64, '密码长度超限'),
});

const reportShareSchema = z.object({
  reason: z.string().trim().min(1, '请填写举报原因').max(300, '举报原因不能超过 300 字'),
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

function getUnlockCookieToken(c: Context, slug: string): string | undefined {
  const cookies = parseCookieHeader(c.req.header('cookie'));
  return cookies[getShareUnlockCookieName(slug)];
}

function resolveLikeActorKey(c: Context): string {
  const user = getCurrentUser(c);
  if (user) {
    return `usr:${user.id}`;
  }
  return `ip:${hashIp(getClientIp(c))}`;
}

export function createShareRoutes(): Hono {
  const router = new Hono();

  // ==================== 创作者分享管理接口 ====================

  router.post('/sessions/:id/versions/:versionId/share', async (c) => {
    const sessionId = c.req.param('id');
    const versionId = c.req.param('versionId');
    const input = await parseBody(c, createShareSchema);
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    const share = createShareForVersion(db, {
      sessionId,
      versionId,
      ownerId,
      input,
      isAdmin: isAdminRequest(c),
    });
    const record = getShareRecordBySlug(db, share.slug);
    if (record) {
      const built = await buildStaticBundleForShare({
        db,
        slug: record.slug,
        sessionId: record.sourceSessionId,
        files: record.snapshotFiles.map((f) => ({ path: f.path, content: f.content })),
        frontendStack: record.frontendStack,
        backendStack: record.backendStack,
        entryFile: record.entryFile,
        title: record.title,
        signal: c.req.raw.signal,
      }).catch(() => ({ ok: false, staticPreviewUrl: null }));
      if (built.ok && built.staticPreviewUrl) {
        share.staticPreviewUrl = built.staticPreviewUrl;
      }
    }
    const body: ShareDetailResponse = { share };
    return c.json(body, 201);
  });

  router.get('/sessions/:id/shares', (c) => {
    const sessionId = c.req.param('id');
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    const shares = listSessionShares(db, sessionId, ownerId);
    const body: ShareListResponse = { shares };
    return c.json(body);
  });

  router.patch('/shares/:shareId', async (c) => {
    const shareId = c.req.param('shareId');
    const input = await parseBody(c, updateShareSchema);
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    const share = updateShareByOwner(db, {
      shareId,
      ownerId,
      input,
      isAdmin: isAdminRequest(c),
    });
    if (input.syncVersionId) {
      const record = getShareRecordBySlug(db, share.slug);
      if (record) {
        const built = await buildStaticBundleForShare({
          db,
          slug: record.slug,
          sessionId: record.sourceSessionId,
          files: record.snapshotFiles.map((f) => ({ path: f.path, content: f.content })),
          frontendStack: record.frontendStack,
          backendStack: record.backendStack,
          entryFile: record.entryFile,
          title: record.title,
          signal: c.req.raw.signal,
        }).catch(() => ({ ok: false, staticPreviewUrl: null }));
        if (built.ok && built.staticPreviewUrl) {
          share.staticPreviewUrl = built.staticPreviewUrl;
        }
      }
    }
    const body: ShareDetailResponse = { share };
    return c.json(body);
  });

  router.delete('/shares/:shareId', (c) => {
    const shareId = c.req.param('shareId');
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    deleteShareByOwner(db, shareId, ownerId);
    return c.json({ ok: true });
  });

  // ==================== 公开访客接口 ====================

  router.get('/public/showcase', (c) => {
    const rawLimit = Number(c.req.query('limit') ?? 6);
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(24, Math.floor(rawLimit)) : 6;
    const db = getDb();
    const body: PublicShowcaseResponse = listPublicShowcaseShares(
      db,
      limit,
      Date.now(),
      resolveLikeActorKey(c),
    );
    return c.json(body);
  });

  router.get('/public/explore', (c) => {
    const db = getDb();
    const rawPage = Number(c.req.query('page') ?? 1);
    const rawPageSize = Number(c.req.query('pageSize') ?? 12);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    const pageSize =
      Number.isFinite(rawPageSize) && rawPageSize >= 1
        ? Math.min(36, Math.floor(rawPageSize))
        : 12;
    const rawSort = (c.req.query('sort') ?? 'featured').trim();
    const sort: 'featured' | 'popular' | 'newest' =
      rawSort === 'popular' || rawSort === 'newest' ? rawSort : 'featured';
    const q = (c.req.query('q') ?? '').trim() || undefined;
    const category = (c.req.query('category') ?? '').trim() || undefined;
    const stack = (c.req.query('stack') ?? '').trim() || undefined;

    const body: PublicExploreResponse = listPublicExploreShares(db, {
      q,
      category,
      stack,
      sort,
      page,
      pageSize,
      actorKey: resolveLikeActorKey(c),
    });
    return c.json(body);
  });

  router.get('/public/shares/:slug', (c) => {
    const slug = c.req.param('slug').trim().toLowerCase();
    const db = getDb();
    const detail = getPublicShare(db, {
      slug,
      clientIp: getClientIp(c),
      userAgent: c.req.header('user-agent') ?? '',
      headerPassword: c.req.header('x-share-password'),
      unlockCookieToken: getUnlockCookieToken(c, slug),
      actorKey: resolveLikeActorKey(c),
      // 作品广场卡片缩略图等场景传 ?track=0，仅读取快照不累加浏览量
      trackView: c.req.query('track') !== '0',
    });
    return c.json(detail);
  });

  router.post('/public/shares/:slug/like', (c) => {
    const slug = c.req.param('slug').trim().toLowerCase();
    const db = getDb();
    const result = togglePublicShareLike(db, {
      slug,
      actorKey: resolveLikeActorKey(c),
      clientIp: getClientIp(c),
    });
    return c.json(result);
  });

  router.post('/public/shares/:slug/unlock', async (c) => {
    const slug = c.req.param('slug').trim().toLowerCase();
    const input = await parseBody(c, unlockShareSchema);
    const db = getDb();

    const { detail, cookieToken } = unlockPublicShare(db, {
      slug,
      password: input.password,
      clientIp: getClientIp(c),
      userAgent: c.req.header('user-agent') ?? '',
    });

    if (cookieToken) {
      const cookieStr = buildSetCookieString(cookieToken.name, cookieToken.value, {
        maxAge: cookieToken.maxAgeSeconds,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
        secure: isHttpsRequest(c),
      });
      c.header('Set-Cookie', cookieStr, { append: true });
    }

    return c.json(detail);
  });

  router.post('/public/shares/:slug/fork', (c) => {
    const slug = c.req.param('slug').trim().toLowerCase();
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    const result = forkPublicShare(db, {
      slug,
      ownerId,
      clientIp: getClientIp(c),
      userAgent: c.req.header('user-agent') ?? '',
      headerPassword: c.req.header('x-share-password'),
      unlockCookieToken: getUnlockCookieToken(c, slug),
    });

    return c.json(result, 201);
  });

  router.post('/public/shares/:slug/report', async (c) => {
    const slug = c.req.param('slug').trim().toLowerCase();
    const input = await parseBody(c, reportShareSchema);
    const db = getDb();

    const result = reportPublicShare(db, {
      slug,
      reason: input.reason,
      clientIp: getClientIp(c),
    });

    return c.json(result);
  });

  return router;
}
