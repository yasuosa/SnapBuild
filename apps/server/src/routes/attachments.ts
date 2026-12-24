import type { DatabaseSync } from 'node:sqlite';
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

function escapeSvgXmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 读取并构造签名公开图片素材响应（供 `/api/public/assets/...`、根路径 `/__snap_asset__/...` 与 `/preview/.../__snap_asset__/...` 复用）。
 */
export function buildSignedPublicImageAssetResponse(
  db: DatabaseSync,
  id: string,
  tokenExt: string,
): Response {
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
}

export function buildPublicAssetNotFoundResponse(): Response {
  return new Response(null, {
    status: 404,
    headers: {
      ...PUBLIC_ASSET_ERROR_HEADERS,
      'X-SnapBuild-Error': 'ASSET_NOT_FOUND',
    },
  });
}

/**
 * 动态生成占位图 SVG（兼容 `Vite 实时` 预览直接请求 `/placeholder.svg?height=...&width=...&query=...`）。
 */
export function buildPlaceholderSvgResponse(searchParams: URLSearchParams): Response {
  const rawW = Number.parseInt(searchParams.get('width') ?? '800', 10);
  const rawH = Number.parseInt(searchParams.get('height') ?? '600', 10);
  const width = Number.isFinite(rawW) ? Math.max(64, Math.min(2400, rawW)) : 800;
  const height = Number.isFinite(rawH) ? Math.max(64, Math.min(2400, rawH)) : 600;
  const rawLabel = (searchParams.get('query') ?? searchParams.get('text') ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 42);
  const label = rawLabel || `${width} × ${height}`;
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  const titleSize = Math.max(13, Math.min(24, Math.round(Math.min(width, height) * 0.044)));
  const subSize = Math.max(10, Math.min(12, Math.round(titleSize * 0.58)));

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#18181b"/><stop offset="100%" stop-color="#27272a"/></linearGradient></defs>`,
    `<rect width="100%" height="100%" fill="url(#bg)"/>`,
    `<rect x="16" y="16" width="${Math.max(1, width - 32)}" height="${Math.max(1, height - 32)}" rx="12" fill="none" stroke="#3f3f46" stroke-width="1"/>`,
    `<text x="${cx}" y="${cy + Math.round(titleSize * 0.2)}" text-anchor="middle" fill="#e4e4e7" font-family="system-ui,-apple-system,sans-serif" font-size="${titleSize}" font-weight="600">${escapeSvgXmlText(label)}</text>`,
    rawLabel
      ? `<text x="${cx}" y="${cy + Math.round(titleSize * 0.2) + subSize + 10}" text-anchor="middle" fill="#a1a1aa" font-family="ui-monospace,monospace" font-size="${subSize}">${width} × ${height}</text>`
      : '',
    `</svg>`,
  ].join('');

  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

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
    return buildSignedPublicImageAssetResponse(getDb(), id, tokenExt);
  });

  router.all('/public/assets/*', () => buildPublicAssetNotFoundResponse());

  router.delete('/attachments/:id', (c) => {
    const id = c.req.param('id');
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    deleteUnboundAttachment(db, id, ownerId);
    return c.json({ ok: true });
  });

  return router;
}

/**
 * 挂载在根路径的虚拟素材直出路由（`/__snap_asset__/:id/:tokenExt` 与 `/placeholder.svg`），
 * 兜底承接 CSS `url('/__snap_asset__/...')`、原生 HTML `<img>` 等绕过 JS shim 的资源请求。
 */
export function createRootVirtualAssetRoutes(): Hono {
  const router = new Hono();

  router.get('/__snap_asset__/:id/:tokenExt', (c) => {
    const id = c.req.param('id');
    const tokenExt = c.req.param('tokenExt');
    return buildSignedPublicImageAssetResponse(getDb(), id, tokenExt);
  });

  router.all('/__snap_asset__/*', () => buildPublicAssetNotFoundResponse());

  router.get('/placeholder.svg', (c) => {
    const urlObj = new URL(c.req.url);
    return buildPlaceholderSvgResponse(urlObj.searchParams);
  });

  return router;
}
