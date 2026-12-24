import crypto from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  type BackendStack,
  type ExploreCategory,
  type FrontendStack,
  type Message,
  type PublicExploreResponse,
  type PublicShowcaseItem,
  type PublicShowcaseResponse,
} from '@snapbuild/shared';
import { getShareStaticPreviewUrl } from '../../utils/sharePaths.js';
import { withTransaction } from '../index.js';
import {
  type Row,
  type UserQuotaRecord,
  type UserDailyUsageRecord,
  type UserByokPrefRow,
  type UserProviderConfigRow,
  mapMessageRow,
  EXPLORE_CATEGORY_LABELS,
  VALID_EXPLORE_CATEGORIES,
  normalizeExploreCategory,
  normalizeExploreTags,
  formatUtcYmd,
} from './shared.js';

// ========================= Quotas, Daily Usage, BYOK & Public Showcase =========================


function mapUserQuotaRow(row: Row): UserQuotaRecord {
  return {
    userId: String(row.user_id),
    dailyRunLimit: row.daily_run_limit == null ? null : Number(row.daily_run_limit),
    dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
    note: String(row.note ?? ''),
    updatedAt: Number(row.updated_at),
  };
}

function mapUserDailyUsageRow(row: Row): UserDailyUsageRecord {
  return {
    ownerId: String(row.owner_id),
    ymd: String(row.ymd),
    runCount: Number(row.run_count ?? 0),
    byokRunCount: Number(row.byok_run_count ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cachedTokens: Number(row.cached_tokens ?? 0),
    updatedAt: Number(row.updated_at),
  };
}

function mapUserByokPrefRow(row: Row): UserByokPrefRow {
  return {
    ownerId: String(row.owner_id),
    usePersonalKey: Number(row.use_personal_key ?? 0) === 1,
    activeProviderId: row.active_provider_id == null ? null : String(row.active_provider_id),
    updatedAt: Number(row.updated_at),
  };
}

function mapUserProviderConfigRow(row: Row): UserProviderConfigRow {
  return {
    ownerId: String(row.owner_id),
    providerId: String(row.provider_id),
    enabled: Number(row.enabled ?? 0) === 1,
    isActive: Number(row.is_active ?? 0) === 1,
    configJson: String(row.config_json ?? '{}'),
    encryptedSecrets: String(row.encrypted_secrets ?? ''),
    updatedAt: Number(row.updated_at),
  };
}

export function getUserQuotaOverride(
  db: DatabaseSync,
  userId: string,
): UserQuotaRecord | null {
  const row = db.prepare('SELECT * FROM user_quotas WHERE user_id = ?').get(userId) as
    | Row
    | undefined;
  return row ? mapUserQuotaRow(row) : null;
}

export function upsertUserQuotaOverride(
  db: DatabaseSync,
  input: {
    userId: string;
    dailyRunLimit?: number | null;
    dailyTokenLimit?: number | null;
    note?: string;
  },
): UserQuotaRecord {
  const existing = getUserQuotaOverride(db, input.userId);
  const nextDailyRunLimit =
    input.dailyRunLimit !== undefined ? input.dailyRunLimit : (existing?.dailyRunLimit ?? null);
  const nextDailyTokenLimit =
    input.dailyTokenLimit !== undefined
      ? input.dailyTokenLimit
      : (existing?.dailyTokenLimit ?? null);
  const nextNote = input.note !== undefined ? input.note.trim() : (existing?.note ?? '');
  const now = Date.now();

  db.prepare(
    `INSERT INTO user_quotas (user_id, daily_run_limit, daily_token_limit, note, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       daily_run_limit = excluded.daily_run_limit,
       daily_token_limit = excluded.daily_token_limit,
       note = excluded.note,
       updated_at = excluded.updated_at`,
  ).run(input.userId, nextDailyRunLimit, nextDailyTokenLimit, nextNote, now);

  return getUserQuotaOverride(db, input.userId)!;
}

export function getDailyUsage(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
): UserDailyUsageRecord | null {
  const row = db
    .prepare('SELECT * FROM user_daily_usage WHERE owner_id = ? AND ymd = ?')
    .get(ownerId, ymd) as Row | undefined;
  return row ? mapUserDailyUsageRow(row) : null;
}

/**
 * 单条 SQLite UPSERT 原子递增当日运行计数，兼容外部 BEGIN IMMEDIATE 事务（不嵌套事务）。
 */
export function incrementDailyRunAtomic(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
  isByok = false,
): UserDailyUsageRecord {
  const now = Date.now();
  const runDelta = isByok ? 0 : 1;
  const byokDelta = isByok ? 1 : 0;

  db.prepare(
    `INSERT INTO user_daily_usage (
      owner_id, ymd, run_count, byok_run_count, input_tokens, output_tokens, cached_tokens, updated_at
    ) VALUES (?, ?, ?, ?, 0, 0, 0, ?)
    ON CONFLICT(owner_id, ymd) DO UPDATE SET
      run_count = run_count + excluded.run_count,
      byok_run_count = byok_run_count + excluded.byok_run_count,
      updated_at = excluded.updated_at`,
  ).run(ownerId, ymd, runDelta, byokDelta, now);

  return getDailyUsage(db, ownerId, ymd)!;
}

export function decrementDailyRunAtomic(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
  isByok = false,
): UserDailyUsageRecord | null {
  const now = Date.now();
  const runDelta = isByok ? 0 : 1;
  const byokDelta = isByok ? 1 : 0;

  db.prepare(
    `UPDATE user_daily_usage
     SET run_count = MAX(0, run_count - ?),
         byok_run_count = MAX(0, byok_run_count - ?),
         updated_at = ?
     WHERE owner_id = ? AND ymd = ?`,
  ).run(runDelta, byokDelta, now, ownerId, ymd);

  return getDailyUsage(db, ownerId, ymd);
}

export function addDailyTokenUsage(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
  },
): UserDailyUsageRecord {
  const now = Date.now();
  const inputTokens = Math.max(0, Math.round(Number(usage.inputTokens) || 0));
  const outputTokens = Math.max(0, Math.round(Number(usage.outputTokens) || 0));
  const cachedTokens = Math.max(0, Math.round(Number(usage.cachedTokens) || 0));

  db.prepare(
    `INSERT INTO user_daily_usage (
      owner_id, ymd, run_count, byok_run_count, input_tokens, output_tokens, cached_tokens, updated_at
    ) VALUES (?, ?, 0, 0, ?, ?, ?, ?)
    ON CONFLICT(owner_id, ymd) DO UPDATE SET
      input_tokens = input_tokens + excluded.input_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      cached_tokens = cached_tokens + excluded.cached_tokens,
      updated_at = excluded.updated_at`,
  ).run(ownerId, ymd, inputTokens, outputTokens, cachedTokens, now);

  return getDailyUsage(db, ownerId, ymd)!;
}

export function getTodayTotalTokenStats(
  db: DatabaseSync,
  ymd = formatUtcYmd(),
): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
  runs: number;
  byokRuns: number;
} {
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
         COALESCE(SUM(run_count), 0) AS run_count,
         COALESCE(SUM(byok_run_count), 0) AS byok_run_count
       FROM user_daily_usage
       WHERE ymd = ? AND owner_id NOT LIKE 'guest_ip:%'`,
    )
    .get(ymd) as Row | undefined;

  const inputTokens = Number(row?.input_tokens ?? 0);
  const outputTokens = Number(row?.output_tokens ?? 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: Number(row?.cached_tokens ?? 0),
    runs: Number(row?.run_count ?? 0),
    byokRuns: Number(row?.byok_run_count ?? 0),
  };
}

export function getUserByokPref(db: DatabaseSync, ownerId: string): UserByokPrefRow | null {
  const row = db
    .prepare('SELECT * FROM user_byok_prefs WHERE owner_id = ?')
    .get(ownerId) as Row | undefined;
  return row ? mapUserByokPrefRow(row) : null;
}

export function upsertUserByokPref(
  db: DatabaseSync,
  input: {
    ownerId: string;
    usePersonalKey?: boolean;
    activeProviderId?: string | null;
  },
): UserByokPrefRow {
  const existing = getUserByokPref(db, input.ownerId);
  const nextUsePersonalKey =
    input.usePersonalKey !== undefined
      ? input.usePersonalKey
      : (existing?.usePersonalKey ?? false);
  const nextActiveProviderId =
    input.activeProviderId !== undefined
      ? input.activeProviderId
      : (existing?.activeProviderId ?? null);
  const now = Date.now();

  db.prepare(
    `INSERT INTO user_byok_prefs (owner_id, use_personal_key, active_provider_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET
       use_personal_key = excluded.use_personal_key,
       active_provider_id = excluded.active_provider_id,
       updated_at = excluded.updated_at`,
  ).run(input.ownerId, nextUsePersonalKey ? 1 : 0, nextActiveProviderId, now);

  return getUserByokPref(db, input.ownerId)!;
}

export function listUserProviderConfigRows(
  db: DatabaseSync,
  ownerId: string,
): UserProviderConfigRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM user_provider_configs
       WHERE owner_id = ?
       ORDER BY is_active DESC, updated_at DESC, provider_id ASC`,
    )
    .all(ownerId) as Row[];
  return rows.map(mapUserProviderConfigRow);
}

export function getUserProviderConfigRow(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
): UserProviderConfigRow | null {
  const row = db
    .prepare('SELECT * FROM user_provider_configs WHERE owner_id = ? AND provider_id = ?')
    .get(ownerId, providerId) as Row | undefined;
  return row ? mapUserProviderConfigRow(row) : null;
}

export function upsertUserProviderConfigAtomic(
  db: DatabaseSync,
  input: {
    ownerId: string;
    providerId: string;
    enabled?: boolean;
    configJson: string;
    encryptedSecrets: string;
    setActive?: boolean;
  },
): UserProviderConfigRow {
  return withTransaction(db, () => {
    const now = Date.now();
    const existing = getUserProviderConfigRow(db, input.ownerId, input.providerId);
    const shouldBeEnabled =
      input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing?.enabled ? 1 : 1;
    const shouldBeActive = input.setActive ? 1 : existing?.isActive ? 1 : 0;

    if (input.setActive) {
      db.prepare('UPDATE user_provider_configs SET is_active = 0 WHERE owner_id = ?').run(
        input.ownerId,
      );
    }

    db.prepare(
      `INSERT INTO user_provider_configs (
        owner_id, provider_id, enabled, is_active, config_json, encrypted_secrets, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, provider_id) DO UPDATE SET
        enabled = excluded.enabled,
        is_active = excluded.is_active,
        config_json = excluded.config_json,
        encrypted_secrets = excluded.encrypted_secrets,
        updated_at = excluded.updated_at`,
    ).run(
      input.ownerId,
      input.providerId,
      shouldBeEnabled,
      shouldBeActive,
      input.configJson,
      input.encryptedSecrets,
      now,
    );

    return getUserProviderConfigRow(db, input.ownerId, input.providerId)!;
  });
}

export function deleteUserProviderConfigRow(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
): boolean {
  const res = db
    .prepare('DELETE FROM user_provider_configs WHERE owner_id = ? AND provider_id = ?')
    .run(ownerId, providerId);
  return Number(res.changes) > 0;
}

export function listPublicShowcaseShares(
  db: DatabaseSync,
  limit = 6,
  now = Date.now(),
  actorKey?: string,
): PublicShowcaseResponse {
  const safeLimit = Math.max(1, Math.min(24, Math.floor(Number(limit) || 6)));
  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM shared_artifacts
       WHERE status = 'active'
         AND password_hash IS NULL
         AND (expires_at IS NULL OR expires_at > ?)`,
    )
    .get(now) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const rows = db
    .prepare(
      `SELECT
         sa.id,
         sa.slug,
         sa.title,
         sa.description,
         sa.frontend_stack,
         sa.backend_stack,
         sa.featured,
         sa.view_count,
         sa.fork_count,
         sa.like_count,
         sa.explore_category,
         sa.explore_tags_json,
         sa.allow_fork,
         sa.allow_code_view,
         sa.created_at,
         sa.updated_at,
         u.display_name AS author_name
       FROM shared_artifacts sa
       LEFT JOIN users u ON sa.owner_id = ('usr_' || u.id)
       WHERE sa.status = 'active'
         AND sa.password_hash IS NULL
         AND (sa.expires_at IS NULL OR sa.expires_at > ?)
       ORDER BY sa.featured DESC, (sa.explore_status = 'approved') DESC, sa.like_count DESC, sa.fork_count DESC, sa.view_count DESC, sa.updated_at DESC
       LIMIT ?`,
    )
    .all(now, safeLimit) as Row[];

  const likedIds = actorKey ? getActorLikedShareIds(db, actorKey, rows.map((r) => String(r.id))) : new Set<string>();

  const items: PublicShowcaseItem[] = rows.map((row) => ({
    slug: String(row.slug),
    title: String(row.title),
    description: String(row.description ?? ''),
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    featured: Number(row.featured ?? 0) === 1,
    viewCount: Number(row.view_count ?? 0),
    forkCount: Number(row.fork_count ?? 0),
    likeCount: Number(row.like_count ?? 0),
    ...(actorKey ? { likedByMe: likedIds.has(String(row.id)) } : {}),
    exploreCategory: normalizeExploreCategory(row.explore_category),
    exploreTags: normalizeExploreTags(row.explore_tags_json),
    allowFork: Number(row.allow_fork ?? 0) === 1,
    allowCodeView: Number(row.allow_code_view ?? 0) === 1,
    staticPreviewUrl: getShareStaticPreviewUrl(String(row.slug)),
    authorName: row.author_name == null ? null : String(row.author_name),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }));

  return { items, total };
}

export interface SessionContextSummaryRow {
  summary: string;
  compactedCount: number;
  updatedAt: number | null;
}

export function getSessionContextSummary(
  db: DatabaseSync,
  sessionId: string,
): SessionContextSummaryRow {
  const row = db
    .prepare(
      'SELECT context_summary, context_compacted_count, context_summary_updated_at FROM sessions WHERE id = ?',
    )
    .get(sessionId) as Row | undefined;
  return {
    summary: row ? String(row.context_summary ?? '') : '',
    compactedCount: row ? Number(row.context_compacted_count ?? 0) : 0,
    updatedAt: row && row.context_summary_updated_at != null ? Number(row.context_summary_updated_at) : null,
  };
}

export function updateSessionContextSummary(
  db: DatabaseSync,
  sessionId: string,
  summary: string,
  compactedCount: number,
  updatedAt = Date.now(),
): void {
  db.prepare(
    `UPDATE sessions
     SET context_summary = ?, context_compacted_count = ?, context_summary_updated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(summary, Math.max(0, Math.floor(compactedCount)), updatedAt, updatedAt, sessionId);
}

export function insertSystemMessage(
  db: DatabaseSync,
  sessionId: string,
  content: string,
  baseVersionId: string | null = null,
  resultVersionId: string | null = null,
): Message {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO messages (
      id, session_id, role, content, base_version_id, result_version_id,
      run_id, status, error_message, token_usage, created_at
    ) VALUES (?, ?, 'system', ?, ?, ?, NULL, 'completed', NULL, NULL, ?)`,
  ).run(id, sessionId, content, baseVersionId, resultVersionId, now);
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row;
  return mapMessageRow(row);
}

export function hasActorLikedShare(
  db: DatabaseSync,
  shareId: string,
  actorKey: string,
): boolean {
  const row = db
    .prepare('SELECT 1 AS ok FROM share_likes WHERE share_id = ? AND actor_key = ? LIMIT 1')
    .get(shareId, actorKey) as Row | undefined;
  return Boolean(row);
}

function getActorLikedShareIds(
  db: DatabaseSync,
  actorKey: string,
  shareIds: string[],
): Set<string> {
  const result = new Set<string>();
  if (!actorKey || shareIds.length === 0) {
    return result;
  }
  const placeholders = shareIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT share_id FROM share_likes WHERE actor_key = ? AND share_id IN (${placeholders})`)
    .all(actorKey, ...shareIds) as Row[];
  for (const r of rows) {
    result.add(String(r.share_id));
  }
  return result;
}

export function toggleShareLikeAtomic(
  db: DatabaseSync,
  shareId: string,
  actorKey: string,
): { liked: boolean; likeCount: number } {
  return withTransaction(db, () => {
    const existing = db
      .prepare('SELECT 1 AS ok FROM share_likes WHERE share_id = ? AND actor_key = ?')
      .get(shareId, actorKey) as Row | undefined;
    let liked: boolean;
    if (existing) {
      db.prepare('DELETE FROM share_likes WHERE share_id = ? AND actor_key = ?').run(
        shareId,
        actorKey,
      );
      db.prepare(
        'UPDATE shared_artifacts SET like_count = MAX(0, like_count - 1) WHERE id = ?',
      ).run(shareId);
      liked = false;
    } else {
      db.prepare(
        'INSERT INTO share_likes (share_id, actor_key, created_at) VALUES (?, ?, ?)',
      ).run(shareId, actorKey, Date.now());
      db.prepare('UPDATE shared_artifacts SET like_count = like_count + 1 WHERE id = ?').run(
        shareId,
      );
      liked = true;
    }
    const row = db
      .prepare('SELECT like_count FROM shared_artifacts WHERE id = ?')
      .get(shareId) as Row | undefined;
    return {
      liked,
      likeCount: Number(row?.like_count ?? 0),
    };
  });
}

export function listPublicExploreShares(
  db: DatabaseSync,
  filter: {
    q?: string;
    category?: string;
    stack?: string;
    sort?: 'featured' | 'popular' | 'newest';
    page: number;
    pageSize: number;
    actorKey?: string;
    now?: number;
  },
): PublicExploreResponse {
  const now = filter.now ?? Date.now();
  const baseWhere =
    "sa.status = 'active' AND sa.password_hash IS NULL AND (sa.expires_at IS NULL OR sa.expires_at > ?) AND sa.explore_status = 'approved'";

  const catCountRows = db
    .prepare(
      `SELECT sa.explore_category AS category, COUNT(*) AS c
       FROM shared_artifacts sa
       WHERE ${baseWhere}
       GROUP BY sa.explore_category`,
    )
    .all(now) as Row[];
  const catCountMap = new Map<ExploreCategory, number>();
  for (const r of catCountRows) {
    const cat = normalizeExploreCategory(r.category);
    catCountMap.set(cat, (catCountMap.get(cat) ?? 0) + Number(r.c ?? 0));
  }
  const categories = (Object.keys(EXPLORE_CATEGORY_LABELS) as ExploreCategory[]).map((id) => ({
    id,
    label: EXPLORE_CATEGORY_LABELS[id],
    count: catCountMap.get(id) ?? 0,
  }));

  const whereParts: string[] = [baseWhere];
  const params: SQLInputValue[] = [now];

  if (filter.category && VALID_EXPLORE_CATEGORIES.has(filter.category as ExploreCategory)) {
    whereParts.push('sa.explore_category = ?');
    params.push(filter.category);
  }

  if (filter.stack && ['react-ts', 'react-js', 'vue-ts', 'html'].includes(filter.stack)) {
    whereParts.push('sa.frontend_stack = ?');
    params.push(filter.stack);
  }

  const q = filter.q?.trim().toLowerCase();
  if (q) {
    const escapedQ = q.replace(/[\\%_]/g, '\\$&');
    whereParts.push(
      "(LOWER(sa.title) LIKE ? ESCAPE '\\' OR LOWER(sa.description) LIKE ? ESCAPE '\\' OR LOWER(sa.explore_tags_json) LIKE ? ESCAPE '\\' OR LOWER(sa.slug) LIKE ? ESCAPE '\\')",
    );
    const pat = `%${escapedQ}%`;
    params.push(pat, pat, pat, pat);
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM shared_artifacts sa ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const orderBy =
    filter.sort === 'newest'
      ? 'sa.created_at DESC, sa.updated_at DESC'
      : filter.sort === 'popular'
        ? '(sa.fork_count * 3 + sa.like_count * 2 + sa.view_count) DESC, sa.updated_at DESC'
        : 'sa.featured DESC, sa.like_count DESC, sa.fork_count DESC, sa.updated_at DESC';

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT
         sa.id,
         sa.slug,
         sa.title,
         sa.description,
         sa.frontend_stack,
         sa.backend_stack,
         sa.featured,
         sa.view_count,
         sa.fork_count,
         sa.like_count,
         sa.explore_category,
         sa.explore_tags_json,
         sa.allow_fork,
         sa.allow_code_view,
         sa.created_at,
         sa.updated_at,
         u.display_name AS author_name
       FROM shared_artifacts sa
       LEFT JOIN users u ON sa.owner_id = ('usr_' || u.id)
       ${whereSql}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  const likedIds = filter.actorKey
    ? getActorLikedShareIds(
        db,
        filter.actorKey,
        rows.map((r) => String(r.id)),
      )
    : new Set<string>();

  const items: PublicShowcaseItem[] = rows.map((row) => ({
    slug: String(row.slug),
    title: String(row.title),
    description: String(row.description ?? ''),
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    featured: Number(row.featured ?? 0) === 1,
    viewCount: Number(row.view_count ?? 0),
    forkCount: Number(row.fork_count ?? 0),
    likeCount: Number(row.like_count ?? 0),
    ...(filter.actorKey ? { likedByMe: likedIds.has(String(row.id)) } : {}),
    exploreCategory: normalizeExploreCategory(row.explore_category),
    exploreTags: normalizeExploreTags(row.explore_tags_json),
    allowFork: Number(row.allow_fork ?? 0) === 1,
    allowCodeView: Number(row.allow_code_view ?? 0) === 1,
    staticPreviewUrl: getShareStaticPreviewUrl(String(row.slug)),
    authorName: row.author_name == null ? null : String(row.author_name),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }));

  return {
    items,
    total,
    page: filter.page,
    pageSize: filter.pageSize,
    categories,
  };
}
