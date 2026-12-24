import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '../../utils/httpError.js';
import { getWorkspacesDir, isPathInsideDir } from '../../utils/paths.js';

const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const MAX_ENV_VARS = 60;
const MAX_ENV_VALUE_LEN = 2000;
const DEFAULT_WORKSPACE_TTL_HOURS = 72;
const DEFAULT_WORKSPACE_DISK_CAP_MB = 4096;

export interface WorkspaceEnvEntry {
  key: string;
  value: string;
}

export interface WorkspaceSqliteDbInfo {
  relativePath: string;
  sizeBytes: number;
  tables: Array<{ name: string; rowCount: number }>;
}

export interface WorkspaceSqliteTablePreview {
  relativePath: string;
  tableName: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  totalRows: number;
}

export interface WorkspacesDiskSummary {
  totalBytes: number;
  workspaceCount: number;
  entries: Array<{
    sessionId: string;
    sizeBytes: number;
    mtimeMs: number;
  }>;
}

export function parseDotEnvContent(raw: string): WorkspaceEnvEntry[] {
  const map = new Map<string, string>();
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!ENV_KEY_RE.test(key)) continue;
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
    }
    map.set(key, val);
  }
  return Array.from(map.entries()).map(([key, value]) => ({ key, value }));
}

export function serializeDotEnvEntries(entries: WorkspaceEnvEntry[]): string {
  const lines: string[] = ['# SnapBuild 会话工作区本地环境变量（严禁随 ZIP/GitHub 导出）'];
  for (const { key, value } of entries) {
    const needsQuote = /[\s#"'\r\n]/.test(value);
    const formatted = needsQuote
      ? `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`
      : value;
    lines.push(`${key}=${formatted}`);
  }
  return `${lines.join('\n')}\n`;
}

function resolveWorkspaceDirSafe(sessionId: string): string {
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  if (!safeId) throw new AppError(400, 'INVALID_SESSION_ID', '无效的会话 ID');
  const root = getWorkspacesDir();
  const dir = path.resolve(root, safeId);
  if (!isPathInsideDir(dir, root)) {
    throw new AppError(400, 'INVALID_SESSION_ID', '工作区路径越界');
  }
  return dir;
}

export function readWorkspaceEnvVars(sessionId: string): WorkspaceEnvEntry[] {
  const workDir = resolveWorkspaceDirSafe(sessionId);
  const envFile = path.join(workDir, '.env');
  if (!fs.existsSync(envFile)) return [];
  try {
    return parseDotEnvContent(fs.readFileSync(envFile, 'utf8'));
  } catch {
    return [];
  }
}

export function readWorkspaceEnvRecord(workDir: string): Record<string, string> {
  const envFile = path.join(workDir, '.env');
  if (!fs.existsSync(envFile)) return {};
  try {
    const entries = parseDotEnvContent(fs.readFileSync(envFile, 'utf8'));
    const out: Record<string, string> = {};
    for (const { key, value } of entries) {
      out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeWorkspaceEnvVars(
  sessionId: string,
  rawEntries: WorkspaceEnvEntry[],
): WorkspaceEnvEntry[] {
  if (!Array.isArray(rawEntries)) {
    throw new AppError(400, 'INVALID_ENV_VARS', '环境变量必须为数组');
  }
  if (rawEntries.length > MAX_ENV_VARS) {
    throw new AppError(400, 'TOO_MANY_ENV_VARS', `单个会话最多配置 ${MAX_ENV_VARS} 个环境变量`);
  }
  const dedup = new Map<string, string>();
  for (const item of rawEntries) {
    const key = typeof item?.key === 'string' ? item.key.trim().toUpperCase() : '';
    const value = typeof item?.value === 'string' ? item.value : '';
    if (!ENV_KEY_RE.test(key)) {
      throw new AppError(400, 'INVALID_ENV_KEY', `环境变量键名非法：${key || '(空)'}（仅允许大写字母、数字与下划线）`);
    }
    if (value.length > MAX_ENV_VALUE_LEN) {
      throw new AppError(400, 'ENV_VALUE_TOO_LONG', `环境变量 ${key} 长度超过 ${MAX_ENV_VALUE_LEN} 字符上限`);
    }
    dedup.set(key, value);
  }
  const normalized = Array.from(dedup.entries()).map(([key, value]) => ({ key, value }));
  const workDir = resolveWorkspaceDirSafe(sessionId);
  fs.mkdirSync(workDir, { recursive: true });
  const envPath = path.join(workDir, '.env');
  const backendDir = path.join(workDir, 'backend');
  const content = serializeDotEnvEntries(normalized);
  fs.writeFileSync(envPath, content, 'utf8');
  // 全栈工程后端常以 backend/ 为 cwd，同步写入 backend/.env 方便 dotenv / FastAPI / Go 直接读取
  if (fs.existsSync(backendDir) && fs.statSync(backendDir).isDirectory()) {
    fs.writeFileSync(path.join(backendDir, '.env'), content, 'utf8');
  }
  return normalized;
}

const SQLITE_SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.vite', '.snapbuild', '__pycache__']);
const SQLITE_EXTS = new Set(['.db', '.sqlite', '.sqlite3']);

function findSqliteFilesInWorkspace(workDir: string): Array<{ rel: string; abs: string; sizeBytes: number }> {
  if (!fs.existsSync(workDir)) return [];
  const found: Array<{ rel: string; abs: string; sizeBytes: number }> = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > 4 || found.length >= 10) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const abs = path.join(dir, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (SQLITE_SKIP_DIRS.has(ent.name)) continue;
        walk(abs, rel, depth + 1);
      } else if (ent.isFile() && SQLITE_EXTS.has(path.extname(ent.name).toLowerCase())) {
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 0 && stat.size <= 64 * 1024 * 1024) {
            found.push({ rel, abs, sizeBytes: stat.size });
          }
        } catch {
          // ignore
        }
      }
    }
  };
  walk(workDir, '', 0);
  return found;
}

export function listWorkspaceSqliteDatabases(sessionId: string): WorkspaceSqliteDbInfo[] {
  const workDir = resolveWorkspaceDirSafe(sessionId);
  const files = findSqliteFilesInWorkspace(workDir);
  const result: WorkspaceSqliteDbInfo[] = [];

  for (const file of files) {
    let conn: DatabaseSync | null = null;
    try {
      conn = new DatabaseSync(file.abs, { readOnly: true });
      const tableRows = conn
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC LIMIT 40`,
        )
        .all() as Array<{ name?: string }>;
      const tables: Array<{ name: string; rowCount: number }> = [];
      for (const row of tableRows) {
        const name = typeof row.name === 'string' ? row.name : '';
        if (!name || !/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) continue;
        try {
          const escaped = name.replace(/"/g, '""');
          const countRow = conn.prepare(`SELECT COUNT(*) AS cnt FROM "${escaped}"`).get() as
            | { cnt?: number }
            | undefined;
          tables.push({ name, rowCount: Number(countRow?.cnt ?? 0) });
        } catch {
          tables.push({ name, rowCount: 0 });
        }
      }
      result.push({
        relativePath: file.rel,
        sizeBytes: file.sizeBytes,
        tables,
      });
    } catch {
      // 跳过非 SQLite 或损坏文件
    } finally {
      try {
        conn?.close();
      } catch {
        // ignore
      }
    }
  }
  return result;
}

export function queryWorkspaceSqliteTable(
  sessionId: string,
  dbRelPath: string,
  tableName: string,
  limit = 50,
): WorkspaceSqliteTablePreview {
  const workDir = resolveWorkspaceDirSafe(sessionId);
  const cleanRel = dbRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!SQLITE_EXTS.has(path.extname(cleanRel).toLowerCase())) {
    throw new AppError(400, 'INVALID_DB_FILE', '仅允许查看 .db / .sqlite / .sqlite3 数据库文件');
  }
  const absPath = path.resolve(workDir, cleanRel);
  if (!isPathInsideDir(absPath, workDir) || !fs.existsSync(absPath)) {
    throw new AppError(404, 'DB_FILE_NOT_FOUND', '指定的数据库文件不存在');
  }
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(tableName)) {
    throw new AppError(400, 'INVALID_TABLE_NAME', '数据表名非法');
  }

  const clampedLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const conn = new DatabaseSync(absPath, { readOnly: true });
  try {
    const exists = conn
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(tableName) as { name?: string } | undefined;
    if (!exists?.name) {
      throw new AppError(404, 'TABLE_NOT_FOUND', `数据表不存在：${tableName}`);
    }
    const escaped = tableName.replace(/"/g, '""');
    const totalRow = conn.prepare(`SELECT COUNT(*) AS cnt FROM "${escaped}"`).get() as
      | { cnt?: number }
      | undefined;
    const colRows = conn.prepare(`PRAGMA table_info("${escaped}")`).all() as Array<{
      name?: string;
    }>;
    const columns = colRows
      .map((c) => (typeof c.name === 'string' ? c.name : ''))
      .filter(Boolean);
    const rawRows = conn
      .prepare(`SELECT * FROM "${escaped}" LIMIT ?`)
      .all(clampedLimit) as Array<Record<string, unknown>>;

    const rows = rawRows.map((row) => {
      const safeRow: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
          safeRow[k] = `<BLOB ${v.byteLength}B>`;
        } else if (typeof v === 'string' && v.length > 400) {
          safeRow[k] = `${v.slice(0, 400)}…`;
        } else {
          safeRow[k] = v;
        }
      }
      return safeRow;
    });

    return {
      relativePath: cleanRel,
      tableName,
      columns,
      rows,
      totalRows: Number(totalRow?.cnt ?? rows.length),
    };
  } finally {
    try {
      conn.close();
    } catch {
      // ignore
    }
  }
}

function measureDirBytesSafe(dirPath: string, depth = 0): number {
  if (depth > 8) return 0;
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      total += measureDirBytesSafe(full, depth + 1);
    } else if (ent.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore
      }
    }
  }
  return total;
}

export function getWorkspacesDiskSummary(): WorkspacesDiskSummary {
  const root = getWorkspacesDir();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { totalBytes: 0, workspaceCount: 0, entries: [] };
  }
  const items: Array<{ sessionId: string; sizeBytes: number; mtimeMs: number }> = [];
  let totalBytes = 0;
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const full = path.join(root, ent.name);
    try {
      const stat = fs.statSync(full);
      const sizeBytes = measureDirBytesSafe(full);
      totalBytes += sizeBytes;
      items.push({ sessionId: ent.name, sizeBytes, mtimeMs: stat.mtimeMs });
    } catch {
      // ignore
    }
  }
  items.sort((a, b) => b.sizeBytes - a.sizeBytes);
  return { totalBytes, workspaceCount: items.length, entries: items };
}

/**
 * 清理过期或超出磁盘配额上限的闲置磁盘工作区（跳过正在运行中的活跃工作区，安全保留历史数据库版本快照）。
 */
export function pruneStaleWorkspacesOnDisk(options: {
  activeSessionIds: ReadonlySet<string>;
  ttlHours?: number;
  maxDiskMb?: number;
}): {
  removedCount: number;
  freedBytes: number;
  remainingCount: number;
  remainingTotalBytes: number;
} {
  const envTtl = Number(process.env.SNAPBUILD_WORKSPACE_TTL_HOURS ?? DEFAULT_WORKSPACE_TTL_HOURS);
  const envMaxMb = Number(
    process.env.SNAPBUILD_MAX_WORKSPACES_DISK_MB ?? DEFAULT_WORKSPACE_DISK_CAP_MB,
  );
  const ttlMs = Math.max(1, options.ttlHours ?? (Number.isFinite(envTtl) ? envTtl : DEFAULT_WORKSPACE_TTL_HOURS)) * 3600_000;
  const maxBytes = Math.max(128, options.maxDiskMb ?? (Number.isFinite(envMaxMb) ? envMaxMb : DEFAULT_WORKSPACE_DISK_CAP_MB)) * 1024 * 1024;

  const summary = getWorkspacesDiskSummary();
  const root = getWorkspacesDir();
  const now = Date.now();
  let removedCount = 0;
  let freedBytes = 0;
  let remainingBytes = summary.totalBytes;

  // 优先按最久未修改顺序清理：1) 超过 TTL 的非活跃目录；2) 若总磁盘仍超上限继续淘汰最旧闲置目录
  const byOldest = [...summary.entries].sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const item of byOldest) {
    if (options.activeSessionIds.has(item.sessionId)) continue;
    const isExpired = now - item.mtimeMs > ttlMs;
    const overQuota = remainingBytes > maxBytes;
    if (!isExpired && !overQuota) continue;
    const dirPath = path.join(root, item.sessionId);
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      removedCount += 1;
      freedBytes += item.sizeBytes;
      remainingBytes = Math.max(0, remainingBytes - item.sizeBytes);
    } catch {
      // ignore
    }
  }
  return {
    removedCount,
    freedBytes,
    remainingCount: Math.max(0, summary.workspaceCount - removedCount),
    remainingTotalBytes: remainingBytes,
  };
}
