import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  MessageAttachment,
  UploadAttachmentsResponse,
} from '@snapbuild/shared';
import {
  createAttachmentRecord,
  deleteAttachmentRecord,
  deleteAttachmentRecordsByIds,
  getAttachmentRecordById,
  getSession,
  isUserOwnerId,
  listAttachmentRecordsByIds,
  listAttachmentRecordsBySession,
  listExpiredOrphanAttachments,
  toMessageAttachment,
  type MessageAttachmentRecord,
} from '../db/repositories.js';
import type {
  LLMAttachmentImage,
  LLMAttachmentTextFile,
  LLMSessionImageAsset,
} from '../llm/plugin.js';
import { deriveSubKey } from '../security/keyVault.js';
import { AppError } from '../utils/httpError.js';
import {
  getAttachmentsDir,
  isPathInsideDir,
  resolveStoredProjectPath,
  toProjectRelativePosixPath,
} from '../utils/paths.js';
import { siteConfigService } from './siteConfigService.js';

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 4;
export const MAX_TEXT_FILE_BYTES = 200 * 1024;
export const MAX_TEXT_FILES_PER_MESSAGE = 40;
export const MAX_TOTAL_TEXT_BYTES = 1536 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = MAX_IMAGES_PER_MESSAGE + MAX_TEXT_FILES_PER_MESSAGE;
export const ORPHAN_ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
const ATTACHMENT_ASSET_SIGN_PURPOSE = 'snapbuild-attachment-asset-v1';
export const INSPECT_SCREENSHOT_DIR_PREFIX = 'inspect-screenshots/';
export const VIRTUAL_ASSET_URL_RE =
  /\/__snap_asset__\/([a-zA-Z0-9_-]+)\/([0-9a-f]{32}\.[a-z0-9]+)/g;

function extFromImageMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    default:
      return 'bin';
  }
}

export function signAttachmentAssetToken(attachmentId: string): string {
  const key = deriveSubKey(ATTACHMENT_ASSET_SIGN_PURPOSE);
  return crypto
    .createHmac('sha256', key)
    .update(attachmentId, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

export function buildAttachmentVirtualAssetUrl(rec: { id: string; mimeType: string }): string {
  const sig = signAttachmentAssetToken(rec.id);
  const ext = extFromImageMime(rec.mimeType);
  return `/__snap_asset__/${rec.id}/${sig}.${ext}`;
}

export function readSignedPublicImageAsset(
  db: DatabaseSync,
  attachmentId: string,
  tokenWithExt: string,
): { buffer: Buffer; mimeType: string; name: string; ext: string } {
  const match = /^([0-9a-f]{32})\.([a-z0-9]{2,6})$/i.exec(tokenWithExt.trim());
  if (!match) {
    throw new AppError(403, 'INVALID_ASSET_TOKEN', '图片资源签名格式非法');
  }
  const providedSig = match[1].toLowerCase();
  const expectedSig = signAttachmentAssetToken(attachmentId);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new AppError(403, 'INVALID_ASSET_TOKEN', '图片资源签名无效');
  }

  const rec = getAttachmentRecordById(db, attachmentId);
  if (!rec || rec.kind !== 'image' || !rec.storagePath) {
    throw new AppError(404, 'ATTACHMENT_NOT_FOUND', '图片资源不存在');
  }

  const attachmentsRoot = getAttachmentsDir();
  const absPath = resolveStoredProjectPath(rec.storagePath);
  if (!isPathInsideDir(absPath, attachmentsRoot) || !fs.existsSync(absPath)) {
    throw new AppError(404, 'ATTACHMENT_FILE_MISSING', '图片资源文件不存在或已清理');
  }
  const realRoot = fs.realpathSync(attachmentsRoot);
  const realFile = fs.realpathSync(absPath);
  if (!isPathInsideDir(realFile, realRoot)) {
    throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '禁止通过符号链接访问目录外文件');
  }

  return {
    buffer: fs.readFileSync(realFile),
    mimeType: rec.mimeType,
    name: rec.name,
    ext: extFromImageMime(rec.mimeType),
  };
}

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.tif',
  '.tiff',
  '.avif',
  '.heic',
  '.heif',
]);

const SKIPPED_DIR_SEGMENTS = new Set(['.git', 'node_modules', '.next', '.nuxt', 'dist', '__pycache__']);

const TEXT_MIME_BY_EXT: Record<string, string> = {
  '.ts': 'text/typescript',
  '.tsx': 'text/tsx',
  '.js': 'text/javascript',
  '.jsx': 'text/jsx',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.vue': 'text/x-vue',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.scss': 'text/x-scss',
  '.less': 'text/x-less',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.mdx': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.toml': 'text/plain',
  '.py': 'text/x-python',
  '.go': 'text/x-go',
  '.rs': 'text/x-rust',
  '.java': 'text/x-java',
  '.sql': 'text/x-sql',
  '.sh': 'text/x-shellscript',
  '.env': 'text/plain',
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

interface DetectedImageType {
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  ext: 'png' | 'jpg' | 'gif' | 'webp';
}

/**
 * 严格按文件头魔数识别受支持的位图格式（仅 PNG/JPEG/GIF/WebP）。
 */
export function detectImageMagic(buf: Buffer): DetectedImageType | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  if (buf.length >= 6) {
    const header6 = buf.subarray(0, 6).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return { mimeType: 'image/gif', ext: 'gif' };
    }
  }

  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  return null;
}

/**
 * 尽力解析 PNG / JPEG / GIF / WebP 像素宽高，解析失败返回 null。
 */
export function parseImageDimensions(
  buf: Buffer,
  mimeType: DetectedImageType['mimeType'],
): { width: number | null; height: number | null } {
  try {
    let width = 0;
    let height = 0;

    if (mimeType === 'image/png') {
      if (buf.length >= 24 && buf.subarray(12, 16).toString('ascii') === 'IHDR') {
        width = buf.readUInt32BE(16);
        height = buf.readUInt32BE(20);
      }
    } else if (mimeType === 'image/gif') {
      if (buf.length >= 10) {
        width = buf.readUInt16LE(6);
        height = buf.readUInt16LE(8);
      }
    } else if (mimeType === 'image/webp') {
      if (buf.length >= 30) {
        const chunkType = buf.subarray(12, 16).toString('ascii');
        if (chunkType === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
          width = buf.readUInt16LE(26) & 0x3fff;
          height = buf.readUInt16LE(28) & 0x3fff;
        } else if (chunkType === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
          const bits = buf.readUInt32LE(21);
          width = (bits & 0x3fff) + 1;
          height = ((bits >> 14) & 0x3fff) + 1;
        } else if (chunkType === 'VP8X') {
          width = 1 + buf.readUIntLE(24, 3);
          height = 1 + buf.readUIntLE(27, 3);
        }
      }
    } else if (mimeType === 'image/jpeg') {
      let offset = 2;
      while (offset + 4 < buf.length) {
        while (offset < buf.length && buf[offset] !== 0xff) {
          offset += 1;
        }
        while (offset < buf.length && buf[offset] === 0xff) {
          offset += 1;
        }
        if (offset >= buf.length) {
          break;
        }
        const marker = buf[offset];
        offset += 1;
        if (marker === 0xd9 || marker === 0xda) {
          break;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
          continue;
        }
        if (offset + 2 > buf.length) {
          break;
        }
        const segmentLength = buf.readUInt16BE(offset);
        if (segmentLength < 2 || offset + segmentLength > buf.length) {
          break;
        }
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && offset + 7 < buf.length) {
          height = buf.readUInt16BE(offset + 3);
          width = buf.readUInt16BE(offset + 5);
          break;
        }
        offset += segmentLength;
      }
    }

    if (width > 0 && height > 0 && width <= 65_535 && height <= 65_535) {
      return { width, height };
    }
  } catch {
    // 忽略畸形元数据，回退 null
  }
  return { width: null, height: null };
}

function sanitizeAttachmentPath(
  rawPath: string | undefined,
  fallbackName: string,
  index: number,
): { relativePath: string; name: string; skippedReason?: string } {
  const candidate = (rawPath && rawPath.trim() ? rawPath : fallbackName)
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:/, '')
    .replace(/^\/+/, '');

  const rawSegments = candidate.split('/');
  const cleanSegments: string[] = [];

  for (const seg of rawSegments) {
    const trimmed = seg.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..') {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (SKIPPED_DIR_SEGMENTS.has(lower)) {
      return {
        relativePath: candidate || fallbackName || `file-${index + 1}`,
        name: trimmed,
        skippedReason: `已自动跳过忽略目录（${trimmed}）`,
      };
    }
    cleanSegments.push(trimmed);
  }

  let relativePath = cleanSegments.join('/');
  if (!relativePath) {
    const safeFallback = fallbackName
      .replace(/[\x00-\x1f\x7f\\/]+/g, '_')
      .replace(/^\.+/, '')
      .trim();
    relativePath = safeFallback || `attachment-${index + 1}`;
  }
  if (relativePath.length > 260) {
    const ext = path.posix.extname(relativePath).slice(0, 16);
    relativePath = `${relativePath.slice(0, 260 - ext.length)}${ext}`;
  }

  const baseName = path.posix.basename(relativePath).slice(0, 120) || `attachment-${index + 1}`;
  return { relativePath, name: baseName };
}

function ensureUniqueRelativePath(rawPath: string, usedPaths: Set<string>): string {
  if (!usedPaths.has(rawPath)) {
    usedPaths.add(rawPath);
    return rawPath;
  }
  const dir = path.posix.dirname(rawPath);
  const ext = path.posix.extname(rawPath);
  const stem = path.posix.basename(rawPath, ext);
  for (let n = 2; n < 1000; n++) {
    const candidateName = `${stem}-${n}${ext}`;
    const candidate = dir && dir !== '.' ? `${dir}/${candidateName}` : candidateName;
    if (!usedPaths.has(candidate)) {
      usedPaths.add(candidate);
      return candidate;
    }
  }
  const unique = `${rawPath}-${crypto.randomBytes(3).toString('hex')}`;
  usedPaths.add(unique);
  return unique;
}

function inferTextMimeType(filePath: string, declaredMime?: string): string {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext && TEXT_MIME_BY_EXT[ext]) {
    return TEXT_MIME_BY_EXT[ext];
  }
  const cleaned = (declaredMime ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (
    cleaned.startsWith('text/') ||
    cleaned === 'application/json' ||
    cleaned === 'application/xml' ||
    cleaned === 'application/javascript'
  ) {
    return cleaned;
  }
  return 'text/plain';
}

function buildSafeOwnerSegment(ownerId: string | null): string {
  if (!ownerId) {
    return 'shared';
  }
  const cleaned = ownerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return cleaned || 'anon';
}

function unlinkSafeAttachmentFile(storagePath: string | null): void {
  if (!storagePath) {
    return;
  }
  try {
    const attachmentsRoot = getAttachmentsDir();
    const absPath = resolveStoredProjectPath(storagePath);
    if (!isPathInsideDir(absPath, attachmentsRoot)) {
      return;
    }
    if (fs.existsSync(absPath)) {
      const stat = fs.lstatSync(absPath);
      if (stat.isFile()) {
        fs.unlinkSync(absPath);
      }
    }
  } catch {
    // 忽略已删除或短暂锁定的文件
  }
}

export function cleanupExpiredOrphanAttachments(
  db: DatabaseSync,
  now = Date.now(),
): number {
  const cutoff = now - ORPHAN_ATTACHMENT_TTL_MS;
  const orphans = listExpiredOrphanAttachments(db, cutoff, 200);
  if (orphans.length === 0) {
    return 0;
  }
  for (const item of orphans) {
    unlinkSafeAttachmentFile(item.storagePath);
  }
  return deleteAttachmentRecordsByIds(
    db,
    orphans.map((item) => item.id),
  );
}

export function getSessionAttachmentStoragePaths(
  db: DatabaseSync,
  sessionId: string,
): string[] {
  const shareCheckStmt = db.prepare(
    `SELECT 1 FROM shared_artifacts
     WHERE status != 'deleted' AND snapshot_files_json LIKE ?
     LIMIT 1`,
  );
  return listAttachmentRecordsBySession(db, sessionId)
    .filter((item) => {
      if (!item.storagePath) return false;
      // 若已有未删除公开分享快照引用了该图片素材，删会话时保留磁盘文件避免外链断图
      const referenced = shareCheckStmt.get(`%/__snap_asset__/${item.id}/%`);
      return !referenced;
    })
    .map((item) => item.storagePath)
    .filter((p): p is string => typeof p === 'string' && p.length > 0);
}

export function removeDiskAttachmentFiles(storagePaths: Array<string | null>): void {
  for (const storagePath of storagePaths) {
    unlinkSafeAttachmentFile(storagePath);
  }
}

export interface PersistedSessionImageAsset {
  id: string;
  name: string;
  relativePath: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  ext: 'png' | 'jpg' | 'gif' | 'webp';
  sizeBytes: number;
  width: number | null;
  height: number | null;
  virtualUrl: string;
}

/**
 * 将服务端生成的图片或检索下载的图库字节流经魔数校验后落盘并绑定至指定会话，
 * 返回可直接用于 `<img src="/__snap_asset__/..." />` 的受控签名虚拟路径。
 */
export function persistSessionImageBuffer(
  db: DatabaseSync,
  params: {
    buffer: Buffer;
    ownerId: string | null;
    sessionId: string | null;
    messageId?: string | null;
    nameHint?: string;
    relativeDir?: 'generated-media' | 'inspect-screenshots';
    maxBytes?: number;
  },
): PersistedSessionImageAsset {
  const maxBytes = params.maxBytes ?? MAX_IMAGE_BYTES;
  if (!params.buffer || params.buffer.byteLength === 0) {
    throw new AppError(400, 'EMPTY_IMAGE_DATA', '图片二进制内容为空');
  }
  if (params.buffer.byteLength > maxBytes) {
    throw new AppError(
      400,
      'IMAGE_TOO_LARGE',
      `图片体积超过 ${Math.ceil(maxBytes / (1024 * 1024))}MB 安全上限`,
    );
  }

  const detected = detectImageMagic(params.buffer);
  if (!detected) {
    throw new AppError(
      400,
      'INVALID_IMAGE_MAGIC',
      '载荷未通过图片文件头魔数校验（仅支持真实 PNG、JPEG、GIF、WebP 图片）',
    );
  }

  const { width, height } = parseImageDimensions(params.buffer, detected.mimeType);
  const id = crypto.randomUUID();
  const safeStem = (params.nameHint ?? 'generated-image')
    .replace(/[\x00-\x1f\x7f\\/]+/g, '-')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'media-image';
  const fileName = `${safeStem}-${id.slice(0, 8)}.${detected.ext}`;
  const relativeDir = params.relativeDir === 'inspect-screenshots' ? 'inspect-screenshots' : 'generated-media';
  const relativePath = `${relativeDir}/${fileName}`;

  const attachmentsRoot = getAttachmentsDir();
  const ownerSeg = buildSafeOwnerSegment(params.ownerId);
  const ownerDir = path.join(attachmentsRoot, ownerSeg);
  const absTarget = path.join(ownerDir, `${id}.${detected.ext}`);
  if (!isPathInsideDir(absTarget, attachmentsRoot)) {
    throw new AppError(400, 'INVALID_ATTACHMENT_PATH', '非法图片落盘路径');
  }

  fs.mkdirSync(ownerDir, { recursive: true });
  fs.writeFileSync(absTarget, params.buffer);

  const storagePath = toProjectRelativePosixPath(absTarget);
  try {
    const record = createAttachmentRecord(db, {
      id,
      ownerId: params.ownerId,
      sessionId: params.sessionId,
      messageId: params.messageId ?? null,
      kind: 'image',
      name: fileName,
      relativePath,
      mimeType: detected.mimeType,
      sizeBytes: params.buffer.byteLength,
      storagePath,
      contentText: null,
      width,
      height,
    });
    const virtualUrl = buildAttachmentVirtualAssetUrl(record);
    return {
      id: record.id,
      name: record.name,
      relativePath: record.relativePath,
      mimeType: detected.mimeType,
      ext: detected.ext,
      sizeBytes: record.sizeBytes,
      width: record.width,
      height: record.height,
      virtualUrl,
    };
  } catch (err) {
    unlinkSafeAttachmentFile(storagePath);
    throw err;
  }
}

export interface IncomingUploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
  declaredSizeBytes?: number;
  relativePath?: string;
}

export function uploadAttachmentsBatch(
  db: DatabaseSync,
  params: {
    files: IncomingUploadFile[];
    ownerId: string;
    sessionId?: string | null;
  },
): UploadAttachmentsResponse {
  try {
    cleanupExpiredOrphanAttachments(db);
  } catch {
    // 忽略后台清理异常，不阻断正常上传
  }

  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  let validSessionId: string | null = null;
  if (params.sessionId && params.sessionId.trim()) {
    const session = getSession(db, params.sessionId.trim(), params.ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '指定的会话不存在或无权访问');
    }
    validSessionId = session.id;
  }

  if (params.files.length === 0) {
    throw new AppError(400, 'INVALID_ATTACHMENT', '请至少上传一个有效文件');
  }

  const attachments: MessageAttachment[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  const usedPaths = new Set<string>();
  const attachmentsRoot = getAttachmentsDir();
  const ownerSeg = buildSafeOwnerSegment(params.ownerId);

  let imageCount = 0;
  let textCount = 0;
  let totalTextBytes = 0;

  for (let i = 0; i < params.files.length; i++) {
    const item = params.files[i];
    const displayName = item.relativePath?.trim() || item.name?.trim() || `file-${i + 1}`;
    const sanitized = sanitizeAttachmentPath(item.relativePath, item.name || `file-${i + 1}`, i);
    if (sanitized.skippedReason) {
      skipped.push({ name: displayName, reason: sanitized.skippedReason });
      continue;
    }

    const ext = path.posix.extname(sanitized.relativePath).toLowerCase();
    const declaredMime = (item.mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';

    // 严禁 SVG 上传，阻断存储型 XSS 风险
    if (ext === '.svg' || ext === '.svgz' || declaredMime === 'image/svg+xml') {
      skipped.push({
        name: sanitized.relativePath,
        reason: '出于安全限制禁止上传 SVG 文件，请转换为 PNG/JPEG/WebP 后上传',
      });
      continue;
    }

    const effectiveSize = item.declaredSizeBytes ?? item.buffer.byteLength;
    if (effectiveSize > MAX_IMAGE_BYTES) {
      skipped.push({
        name: sanitized.relativePath,
        reason: `文件大小为 ${Math.ceil(effectiveSize / 1024)}KB，超过单文件大小上限（图片 4MB / 文本 200KB）`,
      });
      continue;
    }

    const detectedImage = detectImageMagic(item.buffer);
    const looksLikeImage = IMAGE_EXTENSIONS.has(ext) || declaredMime.startsWith('image/');

    if (detectedImage) {
      if (item.buffer.byteLength > MAX_IMAGE_BYTES) {
        skipped.push({
          name: sanitized.relativePath,
          reason: `图片大小为 ${Math.ceil(item.buffer.byteLength / 1024)}KB，超过单张 4MB 上限`,
        });
        continue;
      }
      if (imageCount >= MAX_IMAGES_PER_MESSAGE) {
        skipped.push({
          name: sanitized.relativePath,
          reason: `单次最多上传 ${MAX_IMAGES_PER_MESSAGE} 张图片`,
        });
        continue;
      }

      const uniqueRelPath = ensureUniqueRelativePath(sanitized.relativePath, usedPaths);
      const uniqueName = path.posix.basename(uniqueRelPath);
      const id = crypto.randomUUID();
      const { width, height } = parseImageDimensions(item.buffer, detectedImage.mimeType);

      const ownerDir = path.join(attachmentsRoot, ownerSeg);
      const absTarget = path.join(ownerDir, `${id}.${detectedImage.ext}`);
      if (!isPathInsideDir(absTarget, attachmentsRoot)) {
        skipped.push({ name: sanitized.relativePath, reason: '非法落盘路径' });
        continue;
      }

      fs.mkdirSync(ownerDir, { recursive: true });
      fs.writeFileSync(absTarget, item.buffer);

      try {
        const record = createAttachmentRecord(db, {
          id,
          ownerId: params.ownerId,
          sessionId: validSessionId,
          messageId: null,
          kind: 'image',
          name: uniqueName,
          relativePath: uniqueRelPath,
          mimeType: detectedImage.mimeType,
          sizeBytes: item.buffer.byteLength,
          storagePath: toProjectRelativePosixPath(absTarget),
          contentText: null,
          width,
          height,
        });
        attachments.push(toMessageAttachment(record));
        imageCount += 1;
      } catch (err) {
        unlinkSafeAttachmentFile(toProjectRelativePosixPath(absTarget));
        throw err;
      }
      continue;
    }

    if (looksLikeImage) {
      skipped.push({
        name: sanitized.relativePath,
        reason: '图片文件头校验失败（仅支持真实 PNG、JPEG、GIF、WebP 图片）',
      });
      continue;
    }

    // 文本/代码附件路径
    if (item.buffer.byteLength > MAX_TEXT_FILE_BYTES) {
      skipped.push({
        name: sanitized.relativePath,
        reason: `文本文件大小为 ${Math.ceil(item.buffer.byteLength / 1024)}KB，超过单文件 200KB 上限`,
      });
      continue;
    }
    if (textCount >= MAX_TEXT_FILES_PER_MESSAGE) {
      skipped.push({
        name: sanitized.relativePath,
        reason: `单次最多上传 ${MAX_TEXT_FILES_PER_MESSAGE} 个文本/代码文件`,
      });
      continue;
    }
    if (totalTextBytes + item.buffer.byteLength > MAX_TOTAL_TEXT_BYTES) {
      skipped.push({
        name: sanitized.relativePath,
        reason: '文本/代码附件总大小超过 1.5MB 上限',
      });
      continue;
    }
    if (item.buffer.includes(0)) {
      skipped.push({
        name: sanitized.relativePath,
        reason: '不支持包含空字节的二进制文件',
      });
      continue;
    }

    let decodedText: string;
    try {
      decodedText = utf8Decoder.decode(item.buffer);
    } catch {
      skipped.push({
        name: sanitized.relativePath,
        reason: '文件不是有效的 UTF-8 文本编码',
      });
      continue;
    }

    const uniqueRelPath = ensureUniqueRelativePath(sanitized.relativePath, usedPaths);
    const uniqueName = path.posix.basename(uniqueRelPath);
    const textMime = inferTextMimeType(uniqueRelPath, declaredMime);

    const record = createAttachmentRecord(db, {
      ownerId: params.ownerId,
      sessionId: validSessionId,
      messageId: null,
      kind: 'text',
      name: uniqueName,
      relativePath: uniqueRelPath,
      mimeType: textMime,
      sizeBytes: item.buffer.byteLength,
      storagePath: null,
      contentText: decodedText,
      width: null,
      height: null,
    });

    attachments.push(toMessageAttachment(record));
    textCount += 1;
    totalTextBytes += item.buffer.byteLength;
  }

  if (attachments.length === 0) {
    const firstReason = skipped[0]
      ? `${skipped[0].name}：${skipped[0].reason}`
      : '未包含有效图片或文本文件';
    throw new AppError(400, 'INVALID_ATTACHMENT', `上传失败：${firstReason}`);
  }

  return skipped.length > 0 ? { attachments, skipped } : { attachments };
}

function isAttachmentOwnedBy(
  recordOwnerId: string | null,
  ownerId: string,
  strictOwnerMatch = false,
): boolean {
  if (strictOwnerMatch || isUserOwnerId(ownerId)) {
    return recordOwnerId === ownerId;
  }
  return recordOwnerId === null || recordOwnerId === ownerId;
}

export function readImageAttachmentContent(
  db: DatabaseSync,
  attachmentId: string,
  ownerId: string,
): { buffer: Buffer; mimeType: string } {
  const rec = getAttachmentRecordById(db, attachmentId);
  if (!rec) {
    throw new AppError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
  }
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  if (!isAttachmentOwnedBy(rec.ownerId, ownerId, strictOwner)) {
    throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '无权访问他人的附件内容');
  }
  if (rec.kind !== 'image' || !rec.storagePath) {
    throw new AppError(400, 'ATTACHMENT_NOT_IMAGE', '仅图片附件支持通过 content 接口读取');
  }

  const attachmentsRoot = getAttachmentsDir();
  const absPath = resolveStoredProjectPath(rec.storagePath);
  if (!isPathInsideDir(absPath, attachmentsRoot)) {
    throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '附件存储路径超出受控目录范围');
  }
  if (!fs.existsSync(absPath)) {
    throw new AppError(404, 'ATTACHMENT_FILE_MISSING', '附件图片文件不存在或已被清理');
  }

  const realRoot = fs.realpathSync(attachmentsRoot);
  const realFile = fs.realpathSync(absPath);
  if (!isPathInsideDir(realFile, realRoot)) {
    throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '禁止通过符号链接访问目录外文件');
  }

  return {
    buffer: fs.readFileSync(realFile),
    mimeType: rec.mimeType,
  };
}

export function deleteUnboundAttachment(
  db: DatabaseSync,
  attachmentId: string,
  ownerId: string,
): void {
  const rec = getAttachmentRecordById(db, attachmentId);
  if (!rec) {
    throw new AppError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
  }
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  if (!isAttachmentOwnedBy(rec.ownerId, ownerId, strictOwner)) {
    throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '无权删除他人的附件');
  }
  if (rec.messageId !== null) {
    throw new AppError(400, 'ATTACHMENT_ALREADY_BOUND', '该附件已绑定到历史消息，无法删除');
  }

  deleteAttachmentRecord(db, rec.id);
  unlinkSafeAttachmentFile(rec.storagePath);
}

export interface ResolvedGenerationAttachments {
  attachmentIds: string[];
  records: MessageAttachmentRecord[];
  images: LLMAttachmentImage[];
  textFiles: LLMAttachmentTextFile[];
}

/**
 * 在生成启动前校验草稿附件归属、未绑定状态及配额，并加载图片 Base64 与文本内容供本轮模型消费。
 */
export function resolveAndValidateGenerationAttachments(
  db: DatabaseSync,
  rawIds: string[] | undefined,
  ownerId?: string,
  sessionId?: string,
): ResolvedGenerationAttachments {
  const uniqueIds = Array.isArray(rawIds)
    ? Array.from(new Set(rawIds.map((id) => id.trim()).filter(Boolean)))
    : [];

  if (uniqueIds.length === 0) {
    return { attachmentIds: [], records: [], images: [], textFiles: [] };
  }

  if (uniqueIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new AppError(
      400,
      'TOO_MANY_ATTACHMENTS',
      `单条消息最多附带 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`,
    );
  }

  const records = listAttachmentRecordsByIds(db, uniqueIds);
  if (records.length !== uniqueIds.length) {
    throw new AppError(400, 'INVALID_ATTACHMENT', '部分附件不存在或已过期，请重新上传');
  }

  const attachmentsRoot = getAttachmentsDir();
  const realRoot = fs.realpathSync(attachmentsRoot);
  const images: LLMAttachmentImage[] = [];
  const textFiles: LLMAttachmentTextFile[] = [];
  let totalTextBytes = 0;

  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  for (const rec of records) {
    if (ownerId && !isAttachmentOwnedBy(rec.ownerId, ownerId, strictOwner)) {
      throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '包含无权使用的他人附件');
    }
    if (sessionId && rec.sessionId !== null && rec.sessionId !== sessionId) {
      throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '部分附件归属其他会话，请重新上传');
    }
    if (rec.messageId !== null) {
      throw new AppError(400, 'ATTACHMENT_ALREADY_BOUND', '部分附件已绑定到历史消息，请重新上传');
    }

    if (rec.kind === 'image') {
      if (images.length >= MAX_IMAGES_PER_MESSAGE) {
        throw new AppError(
          400,
          'TOO_MANY_IMAGE_ATTACHMENTS',
          `单条消息最多附带 ${MAX_IMAGES_PER_MESSAGE} 张图片`,
        );
      }
      if (!rec.storagePath) {
        throw new AppError(400, 'ATTACHMENT_FILE_MISSING', `图片附件 ${rec.name} 缺少存储路径`);
      }
      const absPath = resolveStoredProjectPath(rec.storagePath);
      if (!isPathInsideDir(absPath, attachmentsRoot) || !fs.existsSync(absPath)) {
        throw new AppError(400, 'ATTACHMENT_FILE_MISSING', `图片附件 ${rec.name} 已丢失，请重新上传`);
      }
      const realFile = fs.realpathSync(absPath);
      if (!isPathInsideDir(realFile, realRoot)) {
        throw new AppError(403, 'ATTACHMENT_FORBIDDEN', '图片附件存储路径非法');
      }
      const imgBuffer = fs.readFileSync(realFile);
      images.push({
        id: rec.id,
        name: rec.name,
        relativePath: rec.relativePath,
        mimeType: rec.mimeType,
        base64: imgBuffer.toString('base64'),
        sizeBytes: rec.sizeBytes,
        width: rec.width,
        height: rec.height,
        assetUrl: buildAttachmentVirtualAssetUrl(rec),
        isCurrentTurn: true,
      });
    } else {
      if (textFiles.length >= MAX_TEXT_FILES_PER_MESSAGE) {
        throw new AppError(
          400,
          'TOO_MANY_TEXT_ATTACHMENTS',
          `单条消息最多附带 ${MAX_TEXT_FILES_PER_MESSAGE} 个文本/代码附件`,
        );
      }
      totalTextBytes += rec.sizeBytes;
      if (totalTextBytes > MAX_TOTAL_TEXT_BYTES) {
        throw new AppError(
          400,
          'TEXT_ATTACHMENTS_TOO_LARGE',
          '单条消息附带的文本/代码总大小超过 1.5MB 上限',
        );
      }
      const content = rec.contentText ?? '';
      textFiles.push({
        id: rec.id,
        name: rec.name,
        relativePath: rec.relativePath,
        mimeType: rec.mimeType,
        sizeBytes: rec.sizeBytes,
        lineCount: content ? content.split(/\r?\n/).length : 0,
        content,
        isCurrentTurn: true,
      });
    }
  }

  return {
    attachmentIds: uniqueIds,
    records,
    images,
    textFiles,
  };
}

/**
 * 合并本轮新上传附件与同会话历史轮次已上传附件：
 * - 当前轮图片附带 base64 供视觉理解；历史轮次图片仅提供签名 assetUrl 元数据，免重传原图省 Token 且随时可嵌入代码；
 * - 文本/代码附件跨轮次保留可读，供追问轮次通过 read_attachment / import_attachment 读取或导入项目。
 */
export function collectSessionAttachmentContext(
  db: DatabaseSync,
  sessionId: string,
  currentTurn: ResolvedGenerationAttachments,
): {
  visionImages: LLMAttachmentImage[];
  imageAssets: LLMSessionImageAsset[];
  textFiles: LLMAttachmentTextFile[];
} {
  const currentIds = new Set(currentTurn.attachmentIds);
  const imageAssets: LLMSessionImageAsset[] = currentTurn.images.map((img) => ({
    id: img.id,
    name: img.name,
    relativePath: img.relativePath || img.name,
    mimeType: img.mimeType,
    sizeBytes: img.sizeBytes ?? 0,
    width: img.width,
    height: img.height,
    assetUrl: img.assetUrl || buildAttachmentVirtualAssetUrl(img),
    isCurrentTurn: true,
  }));
  const textFiles: LLMAttachmentTextFile[] = [...currentTurn.textFiles];

  const seenImageIds = new Set(imageAssets.map((i) => i.id));
  const seenTextIds = new Set(textFiles.map((t) => t.id));
  const attachmentsRoot = getAttachmentsDir();

  // 取本会话所有已绑定历史消息的附件（倒序优先最新，最多保留 20 张图 + 60 个文本文件）；
  // 排除 inspect-screenshots/ 浏览器验收截图，避免模型误将调试截图当作业务素材嵌入页面。
  const historyRecords = listAttachmentRecordsBySession(db, sessionId)
    .filter(
      (rec) =>
        rec.messageId !== null &&
        !currentIds.has(rec.id) &&
        !rec.relativePath.startsWith(INSPECT_SCREENSHOT_DIR_PREFIX),
    )
    .reverse();

  for (const rec of historyRecords) {
    if (rec.kind === 'image') {
      if (imageAssets.length >= 20 || seenImageIds.has(rec.id) || !rec.storagePath) {
        continue;
      }
      const absPath = resolveStoredProjectPath(rec.storagePath);
      if (!isPathInsideDir(absPath, attachmentsRoot) || !fs.existsSync(absPath)) {
        continue;
      }
      seenImageIds.add(rec.id);
      imageAssets.push({
        id: rec.id,
        name: rec.name,
        relativePath: rec.relativePath,
        mimeType: rec.mimeType,
        sizeBytes: rec.sizeBytes,
        width: rec.width,
        height: rec.height,
        assetUrl: buildAttachmentVirtualAssetUrl(rec),
        isCurrentTurn: false,
      });
    } else if (rec.kind === 'text') {
      if (textFiles.length >= 60 || seenTextIds.has(rec.id)) {
        continue;
      }
      seenTextIds.add(rec.id);
      const content = rec.contentText ?? '';
      textFiles.push({
        id: rec.id,
        name: rec.name,
        relativePath: rec.relativePath,
        mimeType: rec.mimeType,
        sizeBytes: rec.sizeBytes,
        lineCount: content ? content.split(/\r?\n/).length : 0,
        content,
        isCurrentTurn: false,
      });
    }
  }

  return {
    visionImages: currentTurn.images,
    imageAssets,
    textFiles,
  };
}
