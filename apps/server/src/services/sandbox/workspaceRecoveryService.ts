import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  getDefaultEntryFile,
  type AgentRunCheckpoint,
  type RecoverableWorkspaceSummary,
  type RecoverWorkspaceResponse,
  type Session,
} from '@snapbuild/shared';
import { withTransaction } from '../../db/index.js';
import {
  getSession,
  getVersionFiles,
  insertVersionFiles,
  parseCheckpointJson,
  serializeCheckpointBounded,
  sha256,
} from '../../db/repositories.js';
import { MAX_FILE_BYTES, sanitizeFilePath, validateVersionFiles } from '../../security/pathSanitizer.js';
import { AppError } from '../../utils/httpError.js';
import { getWorkspacesDir, isPathInsideDir } from '../../utils/paths.js';
import { isUntouchedPreMaterializedUiKitFile } from './workspaceTemplates.js';

const RECOVERY_SKIP_DIRS = new Set([
  'node_modules',
  '.vite',
  'dist',
  '.snapbuild',
  '__pycache__',
  '.venv',
  '.git',
]);

const RECOVERY_SKIP_FILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  '.env',
]);

// 脚手架自动生成的固定配置文件集合：仅有这些文件且无业务代码改动时不误报「存在可恢复代码」
const SCAFFOLD_BOILERPLATE_BASES = new Set([
  'package.json',
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'tsconfig.json',
  'index.html',
  'src/main.tsx',
  'src/main.jsx',
  'src/main.ts',
  'src/vite-env.d.ts',
  'src/index.css',
]);

function stripFrontendPrefix(relPath: string): string {
  return relPath.startsWith('frontend/') ? relPath.slice('frontend/'.length) : relPath;
}

function isUntouchedDefaultAppStub(relPath: string, content: string): boolean {
  const base = stripFrontendPrefix(relPath);
  if (base === 'src/App.tsx' || base === 'src/App.jsx') {
    return (
      content.includes('Workspace ready.</p>') &&
      content.length < 600 &&
      content.includes('export default function App()')
    );
  }
  if (base === 'src/App.vue') {
    return (
      content.includes('<script setup lang="ts">') &&
      content.includes('{{ title }}') &&
      content.length < 400
    );
  }
  if (base === 'index.html') {
    return (
      content.includes('<main><h1>') &&
      content.includes('</h1></main>') &&
      content.length < 1800
    );
  }
  return false;
}

function resolveExistingWorkspaceDir(sessionId: string): string | null {
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  if (!safeId) return null;
  const root = getWorkspacesDir();
  const dir = path.resolve(root, safeId);
  if (!isPathInsideDir(dir, root)) return null;
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  } catch {
    return null;
  }
  return null;
}

export interface CollectedWorkspaceTextFiles {
  files: Map<string, string>;
  latestMtimeMs: number | null;
}

/**
 * 采集指定会话磁盘工作区中的有效文本源码与配置：
 * - 严格排除 node_modules、.vite、dist、.snapbuild、__pycache__、.venv、.git、lockfile、.env* 与二进制文件；
 * - 保留磁盘 public/assets/ 与 public/__snap_asset__/ 静态媒体文件不动（不打包进文本快照，也不删除）。
 */
export function collectRecoverableWorkspaceFiles(sessionId: string): CollectedWorkspaceTextFiles {
  const workDir = resolveExistingWorkspaceDir(sessionId);
  const files = new Map<string, string>();
  let latestMtimeMs: number | null = null;
  if (!workDir) {
    return { files, latestMtimeMs };
  }

  const walk = (dir: string, relPrefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const lowerName = ent.name.toLowerCase();
      if (RECOVERY_SKIP_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;

      if (ent.isDirectory()) {
        // public/assets 与 public/__snap_asset__ 属于静态媒体资源目录，留驻磁盘供预览与导出使用
        const normRel = rel.replace(/\\/g, '/').toLowerCase();
        if (
          normRel === 'public/assets' ||
          normRel === 'frontend/public/assets' ||
          normRel === 'public/__snap_asset__' ||
          normRel === 'frontend/public/__snap_asset__'
        ) {
          continue;
        }
        walk(full, rel);
      } else if (ent.isFile()) {
        if (
          RECOVERY_SKIP_FILES.has(lowerName) ||
          /^\.env\.(?:local|development|production|test)(?:\.local)?$/i.test(lowerName)
        ) {
          continue;
        }
        let cleanRel: string;
        try {
          cleanRel = sanitizeFilePath(rel);
        } catch {
          continue;
        }
        try {
          const stat = fs.statSync(full);
          if (stat.size > MAX_FILE_BYTES) continue;
          const buf = fs.readFileSync(full);
          // 跳过二进制文件
          if (buf.includes(0)) continue;
          files.set(cleanRel, buf.toString('utf8'));
          if (latestMtimeMs === null || stat.mtimeMs > latestMtimeMs) {
            latestMtimeMs = Math.round(stat.mtimeMs);
          }
        } catch {
          // 忽略不可读文件
        }
      }
    }
  };

  walk(workDir, '');
  return { files, latestMtimeMs };
}

/**
 * 探测指定会话是否存在尚未入库的磁盘工作区有效代码改动，用于前端展示恢复入口并防止空脚手架误报。
 */
export function inspectRecoverableWorkspace(
  db: DatabaseSync,
  session: Session,
): RecoverableWorkspaceSummary {
  const { files, latestMtimeMs } = collectRecoverableWorkspaceFiles(session.id);
  if (files.size === 0) {
    return {
      hasRecoverableWorkspace: false,
      fileCount: 0,
      changedFileCount: 0,
      sampleFiles: [],
      updatedAt: null,
    };
  }

  const changedPaths: string[] = [];

  if (session.activeVersionId) {
    const dbFiles = getVersionFiles(db, session.activeVersionId);
    const dbHashByPath = new Map<string, string>();
    for (const f of dbFiles) {
      dbHashByPath.set(f.path, f.contentHash || sha256(f.content));
    }

    for (const [relPath, content] of files.entries()) {
      const existingHash = dbHashByPath.get(relPath);
      if (existingHash !== undefined) {
        if (sha256(content) !== existingHash) {
          changedPaths.push(relPath);
        }
      } else {
        const base = stripFrontendPrefix(relPath);
        // 跳过仅由预览初始化自动补齐的纯脚手架与未改动预物化 UI Kit 文件，避免把普通预览误判为未保存代码
        if (SCAFFOLD_BOILERPLATE_BASES.has(base)) {
          continue;
        }
        if (isUntouchedDefaultAppStub(relPath, content)) {
          continue;
        }
        if (isUntouchedPreMaterializedUiKitFile(relPath, content)) {
          continue;
        }
        changedPaths.push(relPath);
      }
    }
  } else {
    // 尚无任何已落库版本（latest_version_number === 0）：要求存在非默认占位的真实业务源码
    for (const [relPath, content] of files.entries()) {
      const base = stripFrontendPrefix(relPath);
      if (SCAFFOLD_BOILERPLATE_BASES.has(base)) {
        continue;
      }
      if (isUntouchedDefaultAppStub(relPath, content)) {
        continue;
      }
      if (isUntouchedPreMaterializedUiKitFile(relPath, content)) {
        continue;
      }
      changedPaths.push(relPath);
    }
  }

  changedPaths.sort((a, b) => a.localeCompare(b));
  return {
    hasRecoverableWorkspace: changedPaths.length > 0,
    fileCount: files.size,
    changedFileCount: changedPaths.length,
    sampleFiles: changedPaths.slice(0, 8),
    updatedAt: latestMtimeMs,
  };
}

function resolveRecoveredEntryFile(
  session: Session,
  filePaths: Set<string>,
): string {
  const stackDefault = getDefaultEntryFile(session.frontendStack, session.backendStack);
  if (filePaths.has(stackDefault)) {
    return stackDefault;
  }
  const preferred = Array.from(filePaths).find((p) =>
    /(?:^|\/)(?:App\.(?:tsx|jsx|ts|js|vue)|index\.html)$/i.test(p),
  );
  return preferred ?? Array.from(filePaths)[0] ?? stackDefault;
}

/**
 * 单个 SQLite 事务内将磁盘工作区源码原子恢复为新版本：
 * 1. 按 file_blobs（SHA-256 去重）+ version_files 规范落库；
 * 2. 新增 versions 记录（version_number = latest_version_number + 1, source = 'restore'）；
 * 3. 更新 sessions.active_version_id、latest_version_number、updated_at；
 * 4. 回填最近一条未落版的中断 run 与关联助手消息的 result_version_id（并更新断点 baseVersionId 便于直接续跑）。
 */
export function recoverWorkspaceSnapshotAtomic(
  db: DatabaseSync,
  params: {
    sessionId: string;
    ownerId?: string;
    strictOwnerMatch?: boolean;
  },
): RecoverWorkspaceResponse {
  const session = getSession(db, params.sessionId, params.ownerId, params.strictOwnerMatch);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或无访问权限');
  }

  const inspection = inspectRecoverableWorkspace(db, session);
  if (!inspection.hasRecoverableWorkspace) {
    throw new AppError(
      409,
      'WORKSPACE_NOTHING_TO_RECOVER',
      '当前磁盘工作区没有尚未入库的有效源码改动，无需恢复',
    );
  }

  const { files: diskFiles } = collectRecoverableWorkspaceFiles(session.id);
  const validatedFiles = validateVersionFiles(
    Array.from(diskFiles.entries()).map(([p, content]) => ({ path: p, content })),
  );
  const pathSet = new Set(validatedFiles.map((f) => f.path));
  const entryFile = resolveRecoveredEntryFile(session, pathSet);

  const txResult = withTransaction(db, () => {
    const freshSession = getSession(db, params.sessionId, params.ownerId, params.strictOwnerMatch);
    if (!freshSession) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    const now = Date.now();
    const versionId = crypto.randomUUID();
    const nextVersionNumber = freshSession.latestVersionNumber + 1;
    const title = freshSession.title?.trim() || '工作区恢复版本';
    const summary = `从磁盘工作区恢复未入库代码（共 ${validatedFiles.length} 个文件，含 ${inspection.changedFileCount} 处变更）`;

    // 查找最近一条中断且尚未落版的 run，方便回填 result_version_id 与续跑断点
    const interruptedRunRow = db
      .prepare(
        `SELECT id, message_id, checkpoint_json
         FROM generation_runs
         WHERE session_id = ?
           AND status IN ('aborted', 'error')
           AND result_version_id IS NULL
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(freshSession.id) as
      | { id?: string; message_id?: string | null; checkpoint_json?: string | null }
      | undefined;

    const recoveredRunId =
      typeof interruptedRunRow?.id === 'string' && interruptedRunRow.id
        ? interruptedRunRow.id
        : null;
    const triggerMessageId =
      typeof interruptedRunRow?.message_id === 'string' && interruptedRunRow.message_id
        ? interruptedRunRow.message_id
        : null;

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, 'restore', ?, ?, ?, ?, ?, ?)`,
    ).run(
      versionId,
      freshSession.id,
      nextVersionNumber,
      freshSession.activeVersionId,
      triggerMessageId,
      freshSession.frontendStack,
      freshSession.backendStack,
      entryFile,
      title,
      summary,
      now,
    );

    insertVersionFiles(db, versionId, validatedFiles);

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?,
           latest_version_number = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(versionId, nextVersionNumber, now, freshSession.id);

    if (recoveredRunId) {
      let nextCheckpointJson = interruptedRunRow?.checkpoint_json ?? null;
      const parsedCkpt = parseCheckpointJson(nextCheckpointJson);
      if (parsedCkpt) {
        const updatedCkpt: AgentRunCheckpoint = {
          ...parsedCkpt,
          baseVersionId: versionId,
          changedFiles: inspection.sampleFiles.length > 0 ? inspection.sampleFiles : parsedCkpt.changedFiles,
        };
        nextCheckpointJson = serializeCheckpointBounded(updatedCkpt);
      } else {
        // 即使进程突死前未写入 checkpoint，也基于最近一条用户提问补齐续跑断点，支持一键「基于当前代码继续生成」
        const lastUserMsg = db
          .prepare(
            `SELECT content FROM messages
             WHERE session_id = ? AND role = 'user'
             ORDER BY created_at DESC LIMIT 1`,
          )
          .get(freshSession.id) as { content?: string } | undefined;
        const promptText =
          typeof lastUserMsg?.content === 'string' && lastUserMsg.content.trim()
            ? lastUserMsg.content.trim().slice(0, 1500)
            : title;
        const fallbackCkpt: AgentRunCheckpoint = {
          version: 1,
          originalPrompt: promptText,
          baseVersionId: versionId,
          completedTasks: [],
          remainingTasks: [],
          lastVerifyOk: null,
          lastVerifyErrors: [],
          changedFiles: inspection.sampleFiles,
          continuationDepth: 0,
        };
        nextCheckpointJson = serializeCheckpointBounded(fallbackCkpt);
      }

      db.prepare(
        `UPDATE generation_runs
         SET result_version_id = ?,
             checkpoint_json = ?
         WHERE id = ?`,
      ).run(versionId, nextCheckpointJson, recoveredRunId);
    }

    if (triggerMessageId) {
      db.prepare(
        `UPDATE messages
         SET result_version_id = COALESCE(result_version_id, ?)
         WHERE id = ?`,
      ).run(versionId, triggerMessageId);
    }

    const updatedSession = getSession(db, freshSession.id)!;
    const versionRow = db.prepare('SELECT * FROM versions WHERE id = ?').get(versionId) as Record<
      string,
      unknown
    >;
    const version = {
      id: String(versionRow.id),
      sessionId: String(versionRow.session_id),
      versionNumber: Number(versionRow.version_number),
      parentVersionId:
        versionRow.parent_version_id == null ? null : String(versionRow.parent_version_id),
      triggerMessageId:
        versionRow.trigger_message_id == null ? null : String(versionRow.trigger_message_id),
      source: String(versionRow.source) as 'restore',
      frontendStack: String(versionRow.frontend_stack) as Session['frontendStack'],
      backendStack: String(versionRow.backend_stack) as Session['backendStack'],
      entryFile: String(versionRow.entry_file),
      title: String(versionRow.title),
      summary: String(versionRow.summary),
      createdAt: Number(versionRow.created_at),
    };
    const versionFiles = getVersionFiles(db, versionId);

    return {
      session: updatedSession,
      version,
      files: versionFiles,
      recoveredRunId,
    };
  });

  const postInspection = inspectRecoverableWorkspace(db, txResult.session);
  return {
    ...txResult,
    recoverableWorkspace: postInspection,
  };
}
