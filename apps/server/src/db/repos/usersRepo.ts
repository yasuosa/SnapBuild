import crypto from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  type AdminPaginatedResponse,
  type AdminUserItem,
  type AuthUser,
  type ClaimedAssetsSummary,
  type EmailCodePurpose,
  type OAuthAccountItem,
  type OAuthProviderId,
  type UserProfileStats,
  type UserRole,
  type UserStatus,
} from '@snapbuild/shared';
import { AppError } from '../../utils/httpError.js';
import { withTransaction } from '../index.js';
import {
  type Row,
  type UserRecord,
  type UserSessionRecord,
  type UserOAuthAccountRecord,
  type EmailVerificationCodeRecord,
  buildUserOwnerId,
  formatUtcYmd,
} from './shared.js';

// ========================= Users, User Sessions, OAuth & Email Codes =========================

function mapUserRow(row: Row): UserRecord {
  return {
    id: String(row.id),
    email: row.email == null ? null : String(row.email),
    emailVerified: Number(row.email_verified ?? 0) === 1,
    emailVerifiedAt: row.email_verified_at == null ? null : Number(row.email_verified_at),
    username: row.username == null ? null : String(row.username),
    displayName: String(row.display_name),
    bio: String(row.bio ?? ''),
    avatarPath: row.avatar_path == null ? null : String(row.avatar_path),
    avatarUrl: row.avatar_url == null ? null : String(row.avatar_url),
    passwordHash: row.password_hash == null ? null : String(row.password_hash),
    role: String(row.role) === 'admin' ? 'admin' : 'user',
    status: String(row.status) === 'banned' ? 'banned' : 'active',
    banReason: row.ban_reason == null ? null : String(row.ban_reason),
    bannedAt: row.banned_at == null ? null : Number(row.banned_at),
    lastLoginAt: row.last_login_at == null ? null : Number(row.last_login_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toAuthUser(record: UserRecord): AuthUser {
  return {
    id: record.id,
    email: record.email,
    emailVerified: record.emailVerified,
    username: record.username,
    displayName: record.displayName,
    bio: record.bio,
    avatarUrl: record.avatarUrl,
    hasPassword: Boolean(record.passwordHash),
    role: record.role,
    status: record.status,
    lastLoginAt: record.lastLoginAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function mapUserSessionRow(row: Row): UserSessionRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    tokenHash: String(row.token_hash),
    ipHash: String(row.ip_hash ?? ''),
    ipPreview: String(row.ip_preview ?? ''),
    userAgent: String(row.user_agent ?? ''),
    deviceLabel: String(row.device_label ?? ''),
    lastActiveAt: Number(row.last_active_at),
    expiresAt: Number(row.expires_at),
    createdAt: Number(row.created_at),
  };
}

function mapUserOAuthAccountRow(row: Row): UserOAuthAccountRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    provider: String(row.provider) === 'google' ? 'google' : 'github',
    providerUserId: String(row.provider_user_id),
    providerEmail: row.provider_email == null ? null : String(row.provider_email),
    providerUsername: row.provider_username == null ? null : String(row.provider_username),
    providerAvatarUrl: row.provider_avatar_url == null ? null : String(row.provider_avatar_url),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toOAuthAccountItem(record: UserOAuthAccountRecord): OAuthAccountItem {
  return {
    id: record.id,
    provider: record.provider,
    providerEmail: record.providerEmail,
    providerUsername: record.providerUsername,
    providerAvatarUrl: record.providerAvatarUrl,
    createdAt: record.createdAt,
  };
}

function mapEmailVerificationCodeRow(row: Row): EmailVerificationCodeRecord {
  return {
    id: String(row.id),
    userId: row.user_id == null ? null : String(row.user_id),
    email: String(row.email),
    purpose: String(row.purpose) === 'reset_password' ? 'reset_password' : 'verify_email',
    codeHash: String(row.code_hash),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 5),
    ipHash: String(row.ip_hash ?? ''),
    expiresAt: Number(row.expires_at),
    consumedAt: row.consumed_at == null ? null : Number(row.consumed_at),
    createdAt: Number(row.created_at),
  };
}

export function getUserById(db: DatabaseSync, id: string): UserRecord | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function getUserByEmail(db: DatabaseSync, email: string): UserRecord | null {
  const normalized = email.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1')
    .get(normalized) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function getUserByUsername(db: DatabaseSync, username: string): UserRecord | null {
  const normalized = username.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(username) = ? LIMIT 1')
    .get(normalized) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function getUserByEmailOrUsername(db: DatabaseSync, account: string): UserRecord | null {
  const normalized = account.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = ? OR LOWER(username) = ? LIMIT 1')
    .get(normalized, normalized) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function countUsers(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM users').get() as Row | undefined;
  return Number(row?.c ?? 0);
}

export function createUser(
  db: DatabaseSync,
  input: {
    id?: string;
    email?: string | null;
    emailVerified?: boolean;
    emailVerifiedAt?: number | null;
    username?: string | null;
    displayName: string;
    bio?: string;
    avatarPath?: string | null;
    avatarUrl?: string | null;
    passwordHash?: string | null;
    role?: UserRole;
    status?: UserStatus;
    lastLoginAt?: number | null;
  },
): UserRecord {
  const id = input.id ?? crypto.randomUUID();
  const now = Date.now();
  const email = input.email ? input.email.trim().toLowerCase() : null;
  const username = input.username ? input.username.trim().toLowerCase() : null;
  const emailVerified = Boolean(input.emailVerified);
  const emailVerifiedAt =
    input.emailVerifiedAt !== undefined
      ? input.emailVerifiedAt
      : emailVerified
        ? now
        : null;

  db.prepare(
    `INSERT INTO users (
      id, email, email_verified, email_verified_at, username, display_name, bio,
      avatar_path, avatar_url, password_hash, role, status, ban_reason, banned_at,
      last_login_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
  ).run(
    id,
    email,
    emailVerified ? 1 : 0,
    emailVerifiedAt,
    username,
    input.displayName.trim(),
    input.bio?.trim() ?? '',
    input.avatarPath ?? null,
    input.avatarUrl ?? null,
    input.passwordHash ?? null,
    input.role ?? 'user',
    input.status ?? 'active',
    input.lastLoginAt ?? null,
    now,
    now,
  );

  return getUserById(db, id)!;
}

export function updateUser(
  db: DatabaseSync,
  id: string,
  patch: {
    email?: string | null;
    emailVerified?: boolean;
    emailVerifiedAt?: number | null;
    username?: string | null;
    displayName?: string;
    bio?: string;
    avatarPath?: string | null;
    avatarUrl?: string | null;
    passwordHash?: string | null;
    role?: UserRole;
    status?: UserStatus;
    banReason?: string | null;
    bannedAt?: number | null;
    lastLoginAt?: number | null;
  },
): UserRecord | null {
  const existing = getUserById(db, id);
  if (!existing) {
    return null;
  }

  const now = Date.now();
  const nextEmail =
    patch.email !== undefined
      ? patch.email
        ? patch.email.trim().toLowerCase()
        : null
      : existing.email;
  const nextEmailVerified =
    patch.emailVerified !== undefined ? patch.emailVerified : existing.emailVerified;
  const nextEmailVerifiedAt =
    patch.emailVerifiedAt !== undefined
      ? patch.emailVerifiedAt
      : patch.emailVerified === true
        ? existing.emailVerifiedAt ?? now
        : patch.emailVerified === false
          ? null
          : existing.emailVerifiedAt;
  const nextUsername =
    patch.username !== undefined
      ? patch.username
        ? patch.username.trim().toLowerCase()
        : null
      : existing.username;

  db.prepare(
    `UPDATE users
     SET email = ?,
         email_verified = ?,
         email_verified_at = ?,
         username = ?,
         display_name = ?,
         bio = ?,
         avatar_path = ?,
         avatar_url = ?,
         password_hash = ?,
         role = ?,
         status = ?,
         ban_reason = ?,
         banned_at = ?,
         last_login_at = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    nextEmail,
    nextEmailVerified ? 1 : 0,
    nextEmailVerifiedAt,
    nextUsername,
    patch.displayName !== undefined ? patch.displayName.trim() : existing.displayName,
    patch.bio !== undefined ? patch.bio.trim() : existing.bio,
    patch.avatarPath !== undefined ? patch.avatarPath : existing.avatarPath,
    patch.avatarUrl !== undefined ? patch.avatarUrl : existing.avatarUrl,
    patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash,
    patch.role ?? existing.role,
    patch.status ?? existing.status,
    patch.banReason !== undefined ? patch.banReason : existing.banReason,
    patch.bannedAt !== undefined ? patch.bannedAt : existing.bannedAt,
    patch.lastLoginAt !== undefined ? patch.lastLoginAt : existing.lastLoginAt,
    now,
    id,
  );

  return getUserById(db, id);
}

export function deleteUserById(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function touchUserLastLogin(db: DatabaseSync, id: string, now = Date.now()): void {
  db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
}

export function createUserSession(
  db: DatabaseSync,
  input: {
    userId: string;
    tokenHash: string;
    ipHash: string;
    ipPreview: string;
    userAgent: string;
    deviceLabel: string;
    expiresAt: number;
    now?: number;
  },
): UserSessionRecord {
  const id = crypto.randomUUID();
  const now = input.now ?? Date.now();
  db.prepare(
    `INSERT INTO user_sessions (
      id, user_id, token_hash, ip_hash, ip_preview, user_agent, device_label,
      last_active_at, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.userId,
    input.tokenHash,
    input.ipHash,
    input.ipPreview,
    input.userAgent,
    input.deviceLabel,
    now,
    input.expiresAt,
    now,
  );
  return {
    id,
    userId: input.userId,
    tokenHash: input.tokenHash,
    ipHash: input.ipHash,
    ipPreview: input.ipPreview,
    userAgent: input.userAgent,
    deviceLabel: input.deviceLabel,
    lastActiveAt: now,
    expiresAt: input.expiresAt,
    createdAt: now,
  };
}

export function getUserSessionWithUserByTokenHash(
  db: DatabaseSync,
  tokenHash: string,
): { session: UserSessionRecord; user: UserRecord } | null {
  const row = db
    .prepare(
      `SELECT
         s.id AS s_id,
         s.user_id AS s_user_id,
         s.token_hash AS s_token_hash,
         s.ip_hash AS s_ip_hash,
         s.ip_preview AS s_ip_preview,
         s.user_agent AS s_user_agent,
         s.device_label AS s_device_label,
         s.last_active_at AS s_last_active_at,
         s.expires_at AS s_expires_at,
         s.created_at AS s_created_at,
         u.id AS u_id,
         u.email AS u_email,
         u.email_verified AS u_email_verified,
         u.email_verified_at AS u_email_verified_at,
         u.username AS u_username,
         u.display_name AS u_display_name,
         u.bio AS u_bio,
         u.avatar_path AS u_avatar_path,
         u.avatar_url AS u_avatar_url,
         u.password_hash AS u_password_hash,
         u.role AS u_role,
         u.status AS u_status,
         u.ban_reason AS u_ban_reason,
         u.banned_at AS u_banned_at,
         u.last_login_at AS u_last_login_at,
         u.created_at AS u_created_at,
         u.updated_at AS u_updated_at
       FROM user_sessions s
       INNER JOIN users u ON s.user_id = u.id
       WHERE s.token_hash = ?
       LIMIT 1`,
    )
    .get(tokenHash) as Row | undefined;

  if (!row) {
    return null;
  }

  const session: UserSessionRecord = {
    id: String(row.s_id),
    userId: String(row.s_user_id),
    tokenHash: String(row.s_token_hash),
    ipHash: String(row.s_ip_hash ?? ''),
    ipPreview: String(row.s_ip_preview ?? ''),
    userAgent: String(row.s_user_agent ?? ''),
    deviceLabel: String(row.s_device_label ?? ''),
    lastActiveAt: Number(row.s_last_active_at),
    expiresAt: Number(row.s_expires_at),
    createdAt: Number(row.s_created_at),
  };

  const user = mapUserRow({
    id: row.u_id,
    email: row.u_email,
    email_verified: row.u_email_verified,
    email_verified_at: row.u_email_verified_at,
    username: row.u_username,
    display_name: row.u_display_name,
    bio: row.u_bio,
    avatar_path: row.u_avatar_path,
    avatar_url: row.u_avatar_url,
    password_hash: row.u_password_hash,
    role: row.u_role,
    status: row.u_status,
    ban_reason: row.u_ban_reason,
    banned_at: row.u_banned_at,
    last_login_at: row.u_last_login_at,
    created_at: row.u_created_at,
    updated_at: row.u_updated_at,
  });

  return { session, user };
}

export function getUserSessionById(db: DatabaseSync, sessionId: string): UserSessionRecord | null {
  const row = db.prepare('SELECT * FROM user_sessions WHERE id = ?').get(sessionId) as
    | Row
    | undefined;
  return row ? mapUserSessionRow(row) : null;
}

export function listUserSessionsByUserId(
  db: DatabaseSync,
  userId: string,
  now = Date.now(),
): UserSessionRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM user_sessions
       WHERE user_id = ? AND expires_at > ?
       ORDER BY last_active_at DESC, created_at DESC`,
    )
    .all(userId, now) as Row[];
  return rows.map(mapUserSessionRow);
}

export function updateUserSessionActivity(
  db: DatabaseSync,
  sessionId: string,
  lastActiveAt: number,
  expiresAt?: number,
): void {
  if (expiresAt !== undefined) {
    db.prepare('UPDATE user_sessions SET last_active_at = ?, expires_at = ? WHERE id = ?').run(
      lastActiveAt,
      expiresAt,
      sessionId,
    );
  } else {
    db.prepare('UPDATE user_sessions SET last_active_at = ? WHERE id = ?').run(
      lastActiveAt,
      sessionId,
    );
  }
}

export function deleteUserSessionById(
  db: DatabaseSync,
  sessionId: string,
  userId?: string,
): boolean {
  const res = userId
    ? db
        .prepare('DELETE FROM user_sessions WHERE id = ? AND user_id = ?')
        .run(sessionId, userId)
    : db.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId);
  return Number(res.changes) > 0;
}

export function deleteUserSessionByTokenHash(db: DatabaseSync, tokenHash: string): boolean {
  const res = db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
  return Number(res.changes) > 0;
}

export function deleteAllUserSessionsByUserId(db: DatabaseSync, userId: string): number {
  const res = db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  return Number(res.changes);
}

export function deleteOtherUserSessionsByUserId(
  db: DatabaseSync,
  userId: string,
  keepSessionId: string,
): number {
  const res = db
    .prepare('DELETE FROM user_sessions WHERE user_id = ? AND id != ?')
    .run(userId, keepSessionId);
  return Number(res.changes);
}

export function deleteExpiredUserSessions(db: DatabaseSync, now = Date.now()): number {
  const res = db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(now);
  return Number(res.changes);
}

export function getOAuthAccountByProviderUser(
  db: DatabaseSync,
  provider: OAuthProviderId,
  providerUserId: string,
): UserOAuthAccountRecord | null {
  const row = db
    .prepare(
      'SELECT * FROM user_oauth_accounts WHERE provider = ? AND provider_user_id = ? LIMIT 1',
    )
    .get(provider, providerUserId) as Row | undefined;
  return row ? mapUserOAuthAccountRow(row) : null;
}

export function getOAuthAccountByUserAndProvider(
  db: DatabaseSync,
  userId: string,
  provider: OAuthProviderId,
): UserOAuthAccountRecord | null {
  const row = db
    .prepare('SELECT * FROM user_oauth_accounts WHERE user_id = ? AND provider = ? LIMIT 1')
    .get(userId, provider) as Row | undefined;
  return row ? mapUserOAuthAccountRow(row) : null;
}

export function listOAuthAccountsByUserId(db: DatabaseSync, userId: string): OAuthAccountItem[] {
  const rows = db
    .prepare('SELECT * FROM user_oauth_accounts WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Row[];
  return rows.map((row) => toOAuthAccountItem(mapUserOAuthAccountRow(row)));
}

export function upsertOAuthAccount(
  db: DatabaseSync,
  input: {
    userId: string;
    provider: OAuthProviderId;
    providerUserId: string;
    providerEmail?: string | null;
    providerUsername?: string | null;
    providerAvatarUrl?: string | null;
  },
): UserOAuthAccountRecord {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO user_oauth_accounts (
      id, user_id, provider, provider_user_id, provider_email,
      provider_username, provider_avatar_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, provider) DO UPDATE SET
      provider_user_id = excluded.provider_user_id,
      provider_email = excluded.provider_email,
      provider_username = excluded.provider_username,
      provider_avatar_url = excluded.provider_avatar_url,
      updated_at = excluded.updated_at`,
  ).run(
    id,
    input.userId,
    input.provider,
    input.providerUserId,
    input.providerEmail ? input.providerEmail.trim().toLowerCase() : null,
    input.providerUsername ?? null,
    input.providerAvatarUrl ?? null,
    now,
    now,
  );
  return getOAuthAccountByUserAndProvider(db, input.userId, input.provider)!;
}

export function deleteOAuthAccountByUserAndProvider(
  db: DatabaseSync,
  userId: string,
  provider: OAuthProviderId,
): boolean {
  const res = db
    .prepare('DELETE FROM user_oauth_accounts WHERE user_id = ? AND provider = ?')
    .run(userId, provider);
  return Number(res.changes) > 0;
}

export function createEmailVerificationCode(
  db: DatabaseSync,
  input: {
    userId?: string | null;
    email: string;
    purpose: EmailCodePurpose;
    codeHash: string;
    maxAttempts?: number;
    ipHash: string;
    expiresAt: number;
    now?: number;
  },
): EmailVerificationCodeRecord {
  const id = crypto.randomUUID();
  const now = input.now ?? Date.now();
  const email = input.email.trim().toLowerCase();
  const maxAttempts = input.maxAttempts ?? 5;

  db.prepare(
    `INSERT INTO email_verification_codes (
      id, user_id, email, purpose, code_hash, attempts, max_attempts,
      ip_hash, expires_at, consumed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?)`,
  ).run(
    id,
    input.userId ?? null,
    email,
    input.purpose,
    input.codeHash,
    maxAttempts,
    input.ipHash,
    input.expiresAt,
    now,
  );

  return {
    id,
    userId: input.userId ?? null,
    email,
    purpose: input.purpose,
    codeHash: input.codeHash,
    attempts: 0,
    maxAttempts,
    ipHash: input.ipHash,
    expiresAt: input.expiresAt,
    consumedAt: null,
    createdAt: now,
  };
}

export function invalidatePendingEmailCodes(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
  now = Date.now(),
): number {
  const res = db
    .prepare(
      `UPDATE email_verification_codes
       SET consumed_at = ?
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL`,
    )
    .run(now, email.trim().toLowerCase(), purpose);
  return Number(res.changes);
}

export function getLatestActiveEmailCode(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
): EmailVerificationCodeRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM email_verification_codes
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(email.trim().toLowerCase(), purpose) as Row | undefined;
  return row ? mapEmailVerificationCodeRow(row) : null;
}

export function getLatestEmailCodeCreatedAt(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
): number | null {
  const row = db
    .prepare(
      `SELECT created_at FROM email_verification_codes
       WHERE email = ? AND purpose = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(email.trim().toLowerCase(), purpose) as Row | undefined;
  return row?.created_at != null ? Number(row.created_at) : null;
}

export function countRecentEmailCodesByEmail(
  db: DatabaseSync,
  email: string,
  sinceMs: number,
): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS c FROM email_verification_codes WHERE email = ? AND created_at >= ?',
    )
    .get(email.trim().toLowerCase(), sinceMs) as Row | undefined;
  return Number(row?.c ?? 0);
}

export function countRecentEmailCodesByIpHash(
  db: DatabaseSync,
  ipHash: string,
  sinceMs: number,
): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS c FROM email_verification_codes WHERE ip_hash = ? AND created_at >= ?',
    )
    .get(ipHash, sinceMs) as Row | undefined;
  return Number(row?.c ?? 0);
}

export function incrementEmailCodeAttempts(db: DatabaseSync, id: string): number {
  db.prepare('UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?').run(id);
  const row = db
    .prepare('SELECT attempts FROM email_verification_codes WHERE id = ?')
    .get(id) as Row | undefined;
  return Number(row?.attempts ?? 0);
}

export function consumeEmailVerificationCode(
  db: DatabaseSync,
  id: string,
  now = Date.now(),
): void {
  db.prepare('UPDATE email_verification_codes SET consumed_at = ? WHERE id = ?').run(now, id);
}

export function deleteExpiredEmailVerificationCodes(db: DatabaseSync, now = Date.now()): number {
  const res = db
    .prepare('DELETE FROM email_verification_codes WHERE expires_at <= ?')
    .run(now);
  return Number(res.changes);
}

export function migrateAnonAssetsToUserAtomic(
  db: DatabaseSync,
  anonId: string,
  userId: string,
): ClaimedAssetsSummary {
  if (!anonId || !anonId.startsWith('anon_')) {
    return { sessions: 0, shares: 0, attachments: 0 };
  }
  const targetOwnerId = buildUserOwnerId(userId);
  return withTransaction(db, () => {
    const sRes = db
      .prepare('UPDATE sessions SET owner_id = ? WHERE owner_id = ?')
      .run(targetOwnerId, anonId);
    const shRes = db
      .prepare('UPDATE shared_artifacts SET owner_id = ? WHERE owner_id = ?')
      .run(targetOwnerId, anonId);
    const aRes = db
      .prepare('UPDATE message_attachments SET owner_id = ? WHERE owner_id = ?')
      .run(targetOwnerId, anonId);

    return {
      sessions: Number(sRes.changes),
      shares: Number(shRes.changes),
      attachments: Number(aRes.changes),
    };
  });
}

export function getLegacyNullAssetsCounts(db: DatabaseSync): {
  sessionsCount: number;
  sharesCount: number;
  attachmentsCount: number;
} {
  const sRow = db
    .prepare('SELECT COUNT(*) AS c FROM sessions WHERE owner_id IS NULL')
    .get() as Row | undefined;
  const shRow = db
    .prepare(
      "SELECT COUNT(*) AS c FROM shared_artifacts WHERE owner_id IS NULL AND status != 'deleted'",
    )
    .get() as Row | undefined;
  const aRow = db
    .prepare('SELECT COUNT(*) AS c FROM message_attachments WHERE owner_id IS NULL')
    .get() as Row | undefined;

  return {
    sessionsCount: Number(sRow?.c ?? 0),
    sharesCount: Number(shRow?.c ?? 0),
    attachmentsCount: Number(aRow?.c ?? 0),
  };
}

/**
 * 在 BEGIN IMMEDIATE 写事务内原子校验权限并认领 M1 遗留的 owner_id IS NULL 资产，避免多端并发争抢。
 */
export function claimLegacyNullAssetsAtomic(
  db: DatabaseSync,
  user: UserRecord,
  options: {
    claimSessions: boolean;
    claimShares: boolean;
    claimAttachments: boolean;
  },
): ClaimedAssetsSummary {
  const targetOwnerId = buildUserOwnerId(user.id);
  return withTransaction(db, () => {
    const totalUsers = countUsers(db);
    if (user.role !== 'admin' && totalUsers > 1) {
      throw new AppError(
        403,
        'LEGACY_CLAIM_FORBIDDEN',
        '无权认领系统遗留资产：仅管理员或站点唯一注册账号可执行认领',
      );
    }

    let sessions = 0;
    let shares = 0;
    let attachments = 0;

    if (options.claimSessions) {
      const res = db
        .prepare('UPDATE sessions SET owner_id = ? WHERE owner_id IS NULL')
        .run(targetOwnerId);
      sessions = Number(res.changes);
    }
    if (options.claimShares) {
      const res = db
        .prepare(
          "UPDATE shared_artifacts SET owner_id = ? WHERE owner_id IS NULL AND status != 'deleted'",
        )
        .run(targetOwnerId);
      shares = Number(res.changes);
    }
    if (options.claimAttachments) {
      const res = db
        .prepare('UPDATE message_attachments SET owner_id = ? WHERE owner_id IS NULL')
        .run(targetOwnerId);
      attachments = Number(res.changes);
    }

    return { sessions, shares, attachments };
  });
}

export function getUserProfileStats(
  db: DatabaseSync,
  userId: string,
  now = Date.now(),
): UserProfileStats {
  const ownerId = buildUserOwnerId(userId);
  const countSingle = (sql: string, ...args: SQLInputValue[]): number => {
    const row = db.prepare(sql).get(...args) as Row | undefined;
    return Number(row?.c ?? 0);
  };

  const sessionsCount = countSingle('SELECT COUNT(*) AS c FROM sessions WHERE owner_id = ?', ownerId);
  const versionsCount = countSingle(
    `SELECT COUNT(*) AS c
     FROM versions v
     INNER JOIN sessions s ON v.session_id = s.id
     WHERE s.owner_id = ?`,
    ownerId,
  );
  const runsCount = countSingle(
    `SELECT COUNT(*) AS c
     FROM generation_runs r
     INNER JOIN sessions s ON r.session_id = s.id
     WHERE s.owner_id = ?`,
    ownerId,
  );
  const activeSharesCount = countSingle(
    `SELECT COUNT(*) AS c
     FROM shared_artifacts
     WHERE owner_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`,
    ownerId,
    now,
  );
  const shareAgg = db
    .prepare(
      `SELECT
         COALESCE(SUM(view_count), 0) AS total_views,
         COALESCE(SUM(fork_count), 0) AS total_forks
       FROM shared_artifacts
       WHERE owner_id = ? AND status != 'deleted'`,
    )
    .get(ownerId) as Row | undefined;

  return {
    sessionsCount,
    versionsCount,
    runsCount,
    activeSharesCount,
    totalShareViews: Number(shareAgg?.total_views ?? 0),
    totalShareForks: Number(shareAgg?.total_forks ?? 0),
  };
}

function hydrateAdminUserItems(
  db: DatabaseSync,
  users: UserRecord[],
  now = Date.now(),
): AdminUserItem[] {
  if (users.length === 0) {
    return [];
  }

  const userIds = users.map((u) => u.id);
  const ownerIds = users.map((u) => buildUserOwnerId(u.id));
  const userPlaceholders = userIds.map(() => '?').join(', ');
  const ownerPlaceholders = ownerIds.map(() => '?').join(', ');

  const oauthRows = db
    .prepare(
      `SELECT user_id, provider FROM user_oauth_accounts
       WHERE user_id IN (${userPlaceholders})
       ORDER BY created_at ASC`,
    )
    .all(...userIds) as Row[];
  const oauthMap = new Map<string, OAuthProviderId[]>();
  for (const row of oauthRows) {
    const uid = String(row.user_id);
    const provider: OAuthProviderId = String(row.provider) === 'google' ? 'google' : 'github';
    const list = oauthMap.get(uid);
    if (list) {
      list.push(provider);
    } else {
      oauthMap.set(uid, [provider]);
    }
  }

  const sessionRows = db
    .prepare(
      `SELECT owner_id, COUNT(*) AS c FROM sessions
       WHERE owner_id IN (${ownerPlaceholders})
       GROUP BY owner_id`,
    )
    .all(...ownerIds) as Row[];
  const sessionsCountMap = new Map<string, number>();
  for (const row of sessionRows) {
    sessionsCountMap.set(String(row.owner_id), Number(row.c ?? 0));
  }

  const shareRows = db
    .prepare(
      `SELECT owner_id, COUNT(*) AS c FROM shared_artifacts
       WHERE status != 'deleted' AND owner_id IN (${ownerPlaceholders})
       GROUP BY owner_id`,
    )
    .all(...ownerIds) as Row[];
  const sharesCountMap = new Map<string, number>();
  for (const row of shareRows) {
    sharesCountMap.set(String(row.owner_id), Number(row.c ?? 0));
  }

  const deviceRows = db
    .prepare(
      `SELECT user_id, COUNT(*) AS c FROM user_sessions
       WHERE expires_at > ? AND user_id IN (${userPlaceholders})
       GROUP BY user_id`,
    )
    .all(now, ...userIds) as Row[];
  const activeDevicesMap = new Map<string, number>();
  for (const row of deviceRows) {
    activeDevicesMap.set(String(row.user_id), Number(row.c ?? 0));
  }

  const quotaRows = db
    .prepare(
      `SELECT user_id, daily_run_limit, daily_token_limit FROM user_quotas
       WHERE user_id IN (${userPlaceholders})`,
    )
    .all(...userIds) as Row[];
  const quotaMap = new Map<
    string,
    { dailyRunLimit: number | null; dailyTokenLimit: number | null }
  >();
  for (const row of quotaRows) {
    quotaMap.set(String(row.user_id), {
      dailyRunLimit: row.daily_run_limit == null ? null : Number(row.daily_run_limit),
      dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
    });
  }

  const todayYmd = formatUtcYmd(now);
  const usageRows = db
    .prepare(
      `SELECT owner_id, run_count, byok_run_count, input_tokens, output_tokens, cached_tokens
       FROM user_daily_usage
       WHERE ymd = ? AND owner_id IN (${ownerPlaceholders})`,
    )
    .all(todayYmd, ...ownerIds) as Row[];
  const usageMap = new Map<
    string,
    { runs: number; byokRuns: number; tokens: number; cachedTokens: number }
  >();
  for (const row of usageRows) {
    usageMap.set(String(row.owner_id), {
      runs: Number(row.run_count ?? 0),
      byokRuns: Number(row.byok_run_count ?? 0),
      tokens: Number(row.input_tokens ?? 0) + Number(row.output_tokens ?? 0),
      cachedTokens: Number(row.cached_tokens ?? 0),
    });
  }

  return users.map((u) => {
    const ownerId = buildUserOwnerId(u.id);
    const quota = quotaMap.get(u.id);
    const usage = usageMap.get(ownerId);
    return {
      id: u.id,
      email: u.email,
      emailVerified: u.emailVerified,
      username: u.username,
      displayName: u.displayName,
      avatarUrl: u.avatarUrl,
      role: u.role,
      status: u.status,
      banReason: u.banReason,
      bannedAt: u.bannedAt,
      hasPassword: Boolean(u.passwordHash),
      oauthProviders: oauthMap.get(u.id) ?? [],
      sessionsCount: sessionsCountMap.get(ownerId) ?? 0,
      sharesCount: sharesCountMap.get(ownerId) ?? 0,
      activeDevicesCount: activeDevicesMap.get(u.id) ?? 0,
      lastLoginAt: u.lastLoginAt,
      dailyRunLimitOverride: quota?.dailyRunLimit ?? null,
      dailyTokenLimitOverride: quota?.dailyTokenLimit ?? null,
      todayRuns: usage?.runs ?? 0,
      todayByokRuns: usage?.byokRuns ?? 0,
      todayTokens: usage?.tokens ?? 0,
      todayCachedTokens: usage?.cachedTokens ?? 0,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    };
  });
}

export function getAdminUserItemById(db: DatabaseSync, userId: string): AdminUserItem | null {
  const user = getUserById(db, userId);
  if (!user) {
    return null;
  }
  return hydrateAdminUserItems(db, [user])[0] ?? null;
}

export function listAdminUsersPaginated(
  db: DatabaseSync,
  filter: {
    status?: UserStatus;
    role?: UserRole;
    q?: string;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminUserItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.status) {
    whereParts.push('status = ?');
    params.push(filter.status);
  }
  if (filter.role) {
    whereParts.push('role = ?');
    params.push(filter.role);
  }
  const q = filter.q?.trim().toLowerCase();
  if (q) {
    whereParts.push(
      "(LOWER(COALESCE(email, '')) LIKE ? OR LOWER(COALESCE(username, '')) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(id) LIKE ?)",
    );
    const pattern = `%${q}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM users ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT * FROM users
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  const users = rows.map(mapUserRow);
  return {
    items: hydrateAdminUserItems(db, users),
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}

export function adminUpdateUserAtomic(
  db: DatabaseSync,
  userId: string,
  patch: {
    status?: UserStatus;
    banReason?: string | null;
    role?: UserRole;
    emailVerified?: boolean;
  },
): {
  before: UserRecord;
  after: UserRecord;
  revokedSessions: number;
  revokedTokenHashes: string[];
} | null {
  return withTransaction(db, () => {
    const existing = getUserById(db, userId);
    if (!existing) {
      return null;
    }

    const now = Date.now();
    const nextStatus = patch.status ?? existing.status;
    let nextBanReason = existing.banReason;
    let nextBannedAt = existing.bannedAt;
    let revokedSessions = 0;
    let revokedTokenHashes: string[] = [];

    if (nextStatus === 'banned') {
      if (patch.banReason !== undefined) {
        nextBanReason = patch.banReason ? patch.banReason.trim() || null : null;
      }
      nextBannedAt = existing.status === 'banned' && existing.bannedAt ? existing.bannedAt : now;
      const hashRows = db
        .prepare('SELECT token_hash FROM user_sessions WHERE user_id = ?')
        .all(userId) as Array<{ token_hash?: string }>;
      revokedTokenHashes = hashRows
        .map((r) => (typeof r.token_hash === 'string' ? r.token_hash : ''))
        .filter(Boolean);
      revokedSessions = deleteAllUserSessionsByUserId(db, userId);
    } else if (patch.status === 'active') {
      nextBanReason = null;
      nextBannedAt = null;
    } else if (patch.banReason !== undefined) {
      nextBanReason = patch.banReason ? patch.banReason.trim() || null : null;
    }

    const updated = updateUser(db, userId, {
      status: nextStatus,
      banReason: nextBanReason,
      bannedAt: nextBannedAt,
      role: patch.role,
      emailVerified: patch.emailVerified,
    })!;

    return {
      before: existing,
      after: updated,
      revokedSessions,
      revokedTokenHashes,
    };
  });
}
