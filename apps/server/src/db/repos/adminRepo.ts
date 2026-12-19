import crypto from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  type AdminAuditLogItem,
  type AdminDailyTrendPoint,
  type AdminOverviewResponse,
  type AdminPaginatedResponse,
  type AdminRunItem,
  type AgentMode,
  type GenerationRunStatus,
} from '@snapbuild/shared';
import {
  type Row,
  type AdminSessionRecord,
  parseJsonSafe,
  resolveStopReason,
  formatUtcYmd,
} from './shared.js';
import {
  getTodayTotalTokenStats,
} from './quotasByokRepo.js';

// ========================= Admin Sessions =========================

function mapAdminSessionRow(row: Row): AdminSessionRecord {
  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    ipHash: String(row.ip_hash),
    userAgent: String(row.user_agent ?? ''),
    expiresAt: Number(row.expires_at),
    createdAt: Number(row.created_at),
  };
}

export function createAdminSession(
  db: DatabaseSync,
  input: {
    tokenHash: string;
    ipHash: string;
    userAgent: string;
    expiresAt: number;
  },
): AdminSessionRecord {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  db.prepare(
    `INSERT INTO admin_sessions (id, token_hash, ip_hash, user_agent, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, input.tokenHash, input.ipHash, input.userAgent, input.expiresAt, createdAt);
  return {
    id,
    tokenHash: input.tokenHash,
    ipHash: input.ipHash,
    userAgent: input.userAgent,
    expiresAt: input.expiresAt,
    createdAt,
  };
}

export function getAdminSessionByTokenHash(
  db: DatabaseSync,
  tokenHash: string,
): AdminSessionRecord | null {
  const row = db
    .prepare('SELECT * FROM admin_sessions WHERE token_hash = ?')
    .get(tokenHash) as Row | undefined;
  return row ? mapAdminSessionRow(row) : null;
}

export function deleteAdminSessionByTokenHash(db: DatabaseSync, tokenHash: string): boolean {
  const res = db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
  return Number(res.changes) > 0;
}

export function deleteAllAdminSessions(db: DatabaseSync): number {
  const res = db.prepare('DELETE FROM admin_sessions').run();
  return Number(res.changes);
}

export function deleteExpiredAdminSessions(db: DatabaseSync, now = Date.now()): number {
  const res = db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(now);
  return Number(res.changes);
}


// ========================= Audit Logs =========================

function mapAuditLogRow(row: Row): AdminAuditLogItem {
  const parsedDetail = parseJsonSafe<unknown>(row.detail_json, {});
  const detail =
    parsedDetail && typeof parsedDetail === 'object' && !Array.isArray(parsedDetail)
      ? (parsedDetail as Record<string, unknown>)
      : {};
  const rawActorType = String(row.actor_type);
  const actorType: 'admin' | 'system' | 'user' =
    rawActorType === 'admin' || rawActorType === 'system' ? rawActorType : 'user';

  return {
    id: String(row.id),
    actorType,
    actorId: String(row.actor_id),
    action: String(row.action),
    targetType: row.target_type == null ? null : String(row.target_type),
    targetId: row.target_id == null ? null : String(row.target_id),
    detail,
    ipHash: String(row.ip_hash ?? ''),
    createdAt: Number(row.created_at),
  };
}

export function createAuditLog(
  db: DatabaseSync,
  input: {
    actorType: 'admin' | 'system' | 'user';
    actorId: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    detail?: Record<string, unknown>;
    ipHash?: string;
  },
): AdminAuditLogItem {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const detailJson = JSON.stringify(input.detail ?? {});
  db.prepare(
    `INSERT INTO audit_logs (
      id, actor_type, actor_id, action, target_type, target_id,
      detail_json, ip_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.actorType,
    input.actorId,
    input.action,
    input.targetType ?? null,
    input.targetId ?? null,
    detailJson,
    input.ipHash ?? '',
    createdAt,
  );
  return {
    id,
    actorType: input.actorType,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    detail: input.detail ?? {},
    ipHash: input.ipHash ?? '',
    createdAt,
  };
}

export function listAuditLogsPaginated(
  db: DatabaseSync,
  filter: {
    action?: string;
    actorType?: 'admin' | 'system' | 'user';
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminAuditLogItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.action && filter.action.trim()) {
    whereParts.push('LOWER(action) LIKE ?');
    params.push(`%${filter.action.trim().toLowerCase()}%`);
  }
  if (filter.actorType) {
    whereParts.push('actor_type = ?');
    params.push(filter.actorType);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM audit_logs ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT * FROM audit_logs
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  return {
    items: rows.map(mapAuditLogRow),
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}


// ========================= Admin Runs & Overview Stats =========================

export function listAdminRunsPaginated(
  db: DatabaseSync,
  filter: {
    status?: GenerationRunStatus;
    mode?: AgentMode;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminRunItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.status) {
    whereParts.push('r.status = ?');
    params.push(filter.status);
  }
  if (filter.mode) {
    whereParts.push('r.mode = ?');
    params.push(filter.mode);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM generation_runs r ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT r.*, s.title AS session_title
       FROM generation_runs r
       LEFT JOIN sessions s ON r.session_id = s.id
       ${whereSql}
       ORDER BY r.created_at DESC, r.rowid DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  const items: AdminRunItem[] = rows.map((row) => {
    const status = String(row.status) as GenerationRunStatus;
    const stopReason = resolveStopReason(row.stop_reason, status);
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      sessionTitle: row.session_title == null ? '已删除会话' : String(row.session_title),
      mode: String(row.mode) === 'fast' ? 'fast' : String(row.mode) === 'plan' ? 'plan' : 'agent',
      providerId: String(row.provider_id),
      modelName: String(row.model_name),
      status,
      stepCount: Number(row.step_count),
      toolCallCount: Number(row.tool_call_count),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      isByok: Number(row.is_byok ?? 0) === 1,
      durationMs: Number(row.duration_ms),
      ...(stopReason !== undefined ? { stopReason } : {}),
      continuationCount: Math.max(0, Number(row.continuation_count ?? 0) || 0),
      parentRunId: row.parent_run_id == null ? null : String(row.parent_run_id),
      errorCode: row.error_code == null ? null : String(row.error_code),
      errorMessage: row.error_message == null ? null : String(row.error_message),
      createdAt: Number(row.created_at),
      finishedAt: row.finished_at == null ? null : Number(row.finished_at),
    };
  });

  return {
    items,
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}

function formatLocalYmd(timestampMs: number): string {
  const d = new Date(timestampMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getAdminOverviewDbStats(
  db: DatabaseSync,
  now = Date.now(),
): {
  totals: AdminOverviewResponse['totals'];
  trend7d: AdminDailyTrendPoint[];
} {
  const nowDate = new Date(now);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startOf7d = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 6,
  ).getTime();

  const countSingle = (sql: string, ...args: SQLInputValue[]): number => {
    const row = db.prepare(sql).get(...args) as Row | undefined;
    return Number(row?.c ?? 0);
  };

  const sessions = countSingle('SELECT COUNT(*) AS c FROM sessions');
  const versions = countSingle('SELECT COUNT(*) AS c FROM versions');
  const runs = countSingle('SELECT COUNT(*) AS c FROM generation_runs');
  const runsToday = countSingle(
    'SELECT COUNT(*) AS c FROM generation_runs WHERE created_at >= ?',
    startOfToday,
  );
  const completedRuns = countSingle(
    "SELECT COUNT(*) AS c FROM generation_runs WHERE status = 'completed'",
  );
  const finishedRuns = countSingle(
    "SELECT COUNT(*) AS c FROM generation_runs WHERE status != 'running'",
  );
  const runSuccessRate =
    finishedRuns > 0 ? Math.round((completedRuns / finishedRuns) * 1000) / 1000 : 0;

  const activeShares = countSingle(
    "SELECT COUNT(*) AS c FROM shared_artifacts WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)",
    now,
  );
  const reportedShares = countSingle(
    "SELECT COUNT(*) AS c FROM shared_artifacts WHERE status = 'reported'",
  );
  const shareAggRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(view_count), 0) AS total_views,
         COALESCE(SUM(fork_count), 0) AS total_forks
       FROM shared_artifacts
       WHERE status != 'deleted'`,
    )
    .get() as Row | undefined;
  const totalShareViews = Number(shareAggRow?.total_views ?? 0);
  const totalShareForks = Number(shareAggRow?.total_forks ?? 0);

  const enabledSkills = countSingle('SELECT COUNT(*) AS c FROM skills WHERE enabled = 1');
  const enabledMcpServers = countSingle('SELECT COUNT(*) AS c FROM mcp_servers WHERE enabled = 1');
  const installedPlugins = countSingle('SELECT COUNT(*) AS c FROM installed_plugins');
  const attachmentsCount = countSingle('SELECT COUNT(*) AS c FROM message_attachments');
  const totalUsers = countSingle('SELECT COUNT(*) AS c FROM users');
  const activeUsers = countSingle("SELECT COUNT(*) AS c FROM users WHERE status = 'active'");
  const bannedUsers = countSingle("SELECT COUNT(*) AS c FROM users WHERE status = 'banned'");
  const todayTokenStats = getTodayTotalTokenStats(db, formatUtcYmd(now));

  const trendMap = new Map<string, AdminDailyTrendPoint>();
  const trend7d: AdminDailyTrendPoint[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const dayMs = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate() - offset,
    ).getTime();
    const ymd = formatLocalYmd(dayMs);
    const point: AdminDailyTrendPoint = {
      date: ymd,
      runs: 0,
      shares: 0,
      shareViews: 0,
    };
    trendMap.set(ymd, point);
    trend7d.push(point);
  }

  const runRows = db
    .prepare('SELECT created_at FROM generation_runs WHERE created_at >= ?')
    .all(startOf7d) as Row[];
  for (const row of runRows) {
    const bucket = trendMap.get(formatLocalYmd(Number(row.created_at)));
    if (bucket) {
      bucket.runs += 1;
    }
  }

  const shareRows = db
    .prepare('SELECT created_at FROM shared_artifacts WHERE created_at >= ?')
    .all(startOf7d) as Row[];
  for (const row of shareRows) {
    const bucket = trendMap.get(formatLocalYmd(Number(row.created_at)));
    if (bucket) {
      bucket.shares += 1;
    }
  }

  const viewRows = db
    .prepare(
      "SELECT created_at FROM share_events WHERE event_type = 'view' AND created_at >= ?",
    )
    .all(startOf7d) as Row[];
  for (const row of viewRows) {
    const bucket = trendMap.get(formatLocalYmd(Number(row.created_at)));
    if (bucket) {
      bucket.shareViews += 1;
    }
  }

  return {
    totals: {
      sessions,
      versions,
      runs,
      runsToday,
      runSuccessRate,
      activeShares,
      reportedShares,
      totalShareViews,
      totalShareForks,
      enabledSkills,
      enabledMcpServers,
      installedPlugins,
      attachmentsCount,
      totalUsers,
      activeUsers,
      bannedUsers,
      tokensToday: todayTokenStats.totalTokens,
      cachedTokensToday: todayTokenStats.cachedTokens,
    },
    trend7d,
  };
}
