import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  getDefaultEntryFile,
  getLanguageFromPath,
  type AgentMode,
  type BackendStack,
  type FrontendStack,
  type GenerationRun,
  type Message,
  type MessageStatus,
  type Session,
  type SessionSummary,
  type TokenUsage,
  type Version,
  type VersionFile,
} from '@snapbuild/shared';
import { AppError } from '../../utils/httpError.js';
import { sanitizeFilePath, validateVersionFiles } from '../../security/pathSanitizer.js';
import { withTransaction } from '../index.js';
import {
  type Row,
  shouldUseStrictOwnerMatch,
  sha256,
  mapSessionRow,
  mapSessionSummaryRow,
  mapVersionRow,
  mapVersionFileRow,
  mapMessageRow,
  mapGenerationRunRow,
} from './shared.js';
import {
  listAttachmentsByMessageIds,
} from './attachmentsRepo.js';

// ========================= Sessions & Versions =========================

export function listSessions(
  db: DatabaseSync,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): SessionSummary[] {
  const rows = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? (db
          .prepare(
            `SELECT s.*, v.version_number AS active_version_number
             FROM sessions s
             LEFT JOIN versions v ON s.active_version_id = v.id
             WHERE s.owner_id = ?
             ORDER BY s.updated_at DESC`,
          )
          .all(ownerId) as Row[])
      : (db
          .prepare(
            `SELECT s.*, v.version_number AS active_version_number
             FROM sessions s
             LEFT JOIN versions v ON s.active_version_id = v.id
             WHERE s.owner_id IS NULL OR s.owner_id = ?
             ORDER BY s.updated_at DESC`,
          )
          .all(ownerId) as Row[])
    : (db
        .prepare(
          `SELECT s.*, v.version_number AS active_version_number
           FROM sessions s
           LEFT JOIN versions v ON s.active_version_id = v.id
           ORDER BY s.updated_at DESC`,
        )
        .all() as Row[]);
  return rows.map(mapSessionSummaryRow);
}

export function getSession(
  db: DatabaseSync,
  sessionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): Session | null {
  const row = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? (db
          .prepare('SELECT * FROM sessions WHERE id = ? AND owner_id = ?')
          .get(sessionId, ownerId) as Row | undefined)
      : (db
          .prepare(
            'SELECT * FROM sessions WHERE id = ? AND (owner_id IS NULL OR owner_id = ?)',
          )
          .get(sessionId, ownerId) as Row | undefined)
    : (db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as Row | undefined);
  return row ? mapSessionRow(row) : null;
}

export function createSession(
  db: DatabaseSync,
  input: {
    title?: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    providerId?: string | null;
    modelName?: string | null;
    ownerId?: string | null;
    forkedFromShareId?: string | null;
  },
): Session {
  const now = Date.now();
  const id = crypto.randomUUID();
  const title = input.title?.trim() || '未命名项目';

  db.prepare(
    `INSERT INTO sessions (
      id, title, frontend_stack, backend_stack,
      active_version_id, latest_version_number,
      provider_id, model_name, owner_id, forked_from_share_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    title,
    input.frontendStack,
    input.backendStack,
    input.providerId ?? null,
    input.modelName ?? null,
    input.ownerId ?? null,
    input.forkedFromShareId ?? null,
    now,
    now,
  );

  return getSession(db, id)!;
}

export function updateSession(
  db: DatabaseSync,
  sessionId: string,
  patch: {
    title?: string;
    frontendStack?: FrontendStack;
    backendStack?: BackendStack;
    providerId?: string | null;
    modelName?: string | null;
  },
  ownerId?: string,
  strictOwnerMatch?: boolean,
): Session | null {
  const existing = getSession(db, sessionId, ownerId, strictOwnerMatch);
  if (!existing) {
    return null;
  }

  const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const nextFrontend = patch.frontendStack ?? existing.frontendStack;
  const nextBackend = patch.backendStack ?? existing.backendStack;
  const nextProviderId = patch.providerId !== undefined ? patch.providerId : existing.providerId;
  const nextModelName = patch.modelName !== undefined ? patch.modelName : existing.modelName;
  const now = Date.now();

  db.prepare(
    `UPDATE sessions
     SET title = ?, frontend_stack = ?, backend_stack = ?,
         provider_id = ?, model_name = ?, updated_at = ?
     WHERE id = ?`,
  ).run(nextTitle, nextFrontend, nextBackend, nextProviderId, nextModelName, now, sessionId);

  return getSession(db, sessionId);
}

export function deleteSession(
  db: DatabaseSync,
  sessionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): boolean {
  const res = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? db.prepare('DELETE FROM sessions WHERE id = ? AND owner_id = ?').run(sessionId, ownerId)
      : db
          .prepare('DELETE FROM sessions WHERE id = ? AND (owner_id IS NULL OR owner_id = ?)')
          .run(sessionId, ownerId)
    : db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  return Number(res.changes) > 0;
}

export function listVersions(db: DatabaseSync, sessionId: string): Version[] {
  const rows = db
    .prepare('SELECT * FROM versions WHERE session_id = ? ORDER BY version_number DESC')
    .all(sessionId) as Row[];
  return rows.map(mapVersionRow);
}

export function getVersion(
  db: DatabaseSync,
  sessionId: string,
  versionId: string,
): Version | null {
  const row = db
    .prepare('SELECT * FROM versions WHERE id = ? AND session_id = ?')
    .get(versionId, sessionId) as Row | undefined;
  return row ? mapVersionRow(row) : null;
}

export function getVersionFiles(db: DatabaseSync, versionId: string): VersionFile[] {
  const rows = db
    .prepare(
      `SELECT
         vf.id,
         vf.version_id,
         vf.path,
         CASE WHEN vf.blob_hash IS NOT NULL THEN COALESCE(fb.content, vf.content) ELSE vf.content END AS content,
         vf.language,
         vf.content_hash
       FROM version_files vf
       LEFT JOIN file_blobs fb ON fb.content_hash = vf.blob_hash
       WHERE vf.version_id = ?
       ORDER BY vf.path ASC`,
    )
    .all(versionId) as Row[];
  return rows.map(mapVersionFileRow);
}

/**
 * 清理已无任何 version_files 引用的孤儿 file_blobs 内容块，在写事务内配合外键约束避免误删活跃引用。
 */
export function deleteOrphanFileBlobs(db: DatabaseSync, minAgeMs = 10 * 60 * 1000): number {
  const cutoff = Date.now() - Math.max(0, minAgeMs);
  return withTransaction(db, () => {
    const res = db
      .prepare(
        `DELETE FROM file_blobs
         WHERE created_at <= ?
           AND NOT EXISTS (
             SELECT 1 FROM version_files vf WHERE vf.blob_hash = file_blobs.content_hash
           )`,
      )
      .run(cutoff);
    return Number(res.changes);
  });
}

export function listMessages(db: DatabaseSync, sessionId: string): Message[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(sessionId) as Row[];
  const messages = rows.map(mapMessageRow);
  if (messages.length === 0) {
    return messages;
  }

  const attachmentsMap = listAttachmentsByMessageIds(
    db,
    messages.map((m) => m.id),
  );
  for (const msg of messages) {
    const list = attachmentsMap.get(msg.id);
    if (list && list.length > 0) {
      msg.attachments = list;
    }
  }
  return messages;
}

export function createGenerationMessagesAtomic(
  db: DatabaseSync,
  input: {
    sessionId: string;
    userPrompt: string;
    baseVersionId: string | null;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    providerId: string;
    modelName: string;
    autoTitle?: string;
    runId?: string | null;
    mode?: AgentMode;
    activeSkills?: string[];
    attachmentIds?: string[];
    ownerId?: string;
    strictOwnerMatch?: boolean;
    isByok?: boolean;
    parentRunId?: string | null;
  },
): { userMessage: Message; assistantMessage: Message; run: GenerationRun | null } {
  return withTransaction(db, () => {
    const now = Date.now();
    const userMsgId = crypto.randomUUID();
    const assistantMsgId = crypto.randomUUID();
    const runId = input.runId ?? null;

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'user', ?, ?, NULL, NULL, 'completed', NULL, NULL, ?)`,
    ).run(userMsgId, input.sessionId, input.userPrompt, input.baseVersionId, now);

    if (input.attachmentIds && input.attachmentIds.length > 0) {
      const bindStmt = input.ownerId
        ? shouldUseStrictOwnerMatch(db, input.ownerId, input.strictOwnerMatch)
          ? db.prepare(
              `UPDATE message_attachments
               SET session_id = ?, message_id = ?
               WHERE id = ?
                 AND message_id IS NULL
                 AND (session_id IS NULL OR session_id = ?)
                 AND owner_id = ?`,
            )
          : db.prepare(
              `UPDATE message_attachments
               SET session_id = ?, message_id = ?
               WHERE id = ?
                 AND message_id IS NULL
                 AND (session_id IS NULL OR session_id = ?)
                 AND (owner_id IS NULL OR owner_id = ?)`,
            )
        : db.prepare(
            `UPDATE message_attachments
             SET session_id = ?, message_id = ?
             WHERE id = ?
               AND message_id IS NULL
               AND (session_id IS NULL OR session_id = ?)`,
          );

      for (const attId of input.attachmentIds) {
        const res = input.ownerId
          ? bindStmt.run(input.sessionId, userMsgId, attId, input.sessionId, input.ownerId)
          : bindStmt.run(input.sessionId, userMsgId, attId, input.sessionId);
        if (Number(res.changes) !== 1) {
          throw new AppError(
            400,
            'INVALID_ATTACHMENT',
            `附件 ${attId} 不存在、归属其他会话或已绑定到其他消息`,
          );
        }
      }
    }

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'assistant', '', ?, NULL, ?, 'streaming', NULL, NULL, ?)`,
    ).run(assistantMsgId, input.sessionId, input.baseVersionId, runId, now + 1);

    let createdRun: GenerationRun | null = null;
    if (runId) {
      db.prepare(
        `INSERT INTO generation_runs (
          id, session_id, message_id, base_version_id, result_version_id,
          mode, provider_id, model_name, active_skills_json,
          status, step_count, tool_call_count, input_tokens, output_tokens,
          cached_input_tokens, is_byok,
          duration_ms, stop_reason, continuation_count, parent_run_id, checkpoint_json,
          error_code, error_message, created_at, finished_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 'running', 0, 0, 0, 0, 0, ?, 0, NULL, 0, ?, NULL, NULL, NULL, ?, NULL)`,
      ).run(
        runId,
        input.sessionId,
        assistantMsgId,
        input.baseVersionId,
        input.mode ?? 'agent',
        input.providerId,
        input.modelName,
        JSON.stringify(input.activeSkills ?? []),
        input.isByok ? 1 : 0,
        input.parentRunId ?? null,
        now,
      );
      const runRow = db.prepare('SELECT * FROM generation_runs WHERE id = ?').get(runId) as Row;
      createdRun = mapGenerationRunRow(runRow);
    }

    // 仅更新技术栈与活跃时间，不覆盖 sessions.provider_id / model_name，避免锁死全局模型切换
    if (input.autoTitle) {
      db.prepare(
        `UPDATE sessions
         SET title = ?, frontend_stack = ?, backend_stack = ?, updated_at = ?
         WHERE id = ?`,
      ).run(input.autoTitle, input.frontendStack, input.backendStack, now, input.sessionId);
    } else {
      db.prepare(
        `UPDATE sessions
         SET frontend_stack = ?, backend_stack = ?, updated_at = ?
         WHERE id = ?`,
      ).run(input.frontendStack, input.backendStack, now, input.sessionId);
    }

    const userRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(userMsgId) as Row;
    const assistantRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(assistantMsgId) as Row;
    const userMessage = mapMessageRow(userRow);
    if (input.attachmentIds && input.attachmentIds.length > 0) {
      const bound = listAttachmentsByMessageIds(db, [userMsgId]).get(userMsgId);
      if (bound && bound.length > 0) {
        userMessage.attachments = bound;
      }
    }

    return {
      userMessage,
      assistantMessage: mapMessageRow(assistantRow),
      run: createdRun,
    };
  });
}

export function updateMessageStatus(
  db: DatabaseSync,
  messageId: string,
  patch: {
    content?: string;
    status: MessageStatus;
    resultVersionId?: string | null;
    errorMessage?: string | null;
    tokenUsage?: TokenUsage | null;
  },
): void {
  const tokenUsageJson = patch.tokenUsage ? JSON.stringify(patch.tokenUsage) : null;
  db.prepare(
    `UPDATE messages
     SET content = COALESCE(?, content),
         status = ?,
         result_version_id = COALESCE(?, result_version_id),
         error_message = ?,
         token_usage = COALESCE(?, token_usage)
     WHERE id = ?`,
  ).run(
    patch.content ?? null,
    patch.status,
    patch.resultVersionId ?? null,
    patch.errorMessage ?? null,
    tokenUsageJson,
    messageId,
  );
}

export function insertVersionFiles(
  db: DatabaseSync,
  versionId: string,
  files: Array<{ path: string; content: string }>,
): VersionFile[] {
  const now = Date.now();
  const insertBlobStmt = db.prepare(
    `INSERT INTO file_blobs (content_hash, content, byte_size, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(content_hash) DO UPDATE SET created_at = excluded.created_at`,
  );
  const stmt = db.prepare(
    `INSERT INTO version_files (id, version_id, path, content, language, content_hash, blob_hash)
     VALUES (?, ?, ?, '', ?, ?, ?)`,
  );

  const inserted: VersionFile[] = [];
  for (const file of files) {
    const id = crypto.randomUUID();
    const language = getLanguageFromPath(file.path);
    const contentHash = sha256(file.content);
    const byteSize = Buffer.byteLength(file.content, 'utf8');
    insertBlobStmt.run(contentHash, file.content, byteSize, now);
    stmt.run(id, versionId, file.path, language, contentHash, contentHash);
    inserted.push({
      id,
      versionId,
      path: file.path,
      content: file.content,
      language,
      contentHash,
    });
  }
  return inserted;
}

export function createAiVersionAtomic(
  db: DatabaseSync,
  input: {
    sessionId: string;
    parentVersionId: string | null;
    triggerMessageId: string;
    assistantContent: string;
    tokenUsage: TokenUsage | null;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile: string;
    title: string;
    summary: string;
    files: Array<{ path: string; content: string }>;
    providerId: string;
    modelName: string;
  },
): { session: Session; version: Version; files: VersionFile[] } {
  const validatedFiles = validateVersionFiles(input.files);

  return withTransaction(db, () => {
    const session = getSession(db, input.sessionId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或已被删除');
    }

    const now = Date.now();
    const versionId = crypto.randomUUID();
    const nextVersionNumber = session.latestVersionNumber + 1;

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?, ?, ?)`,
    ).run(
      versionId,
      input.sessionId,
      nextVersionNumber,
      input.parentVersionId,
      input.triggerMessageId,
      input.frontendStack,
      input.backendStack,
      input.entryFile,
      input.title,
      input.summary,
      now,
    );

    const files = insertVersionFiles(db, versionId, validatedFiles);

    const tokenUsageJson = input.tokenUsage ? JSON.stringify(input.tokenUsage) : null;
    db.prepare(
      `UPDATE messages
       SET content = ?, status = 'completed', result_version_id = ?, error_message = NULL, token_usage = ?
       WHERE id = ?`,
    ).run(input.assistantContent, versionId, tokenUsageJson, input.triggerMessageId);

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?, latest_version_number = ?,
           frontend_stack = ?, backend_stack = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      versionId,
      nextVersionNumber,
      input.frontendStack,
      input.backendStack,
      now,
      input.sessionId,
    );

    const updatedSession = getSession(db, input.sessionId)!;
    const createdVersion = getVersion(db, input.sessionId, versionId)!;
    return { session: updatedSession, version: createdVersion, files };
  });
}

/**
 * 非破坏性版本回退：在单个 SQLite 事务内复制目标版本全量文件为新版本号，
 * 写入 system 恢复记录并同步更新会话的 active_version_id 与技术栈。
 */
export function restoreVersionAtomic(
  db: DatabaseSync,
  sessionId: string,
  targetVersionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): { session: Session; version: Version; files: VersionFile[]; systemMessage: Message } {
  return withTransaction(db, () => {
    const session = getSession(db, sessionId, ownerId, strictOwnerMatch);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    const targetVersion = getVersion(db, sessionId, targetVersionId);
    if (!targetVersion) {
      throw new AppError(404, 'VERSION_NOT_FOUND', '目标版本不存在');
    }

    const sourceFiles = getVersionFiles(db, targetVersion.id);
    if (sourceFiles.length === 0) {
      throw new AppError(400, 'EMPTY_VERSION_FILES', '目标版本没有可恢复的文件');
    }

    const now = Date.now();
    const newVersionId = crypto.randomUUID();
    const systemMsgId = crypto.randomUUID();
    const nextVersionNumber = session.latestVersionNumber + 1;
    const systemContent = `已从版本 v${targetVersion.versionNumber} 非破坏性恢复，生成新版本 v${nextVersionNumber}。`;

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, 'restore', ?, ?, ?, ?, ?, ?)`,
    ).run(
      newVersionId,
      sessionId,
      nextVersionNumber,
      targetVersion.id,
      systemMsgId,
      targetVersion.frontendStack,
      targetVersion.backendStack,
      targetVersion.entryFile,
      targetVersion.title,
      `恢复自 v${targetVersion.versionNumber}`,
      now,
    );

    const copiedFiles = insertVersionFiles(
      db,
      newVersionId,
      sourceFiles.map((f) => ({ path: f.path, content: f.content })),
    );

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'system', ?, ?, ?, NULL, 'completed', NULL, NULL, ?)`,
    ).run(systemMsgId, sessionId, systemContent, session.activeVersionId, newVersionId, now);

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?, latest_version_number = ?,
           frontend_stack = ?, backend_stack = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      newVersionId,
      nextVersionNumber,
      targetVersion.frontendStack,
      targetVersion.backendStack,
      now,
      sessionId,
    );

    const updatedSession = getSession(db, sessionId)!;
    const newVersion = getVersion(db, sessionId, newVersionId)!;
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(systemMsgId) as Row;

    return {
      session: updatedSession,
      version: newVersion,
      files: copiedFiles,
      systemMessage: mapMessageRow(msgRow),
    };
  });
}

export function saveManualVersionAtomic(
  db: DatabaseSync,
  sessionId: string,
  input: {
    parentVersionId: string | null;
    files: Array<{ path: string; content: string }>;
    entryFile?: string;
    title?: string;
    summary?: string;
  },
  ownerId?: string,
  strictOwnerMatch?: boolean,
): { session: Session; version: Version; files: VersionFile[]; systemMessage: Message } {
  const validatedFiles = validateVersionFiles(input.files);

  return withTransaction(db, () => {
    const session = getSession(db, sessionId, ownerId, strictOwnerMatch);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    let parentVersion: Version | null = null;
    if (input.parentVersionId) {
      parentVersion = getVersion(db, sessionId, input.parentVersionId);
      if (!parentVersion) {
        throw new AppError(404, 'VERSION_NOT_FOUND', '指定的父版本不存在');
      }
    }

    const parentFiles = parentVersion ? getVersionFiles(db, parentVersion.id) : [];
    const oldMap = new Map<string, string>(parentFiles.map((f) => [f.path, f.content]));
    const newMap = new Map<string, string>(validatedFiles.map((f) => [f.path, f.content]));
    const addedPaths: string[] = [];
    const modifiedPaths: string[] = [];
    const deletedPaths: string[] = [];
    for (const [p, content] of newMap.entries()) {
      if (!oldMap.has(p)) {
        addedPaths.push(p);
      } else if (oldMap.get(p) !== content) {
        modifiedPaths.push(p);
      }
    }
    for (const p of oldMap.keys()) {
      if (!newMap.has(p)) {
        deletedPaths.push(p);
      }
    }

    const frontendStack = parentVersion?.frontendStack ?? session.frontendStack;
    const backendStack = parentVersion?.backendStack ?? session.backendStack;
    const filePaths = new Set(validatedFiles.map((f) => f.path));

    let entryFile = getDefaultEntryFile(frontendStack, backendStack);
    if (input.entryFile) {
      const candidate = sanitizeFilePath(input.entryFile);
      if (filePaths.has(candidate)) {
        entryFile = candidate;
      }
    } else if (parentVersion && filePaths.has(parentVersion.entryFile)) {
      entryFile = parentVersion.entryFile;
    }

    if (!filePaths.has(entryFile)) {
      entryFile = validatedFiles[0].path;
    }

    const now = Date.now();
    const newVersionId = crypto.randomUUID();
    const systemMsgId = crypto.randomUUID();
    const nextVersionNumber = session.latestVersionNumber + 1;
    const title = input.title?.trim() || parentVersion?.title || `手动保存 v${nextVersionNumber}`;
    const summary = input.summary?.trim() || '在代码编辑器中手动修改并保存';

    const formatPathList = (items: string[]) =>
      items.length <= 4 ? items.join('、') : `${items.slice(0, 4).join('、')} 等 ${items.length} 个`;
    const diffParts: string[] = [];
    if (modifiedPaths.length > 0) {
      diffParts.push(`修改 ${modifiedPaths.length} 个文件（${formatPathList(modifiedPaths)}）`);
    }
    if (addedPaths.length > 0) {
      diffParts.push(`新增 ${addedPaths.length} 个文件（${formatPathList(addedPaths)}）`);
    }
    if (deletedPaths.length > 0) {
      diffParts.push(`删除 ${deletedPaths.length} 个文件（${formatPathList(deletedPaths)}）`);
    }
    const diffSummaryText =
      diffParts.length > 0 ? diffParts.join('，') : summary;
    const systemContent = `用户手动编辑并保存了版本 v${nextVersionNumber}：${diffSummaryText}。`;

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?)`,
    ).run(
      newVersionId,
      sessionId,
      nextVersionNumber,
      parentVersion?.id ?? null,
      systemMsgId,
      frontendStack,
      backendStack,
      entryFile,
      title,
      summary,
      now,
    );

    const savedFiles = insertVersionFiles(db, newVersionId, validatedFiles);

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'system', ?, ?, ?, NULL, 'completed', NULL, NULL, ?)`,
    ).run(systemMsgId, sessionId, systemContent, parentVersion?.id ?? session.activeVersionId, newVersionId, now);

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?, latest_version_number = ?,
           frontend_stack = ?, backend_stack = ?, updated_at = ?
       WHERE id = ?`,
    ).run(newVersionId, nextVersionNumber, frontendStack, backendStack, now, sessionId);

    const updatedSession = getSession(db, sessionId)!;
    const createdVersion = getVersion(db, sessionId, newVersionId)!;
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(systemMsgId) as Row;
    return {
      session: updatedSession,
      version: createdVersion,
      files: savedFiles,
      systemMessage: mapMessageRow(msgRow),
    };
  });
}

/**
 * 会话任意节点撤回与代码回溯：
 * - mode='before'（用户消息默认）：撤回目标消息及其后续全部对话与衍生版本，回溯到该消息发送前代码状态，并返回原提问文本用于回填输入框。
 * - mode='after'（助手/系统消息默认）：保留目标节点及其代码快照，移除其后全部对话、运行记录与后续版本。
 * 事务内同步清理滚动上下文摘要，防止已撤回轮次的记忆污染后续生成；已发布的公开分享使用独立快照不受影响。
 */
export function rewindSessionToMessageAtomic(
  db: DatabaseSync,
  sessionId: string,
  input: {
    messageId: string;
    mode?: 'before' | 'after';
  },
  ownerId?: string,
  strictOwnerMatch?: boolean,
): {
  session: Session;
  messages: Message[];
  versions: Version[];
  activeVersionFiles: VersionFile[];
  restoredPrompt: string | null;
  removedMessageCount: number;
  removedVersionCount: number;
  removableAttachmentPaths: string[];
} {
  return withTransaction(db, () => {
    const session = getSession(db, sessionId, ownerId, strictOwnerMatch);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    const orderedMessages = listMessages(db, sessionId);
    const targetIndex = orderedMessages.findIndex((m) => m.id === input.messageId);
    if (targetIndex < 0) {
      throw new AppError(404, 'MESSAGE_NOT_FOUND', '目标对话节点不存在或不属于当前会话');
    }

    const targetMessage = orderedMessages[targetIndex];
    const effectiveMode: 'before' | 'after' =
      input.mode ?? (targetMessage.role === 'user' ? 'before' : 'after');
    const cutoffIndex = effectiveMode === 'before' ? targetIndex : targetIndex + 1;

    const removedMessages = orderedMessages.slice(cutoffIndex);
    const removedMessageIds = new Set(removedMessages.map((m) => m.id));
    const removedRunIds = new Set(
      removedMessages
        .map((m) => m.runId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    const removedResultVersionIds = new Set(
      removedMessages
        .map((m) => m.resultVersionId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );

    const allVersions = listVersions(db, sessionId);
    let minRemovedVersionNumber: number | null = null;
    for (const v of allVersions) {
      const triggeredByRemoved = Boolean(
        v.triggerMessageId && removedMessageIds.has(v.triggerMessageId),
      );
      if (removedResultVersionIds.has(v.id) || triggeredByRemoved) {
        if (minRemovedVersionNumber === null || v.versionNumber < minRemovedVersionNumber) {
          minRemovedVersionNumber = v.versionNumber;
        }
      }
    }

    const removedVersions =
      minRemovedVersionNumber === null
        ? []
        : allVersions.filter((v) => v.versionNumber >= minRemovedVersionNumber);
    const removedVersionIds = new Set(removedVersions.map((v) => v.id));
    const remainingVersions = allVersions.filter((v) => !removedVersionIds.has(v.id));
    // listVersions 已按 version_number DESC 排序，首项即为回溯后最新有效版本
    const nextActiveVersion = remainingVersions[0] ?? null;

    // 收集被删除消息的本地附件路径；若残留版本源码中仍引用某附件 ID，则保留磁盘文件不误删
    const removableAttachmentPaths: string[] = [];
    if (removedMessages.length > 0) {
      const placeholders = removedMessages.map(() => '?').join(', ');
      const attRows = db
        .prepare(
          `SELECT id, storage_path FROM message_attachments
           WHERE session_id = ? AND message_id IN (${placeholders})`,
        )
        .all(sessionId, ...removedMessages.map((m) => m.id)) as Array<{
        id: string;
        storage_path: string | null;
      }>;

      if (attRows.length > 0) {
        let remainingFilesBlob = '';
        if (remainingVersions.length > 0) {
          for (const rv of remainingVersions) {
            for (const f of getVersionFiles(db, rv.id)) {
              if (f.content.includes('/__snap_asset__/')) {
                remainingFilesBlob += `\n${f.content}`;
              }
            }
          }
        }
        for (const att of attRows) {
          if (!att.storage_path) continue;
          if (remainingFilesBlob.includes(att.id)) continue;
          removableAttachmentPaths.push(att.storage_path);
        }
      }
    }

    // 清理被撤回消息及被删除版本关联的生成运行记录（ON DELETE CASCADE 自动清理 generation_steps）
    if (removedRunIds.size > 0) {
      const ids = Array.from(removedRunIds);
      const placeholders = ids.map(() => '?').join(', ');
      db.prepare(
        `DELETE FROM generation_runs WHERE session_id = ? AND id IN (${placeholders})`,
      ).run(sessionId, ...ids);
    }
    if (removedMessages.length > 0) {
      const ids = removedMessages.map((m) => m.id);
      const placeholders = ids.map(() => '?').join(', ');
      db.prepare(
        `DELETE FROM generation_runs WHERE session_id = ? AND message_id IN (${placeholders})`,
      ).run(sessionId, ...ids);
      db.prepare(
        `DELETE FROM messages WHERE session_id = ? AND id IN (${placeholders})`,
      ).run(sessionId, ...ids);
    }
    if (removedVersions.length > 0) {
      const ids = removedVersions.map((v) => v.id);
      const placeholders = ids.map(() => '?').join(', ');
      db.prepare(
        `DELETE FROM generation_runs WHERE session_id = ? AND result_version_id IN (${placeholders})`,
      ).run(sessionId, ...ids);
      db.prepare(
        `DELETE FROM versions WHERE session_id = ? AND id IN (${placeholders})`,
      ).run(sessionId, ...ids);
    }

    const now = Date.now();
    const nextLatestVersionNumber = nextActiveVersion ? nextActiveVersion.versionNumber : 0;
    const nextFrontendStack = nextActiveVersion
      ? nextActiveVersion.frontendStack
      : session.frontendStack;
    const nextBackendStack = nextActiveVersion
      ? nextActiveVersion.backendStack
      : session.backendStack;

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?,
           latest_version_number = ?,
           frontend_stack = ?,
           backend_stack = ?,
           context_summary = '',
           context_compacted_count = 0,
           context_summary_updated_at = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      nextActiveVersion?.id ?? null,
      nextLatestVersionNumber,
      nextFrontendStack,
      nextBackendStack,
      now,
      sessionId,
    );

    const updatedSession = getSession(db, sessionId)!;
    const remainingMessages = listMessages(db, sessionId);
    const updatedVersions = listVersions(db, sessionId);
    const activeVersionFiles = nextActiveVersion
      ? getVersionFiles(db, nextActiveVersion.id)
      : [];

    const restoredPrompt =
      effectiveMode === 'before' && targetMessage.role === 'user'
        ? targetMessage.content
        : null;

    return {
      session: updatedSession,
      messages: remainingMessages,
      versions: updatedVersions,
      activeVersionFiles,
      restoredPrompt,
      removedMessageCount: removedMessages.length,
      removedVersionCount: removedVersions.length,
      removableAttachmentPaths,
    };
  });
}
