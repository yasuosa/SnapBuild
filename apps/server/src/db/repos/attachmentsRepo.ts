import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type AttachmentKind,
  type MessageAttachment,
} from '@snapbuild/shared';
import {
  type Row,
  type MessageAttachmentRecord,
} from './shared.js';

// ========================= Message Attachments =========================

function countTextLines(content: string | null): number {
  if (!content) {
    return 0;
  }
  return content.split(/\r?\n/).length;
}

function mapAttachmentRecordRow(row: Row): MessageAttachmentRecord {
  return {
    id: String(row.id),
    ownerId: row.owner_id == null ? null : String(row.owner_id),
    sessionId: row.session_id == null ? null : String(row.session_id),
    messageId: row.message_id == null ? null : String(row.message_id),
    kind: String(row.kind) === 'image' ? 'image' : 'text',
    name: String(row.name),
    relativePath: String(row.relative_path),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    storagePath: row.storage_path == null ? null : String(row.storage_path),
    contentText: row.content_text == null ? null : String(row.content_text),
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    createdAt: Number(row.created_at),
  };
}

export function toMessageAttachment(record: MessageAttachmentRecord): MessageAttachment {
  if (record.kind === 'image') {
    return {
      id: record.id,
      kind: 'image',
      name: record.name,
      relativePath: record.relativePath,
      mimeType: record.mimeType,
      sizeBytes: record.sizeBytes,
      width: record.width,
      height: record.height,
      lineCount: null,
      contentUrl: `/api/attachments/${record.id}/content`,
      createdAt: record.createdAt,
    };
  }
  return {
    id: record.id,
    kind: 'text',
    name: record.name,
    relativePath: record.relativePath,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    width: null,
    height: null,
    lineCount: countTextLines(record.contentText),
    createdAt: record.createdAt,
  };
}

export function createAttachmentRecord(
  db: DatabaseSync,
  input: {
    id?: string;
    ownerId: string | null;
    sessionId?: string | null;
    messageId?: string | null;
    kind: AttachmentKind;
    name: string;
    relativePath: string;
    mimeType: string;
    sizeBytes: number;
    storagePath?: string | null;
    contentText?: string | null;
    width?: number | null;
    height?: number | null;
    createdAt?: number;
  },
): MessageAttachmentRecord {
  const id = input.id ?? crypto.randomUUID();
  const createdAt = input.createdAt ?? Date.now();
  db.prepare(
    `INSERT INTO message_attachments (
      id, owner_id, session_id, message_id, kind, name, relative_path,
      mime_type, size_bytes, storage_path, content_text, width, height, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.ownerId,
    input.sessionId ?? null,
    input.messageId ?? null,
    input.kind,
    input.name,
    input.relativePath,
    input.mimeType,
    input.sizeBytes,
    input.storagePath ?? null,
    input.contentText ?? null,
    input.width ?? null,
    input.height ?? null,
    createdAt,
  );
  return getAttachmentRecordById(db, id)!;
}

export function getAttachmentRecordById(
  db: DatabaseSync,
  id: string,
): MessageAttachmentRecord | null {
  const row = db
    .prepare('SELECT * FROM message_attachments WHERE id = ?')
    .get(id) as Row | undefined;
  return row ? mapAttachmentRecordRow(row) : null;
}

export function listAttachmentRecordsByIds(
  db: DatabaseSync,
  ids: string[],
): MessageAttachmentRecord[] {
  if (ids.length === 0) {
    return [];
  }
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT * FROM message_attachments WHERE id IN (${placeholders}) ORDER BY created_at ASC`,
    )
    .all(...ids) as Row[];
  const byId = new Map<string, MessageAttachmentRecord>();
  for (const row of rows) {
    const rec = mapAttachmentRecordRow(row);
    byId.set(rec.id, rec);
  }
  const ordered: MessageAttachmentRecord[] = [];
  for (const id of ids) {
    const found = byId.get(id);
    if (found) {
      ordered.push(found);
    }
  }
  return ordered;
}

export function listAttachmentRecordsBySession(
  db: DatabaseSync,
  sessionId: string,
): MessageAttachmentRecord[] {
  const rows = db
    .prepare('SELECT * FROM message_attachments WHERE session_id = ? ORDER BY created_at ASC')
    .all(sessionId) as Row[];
  return rows.map(mapAttachmentRecordRow);
}

export function listAttachmentsByMessageIds(
  db: DatabaseSync,
  messageIds: string[],
): Map<string, MessageAttachment[]> {
  const result = new Map<string, MessageAttachment[]>();
  if (messageIds.length === 0) {
    return result;
  }
  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT * FROM message_attachments
       WHERE message_id IN (${placeholders})
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(...messageIds) as Row[];

  for (const row of rows) {
    const rec = mapAttachmentRecordRow(row);
    if (!rec.messageId || rec.relativePath.startsWith('inspect-screenshots/')) {
      continue;
    }
    const list = result.get(rec.messageId);
    const item = toMessageAttachment(rec);
    if (list) {
      list.push(item);
    } else {
      result.set(rec.messageId, [item]);
    }
  }
  return result;
}

export function deleteAttachmentRecord(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM message_attachments WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function listExpiredOrphanAttachments(
  db: DatabaseSync,
  cutoffTimestamp: number,
  limit = 200,
): MessageAttachmentRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM message_attachments
       WHERE message_id IS NULL AND created_at < ?
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .all(cutoffTimestamp, limit) as Row[];
  return rows.map(mapAttachmentRecordRow);
}

export function deleteAttachmentRecordsByIds(db: DatabaseSync, ids: string[]): number {
  if (ids.length === 0) {
    return 0;
  }
  const placeholders = ids.map(() => '?').join(', ');
  const res = db
    .prepare(`DELETE FROM message_attachments WHERE id IN (${placeholders})`)
    .run(...ids);
  return Number(res.changes);
}
