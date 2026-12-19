import crypto from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  type AdminPaginatedResponse,
  type AdminShareItem,
  type BackendStack,
  type ExploreCategory,
  type ExploreReviewStatus,
  type FrontendStack,
  type PublicShareFile,
  type Session,
  type SharedArtifact,
  type ShareStatus,
  type Version,
} from '@snapbuild/shared';
import { AppError } from '../../utils/httpError.js';
import { validateVersionFiles } from '../../security/pathSanitizer.js';
import { withTransaction } from '../index.js';
import {
  type Row,
  type ShareRecord,
  shouldUseStrictOwnerMatch,
  normalizeExploreReviewStatus,
  normalizeExploreCategory,
  normalizeExploreTags,
  mapShareRow,
  toSharedArtifact,
  toAdminShareItem,
} from './shared.js';
import {
  getSession,
  getVersion,
  insertVersionFiles,
} from './sessionsRepo.js';

// ========================= Shares & Share Events =========================

export function createShareRecord(
  db: DatabaseSync,
  input: {
    slug: string;
    ownerId: string | null;
    sourceSessionId: string;
    sourceVersionId: string;
    versionNumber: number;
    title: string;
    description: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile: string;
    snapshotFiles: PublicShareFile[];
    allowCodeView: boolean;
    allowFork: boolean;
    passwordHash: string | null;
    expiresAt: number | null;
    exploreStatus?: ExploreReviewStatus;
    exploreCategory?: ExploreCategory;
    exploreTags?: string[];
  },
): ShareRecord {
  const id = crypto.randomUUID();
  const now = Date.now();
  const allowFork = input.allowCodeView ? input.allowFork : false;
  const exploreStatus = normalizeExploreReviewStatus(input.exploreStatus);
  const exploreCategory = normalizeExploreCategory(input.exploreCategory);
  const exploreTags = normalizeExploreTags(input.exploreTags ?? []);

  db.prepare(
    `INSERT INTO shared_artifacts (
      id, slug, owner_id, source_session_id, source_version_id, version_number,
      title, description, frontend_stack, backend_stack, entry_file, snapshot_files_json,
      status, allow_code_view, allow_fork, password_hash,
      view_count, fork_count, report_count, like_count,
      explore_status, explore_category, explore_tags_json, explore_reject_reason,
      expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, NULL, ?, ?, ?)`,
  ).run(
    id,
    input.slug,
    input.ownerId,
    input.sourceSessionId,
    input.sourceVersionId,
    input.versionNumber,
    input.title,
    input.description,
    input.frontendStack,
    input.backendStack,
    input.entryFile,
    JSON.stringify(input.snapshotFiles),
    input.allowCodeView ? 1 : 0,
    allowFork ? 1 : 0,
    input.passwordHash,
    exploreStatus,
    exploreCategory,
    JSON.stringify(exploreTags),
    input.expiresAt,
    now,
    now,
  );

  return getShareRecordById(db, id, true)!;
}

export function getShareRecordById(
  db: DatabaseSync,
  shareId: string,
  includeDeleted = false,
): ShareRecord | null {
  const row = includeDeleted
    ? (db.prepare('SELECT * FROM shared_artifacts WHERE id = ?').get(shareId) as Row | undefined)
    : (db
        .prepare("SELECT * FROM shared_artifacts WHERE id = ? AND status != 'deleted'")
        .get(shareId) as Row | undefined);
  return row ? mapShareRow(row) : null;
}

export function getShareRecordBySlug(db: DatabaseSync, slug: string): ShareRecord | null {
  const row = db.prepare('SELECT * FROM shared_artifacts WHERE slug = ?').get(slug) as
    | Row
    | undefined;
  return row ? mapShareRow(row) : null;
}

export function listSharesBySession(
  db: DatabaseSync,
  sessionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): SharedArtifact[] {
  const rows = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? (db
          .prepare(
            `SELECT * FROM shared_artifacts
             WHERE source_session_id = ? AND status != 'deleted' AND owner_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(sessionId, ownerId) as Row[])
      : (db
          .prepare(
            `SELECT * FROM shared_artifacts
             WHERE source_session_id = ? AND status != 'deleted' AND (owner_id IS NULL OR owner_id = ?)
             ORDER BY updated_at DESC`,
          )
          .all(sessionId, ownerId) as Row[])
    : (db
        .prepare(
          `SELECT * FROM shared_artifacts
           WHERE source_session_id = ? AND status != 'deleted'
           ORDER BY updated_at DESC`,
        )
        .all(sessionId) as Row[]);
  return rows.map((row) => toSharedArtifact(mapShareRow(row)));
}

export function updateShareRecord(
  db: DatabaseSync,
  shareId: string,
  patch: {
    sourceVersionId?: string | null;
    versionNumber?: number;
    frontendStack?: FrontendStack;
    backendStack?: BackendStack;
    entryFile?: string;
    snapshotFiles?: PublicShareFile[];
    title?: string;
    description?: string;
    allowCodeView?: boolean;
    allowFork?: boolean;
    passwordHash?: string | null;
    expiresAt?: number | null;
    status?: ShareStatus;
    disableReason?: string | null;
    featured?: boolean;
    exploreStatus?: ExploreReviewStatus;
    exploreCategory?: ExploreCategory;
    exploreTags?: string[];
    exploreRejectReason?: string | null;
  },
): ShareRecord | null {
  const existing = getShareRecordById(db, shareId, false);
  if (!existing) {
    return null;
  }

  const nextAllowCodeView = patch.allowCodeView ?? existing.allowCodeView;
  const nextAllowFork = nextAllowCodeView ? (patch.allowFork ?? existing.allowFork) : false;
  const nextStatus = patch.status ?? existing.status;
  const nextDisableReason =
    patch.disableReason !== undefined
      ? patch.disableReason
      : patch.status === 'active'
        ? null
        : existing.disableReason;
  const nextFeatured = patch.featured ?? existing.featured;
  const nextExploreStatus =
    patch.exploreStatus !== undefined
      ? normalizeExploreReviewStatus(patch.exploreStatus)
      : (existing.exploreStatus ?? 'none');
  const nextExploreCategory =
    patch.exploreCategory !== undefined
      ? normalizeExploreCategory(patch.exploreCategory)
      : (existing.exploreCategory ?? 'other');
  const nextExploreTags =
    patch.exploreTags !== undefined
      ? normalizeExploreTags(patch.exploreTags)
      : (existing.exploreTags ?? []);
  const nextExploreRejectReason =
    patch.exploreRejectReason !== undefined
      ? patch.exploreRejectReason
      : nextExploreStatus !== 'rejected'
        ? null
        : (existing.exploreRejectReason ?? null);
  const now = Date.now();

  db.prepare(
    `UPDATE shared_artifacts
     SET source_version_id = ?,
         version_number = ?,
         frontend_stack = ?,
         backend_stack = ?,
         entry_file = ?,
         snapshot_files_json = ?,
         title = ?,
         description = ?,
         allow_code_view = ?,
         allow_fork = ?,
         password_hash = ?,
         expires_at = ?,
         status = ?,
         disable_reason = ?,
         featured = ?,
         explore_status = ?,
         explore_category = ?,
         explore_tags_json = ?,
         explore_reject_reason = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.sourceVersionId !== undefined ? patch.sourceVersionId : existing.sourceVersionId,
    patch.versionNumber ?? existing.versionNumber,
    patch.frontendStack ?? existing.frontendStack,
    patch.backendStack ?? existing.backendStack,
    patch.entryFile ?? existing.entryFile,
    JSON.stringify(patch.snapshotFiles ?? existing.snapshotFiles),
    patch.title ?? existing.title,
    patch.description ?? existing.description,
    nextAllowCodeView ? 1 : 0,
    nextAllowFork ? 1 : 0,
    patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash,
    patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
    nextStatus,
    nextDisableReason,
    nextFeatured ? 1 : 0,
    nextExploreStatus,
    nextExploreCategory,
    JSON.stringify(nextExploreTags),
    nextExploreRejectReason,
    now,
    shareId,
  );

  return getShareRecordById(db, shareId, true);
}

export function adminUpdateShareRecord(
  db: DatabaseSync,
  shareId: string,
  patch: {
    status?: ShareStatus;
    disableReason?: string | null;
    featured?: boolean;
    exploreStatus?: ExploreReviewStatus;
    exploreCategory?: ExploreCategory;
    exploreRejectReason?: string | null;
  },
): ShareRecord | null {
  const existing = getShareRecordById(db, shareId, true);
  if (!existing) {
    return null;
  }

  const nextStatus = patch.status ?? existing.status;
  const nextDisableReason =
    patch.disableReason !== undefined
      ? patch.disableReason
      : patch.status === 'active'
        ? null
        : existing.disableReason;
  const nextFeatured = patch.featured ?? existing.featured;
  const nextExploreStatus =
    patch.exploreStatus !== undefined
      ? normalizeExploreReviewStatus(patch.exploreStatus)
      : (existing.exploreStatus ?? 'none');
  const nextExploreCategory =
    patch.exploreCategory !== undefined
      ? normalizeExploreCategory(patch.exploreCategory)
      : (existing.exploreCategory ?? 'other');
  const nextExploreRejectReason =
    patch.exploreRejectReason !== undefined
      ? patch.exploreRejectReason
      : nextExploreStatus !== 'rejected'
        ? null
        : (existing.exploreRejectReason ?? null);
  const now = Date.now();

  db.prepare(
    `UPDATE shared_artifacts
     SET status = ?,
         disable_reason = ?,
         featured = ?,
         explore_status = ?,
         explore_category = ?,
         explore_reject_reason = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    nextStatus,
    nextDisableReason,
    nextFeatured ? 1 : 0,
    nextExploreStatus,
    nextExploreCategory,
    nextExploreRejectReason,
    now,
    shareId,
  );

  return getShareRecordById(db, shareId, true);
}

export function listAdminSharesPaginated(
  db: DatabaseSync,
  filter: {
    status?: ShareStatus;
    exploreStatus?: ExploreReviewStatus;
    q?: string;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminShareItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.status) {
    whereParts.push('status = ?');
    params.push(filter.status);
  } else {
    whereParts.push("status != 'deleted'");
  }

  if (filter.exploreStatus) {
    whereParts.push('explore_status = ?');
    params.push(filter.exploreStatus);
  }

  const q = filter.q?.trim().toLowerCase();
  if (q) {
    whereParts.push('(LOWER(slug) LIKE ? OR LOWER(title) LIKE ? OR LOWER(description) LIKE ?)');
    const pattern = `%${q}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM shared_artifacts ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT * FROM shared_artifacts
       ${whereSql}
       ORDER BY featured DESC, updated_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  return {
    items: rows.map((row) => toAdminShareItem(mapShareRow(row))),
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}

export function softDeleteShare(db: DatabaseSync, shareId: string): boolean {
  const res = db
    .prepare("UPDATE shared_artifacts SET status = 'deleted', updated_at = ? WHERE id = ? AND status != 'deleted'")
    .run(Date.now(), shareId);
  return Number(res.changes) > 0;
}

export function recordShareViewIfNotRecent(
  db: DatabaseSync,
  shareId: string,
  viewerHash: string,
  dedupWindowMs = 30 * 60 * 1000,
): number {
  return withTransaction(db, () => {
    const now = Date.now();
    const recent = db
      .prepare(
        `SELECT id FROM share_events
         WHERE share_id = ? AND event_type = 'view' AND viewer_hash = ? AND created_at > ?
         LIMIT 1`,
      )
      .get(shareId, viewerHash, now - dedupWindowMs) as Row | undefined;

    if (!recent) {
      db.prepare(
        `INSERT INTO share_events (id, share_id, event_type, viewer_hash, reason, created_at)
         VALUES (?, ?, 'view', ?, NULL, ?)`,
      ).run(crypto.randomUUID(), shareId, viewerHash, now);

      db.prepare('UPDATE shared_artifacts SET view_count = view_count + 1 WHERE id = ?').run(
        shareId,
      );
    }

    const row = db
      .prepare('SELECT view_count FROM shared_artifacts WHERE id = ?')
      .get(shareId) as Row | undefined;
    return row ? Number(row.view_count) : 0;
  });
}

export function recordShareReportAtomic(
  db: DatabaseSync,
  shareId: string,
  viewerHash: string,
  reason: string,
  rateLimitWindowMs = 60 * 60 * 1000,
): { reportCount: number; autoReported: boolean } {
  return withTransaction(db, () => {
    const now = Date.now();
    const recent = db
      .prepare(
        `SELECT id FROM share_events
         WHERE share_id = ? AND event_type = 'report' AND viewer_hash = ? AND created_at > ?
         LIMIT 1`,
      )
      .get(shareId, viewerHash, now - rateLimitWindowMs) as Row | undefined;

    if (recent) {
      throw new AppError(429, 'REPORT_RATE_LIMITED', '同一作品每小时最多举报一次，请稍后再试');
    }

    db.prepare(
      `INSERT INTO share_events (id, share_id, event_type, viewer_hash, reason, created_at)
       VALUES (?, ?, 'report', ?, ?, ?)`,
    ).run(crypto.randomUUID(), shareId, viewerHash, reason, now);

    db.prepare(
      `UPDATE shared_artifacts
       SET report_count = report_count + 1,
           status = CASE WHEN report_count + 1 >= 5 THEN 'reported' ELSE status END,
           updated_at = ?
       WHERE id = ?`,
    ).run(now, shareId);

    const row = db
      .prepare('SELECT report_count, status FROM shared_artifacts WHERE id = ?')
      .get(shareId) as Row | undefined;
    const reportCount = row ? Number(row.report_count) : 1;
    const autoReported = row ? String(row.status) === 'reported' : false;
    return { reportCount, autoReported };
  });
}

export function forkShareAtomic(
  db: DatabaseSync,
  input: {
    share: ShareRecord;
    ownerId: string;
    viewerHash: string;
  },
): { session: Session; version: Version } {
  const { share, ownerId, viewerHash } = input;
  const validatedFiles = validateVersionFiles(
    share.snapshotFiles.map((f) => ({ path: f.path, content: f.content })),
  );

  return withTransaction(db, () => {
    const now = Date.now();
    const sessionId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const systemMsgId = crypto.randomUUID();
    const baseTitle = share.title.trim() || '分享作品';
    const forkedTitle =
      baseTitle.length > 110 ? `${baseTitle.slice(0, 110)}（复刻）` : `${baseTitle}（复刻）`;

    const filePaths = new Set(validatedFiles.map((f) => f.path));
    const entryFile = filePaths.has(share.entryFile)
      ? share.entryFile
      : validatedFiles[0].path;

    db.prepare(
      `INSERT INTO sessions (
        id, title, frontend_stack, backend_stack,
        active_version_id, latest_version_number,
        provider_id, model_name, owner_id, forked_from_share_id,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, 1, NULL, NULL, ?, ?, ?, ?)`,
    ).run(
      sessionId,
      forkedTitle,
      share.frontendStack,
      share.backendStack,
      ownerId,
      share.id,
      now,
      now,
    );

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, 1, NULL, ?, 'manual', ?, ?, ?, ?, ?, ?)`,
    ).run(
      versionId,
      sessionId,
      systemMsgId,
      share.frontendStack,
      share.backendStack,
      entryFile,
      share.title,
      `复刻自分享作品 /s/${share.slug} (v${share.versionNumber})`,
      now,
    );

    insertVersionFiles(db, versionId, validatedFiles);

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'system', ?, NULL, ?, NULL, 'completed', NULL, NULL, ?)`,
    ).run(
      systemMsgId,
      sessionId,
      `已从分享作品「${share.title}」（/s/${share.slug}）复刻创建工作区版本 v1，可直接预览或继续对话修改。`,
      versionId,
      now,
    );

    db.prepare('UPDATE sessions SET active_version_id = ?, updated_at = ? WHERE id = ?').run(
      versionId,
      now,
      sessionId,
    );

    db.prepare(
      `INSERT INTO share_events (id, share_id, event_type, viewer_hash, reason, created_at)
       VALUES (?, ?, 'fork', ?, NULL, ?)`,
    ).run(crypto.randomUUID(), share.id, viewerHash, now);

    db.prepare('UPDATE shared_artifacts SET fork_count = fork_count + 1 WHERE id = ?').run(
      share.id,
    );

    return {
      session: getSession(db, sessionId)!,
      version: getVersion(db, sessionId, versionId)!,
    };
  });
}
