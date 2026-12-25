import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { ZodError } from 'zod';
import { getDb } from './db/index.js';
import { createAdminRoutes } from './routes/admin.js';
import { createAttachmentRoutes, createRootVirtualAssetRoutes } from './routes/attachments.js';
import { createAudioRoutes } from './routes/audio.js';
import { createAuthRoutes } from './routes/auth.js';
import { createDeployRoutes } from './routes/deploy.js';
import { createHealthRoutes } from './routes/health.js';
import { createMarketplaceRoutes } from './routes/marketplace.js';
import { createMcpRoutes } from './routes/mcp.js';
import { createMediaRoutes } from './routes/media.js';
import { createPackageRoutes } from './routes/packages.js';
import { createProfileRoutes } from './routes/profile.js';
import { createRuntimeRoutes } from './routes/runtime.js';
import { createPreviewProxyRoutes, createWorkspaceSandboxRoutes } from './routes/workspaceSandbox.js';
import { createSessionRoutes } from './routes/sessions.js';
import { createSettingsRoutes } from './routes/settings.js';
import { createShareRoutes } from './routes/shares.js';
import { createShareStaticAssetRoutes } from './services/sandbox/shareStaticBuilder.js';
import { createSkillRoutes } from './routes/skills.js';
import { anonIdentityMiddleware } from './security/anonIdentity.js';
import { userAuthMiddleware } from './security/userAuth.js';
import { getActiveShareForOg } from './services/shareService.js';
import { createSafeFileWebStream } from './utils/fileStream.js';
import { AppError, formatErrorResponse } from './utils/httpError.js';
import { getWebDistDir } from './utils/paths.js';

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

function escapeHtmlEntity(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function injectShareOgMeta(
  html: string,
  share: { title: string; description: string; frontendStack: string },
): string {
  const escapedTitle = escapeHtmlEntity(`${share.title} - SnapBuild`);
  const escapedDesc = escapeHtmlEntity(
    share.description || `由 SnapBuild 生成的在线可交互作品（${share.frontendStack}）`,
  );

  let nextHtml = /<title>[\s\S]*?<\/title>/i.test(html)
    ? html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapedTitle}</title>`)
    : html;

  const ogTags = [
    `<meta property="og:title" content="${escapedTitle}" />`,
    `<meta property="og:description" content="${escapedDesc}" />`,
    `<meta property="og:type" content="website" />`,
  ].join('\n    ');

  if (/<\/head>/i.test(nextHtml)) {
    nextHtml = nextHtml.replace(/<\/head>/i, () => `    ${ogTags}\n  </head>`);
  }

  return nextHtml;
}

function computeWeakEtag(stat: fs.Stats): string {
  return `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function normalizeEtagValue(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed;
}

function matchesIfNoneMatch(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) {
    return false;
  }
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') {
    return true;
  }
  const target = normalizeEtagValue(etag);
  return trimmed
    .split(',')
    .some((candidate) => normalizeEtagValue(candidate) === target);
}

async function resolveSafeStaticFile(
  distDir: string,
  reqPathname: string,
): Promise<{ filePath: string; stat: fs.Stats; isIndexHtml: boolean } | null> {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(reqPathname);
  } catch {
    return null;
  }

  const relative = decodedPath.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(distDir);
  const candidate = path.resolve(resolvedRoot, relative || 'index.html');

  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    return null;
  }

  try {
    const stat = await fs.promises.stat(candidate);
    if (!stat.isFile()) {
      return null;
    }
    // 校验符号链接解析后的真实路径，杜绝借助软链接越界读取静态根目录以外的文件
    const realRoot = fs.realpathSync(resolvedRoot);
    const realFile = fs.realpathSync(candidate);
    if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
      return null;
    }
    const isIndexHtml = realFile === path.join(realRoot, 'index.html');
    return { filePath: realFile, stat, isIndexHtml };
  } catch {
    return null;
  }
}

async function readSpaIndexHtml(indexPath: string): Promise<string | null> {
  try {
    return await fs.promises.readFile(indexPath, 'utf8');
  } catch {
    return null;
  }
}

export function createApp(): Hono {
  const app = new Hono();

  // Chromium ORB v0.2 会拦截跨源子资源的 text/plain + nosniff，且 @hono/node-server 在缺省 Content-Type 时会自动回填 text/plain；
  // 显式指定 application/octet-stream + 空响应体，兼顾 nosniff 安全基线与零 ORB 拦截。
  const crossOriginSubresourceErrorHeaders: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  };

  app.onError((err, c) => {
    const isCrossOriginSubresource =
      c.req.path.startsWith('/api/public/assets/') ||
      c.req.path.startsWith('/__snap_asset__/') ||
      c.req.path.startsWith('/api/public/pkg/') ||
      c.req.path.startsWith('/sandbox/');

    if (err instanceof AppError) {
      if (isCrossOriginSubresource) {
        return new Response(null, {
          status: err.statusCode,
          headers: {
            ...crossOriginSubresourceErrorHeaders,
            'X-SnapBuild-Error': err.code,
          },
        });
      }
      return c.json(err.toResponse(), err.statusCode);
    }

    if (err instanceof ZodError) {
      const firstIssue = err.issues[0];
      const pathHint = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
      const message = firstIssue ? `${pathHint}${firstIssue.message}` : '请求参数校验失败';
      return c.json(formatErrorResponse('VALIDATION_ERROR', message), 400);
    }

    console.error('[server] 未捕获异常:', err);
    if (isCrossOriginSubresource) {
      return new Response(null, {
        status: 500,
        headers: {
          ...crossOriginSubresourceErrorHeaders,
          'X-SnapBuild-Error': 'INTERNAL_ERROR',
        },
      });
    }
    return c.json(formatErrorResponse('INTERNAL_ERROR', '服务器内部错误，请查看服务端日志'), 500);
  });

  // 匿名身份 Cookie 与 C 端用户鉴权中间件必须按序挂载在全部 /api/* 路由之前
  app.use('/api/*', anonIdentityMiddleware);
  app.use('/api/*', userAuthMiddleware);

  app.route('/api', createHealthRoutes());
  app.route('/api', createAuthRoutes());
  app.route('/api', createProfileRoutes());
  app.route('/api', createSessionRoutes());
  app.route('/api', createAttachmentRoutes());
  app.route('/api', createAudioRoutes());
  app.route('/api', createMediaRoutes());
  app.route('/api', createPackageRoutes());
  app.route('/api', createRuntimeRoutes());
  app.route('/api', createWorkspaceSandboxRoutes());
  app.route('/api', createDeployRoutes());
  app.route('/api', createSettingsRoutes());
  app.route('/api', createSkillRoutes());
  app.route('/api', createShareRoutes());
  app.route('/api', createMcpRoutes());
  app.route('/api', createMarketplaceRoutes());
  app.route('/api', createAdminRoutes());

  app.route('/', createRootVirtualAssetRoutes());
  app.route('/', createShareStaticAssetRoutes());
  app.route('/', createPreviewProxyRoutes());

  app.all('/api/*', (c) => {
    return c.json(formatErrorResponse('NOT_FOUND', `接口不存在：${c.req.method} ${c.req.path}`), 404);
  });

  // 生产态分享页 /s/:slug 与 /s/:slug/ 动态注入安全转义后的 title 与 OpenGraph 元信息
  const handleShareOgPage = async (c: Context) => {
    const webDistDir = getWebDistDir();
    const indexPath = path.join(webDistDir, 'index.html');
    const rawHtml = await readSpaIndexHtml(indexPath);
    if (rawHtml === null) {
      return c.json(
        formatErrorResponse(
          'WEB_DIST_NOT_FOUND',
          '当前为后端独立模式，请运行 npm run dev 或先执行 npm run build 生成前端产物',
        ),
        404,
      );
    }

    const slug = (c.req.param('slug') ?? '').trim().toLowerCase();
    let finalHtml = rawHtml;
    try {
      const shareMeta = getActiveShareForOg(getDb(), slug);
      if (shareMeta) {
        finalHtml = injectShareOgMeta(rawHtml, shareMeta);
      }
    } catch {
      // 忽略异常回退原始 SPA HTML
    }

    return new Response(finalHtml, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  };

  app.get('/s/:slug', handleShareOgPage);
  app.get('/s/:slug/', handleShareOgPage);

  // 生产态异步流式托管 apps/web/dist 静态资源与 SPA 回退（支持 ETag / 304）
  app.get('*', async (c) => {
    const webDistDir = getWebDistDir();
    const indexPath = path.join(webDistDir, 'index.html');
    const reqPath = c.req.path;
    const isSandboxAsset = reqPath.startsWith('/sandbox/');

    let matched = await resolveSafeStaticFile(webDistDir, reqPath);
    if (!matched && isSandboxAsset) {
      // 仅执行 build:sandbox 尚未重建 apps/web/dist 时，回退读取 apps/web/public/sandbox/*
      matched = await resolveSafeStaticFile(path.resolve(webDistDir, '..', 'public'), reqPath);
    }
    if (matched) {
      const etag = computeWeakEtag(matched.stat);
      const baseHeaders: Record<string, string> = {
        'Content-Type': getMimeType(matched.filePath),
        ETag: etag,
      };
      if (isSandboxAsset) {
        // 离线沙箱 iframe 禁用 allow-same-origin，需允许 null 源跨域加载 wasm 与运行时脚本；
        // WOFF2/WOFF 字体文件本身内容稳定，启用长效 immutable 缓存，fonts.css 保持 1 小时缓存便于迭代
        baseHeaders['Access-Control-Allow-Origin'] = '*';
        baseHeaders['Cross-Origin-Resource-Policy'] = 'cross-origin';
        const lowerReqPath = reqPath.toLowerCase();
        const isImmutableSandboxFont =
          reqPath.startsWith('/sandbox/fonts/') &&
          (lowerReqPath.endsWith('.woff2') || lowerReqPath.endsWith('.woff'));
        baseHeaders['Cache-Control'] = isImmutableSandboxFont
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600';
      } else if (reqPath.startsWith('/assets/')) {
        baseHeaders['Cache-Control'] = 'public, max-age=31536000, immutable';
      } else if (matched.isIndexHtml) {
        baseHeaders['Cache-Control'] = 'no-cache';
      }

      if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
        return new Response(null, { status: 304, headers: baseHeaders });
      }

      const fileSize = matched.stat.size;
      baseHeaders['Accept-Ranges'] = 'bytes';

      // 支持标准单段 HTTP Range（Safari / iOS 播放 <video> 必需）
      const rangeHeader = c.req.header('range');
      if (rangeHeader && fileSize > 0) {
        const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (rangeMatch) {
          const rawStart = rangeMatch[1];
          const rawEnd = rangeMatch[2];
          let start = rawStart ? Number.parseInt(rawStart, 10) : 0;
          let end = rawEnd ? Number.parseInt(rawEnd, 10) : fileSize - 1;
          if (!rawStart && rawEnd) {
            const suffix = Number.parseInt(rawEnd, 10);
            start = Math.max(0, fileSize - suffix);
            end = fileSize - 1;
          }
          if (
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            start < 0 ||
            start >= fileSize ||
            end < start
          ) {
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${fileSize}` },
            });
          }
          end = Math.min(end, fileSize - 1);
          baseHeaders['Content-Range'] = `bytes ${start}-${end}/${fileSize}`;
          baseHeaders['Content-Length'] = String(end - start + 1);
          if (c.req.method.toUpperCase() === 'HEAD') {
            return new Response(null, { status: 206, headers: baseHeaders });
          }
          const rangeStream = createSafeFileWebStream(matched.filePath, c.req.raw.signal, {
            start,
            end,
          });
          return new Response(rangeStream, { status: 206, headers: baseHeaders });
        }
      }

      baseHeaders['Content-Length'] = String(fileSize);
      if (c.req.method.toUpperCase() === 'HEAD') {
        return new Response(null, { status: 200, headers: baseHeaders });
      }

      const webStream = createSafeFileWebStream(matched.filePath, c.req.raw.signal);
      return new Response(webStream, { status: 200, headers: baseHeaders });
    }

    if (isSandboxAsset) {
      return new Response(null, {
        status: 404,
        headers: {
          ...crossOriginSubresourceErrorHeaders,
          'X-SnapBuild-Error': 'ASSET_NOT_FOUND',
        },
      });
    }

    if (reqPath.startsWith('/assets/')) {
      return c.json(formatErrorResponse('ASSET_NOT_FOUND', `静态资源不存在：${reqPath}`), 404);
    }

    const html = await readSpaIndexHtml(indexPath);
    if (html === null) {
      return c.json(
        formatErrorResponse(
          'WEB_DIST_NOT_FOUND',
          '当前为后端独立模式，请运行 npm run dev 或先执行 npm run build 生成前端产物',
        ),
        404,
      );
    }

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  });

  return app;
}
