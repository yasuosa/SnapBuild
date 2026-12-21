import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AdminAuditLogItem,
  AdminAuthIntegrationsResponse,
  AdminBackupItem,
  AdminCreateBackupResponse,
  AdminKickUserResponse,
  AdminMcpHealthItem,
  AdminOverviewResponse,
  AdminPaginatedResponse,
  AdminPluginHealthItem,
  AdminPluginHealthResponse,
  AdminRestartPluginResponse,
  AdminRunItem,
  AdminSettingsResponse,
  AdminShareItem,
  AdminSharePreviewResponse,
  AdminShareUpdateRequest,
  AdminTestSmtpRequest,
  AdminTestSmtpResponse,
  AdminUpdateAuthIntegrationsRequest,
  AdminUpdateUserRequest,
  AdminUpdateUserResponse,
  AdminUserItem,
  AgentMode,
  GenerationRunStatus,
  McpTestResponse,
  RunStepsResponse,
  ShareStatus,
  UserRole,
  UserStatus,
} from '@snapbuild/shared';
import {
  adminUpdateShareRecord,
  adminUpdateUserAtomic,
  buildUserOwnerId,
  createAuditLog,
  deleteAllUserSessionsByUserId,
  getAdminOverviewDbStats,
  getAdminUserItemById,
  getGenerationRun,
  getShareRecordById,
  getUserById,
  getUserQuotaOverride,
  listAdminRunsPaginated,
  listAdminSharesPaginated,
  listAdminUsersPaginated,
  listAuditLogsPaginated,
  listGenerationSteps,
  listInstalledPluginRecords,
  listMcpServerRecords,
  softDeleteShare,
  toAdminShareItem,
  upsertUserQuotaOverride,
} from '../db/repositories.js';
import { mcpManager } from '../mcp/mcpManager.js';
import { pluginWorkerRunner } from '../plugins/pluginWorkerRunner.js';
import { AppError } from '../utils/httpError.js';
import {
  clearBannedTokenNoticesByUserId,
  registerBannedTokenNotices,
} from '../security/userAuth.js';
import {
  getAttachmentsDir,
  getAvatarsDir,
  getBackupsDir,
  getDatabasePath,
  isPathInsideDir,
} from '../utils/paths.js';
import { activeRunRegistry } from './activeRunRegistry.js';
import {
  getAdminSmtpConfigView,
  sendTestSmtpEmail,
  updateAdminSmtpConfig,
} from './mailService.js';
import {
  getAdminOAuthConfigView,
  updateAdminOAuthConfig,
} from './oauthService.js';
import { siteConfigService, type SiteOpsConfigPatch } from './siteConfigService.js';

export const MANUAL_BACKUP_FILENAME_RE = /^snapbuild-\d{8}-\d{6}-[a-z0-9]{4}\.db$/;
export const AUTO_BACKUP_FILENAME_RE = /^auto-snapbuild-\d{8}-\d{6}-[a-z0-9]{4}\.db$/;
export const BACKUP_FILENAME_RE = /^(?:auto-)?snapbuild-\d{8}-\d{6}-[a-z0-9]{4}\.db$/;
const BACKUP_SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const MAX_RETAINED_BACKUPS = 10;

function getFileSizeSafe(filePath: string): number {
  try {
    const st = fs.lstatSync(filePath);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

function getDirectorySizeSafe(dirPath: string, maxDepth = 5): number {
  if (maxDepth < 0) {
    return 0;
  }
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirectorySizeSafe(full, maxDepth - 1);
    } else if (entry.isFile()) {
      total += getFileSizeSafe(full);
    }
  }
  return total;
}

function generateBackupRandomSuffix(length = 4): string {
  let out = '';
  // 252 = 36 * 7，拒绝采样保证字母数字均匀分布
  while (out.length < length) {
    const bytes = crypto.randomBytes(8);
    for (const byte of bytes) {
      if (byte < 252 && out.length < length) {
        out += BACKUP_SUFFIX_ALPHABET[byte % BACKUP_SUFFIX_ALPHABET.length];
      }
    }
  }
  return out;
}

function generateBackupFilename(prefix: 'auto-' | '' = '', now = new Date()): string {
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${prefix}snapbuild-${yyyy}${mm}${dd}-${hh}${mi}${ss}-${generateBackupRandomSuffix(4)}.db`;
}

export function listAdminBackups(): AdminBackupItem[] {
  const backupsDir = getBackupsDir();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(backupsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const items: AdminBackupItem[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) {
      continue;
    }
    if (!BACKUP_FILENAME_RE.test(entry.name)) {
      continue;
    }
    const absPath = path.join(backupsDir, entry.name);
    if (!isPathInsideDir(absPath, backupsDir)) {
      continue;
    }
    try {
      const stat = fs.lstatSync(absPath);
      if (!stat.isFile()) {
        continue;
      }
      items.push({
        filename: entry.name,
        sizeBytes: stat.size,
        createdAt: Math.round(stat.mtimeMs),
      });
    } catch {
      // 忽略并发删除的文件
    }
  }

  return items.sort((a, b) => {
    if (b.createdAt !== a.createdAt) {
      return b.createdAt - a.createdAt;
    }
    return b.filename.localeCompare(a.filename);
  });
}

export function getAdminOverview(db: DatabaseSync): AdminOverviewResponse {
  const now = Date.now();
  const { totals, trend7d } = getAdminOverviewDbStats(db, now);

  const dbPath = getDatabasePath();
  const dbBytes =
    getFileSizeSafe(dbPath) +
    getFileSizeSafe(`${dbPath}-wal`) +
    getFileSizeSafe(`${dbPath}-shm`);
  const attachmentsBytes = getDirectorySizeSafe(getAttachmentsDir(), 4);
  const avatarsBytes = getDirectorySizeSafe(getAvatarsDir(), 3);
  const backups = listAdminBackups();
  const backupsBytes = backups.reduce((sum, item) => sum + item.sizeBytes, 0);

  return {
    totals,
    storage: {
      dbBytes,
      attachmentsBytes,
      backupsBytes,
      backupCount: backups.length,
      avatarsBytes,
    },
    trend7d,
    siteConfig: siteConfigService.getConfig(db),
    serverTime: now,
  };
}

export function listAdminShares(
  db: DatabaseSync,
  filter: {
    status?: ShareStatus;
    exploreStatus?: import('@snapbuild/shared').ExploreReviewStatus;
    q?: string;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminShareItem> {
  return listAdminSharesPaginated(db, filter);
}

export function getAdminSharePreview(
  db: DatabaseSync,
  shareId: string,
): AdminSharePreviewResponse {
  const record = getShareRecordById(db, shareId, true);
  if (!record) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享记录不存在');
  }
  return {
    share: toAdminShareItem(record),
    files: record.snapshotFiles,
  };
}

export function updateAdminShare(
  db: DatabaseSync,
  params: {
    shareId: string;
    input: AdminShareUpdateRequest;
    actorId: string;
    ipHash: string;
  },
): AdminShareItem {
  const existing = getShareRecordById(db, params.shareId, true);
  if (!existing) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享记录不存在');
  }

  const explicitReason =
    params.input.disableReason !== undefined
      ? params.input.disableReason === null
        ? null
        : params.input.disableReason.trim() || null
      : undefined;

  // 管理员下架时强制写入有效理由，用以与作者自助暂停区分，防止作者自助恢复绕过审核
  const normalizedReason =
    params.input.status === 'disabled'
      ? explicitReason || existing.disableReason?.trim() || '经管理员审核已下架'
      : params.input.status === 'active'
        ? null
        : explicitReason;

  if (
    (params.input.exploreStatus === 'approved' || params.input.featured === true) &&
    existing.hasPassword
  ) {
    throw new AppError(
      400,
      'EXPLORE_PASSWORD_FORBIDDEN',
      '设置了访问密码的分享不可通过上架到作品广场或设为精选',
    );
  }

  let nextExploreStatus = params.input.exploreStatus;
  let nextFeatured = params.input.featured;

  // 审核驳回或撤出广场时联动取消精选；单独开启精选且未指定审核态时自动通过上架，确保精选与过审一致
  if (nextExploreStatus === 'rejected' || nextExploreStatus === 'none') {
    nextFeatured = false;
  } else if (
    nextFeatured === true &&
    nextExploreStatus === undefined &&
    existing.exploreStatus !== 'approved'
  ) {
    nextExploreStatus = 'approved';
  }

  const normalizedExploreRejectReason =
    nextExploreStatus === 'rejected'
      ? (params.input.exploreRejectReason?.trim() || '暂不符合作品广场收录标准')
      : nextExploreStatus !== undefined
        ? null
        : params.input.exploreRejectReason !== undefined
          ? params.input.exploreRejectReason?.trim() || null
          : undefined;

  const updated = adminUpdateShareRecord(db, params.shareId, {
    status: params.input.status,
    disableReason: normalizedReason,
    featured: nextFeatured,
    exploreStatus: nextExploreStatus,
    exploreCategory: params.input.exploreCategory,
    exploreRejectReason: normalizedExploreRejectReason,
  });
  if (!updated) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享记录不存在');
  }

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.share.update',
    targetType: 'share',
    targetId: updated.id,
    detail: {
      slug: updated.slug,
      before: {
        status: existing.status,
        disableReason: existing.disableReason,
        featured: existing.featured,
        exploreStatus: existing.exploreStatus,
        exploreCategory: existing.exploreCategory,
      },
      after: {
        status: updated.status,
        disableReason: updated.disableReason,
        featured: updated.featured,
        exploreStatus: updated.exploreStatus,
        exploreCategory: updated.exploreCategory,
        exploreRejectReason: updated.exploreRejectReason,
      },
    },
    ipHash: params.ipHash,
  });

  return toAdminShareItem(updated);
}

export function deleteAdminShare(
  db: DatabaseSync,
  params: {
    shareId: string;
    actorId: string;
    ipHash: string;
  },
): void {
  const existing = getShareRecordById(db, params.shareId, true);
  if (!existing) {
    throw new AppError(404, 'SHARE_NOT_FOUND', '分享记录不存在');
  }

  softDeleteShare(db, existing.id);

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.share.delete',
    targetType: 'share',
    targetId: existing.id,
    detail: {
      slug: existing.slug,
      previousStatus: existing.status,
    },
    ipHash: params.ipHash,
  });
}

export function getAdminPluginsHealth(db: DatabaseSync): AdminPluginHealthResponse {
  const pluginRecords = listInstalledPluginRecords(db);
  const plugins: AdminPluginHealthItem[] = pluginRecords.map((rec) => ({
    pluginId: rec.pluginId,
    name: rec.manifest.name,
    kind: rec.kind,
    sourceType: rec.sourceType,
    version: rec.version,
    enabled: rec.enabled,
    hasCode: rec.hasCode,
    codeApproved: rec.codeApproved,
    codeSha256: rec.codeSha256,
    workerAlive: pluginWorkerRunner.isWorkerAlive(rec.pluginId),
    toolCount: pluginWorkerRunner.getWorkerToolCount(rec.pluginId),
    updatedAt: rec.updatedAt,
  }));

  const mcpRecords = listMcpServerRecords(db, { scope: 'all' });
  const mcpServers: AdminMcpHealthItem[] = mcpRecords.map((s) => ({
    id: s.id,
    slug: s.slug,
    name: s.name,
    transport: s.transport,
    enabled: s.enabled,
    pooledConnected: mcpManager.isServerPooled(s.id),
    lastStatus: s.lastStatus,
    lastError: s.lastError,
    toolCount: s.cachedTools.length,
    lastCheckedAt: s.lastCheckedAt,
    ownerId: s.ownerId ?? null,
  }));

  return {
    plugins,
    mcpServers,
    allowStdioMcp: siteConfigService.getConfig(db).allowStdioMcp,
  };
}

export async function restartAdminPlugin(
  db: DatabaseSync,
  params: {
    pluginId: string;
    actorId: string;
    ipHash: string;
  },
): Promise<AdminRestartPluginResponse> {
  const result = await pluginWorkerRunner.restartPluginWorker(db, params.pluginId);

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.plugin.restart',
    targetType: 'plugin',
    targetId: params.pluginId,
    detail: {
      workerAlive: result.workerAlive,
      toolCount: result.toolCount,
    },
    ipHash: params.ipHash,
  });

  return {
    ok: true,
    workerAlive: result.workerAlive,
    toolCount: result.toolCount,
  };
}

export async function testAdminMcpServer(
  db: DatabaseSync,
  params: {
    serverId: string;
    actorId: string;
    ipHash: string;
    signal?: AbortSignal;
  },
): Promise<McpTestResponse> {
  const result = await mcpManager.testServer(db, params.serverId, params.signal);

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.mcp.test',
    targetType: 'mcp_server',
    targetId: params.serverId,
    detail: {
      ok: result.ok,
      latencyMs: result.latencyMs,
      toolCount: result.tools.length,
      message: result.message.slice(0, 200),
    },
    ipHash: params.ipHash,
  });

  return result;
}

export function listAdminRuns(
  db: DatabaseSync,
  filter: {
    status?: GenerationRunStatus;
    mode?: AgentMode;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminRunItem> {
  return listAdminRunsPaginated(db, filter);
}

export function getAdminRunSteps(db: DatabaseSync, runId: string): RunStepsResponse {
  const run = getGenerationRun(db, runId);
  if (!run) {
    throw new AppError(404, 'RUN_NOT_FOUND', '生成运行记录不存在');
  }
  const steps = listGenerationSteps(db, runId);
  return { run, steps };
}

export function listAdminAuditLogs(
  db: DatabaseSync,
  filter: {
    action?: string;
    actorType?: 'admin' | 'system' | 'user';
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminAuditLogItem> {
  return listAuditLogsPaginated(db, filter);
}

export function getAdminSettings(db: DatabaseSync): AdminSettingsResponse {
  return {
    config: siteConfigService.getConfig(db),
  };
}

export async function updateAdminSettings(
  db: DatabaseSync,
  params: {
    patch: SiteOpsConfigPatch;
    actorId: string;
    ipHash: string;
  },
): Promise<AdminSettingsResponse> {
  const config = await siteConfigService.updateConfig(db, params.patch);

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.settings.update',
    targetType: 'site_config',
    targetId: 'site_ops_config',
    detail: { config },
    ipHash: params.ipHash,
  });

  return { config };
}

/**
 * 使用 SQLite 原生非事务 `VACUUM INTO` 执行在线一致性热备份，
 * 手动备份与自动备份（auto- 前缀）各自独立滚动清理，互不误删。
 */
export function createDatabaseBackup(
  db: DatabaseSync,
  options: {
    prefix?: 'auto-' | '';
    retentionCount?: number;
    actorType?: 'admin' | 'system';
    actorId?: string;
    ipHash?: string;
  } = {},
): AdminCreateBackupResponse {
  const prefix = options.prefix ?? '';
  const retentionCount = Math.max(
    1,
    Math.floor(options.retentionCount ?? MAX_RETAINED_BACKUPS),
  );
  const actorType = options.actorType ?? (prefix === 'auto-' ? 'system' : 'admin');
  const actorId = options.actorId ?? (prefix === 'auto-' ? 'ops-scheduler' : 'admin');
  const ipHash = options.ipHash ?? '';
  const backupsDir = getBackupsDir();

  let filename = generateBackupFilename(prefix);
  let targetPath = path.join(backupsDir, filename);
  for (let i = 0; i < 8 && fs.existsSync(targetPath); i++) {
    filename = generateBackupFilename(prefix);
    targetPath = path.join(backupsDir, filename);
  }

  if (!BACKUP_FILENAME_RE.test(filename) || !isPathInsideDir(targetPath, backupsDir)) {
    throw new AppError(500, 'BACKUP_PATH_INVALID', '生成的备份目标路径非法');
  }

  try {
    // VACUUM INTO 必须在事务外执行，生成完整紧凑的单文件 SQLite 快照
    db.prepare('VACUUM INTO ?').run(targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
    } catch {
      // 忽略清理异常
    }
    throw new AppError(
      500,
      'BACKUP_FAILED',
      `SQLite 热备份失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const stat = fs.statSync(targetPath);
  const backup: AdminBackupItem = {
    filename,
    sizeBytes: stat.size,
    createdAt: Math.round(stat.mtimeMs),
  };

  // 仅清理同类型（手动 / 自动）超出保留份数的旧备份，绝不删除管理员手动备份
  const matchRe = prefix === 'auto-' ? AUTO_BACKUP_FILENAME_RE : MANUAL_BACKUP_FILENAME_RE;
  const sameKindBackups = listAdminBackups().filter((item) => matchRe.test(item.filename));
  const stale = sameKindBackups.slice(retentionCount);
  for (const oldItem of stale) {
    const oldPath = path.join(backupsDir, oldItem.filename);
    if (isPathInsideDir(oldPath, backupsDir)) {
      try {
        fs.unlinkSync(oldPath);
      } catch {
        // 忽略并发清理失败
      }
    }
  }

  const retained = listAdminBackups();
  createAuditLog(db, {
    actorType,
    actorId,
    action: prefix === 'auto-' ? 'system.ops.auto_backup' : 'admin.ops.backup',
    targetType: 'backup',
    targetId: backup.filename,
    detail: {
      sizeBytes: backup.sizeBytes,
      auto: prefix === 'auto-',
      retentionCount,
      retainedCount: retained.length,
    },
    ipHash,
  });

  return {
    backup,
    backups: retained,
  };
}

/**
 * 管理员手动触发 SQLite 在线一致性热备份，滚动保留最新 10 份手动备份。
 */
export function createAdminHotBackup(
  db: DatabaseSync,
  params: {
    actorId: string;
    ipHash: string;
  },
): AdminCreateBackupResponse {
  return createDatabaseBackup(db, {
    prefix: '',
    retentionCount: MAX_RETAINED_BACKUPS,
    actorType: 'admin',
    actorId: params.actorId,
    ipHash: params.ipHash,
  });
}

export function prepareAdminBackupForDownload(
  db: DatabaseSync,
  params: {
    filename: string;
    actorId: string;
    ipHash: string;
  },
): { filename: string; filePath: string; sizeBytes: number } {
  const filename = params.filename.trim();
  if (!BACKUP_FILENAME_RE.test(filename)) {
    throw new AppError(400, 'INVALID_BACKUP_FILENAME', '非法的备份文件名格式');
  }

  const backupsDir = getBackupsDir();
  const absPath = path.join(backupsDir, filename);
  if (!isPathInsideDir(absPath, backupsDir)) {
    throw new AppError(403, 'FORBIDDEN_BACKUP_PATH', '备份文件路径超出受控目录');
  }
  if (!fs.existsSync(absPath)) {
    throw new AppError(404, 'BACKUP_NOT_FOUND', '指定的备份文件不存在');
  }

  const lstat = fs.lstatSync(absPath);
  if (!lstat.isFile()) {
    throw new AppError(404, 'BACKUP_NOT_FOUND', '指定的备份文件不存在');
  }

  const realRoot = fs.realpathSync(backupsDir);
  const realFile = fs.realpathSync(absPath);
  if (!isPathInsideDir(realFile, realRoot)) {
    throw new AppError(403, 'FORBIDDEN_BACKUP_PATH', '禁止通过符号链接下载目录外文件');
  }

  const stat = fs.statSync(realFile);
  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.ops.backup_download',
    targetType: 'backup',
    targetId: filename,
    detail: { sizeBytes: stat.size },
    ipHash: params.ipHash,
  });

  return { filename, filePath: realFile, sizeBytes: stat.size };
}

export function readAdminBackupForDownload(
  db: DatabaseSync,
  params: {
    filename: string;
    actorId: string;
    ipHash: string;
  },
): { filename: string; buffer: Buffer } {
  const prepared = prepareAdminBackupForDownload(db, params);
  return { filename: prepared.filename, buffer: fs.readFileSync(prepared.filePath) };
}

// ==================== 6. C 端用户管理与认证渠道配置 ====================

export function listAdminUsers(
  db: DatabaseSync,
  filter: {
    status?: UserStatus;
    role?: UserRole;
    q?: string;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminUserItem> {
  return listAdminUsersPaginated(db, filter);
}

export function updateAdminUser(
  db: DatabaseSync,
  params: {
    userId: string;
    input: AdminUpdateUserRequest;
    actorId: string;
    ipHash: string;
  },
): AdminUpdateUserResponse {
  const beforeQuota = getUserQuotaOverride(db, params.userId);
  const result = adminUpdateUserAtomic(db, params.userId, params.input);
  if (!result) {
    throw new AppError(404, 'USER_NOT_FOUND', '用户不存在');
  }

  if (
    params.input.dailyRunLimitOverride !== undefined ||
    params.input.dailyTokenLimitOverride !== undefined
  ) {
    upsertUserQuotaOverride(db, {
      userId: params.userId,
      dailyRunLimit: params.input.dailyRunLimitOverride,
      dailyTokenLimit: params.input.dailyTokenLimitOverride,
    });
  }
  const afterQuota = getUserQuotaOverride(db, params.userId);

  if (result.after.status === 'banned') {
    registerBannedTokenNotices(
      params.userId,
      result.revokedTokenHashes,
      result.after.banReason,
    );
    activeRunRegistry.cancelActiveRunsForOwner(buildUserOwnerId(params.userId), 'user_banned');
  } else if (result.after.status === 'active') {
    clearBannedTokenNoticesByUserId(params.userId);
  }

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.user.update',
    targetType: 'user',
    targetId: params.userId,
    detail: {
      before: {
        status: result.before.status,
        banReason: result.before.banReason,
        role: result.before.role,
        emailVerified: result.before.emailVerified,
        dailyRunLimitOverride: beforeQuota?.dailyRunLimit ?? null,
        dailyTokenLimitOverride: beforeQuota?.dailyTokenLimit ?? null,
      },
      after: {
        status: result.after.status,
        banReason: result.after.banReason,
        role: result.after.role,
        emailVerified: result.after.emailVerified,
        dailyRunLimitOverride: afterQuota?.dailyRunLimit ?? null,
        dailyTokenLimitOverride: afterQuota?.dailyTokenLimit ?? null,
      },
      revokedSessions: result.revokedSessions,
    },
    ipHash: params.ipHash,
  });

  const hydrated = getAdminUserItemById(db, params.userId);
  if (!hydrated) {
    throw new AppError(404, 'USER_NOT_FOUND', '用户不存在');
  }

  return {
    user: hydrated,
    revokedSessions: result.revokedSessions,
  };
}

export function kickAdminUser(
  db: DatabaseSync,
  params: {
    userId: string;
    actorId: string;
    ipHash: string;
  },
): AdminKickUserResponse {
  const user = getUserById(db, params.userId);
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', '用户不存在');
  }

  const revokedSessions = deleteAllUserSessionsByUserId(db, user.id);
  activeRunRegistry.cancelActiveRunsForOwner(buildUserOwnerId(user.id), 'user_kicked');

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.user.kick',
    targetType: 'user',
    targetId: user.id,
    detail: {
      email: user.email,
      revokedSessions,
    },
    ipHash: params.ipHash,
  });

  return {
    ok: true,
    revokedSessions,
  };
}

export function getAdminAuthIntegrations(db: DatabaseSync): AdminAuthIntegrationsResponse {
  const smtp = getAdminSmtpConfigView(db);
  const { publicBaseUrl, oauth } = getAdminOAuthConfigView(db);
  return {
    publicBaseUrl,
    smtp,
    oauth,
  };
}

export function updateAdminAuthIntegrations(
  db: DatabaseSync,
  params: {
    input: AdminUpdateAuthIntegrationsRequest;
    actorId: string;
    ipHash: string;
  },
): AdminAuthIntegrationsResponse {
  if (params.input.smtp !== undefined) {
    updateAdminSmtpConfig(db, params.input.smtp);
  }
  if (params.input.publicBaseUrl !== undefined || params.input.oauth !== undefined) {
    updateAdminOAuthConfig(db, {
      publicBaseUrl: params.input.publicBaseUrl,
      oauth: params.input.oauth,
    });
  }

  const nextView = getAdminAuthIntegrations(db);
  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.auth_integrations.update',
    targetType: 'auth_integrations',
    targetId: 'auth_integrations',
    detail: {
      publicBaseUrl: nextView.publicBaseUrl,
      smtp: {
        enabled: nextView.smtp.enabled,
        effectiveMode: nextView.smtp.effectiveMode,
        host: nextView.smtp.host,
        port: nextView.smtp.port,
        secure: nextView.smtp.secure,
        hasPassword: nextView.smtp.hasPassword,
      },
      oauth: {
        github: {
          enabled: nextView.oauth.github.enabled,
          effectiveEnabled: nextView.oauth.github.effectiveEnabled,
          hasClientSecret: nextView.oauth.github.hasClientSecret,
        },
        google: {
          enabled: nextView.oauth.google.enabled,
          effectiveEnabled: nextView.oauth.google.effectiveEnabled,
          hasClientSecret: nextView.oauth.google.hasClientSecret,
        },
      },
    },
    ipHash: params.ipHash,
  });

  return nextView;
}

export async function testAdminSmtp(
  db: DatabaseSync,
  params: {
    input: AdminTestSmtpRequest;
    actorId: string;
    ipHash: string;
  },
): Promise<AdminTestSmtpResponse> {
  const result = await sendTestSmtpEmail(db, {
    toEmail: params.input.toEmail,
    overrides: params.input.overrides,
  });

  createAuditLog(db, {
    actorType: 'admin',
    actorId: params.actorId,
    action: 'admin.auth_integrations.smtp_test',
    targetType: 'smtp',
    targetId: 'auth_smtp_config',
    detail: {
      toEmail: params.input.toEmail.trim(),
      ok: result.ok,
      mode: result.mode,
      latencyMs: result.latencyMs,
    },
    ipHash: params.ipHash,
  });

  return result;
}
