import type { DatabaseSync } from 'node:sqlite';
import type { AdminBackupItem } from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  deleteExpiredAdminSessions,
  deleteExpiredEmailVerificationCodes,
  deleteExpiredUserSessions,
  deleteOrphanFileBlobs,
} from '../db/repositories.js';
import { createDatabaseBackup } from './adminService.js';
import { cleanupExpiredOrphanAttachments } from './attachmentService.js';
import { workspaceSandboxManager } from './sandbox/workspaceSandboxManager.js';
import { pruneStaleWorkspacesOnDisk } from './sandbox/workspaceOpsService.js';
import { siteConfigService } from './siteConfigService.js';
import { cleanupOrphanShareStaticBundles } from '../utils/sharePaths.js';

const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MS_PER_HOUR = 60 * 60 * 1000;

export interface MaintenanceCleanupStats {
  orphanAttachments: number;
  orphanFileBlobs: number;
  adminSessions: number;
  userSessions: number;
  emailCodes: number;
  prunedWorkspaces: number;
  freedWorkspaceBytes: number;
  orphanShareBundles: number;
}

class OpsScheduler {
  private db: DatabaseSync | null = null;
  private backupTimer: ReturnType<typeof setInterval> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private isBackingUp = false;
  private isCleaning = false;

  start(db: DatabaseSync = getDb()): void {
    this.db = db;
    this.started = true;
    this.scheduleBackupTimer();
    this.scheduleCleanupTimer();
  }

  /**
   * 管理员修改站点运维配置后热重建自动备份定时器。
   */
  reschedule(db?: DatabaseSync): void {
    if (db) {
      this.db = db;
    }
    if (!this.started) {
      return;
    }
    this.scheduleBackupTimer();
  }

  stop(): void {
    this.started = false;
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = null;
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  private scheduleBackupTimer(): void {
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = null;
    }
    if (!this.db || !this.started) {
      return;
    }

    const cfg = siteConfigService.getConfig(this.db);
    if (!cfg.autoBackupEnabled) {
      return;
    }

    const intervalMs = Math.max(1, cfg.autoBackupIntervalHours) * MS_PER_HOUR;
    this.backupTimer = setInterval(() => {
      this.runAutoBackupNow();
    }, intervalMs);
    this.backupTimer.unref?.();
  }

  private scheduleCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (!this.db || !this.started) {
      return;
    }

    this.cleanupTimer = setInterval(() => {
      this.runMaintenanceCleanup();
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  runAutoBackupNow(dbOverride?: DatabaseSync): AdminBackupItem | null {
    const db = dbOverride ?? this.db ?? getDb();
    if (this.isBackingUp) {
      return null;
    }
    const cfg = siteConfigService.getConfig(db);
    if (!cfg.autoBackupEnabled) {
      return null;
    }

    this.isBackingUp = true;
    try {
      const result = createDatabaseBackup(db, {
        prefix: 'auto-',
        retentionCount: cfg.autoBackupRetentionCount,
        actorType: 'system',
        actorId: 'ops-scheduler',
      });
      console.log(
        `[opsScheduler] 自动热备份完成: ${result.backup.filename} (${result.backup.sizeBytes} bytes, 保留上限 ${cfg.autoBackupRetentionCount} 份)`,
      );
      return result.backup;
    } catch (err) {
      console.warn(
        '[opsScheduler] 自动热备份执行失败:',
        err instanceof Error ? err.message : String(err),
      );
      return null;
    } finally {
      this.isBackingUp = false;
    }
  }

  runMaintenanceCleanup(dbOverride?: DatabaseSync): MaintenanceCleanupStats {
    const db = dbOverride ?? this.db ?? getDb();
    if (this.isCleaning) {
      return {
        orphanAttachments: 0,
        orphanFileBlobs: 0,
        adminSessions: 0,
        userSessions: 0,
        emailCodes: 0,
        prunedWorkspaces: 0,
        freedWorkspaceBytes: 0,
        orphanShareBundles: 0,
      };
    }

    this.isCleaning = true;
    try {
      const orphanAttachments = cleanupExpiredOrphanAttachments(db);
      const orphanFileBlobs = deleteOrphanFileBlobs(db);
      const adminSessions = deleteExpiredAdminSessions(db);
      const userSessions = deleteExpiredUserSessions(db);
      const emailCodes = deleteExpiredEmailVerificationCodes(db);

      const wsPrune = pruneStaleWorkspacesOnDisk({
        activeSessionIds: workspaceSandboxManager.getActiveSessionIdSet(),
      });
      const activeShareRows = db
        .prepare("SELECT slug FROM shared_artifacts WHERE status != 'deleted'")
        .all() as Array<{ slug?: string }>;
      const activeSlugs = new Set(
        activeShareRows
          .map((r) => (typeof r.slug === 'string' ? r.slug.trim().toLowerCase() : ''))
          .filter(Boolean),
      );
      const orphanShareBundles = cleanupOrphanShareStaticBundles(activeSlugs);

      const total =
        orphanAttachments +
        orphanFileBlobs +
        adminSessions +
        userSessions +
        emailCodes +
        wsPrune.removedCount +
        orphanShareBundles;
      if (total > 0) {
        console.log(
          `[opsScheduler] 定时清理完成: orphanAttachments=${orphanAttachments}, orphanFileBlobs=${orphanFileBlobs}, adminSessions=${adminSessions}, userSessions=${userSessions}, emailCodes=${emailCodes}, prunedWorkspaces=${wsPrune.removedCount} (${Math.round(wsPrune.freedBytes / 1024 / 1024)}MB), orphanShareBundles=${orphanShareBundles}`,
        );
      }
      return {
        orphanAttachments,
        orphanFileBlobs,
        adminSessions,
        userSessions,
        emailCodes,
        prunedWorkspaces: wsPrune.removedCount,
        freedWorkspaceBytes: wsPrune.freedBytes,
        orphanShareBundles,
      };
    } catch (err) {
      console.warn(
        '[opsScheduler] 定时维护清理失败:',
        err instanceof Error ? err.message : String(err),
      );
      return {
        orphanAttachments: 0,
        orphanFileBlobs: 0,
        adminSessions: 0,
        userSessions: 0,
        emailCodes: 0,
        prunedWorkspaces: 0,
        freedWorkspaceBytes: 0,
        orphanShareBundles: 0,
      };
    } finally {
      this.isCleaning = false;
    }
  }
}

export const opsScheduler = new OpsScheduler();
