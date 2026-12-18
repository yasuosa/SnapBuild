import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ChangePasswordRequest,
  ChangePasswordResponse,
  ClaimLegacyAssetsRequest,
  ClaimLegacyAssetsResponse,
  LegacyAssetsStatusResponse,
  OAuthProviderId,
  ProfileDetailResponse,
  ProfileSessionsResponse,
  UnlinkOAuthResponse,
  UpdateProfileRequest,
  UpdateProfileResponse,
  UploadAvatarResponse,
  UserSessionDeviceItem,
} from '@snapbuild/shared';
import { withTransaction } from '../db/index.js';
import {
  claimLegacyNullAssetsAtomic,
  countUsers,
  createAuditLog,
  deleteOAuthAccountByUserAndProvider,
  deleteOtherUserSessionsByUserId,
  deleteUserSessionById,
  getLegacyNullAssetsCounts,
  getOAuthAccountByUserAndProvider,
  getUserByUsername,
  getUserProfileStats,
  getUserSessionById,
  listOAuthAccountsByUserId,
  listUserSessionsByUserId,
  toAuthUser,
  updateUser,
  type UserRecord,
  type UserSessionRecord,
} from '../db/repositories.js';
import {
  hashUserPassword,
  validateUserPasswordLength,
  verifyUserPasswordHash,
} from '../security/userAuth.js';
import {
  normalizeAndValidateUsername,
  normalizeBio,
  normalizeDisplayName,
} from '../security/userValidation.js';
import { AppError } from '../utils/httpError.js';
import {
  getAvatarsDir,
  isPathInsideDir,
  resolveStoredProjectPath,
  toProjectRelativePosixPath,
} from '../utils/paths.js';
import { detectImageMagic } from './attachmentService.js';

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_AVATAR_CONTENT_LENGTH_BYTES = 4 * 1024 * 1024;

function unlinkSafeAvatarFile(avatarPath: string | null): void {
  if (!avatarPath) {
    return;
  }
  try {
    const avatarsRoot = getAvatarsDir();
    const absPath = resolveStoredProjectPath(avatarPath);
    if (!isPathInsideDir(absPath, avatarsRoot)) {
      return;
    }
    if (fs.existsSync(absPath)) {
      const stat = fs.lstatSync(absPath);
      if (stat.isFile()) {
        fs.unlinkSync(absPath);
      }
    }
  } catch {
    // 忽略已删除或瞬时锁定的旧头像文件
  }
}

export function getLegacyAssetsStatus(
  db: DatabaseSync,
  user: UserRecord,
): LegacyAssetsStatusResponse {
  const counts = getLegacyNullAssetsCounts(db);
  const totalUsers = countUsers(db);
  const canClaim = user.role === 'admin' || totalUsers <= 1;

  return {
    sessionsCount: counts.sessionsCount,
    sharesCount: counts.sharesCount,
    attachmentsCount: counts.attachmentsCount,
    canClaim,
    ...(canClaim
      ? {}
      : { reason: '仅管理员或站点唯一注册账号可认领历史未归属的本地遗留资产' }),
  };
}

export function getProfileDetail(db: DatabaseSync, user: UserRecord): ProfileDetailResponse {
  return {
    user: toAuthUser(user),
    oauthAccounts: listOAuthAccountsByUserId(db, user.id),
    stats: getUserProfileStats(db, user.id),
    legacyAssets: getLegacyAssetsStatus(db, user),
  };
}

export function updateProfileInfo(
  db: DatabaseSync,
  user: UserRecord,
  input: UpdateProfileRequest,
): UpdateProfileResponse {
  let nextDisplayName = user.displayName;
  if (input.displayName !== undefined) {
    const trimmed = input.displayName.trim();
    if (!trimmed) {
      throw new AppError(400, 'INVALID_DISPLAY_NAME', '昵称不能为空');
    }
    nextDisplayName = normalizeDisplayName(trimmed, user.displayName);
  }

  let nextUsername: string | null | undefined = undefined;
  if (input.username !== undefined) {
    if (input.username === null || input.username.trim() === '') {
      nextUsername = null;
    } else {
      const normalized = normalizeAndValidateUsername(input.username);
      const conflict = getUserByUsername(db, normalized);
      if (conflict && conflict.id !== user.id) {
        throw new AppError(409, 'USERNAME_ALREADY_EXISTS', `用户名「${normalized}」已被占用`);
      }
      nextUsername = normalized;
    }
  }

  const nextBio = input.bio !== undefined ? normalizeBio(input.bio) : user.bio;

  let updated: UserRecord | null;
  try {
    updated = updateUser(db, user.id, {
      displayName: nextDisplayName,
      username: nextUsername,
      bio: nextBio,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE constraint failed') && msg.includes('users.username')) {
      throw new AppError(409, 'USERNAME_ALREADY_EXISTS', '该用户名已被其他账号占用');
    }
    throw err;
  }

  if (!updated) {
    throw new AppError(404, 'USER_NOT_FOUND', '用户不存在');
  }
  return { user: toAuthUser(updated) };
}

export function uploadUserAvatar(
  db: DatabaseSync,
  user: UserRecord,
  file: {
    name: string;
    mimeType: string;
    buffer: Buffer;
  },
): UploadAvatarResponse {
  const extLower = path.extname(file.name || '').toLowerCase();
  const mimeLower = (file.mimeType || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (extLower === '.svg' || extLower === '.svgz' || mimeLower === 'image/svg+xml') {
    throw new AppError(
      400,
      'INVALID_AVATAR_IMAGE',
      '出于安全限制禁止上传 SVG 头像，请上传 PNG、JPEG、GIF 或 WebP 图片',
    );
  }

  if (file.buffer.byteLength === 0) {
    throw new AppError(400, 'INVALID_AVATAR_IMAGE', '上传的头像文件为空');
  }
  if (file.buffer.byteLength > MAX_AVATAR_BYTES) {
    throw new AppError(
      400,
      'AVATAR_TOO_LARGE',
      `头像图片大小为 ${Math.ceil(file.buffer.byteLength / 1024)}KB，超过单张 2MB 上限`,
    );
  }

  const detected = detectImageMagic(file.buffer);
  if (!detected) {
    throw new AppError(
      400,
      'INVALID_AVATAR_IMAGE',
      '图片格式校验失败，仅支持真实 PNG、JPEG、GIF、WebP 位图',
    );
  }

  const avatarsRoot = getAvatarsDir();
  const safeUserId = user.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'user';
  const fileName = `${safeUserId}-${crypto.randomBytes(6).toString('hex')}.${detected.ext}`;
  const absTarget = path.join(avatarsRoot, fileName);
  if (!isPathInsideDir(absTarget, avatarsRoot)) {
    throw new AppError(400, 'INVALID_AVATAR_PATH', '非法头像落盘路径');
  }

  const storedRelativePath = toProjectRelativePosixPath(absTarget);
  const avatarUrl = `/api/auth/avatars/${user.id}?v=${Date.now()}`;
  const oldAvatarPath = user.avatarPath;

  fs.writeFileSync(absTarget, file.buffer);
  try {
    const updated = updateUser(db, user.id, {
      avatarPath: storedRelativePath,
      avatarUrl,
    });
    if (!updated) {
      unlinkSafeAvatarFile(storedRelativePath);
      throw new AppError(404, 'USER_NOT_FOUND', '用户不存在');
    }
    if (oldAvatarPath && oldAvatarPath !== storedRelativePath) {
      unlinkSafeAvatarFile(oldAvatarPath);
    }
    return {
      user: toAuthUser(updated),
      avatarUrl,
    };
  } catch (err) {
    unlinkSafeAvatarFile(storedRelativePath);
    throw err;
  }
}

export function deleteUserAvatar(db: DatabaseSync, user: UserRecord): UpdateProfileResponse {
  const oldAvatarPath = user.avatarPath;
  const updated = updateUser(db, user.id, {
    avatarPath: null,
    avatarUrl: null,
  });
  if (!updated) {
    throw new AppError(404, 'USER_NOT_FOUND', '用户不存在');
  }
  unlinkSafeAvatarFile(oldAvatarPath);
  return { user: toAuthUser(updated) };
}

export function changeUserPassword(
  db: DatabaseSync,
  user: UserRecord,
  currentSession: UserSessionRecord,
  input: ChangePasswordRequest,
): ChangePasswordResponse {
  validateUserPasswordLength(input.newPassword);

  if (user.passwordHash) {
    if (!input.currentPassword) {
      throw new AppError(400, 'CURRENT_PASSWORD_REQUIRED', '修改密码必须验证当前密码');
    }
    if (!verifyUserPasswordHash(input.currentPassword, user.passwordHash)) {
      throw new AppError(401, 'INVALID_CURRENT_PASSWORD', '当前密码不正确');
    }
    if (verifyUserPasswordHash(input.newPassword, user.passwordHash)) {
      throw new AppError(400, 'PASSWORD_UNCHANGED', '新密码不能与当前密码相同');
    }
  }

  const nextHash = hashUserPassword(input.newPassword);
  const { updatedUser, revokedOtherSessions } = withTransaction(db, () => {
    const updated = updateUser(db, user.id, { passwordHash: nextHash })!;
    const revoked = deleteOtherUserSessionsByUserId(db, user.id, currentSession.id);
    return { updatedUser: updated, revokedOtherSessions: revoked };
  });

  return {
    ok: true,
    revokedOtherSessions,
    user: toAuthUser(updatedUser),
  };
}

export function listProfileSessions(
  db: DatabaseSync,
  user: UserRecord,
  currentSession: UserSessionRecord,
): ProfileSessionsResponse {
  const sessions = listUserSessionsByUserId(db, user.id);
  const mapped: UserSessionDeviceItem[] = sessions.map((item) => ({
    id: item.id,
    isCurrent: item.id === currentSession.id,
    ipPreview: item.ipPreview,
    userAgent: item.userAgent,
    deviceLabel: item.deviceLabel || '未知设备',
    lastActiveAt: item.lastActiveAt,
    expiresAt: item.expiresAt,
    createdAt: item.createdAt,
  }));

  mapped.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) {
      return a.isCurrent ? -1 : 1;
    }
    return b.lastActiveAt - a.lastActiveAt;
  });

  return { sessions: mapped };
}

export function revokeProfileSessionById(
  db: DatabaseSync,
  user: UserRecord,
  targetSessionId: string,
): boolean {
  const existing = getUserSessionById(db, targetSessionId);
  if (!existing || existing.userId !== user.id) {
    throw new AppError(404, 'USER_SESSION_NOT_FOUND', '指定的登录设备记录不存在');
  }
  return deleteUserSessionById(db, targetSessionId, user.id);
}

export function revokeOtherProfileSessions(
  db: DatabaseSync,
  user: UserRecord,
  currentSession: UserSessionRecord,
): number {
  return deleteOtherUserSessionsByUserId(db, user.id, currentSession.id);
}

export function unlinkProfileOAuthProvider(
  db: DatabaseSync,
  user: UserRecord,
  provider: OAuthProviderId,
): UnlinkOAuthResponse {
  const bound = getOAuthAccountByUserAndProvider(db, user.id, provider);
  if (!bound) {
    throw new AppError(404, 'OAUTH_ACCOUNT_NOT_FOUND', '当前账号未绑定该第三方登录渠道');
  }

  const allAccounts = listOAuthAccountsByUserId(db, user.id);
  if (!user.passwordHash && allAccounts.length <= 1) {
    throw new AppError(
      400,
      'CANNOT_UNLINK_LAST_AUTH_METHOD',
      '当前账号尚未设置登录密码，无法解绑最后一个第三方登录方式，请先设置密码',
    );
  }

  deleteOAuthAccountByUserAndProvider(db, user.id, provider);
  return {
    ok: true,
    oauthAccounts: listOAuthAccountsByUserId(db, user.id),
  };
}

export function claimProfileLegacyAssets(
  db: DatabaseSync,
  user: UserRecord,
  input: ClaimLegacyAssetsRequest,
  ipHash: string,
): ClaimLegacyAssetsResponse {
  const claimSessions = input.claimSessions !== false;
  const claimShares = input.claimShares !== false;
  const claimAttachments = input.claimAttachments !== false;

  const claimed = claimLegacyNullAssetsAtomic(db, user, {
    claimSessions,
    claimShares,
    claimAttachments,
  });

  createAuditLog(db, {
    actorType: 'user',
    actorId: user.id,
    action: 'user.claim_legacy_assets',
    targetType: 'legacy_assets',
    targetId: `usr_${user.id}`,
    detail: {
      claimSessions,
      claimShares,
      claimAttachments,
      claimed,
    },
    ipHash,
  });

  return {
    ok: true,
    claimed,
    legacyAssets: getLegacyAssetsStatus(db, user),
  };
}
