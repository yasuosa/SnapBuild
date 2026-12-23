import { Hono } from 'hono';
import { getDb } from '../db/index.js';
import { getEffectiveOwnerId } from '../security/userAuth.js';
import {
  deleteUnboundAttachment,
  readImageAttachmentContent,
  readSignedPublicImageAsset,
  uploadAttachmentsBatch,
  type IncomingUploadFile,
} from '../services/attachmentService.js';
import { AppError } from '../utils/httpError.js';

const MAX_UPLOAD_ENTRIES = 120;
const MAX_SINGLE_MULTIPART_ENTRY_BYTES = 10 * 1024 * 1024;
const MAX_MULTIPART_CONTENT_LENGTH_BYTES = 32 * 1024 * 1024;

// Chromium ORB v0.2 会拦截跨源 no-cors 子资源的 text/plain 或 application/json + nosniff 响应；
// 且 @hono/node-server 会在省略 Content-Type 时自动补 text/plain; charset=UTF-8，因此显式声明 application/octet-stream 并返回空体，
// 既保留 nosniff 与 CORP/CORS 安全头，又让浏览器透出真实 403/404 状态码。
const PUBLIC_ASSET_ERROR_HEADERS: Record<string, string> = {
  'Content-Type': 'application/octet-stream',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};

export function createAttachmentRoutes(): Hono {
  const router = new Hono();

  router.post('/attachments', async (c) => {
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
      throw new AppError(
        400,
        'INVALID_MULTIPART',
        '上传附件必须使用 multipart/form-data 格式提交',
      );
    }

    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_CONTENT_LENGTH_BYTES) {
        throw new AppError(
          413,
          'PAYLOAD_TOO_LARGE',
          '单次上传总请求体超过 32MB 上限，请分批上传或精简大文件',
        );
      }
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new AppError(400, 'INVALID_MULTIPART', '无法解析 multipart/form-data 表单数据');
    }

    const rawEntries = [...formData.getAll('files'), ...formData.getAll('file')];
    const fileBlobs: File[] = [];
    for (const entry of rawEntries) {
      if (typeof entry !== 'string' && typeof entry.arrayBuffer === 'function') {
        fileBlobs.push(entry);
      }
    }

    if (fileBlobs.length === 0) {
      throw new AppError(400, 'INVALID_ATTACHMENT', '请通过 files 字段至少上传一个文件');
    }
    if (fileBlobs.length > MAX_UPLOAD_ENTRIES) {
      throw new AppError(
        400,
        'TOO_MANY_UPLOAD_FILES',
        `单次上传文件总数不能超过 ${MAX_UPLOAD_ENTRIES} 个`,
      );
    }

    let relativePaths: string[] = [];
    const rawRelPaths = formData.get('relativePaths');
    if (typeof rawRelPaths === 'string' && rawRelPaths.trim()) {
      try {
        const parsed = JSON.parse(rawRelPaths) as unknown;
        if (!Array.isArray(parsed)) {
          throw new Error('not array');
        }
        relativePaths = parsed.map((v) => (typeof v === 'string' ? v : ''));
      } catch {
        throw new AppError(
          400,
          'INVALID_RELATIVE_PATHS',
          'relativePaths 必须是合法的 JSON 字符串数组',
        );
      }
    }

    const rawSessionId = formData.get('sessionId');
    const sessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() || null : null;

    const files: IncomingUploadFile[] = [];
    for (let i = 0; i < fileBlobs.length; i++) {
      const blob = fileBlobs[i];
      const name = typeof blob.name === 'string' && blob.name.trim() ? blob.name : `file-${i + 1}`;
      if (blob.size > MAX_SINGLE_MULTIPART_ENTRY_BYTES) {
        files.push({
          name,
          mimeType: blob.type || '',
          buffer: Buffer.alloc(0),
          declaredSizeBytes: blob.size,
          relativePath: relativePaths[i] || undefined,
        });
        continue;
      }
      const buffer = Buffer.from(await blob.arrayBuffer());
      files.push({
        name,
        mimeType: blob.type || '',
        buffer,
        relativePath: relativePaths[i] || undefined,
      });
    }

    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const result = uploadAttachmentsBatch(db, {
      files,
      ownerId,
      sessionId,
    });

    return c.json(result, 201);
  });

  router.get('/attachments/:id/content', (c) => {
    const id = c.req.param('id');
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    const { buffer, mimeType } = readImageAttachmentContent(db, id, ownerId);
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Length': String(buffer.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, max-age=3600',
      },
    });
  });

  router.get('/public/assets/:id/:tokenExt', (c) => {
    const id = c.req.param('id');
    const tokenExt = c.req.param('tokenExt');
    const db = getDb();

    try {
      const { buffer, mimeType } = readSignedPublicImageAsset(db, id, tokenExt);
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(buffer.byteLength),
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      });
    } catch (err) {
      if (err instanceof AppError) {
        return new Response(null, {
          status: err.statusCode,
          headers: {
            ...PUBLIC_ASSET_ERROR_HEADERS,
            'X-SnapBuild-Error': err.code,
          },
        });
      }
      return new Response(null, {
        status: 500,
        headers: {
          ...PUBLIC_ASSET_ERROR_HEADERS,
          'X-SnapBuild-Error': 'ASSET_READ_FAILED',
        },
      });
    }
  });

  router.all('/public/assets/*', () => {
    return new Response(null, {
      status: 404,
      headers: {
        ...PUBLIC_ASSET_ERROR_HEADERS,
        'X-SnapBuild-Error': 'ASSET_NOT_FOUND',
      },
    });
  });

  router.delete('/attachments/:id', (c) => {
    const id = c.req.param('id');
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    deleteUnboundAttachment(db, id, ownerId);
    return c.json({ ok: true });
  });

  return router;
}
