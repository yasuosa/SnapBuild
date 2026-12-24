import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CreateShareRequest,
  ExploreReviewStatus,
  ForkShareResponse,
  PublicShareDetail,
  PublicShareFile,
  SharedArtifact,
  ToggleShareLikeResponse,
  UpdateShareRequest,
} from '@snapbuild/shared';
import {
  createShareRecord,
  forkShareAtomic,
  getSession,
  getShareRecordById,
  getShareRecordBySlug,
  getVersion,
  getVersionFiles,
  hasActorLikedShare,
  isUserOwnerId,
  listSharesBySession,
  recordShareReportAtomic,
  recordShareViewIfNotRecent,
  softDeleteShare,
  toggleShareLikeAtomic,
  toPublicShareMeta,
  toSharedArtifact,
  updateShareRecord,
  type ShareRecord,
} from '../db/repositories.js';
import { deriveSubKey } from '../security/keyVault.js';
import { AppError } from '../utils/httpError.js';
import { removeShareStaticBundle } from '../utils/sharePaths.js';
import { siteConfigService } from './siteConfigService.js';

const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SLUG_LENGTH = 8;
const MS_PER_DAY = 86_400_000;
const UNLOCK_COOKIE_TTL_MS = 7 * MS_PER_DAY;
const UNLOCK_FAIL_WINDOW_MS = 15 * 60 * 1000;
const UNLOCK_MAX_FAILURES = 10;
const SHARE_COOKIE_PURPOSE = 'snapbuild-share-unlock-cookie-v1';

const FRONTEND_RUNTIME_EXTENSIONS = new Set([
  '.tsx',
  '.ts',
  '.jsx',
  '.js',
  '.mjs',
  '.vue',
  '.html',
  '.css',
  '.json',
]);

// 按 ip + slug 记录 15 分钟内密码校验失败时间戳，防止在线暴力枚举
const unlockFailureBuckets = new Map<string, number[]>();
// 按 ip 记录 1 分钟内点赞次数，防刷赞（每分钟上限 30 次）
const likeRateBuckets = new Map<string, number[]>();
const LIKE_RATE_WINDOW_MS = 60_000;
const LIKE_MAX_PER_MIN = 30;

function assertLikeNotRateLimited(clientIp: string): void {
  const now = Date.now();
  if (likeRateBuckets.size > 1000) {
    for (const [key, list] of likeRateBuckets.entries()) {
      const valid = list.filter((t) => now - t < LIKE_RATE_WINDOW_MS);
      if (valid.length === 0) likeRateBuckets.delete(key);
      else likeRateBuckets.set(key, valid);
    }
  }
  const key = clientIp.trim() || '127.0.0.1';
  const existing = (likeRateBuckets.get(key) ?? []).filter((t) => now - t < LIKE_RATE_WINDOW_MS);
  if (existing.length >= LIKE_MAX_PER_MIN) {
    likeRateBuckets.set(key, existing);
    throw new AppError(429, 'LIKE_RATE_LIMITED', '点赞操作过于频繁，请稍后再试');
  }
  existing.push(now);
  likeRateBuckets.set(key, existing);
}

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function hashSharePassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 32);
  // 盐值置前，前 16 字符天然携带 64 位随机熵，改密后旧解锁 Cookie 立刻作废
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifySharePassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) {
    return false;
  }
  const [saltHex, expectedHex] = parts;
  if (!/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{64}$/i.test(expectedHex)) {
    return false;
  }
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

export function getShareUnlockCookieName(slug: string): string {
  return `sb_share_unlock_${slug}`;
}

function signUnlockPayload(payload: string): string {
  const key = deriveSubKey(SHARE_COOKIE_PURPOSE);
  return crypto.createHmac('sha256', key).update(payload, 'utf8').digest('base64url');
}

export function createShareUnlockToken(share: ShareRecord): {
  token: string;
  maxAgeSeconds: number;
} {
  const now = Date.now();
  const maxExpire = share.expiresAt ? Math.min(now + UNLOCK_COOKIE_TTL_MS, share.expiresAt) : now + UNLOCK_COOKIE_TTL_MS;
  const expiresAt = Math.max(now + 60_000, maxExpire);
  const hashPrefix = (share.passwordHash ?? '').slice(0, 16);
  const payload = `${share.slug}.${hashPrefix}.${expiresAt}`;
  const sig = signUnlockPayload(payload);
  return {
    token: `${payload}.${sig}`,
    maxAgeSeconds: Math.max(60, Math.floor((expiresAt - now) / 1000)),
  };
}

export function verifyShareUnlockToken(token: string | undefined, share: ShareRecord): boolean {
  if (!token || !share.passwordHash) {
    return false;
  }
  const lastDot = token.lastIndexOf('.');
  if (lastDot <= 0) {
    return false;
  }
  const payload = token.slice(0, lastDot);
  const providedSig = token.slice(lastDot + 1);
  const expectedSig = signUnlockPayload(payload);

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }

  const parts = payload.split('.');
  if (parts.length !== 3) {
    return false;
  }
  const [cookieSlug, cookieHashPrefix, expStr] = parts;
  const expiresAt = Number(expStr);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return false;
  }
  if (cookieSlug !== share.slug) {
    return false;
  }
  return cookieHashPrefix === share.passwordHash.slice(0, 16);
}

function generateRandomSlug(): string {
  let out = '';
  // 252 是 36 的整数倍（36 * 7），拒绝采样确保字符均匀分布
  while (out.length < SLUG_LENGTH) {
    const bytes = crypto.randomBytes(16);
    for (const byte of bytes) {
      if (byte < 252 && out.length < SLUG_LENGTH) {
        out += SLUG_ALPHABET[byte % SLUG_ALPHABET.length];
      }
    }
  }
  return out;
}

function generateUniqueSlug(db: DatabaseSync): string {
  for (let i = 0; i < 8; i++) {
    const slug = generateRandomSlug();
    if (!getShareRecordBySlug(db, slug)) {
      return slug;
    }
  }
  throw new AppError(500, 'SLUG_GENERATION_FAILED', '生成分享短链失败，请重试');
}

const PROJECT_META_JSON_EXACT = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'jsconfig.json',
  '.eslintrc.json',
  '.prettierrc.json',
  'components.json',
  'turbo.json',
  'vercel.json',
  'nx.json',
]);

function isProjectMetaJsonFile(baseName: string): boolean {
  if (PROJECT_META_JSON_EXACT.has(baseName)) {
    return true;
  }
  return /^(?:ts|js)config\..+\.json$/.test(baseName);
}

function isFrontendRuntimeFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (!normalized || normalized.startsWith('backend/')) {
    return false;
  }
  const baseName = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (isProjectMetaJsonFile(baseName)) {
    return false;
  }
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx <= 0) {
    return false;
  }
  return FRONTEND_RUNTIME_EXTENSIONS.has(baseName.slice(dotIdx));
}

export function filterShareFilesForViewer(
  files: PublicShareFile[],
  allowCodeView: boolean,
): PublicShareFile[] {
  if (allowCodeView) {
    return files;
  }
  return files.filter((file) => isFrontendRuntimeFile(file.path));
}

function assertShareAccessibleForPublic(share: ShareRecord | null): ShareRecord {
  if (!share) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享作品不存在');
  }
  if (share.status === 'deleted') {
    throw new AppError(410, 'SHARE_DELETED', '该分享链接已被作者删除');
  }
  if (share.status === 'disabled') {
    const reason = share.disableReason?.trim();
    const message = reason
      ? `该分享链接已暂停访问（原因：${reason}）`
      : '该分享链接已被作者或管理员暂停访问';
    throw new AppError(410, 'SHARE_DISABLED', message);
  }
  if (share.status === 'reported') {
    throw new AppError(410, 'SHARE_REPORTED', '该分享作品因多次被举报已暂停展示');
  }
  if (share.expiresAt !== null && share.expiresAt <= Date.now()) {
    throw new AppError(410, 'SHARE_EXPIRED', '该分享链接已超过有效期');
  }
  return share;
}

function assertShareOwner(
  share: ShareRecord,
  ownerId: string,
  strictOwnerMatch = false,
): void {
  if (strictOwnerMatch || isUserOwnerId(ownerId)) {
    if (share.ownerId !== ownerId) {
      throw new AppError(403, 'SHARE_FORBIDDEN', '无权修改或删除他人的分享链接');
    }
    return;
  }
  if (share.ownerId !== null && share.ownerId !== ownerId) {
    throw new AppError(403, 'SHARE_FORBIDDEN', '无权修改或删除他人的分享链接');
  }
}

function resolveViewerUnlockWithRateLimit(
  share: ShareRecord,
  options: {
    clientIp: string;
    headerPassword?: string;
    unlockCookieToken?: string;
  },
): boolean {
  if (!share.passwordHash) {
    return true;
  }
  if (verifyShareUnlockToken(options.unlockCookieToken, share)) {
    return true;
  }
  // 携带 X-Share-Password 验密同样纳入 15 分钟 10 次防爆破限流，阻断绕过 /unlock 爆破
  if (options.headerPassword && options.headerPassword.length > 0) {
    assertUnlockNotRateLimited(options.clientIp, share.slug);
    if (verifySharePassword(options.headerPassword, share.passwordHash)) {
      clearUnlockFailures(options.clientIp, share.slug);
      return true;
    }
    recordUnlockFailure(options.clientIp, share.slug);
    throw new AppError(401, 'INVALID_SHARE_PASSWORD', '访问密码错误，请重试');
  }
  return false;
}

function pruneUnlockBuckets(now: number): void {
  if (unlockFailureBuckets.size <= 500) {
    return;
  }
  for (const [key, timestamps] of unlockFailureBuckets.entries()) {
    const valid = timestamps.filter((t) => now - t < UNLOCK_FAIL_WINDOW_MS);
    if (valid.length === 0) {
      unlockFailureBuckets.delete(key);
    } else {
      unlockFailureBuckets.set(key, valid);
    }
  }
}

function assertUnlockNotRateLimited(clientIp: string, slug: string): void {
  const now = Date.now();
  const key = `${clientIp}:${slug}`;
  const list = (unlockFailureBuckets.get(key) ?? []).filter(
    (t) => now - t < UNLOCK_FAIL_WINDOW_MS,
  );
  if (list.length > 0) {
    unlockFailureBuckets.set(key, list);
  } else {
    unlockFailureBuckets.delete(key);
  }
  if (list.length >= UNLOCK_MAX_FAILURES) {
    throw new AppError(
      429,
      'UNLOCK_RATE_LIMITED',
      '密码尝试失败次数过多，请 15 分钟后再试',
    );
  }
}

function recordUnlockFailure(clientIp: string, slug: string): void {
  const now = Date.now();
  pruneUnlockBuckets(now);
  const key = `${clientIp}:${slug}`;
  const list = (unlockFailureBuckets.get(key) ?? []).filter(
    (t) => now - t < UNLOCK_FAIL_WINDOW_MS,
  );
  list.push(now);
  unlockFailureBuckets.set(key, list);
}

function clearUnlockFailures(clientIp: string, slug: string): void {
  unlockFailureBuckets.delete(`${clientIp}:${slug}`);
}

function buildPvViewerHash(clientIp: string, userAgent: string): string {
  const day = new Date().toISOString().slice(0, 10);
  return sha256Hex(`${clientIp}|${userAgent}|${day}`);
}

// ========================= 创作者接口服务 =========================

export function createShareForVersion(
  db: DatabaseSync,
  params: {
    sessionId: string;
    versionId: string;
    ownerId: string;
    input: CreateShareRequest;
    isAdmin?: boolean;
  },
): SharedArtifact {
  const siteConfig = siteConfigService.getConfig(db);
  if (!siteConfig.allowPublicShares) {
    throw new AppError(403, 'PUBLIC_SHARES_DISABLED', '站点管理员已暂停新建公开分享链接');
  }

  const session = getSession(db, params.sessionId, params.ownerId, siteConfig.requireLogin);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
  }

  const version = getVersion(db, params.sessionId, params.versionId);
  if (!version) {
    throw new AppError(404, 'VERSION_NOT_FOUND', '指定版本不存在');
  }

  const versionFiles = getVersionFiles(db, version.id);
  if (versionFiles.length === 0) {
    throw new AppError(400, 'EMPTY_VERSION_FILES', '当前版本没有可分享的文件');
  }

  const allowCodeView = params.input.allowCodeView !== false;
  const allowFork = allowCodeView ? params.input.allowFork !== false : false;
  const rawPassword = params.input.password?.trim() ?? '';
  const passwordHash = rawPassword ? hashSharePassword(rawPassword) : null;
  if (params.input.submitToExplore && passwordHash) {
    throw new AppError(400, 'EXPLORE_PASSWORD_FORBIDDEN', '设置了访问密码的分享暂不支持投稿至作品广场');
  }
  const exploreStatus: ExploreReviewStatus = params.input.submitToExplore
    ? params.isAdmin
      ? 'approved'
      : 'pending'
    : 'none';
  const expiresAt =
    typeof params.input.expiresInDays === 'number' && params.input.expiresInDays > 0
      ? Date.now() + params.input.expiresInDays * MS_PER_DAY
      : null;

  const title = params.input.title?.trim() || version.title || session.title || 'SnapBuild 作品';
  const description = params.input.description?.trim() ?? version.summary ?? '';
  const slug = generateUniqueSlug(db);

  const snapshotFiles: PublicShareFile[] = versionFiles.map((f) => ({
    path: f.path,
    content: f.content,
    language: f.language,
  }));

  const created = createShareRecord(db, {
    slug,
    ownerId: params.ownerId,
    sourceSessionId: session.id,
    sourceVersionId: version.id,
    versionNumber: version.versionNumber,
    title,
    description,
    frontendStack: version.frontendStack,
    backendStack: version.backendStack,
    entryFile: version.entryFile,
    snapshotFiles,
    allowCodeView,
    allowFork,
    passwordHash,
    expiresAt,
    exploreStatus,
    exploreCategory: params.input.exploreCategory,
    exploreTags: params.input.exploreTags,
  });

  return toSharedArtifact(created);
}

export function listSessionShares(
  db: DatabaseSync,
  sessionId: string,
  ownerId: string,
): SharedArtifact[] {
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  const session = getSession(db, sessionId, ownerId, strictOwner);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
  }
  return listSharesBySession(db, sessionId, ownerId, strictOwner);
}

export function updateShareByOwner(
  db: DatabaseSync,
  params: {
    shareId: string;
    ownerId: string;
    input: UpdateShareRequest;
    isAdmin?: boolean;
  },
): SharedArtifact {
  const existing = getShareRecordById(db, params.shareId, false);
  if (!existing) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享链接不存在或已删除');
  }
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  assertShareOwner(existing, params.ownerId, strictOwner);

  const patch: Parameters<typeof updateShareRecord>[2] = {};

  if (params.input.syncVersionId) {
    if (existing.status === 'disabled' || existing.status === 'reported') {
      throw new AppError(
        403,
        'SHARE_MODERATION_LOCKED',
        '该分享当前已暂停公开，不可继续同步更新线上版本快照',
      );
    }
    if (!existing.sourceSessionId) {
      throw new AppError(400, 'SHARE_SOURCE_MISSING', '原会话已删除，无法同步版本快照');
    }
    const targetVersion = getVersion(db, existing.sourceSessionId, params.input.syncVersionId);
    if (!targetVersion) {
      throw new AppError(404, 'VERSION_NOT_FOUND', '要同步的目标版本不存在');
    }
    const targetFiles = getVersionFiles(db, targetVersion.id);
    if (targetFiles.length === 0) {
      throw new AppError(400, 'EMPTY_VERSION_FILES', '目标版本没有可同步的文件');
    }
    patch.sourceVersionId = targetVersion.id;
    patch.versionNumber = targetVersion.versionNumber;
    patch.frontendStack = targetVersion.frontendStack;
    patch.backendStack = targetVersion.backendStack;
    patch.entryFile = targetVersion.entryFile;
    patch.snapshotFiles = targetFiles.map((f) => ({
      path: f.path,
      content: f.content,
      language: f.language,
    }));
  }

  if (params.input.title !== undefined) {
    const trimmed = params.input.title.trim();
    if (trimmed) {
      patch.title = trimmed;
    }
  }
  if (params.input.description !== undefined) {
    patch.description = params.input.description.trim();
  }
  if (params.input.allowCodeView !== undefined) {
    patch.allowCodeView = params.input.allowCodeView;
  }
  if (params.input.allowFork !== undefined) {
    patch.allowFork = params.input.allowFork;
  }
  if (params.input.clearPassword) {
    patch.passwordHash = null;
  } else if (params.input.password !== undefined) {
    const trimmedPwd = params.input.password.trim();
    patch.passwordHash = trimmedPwd ? hashSharePassword(trimmedPwd) : null;
  }
  if (params.input.expiresInDays !== undefined) {
    patch.expiresAt =
      params.input.expiresInDays === null
        ? null
        : Date.now() + params.input.expiresInDays * MS_PER_DAY;
  }
  if (params.input.status !== undefined) {
    if (existing.status === 'reported' && params.input.status === 'active') {
      throw new AppError(403, 'SHARE_REPORTED', '该分享因被举报已停用，不可直接恢复公开');
    }
    if (
      existing.status === 'disabled' &&
      params.input.status === 'active' &&
      Boolean(existing.disableReason?.trim())
    ) {
      throw new AppError(
        403,
        'SHARE_ADMIN_DISABLED',
        `该分享已被管理员审核下架（原因：${existing.disableReason!.trim()}），不可自助恢复公开`,
      );
    }
    patch.status = params.input.status;
  }

  if (params.input.exploreCategory !== undefined) {
    patch.exploreCategory = params.input.exploreCategory;
  }
  if (params.input.exploreTags !== undefined) {
    patch.exploreTags = params.input.exploreTags;
  }

  const effectivePasswordHash =
    patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash;
  if (params.input.submitToExplore === true) {
    if (effectivePasswordHash) {
      throw new AppError(
        400,
        'EXPLORE_PASSWORD_FORBIDDEN',
        '设置了访问密码的分享暂不支持投稿至作品广场',
      );
    }
    if (params.isAdmin) {
      patch.exploreStatus = 'approved';
    } else if (existing.exploreStatus !== 'approved') {
      patch.exploreStatus = 'pending';
    }
    patch.exploreRejectReason = null;
  } else if (params.input.submitToExplore === false) {
    patch.exploreStatus = 'none';
    patch.exploreRejectReason = null;
    patch.featured = false;
  } else if (
    effectivePasswordHash &&
    ((existing.exploreStatus && existing.exploreStatus !== 'none') || existing.featured)
  ) {
    // 增设访问密码时自动撤出广场并清除精选，防止带密作品出现在广场列表
    patch.exploreStatus = 'none';
    patch.exploreRejectReason = null;
    patch.featured = false;
  }

  const updated = updateShareRecord(db, existing.id, patch);
  if (!updated) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享链接不存在');
  }
  return toSharedArtifact(updated);
}

export function deleteShareByOwner(
  db: DatabaseSync,
  shareId: string,
  ownerId: string,
): void {
  const existing = getShareRecordById(db, shareId, false);
  if (!existing) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享链接不存在或已删除');
  }
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  assertShareOwner(existing, ownerId, strictOwner);
  softDeleteShare(db, existing.id);
  removeShareStaticBundle(existing.slug);
}

// ========================= 公开访客接口服务 =========================

export function getPublicShare(
  db: DatabaseSync,
  params: {
    slug: string;
    clientIp: string;
    userAgent: string;
    headerPassword?: string;
    unlockCookieToken?: string;
    actorKey?: string;
    /** 为 false 时不记录浏览事件、不累加 view_count（默认 true） */
    trackView?: boolean;
  },
): PublicShareDetail {
  const share = assertShareAccessibleForPublic(getShareRecordBySlug(db, params.slug));
  const unlocked = resolveViewerUnlockWithRateLimit(share, {
    clientIp: params.clientIp,
    headerPassword: params.headerPassword,
    unlockCookieToken: params.unlockCookieToken,
  });
  const likedByMe = params.actorKey ? hasActorLikedShare(db, share.id, params.actorKey) : undefined;

  if (!unlocked) {
    return {
      locked: true,
      share: toPublicShareMeta(share, likedByMe),
    };
  }

  const viewerHash = buildPvViewerHash(params.clientIp, params.userAgent);
  const viewCount =
    params.trackView === false
      ? share.viewCount
      : recordShareViewIfNotRecent(db, share.id, viewerHash);
  const meta = {
    ...toPublicShareMeta(share, likedByMe),
    viewCount,
  };
  const files = filterShareFilesForViewer(share.snapshotFiles, share.allowCodeView);

  return {
    locked: false,
    share: meta,
    files,
  };
}

export function togglePublicShareLike(
  db: DatabaseSync,
  params: {
    slug: string;
    actorKey: string;
    clientIp: string;
  },
): ToggleShareLikeResponse {
  assertLikeNotRateLimited(params.clientIp);
  const share = assertShareAccessibleForPublic(getShareRecordBySlug(db, params.slug));
  const res = toggleShareLikeAtomic(db, share.id, params.actorKey);
  return {
    ok: true,
    slug: share.slug,
    liked: res.liked,
    likeCount: res.likeCount,
  };
}

export function unlockPublicShare(
  db: DatabaseSync,
  params: {
    slug: string;
    password: string;
    clientIp: string;
    userAgent: string;
  },
): {
  detail: PublicShareDetail;
  cookieToken?: { name: string; value: string; maxAgeSeconds: number };
} {
  const share = assertShareAccessibleForPublic(getShareRecordBySlug(db, params.slug));

  if (!share.passwordHash) {
    const viewerHash = buildPvViewerHash(params.clientIp, params.userAgent);
    const viewCount = recordShareViewIfNotRecent(db, share.id, viewerHash);
    return {
      detail: {
        locked: false,
        share: { ...toPublicShareMeta(share), viewCount },
        files: filterShareFilesForViewer(share.snapshotFiles, share.allowCodeView),
      },
    };
  }

  assertUnlockNotRateLimited(params.clientIp, share.slug);

  if (!verifySharePassword(params.password, share.passwordHash)) {
    recordUnlockFailure(params.clientIp, share.slug);
    throw new AppError(403, 'INVALID_SHARE_PASSWORD', '访问密码错误，请重试');
  }

  clearUnlockFailures(params.clientIp, share.slug);
  const { token, maxAgeSeconds } = createShareUnlockToken(share);
  const viewerHash = buildPvViewerHash(params.clientIp, params.userAgent);
  const viewCount = recordShareViewIfNotRecent(db, share.id, viewerHash);

  return {
    detail: {
      locked: false,
      share: { ...toPublicShareMeta(share), viewCount },
      files: filterShareFilesForViewer(share.snapshotFiles, share.allowCodeView),
    },
    cookieToken: {
      name: getShareUnlockCookieName(share.slug),
      value: token,
      maxAgeSeconds,
    },
  };
}

export function forkPublicShare(
  db: DatabaseSync,
  params: {
    slug: string;
    ownerId: string;
    clientIp: string;
    userAgent: string;
    headerPassword?: string;
    unlockCookieToken?: string;
  },
): ForkShareResponse {
  const share = assertShareAccessibleForPublic(getShareRecordBySlug(db, params.slug));

  if (!share.allowFork || !share.allowCodeView) {
    throw new AppError(403, 'SHARE_FORK_DISABLED', '作者未开放该作品的一键复刻权限');
  }

  const unlocked = resolveViewerUnlockWithRateLimit(share, {
    clientIp: params.clientIp,
    headerPassword: params.headerPassword,
    unlockCookieToken: params.unlockCookieToken,
  });
  if (!unlocked) {
    throw new AppError(403, 'SHARE_LOCKED', '该作品已加密保护，请先解锁后再复刻');
  }

  const viewerHash = buildPvViewerHash(params.clientIp, params.userAgent);
  return forkShareAtomic(db, {
    share,
    ownerId: params.ownerId,
    viewerHash,
  });
}

export function reportPublicShare(
  db: DatabaseSync,
  params: {
    slug: string;
    reason: string;
    clientIp: string;
  },
): { ok: true; reportCount: number } {
  const share = assertShareAccessibleForPublic(getShareRecordBySlug(db, params.slug));
  const viewerHash = sha256Hex(`${params.clientIp}|report`);
  const result = recordShareReportAtomic(db, share.id, viewerHash, params.reason);
  return { ok: true, reportCount: result.reportCount };
}

export function getActiveShareForOg(
  db: DatabaseSync,
  slug: string,
): { title: string; description: string; frontendStack: string } | null {
  const share = getShareRecordBySlug(db, slug);
  if (!share || share.status !== 'active') {
    return null;
  }
  if (share.expiresAt !== null && share.expiresAt <= Date.now()) {
    return null;
  }
  return {
    title: share.title,
    description: share.description,
    frontendStack: share.frontendStack,
  };
}
