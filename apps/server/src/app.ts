import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { ZodError } from 'zod';
import { getDb } from './db/index.js';
import { createAdminRoutes } from './routes/admin.js';
import { createAttachmentRoutes } from './routes/attachments.js';
import { createAuthRoutes } from './routes/auth.js';
import { createHealthRoutes } from './routes/health.js';
import { createMarketplaceRoutes } from './routes/marketplace.js';
import { createMcpRoutes } from './routes/mcp.js';
import { createProfileRoutes } from './routes/profile.js';
import { createSessionRoutes } from './routes/sessions.js';
import { createSettingsRoutes } from './routes/settings.js';
import { createShareRoutes } from './routes/shares.js';
import { createSkillRoutes } from './routes/skills.js';
import { anonIdentityMiddleware } from './security/anonIdentity.js';
import { userAuthMiddleware } from './security/userAuth.js';
import { getActiveShareForOg } from './services/shareService.js';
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

function resolveSafeStaticFile(distDir: string, reqPathname: string): string | null {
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

  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }
  return null;
}

export function createApp(): Hono {
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(err.toResponse(), err.statusCode);
    }

    if (err instanceof ZodError) {
      const firstIssue = err.issues[0];
      const pathHint = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
      const message = firstIssue ? `${pathHint}${firstIssue.message}` : '请求参数校验失败';
      return c.json(formatErrorResponse('VALIDATION_ERROR', message), 400);
    }

    console.error('[server] 未捕获异常:', err);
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
  app.route('/api', createSettingsRoutes());
  app.route('/api', createSkillRoutes());
  app.route('/api', createShareRoutes());
  app.route('/api', createMcpRoutes());
  app.route('/api', createMarketplaceRoutes());
  app.route('/api', createAdminRoutes());

  app.all('/api/*', (c) => {
    return c.json(formatErrorResponse('NOT_FOUND', `接口不存在：${c.req.method} ${c.req.path}`), 404);
  });

  // 生产态分享页 /s/:slug 与 /s/:slug/ 动态注入安全转义后的 title 与 OpenGraph 元信息
  const handleShareOgPage = (c: Context) => {
    const webDistDir = getWebDistDir();
    const indexPath = path.join(webDistDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      return c.json(
        formatErrorResponse(
          'WEB_DIST_NOT_FOUND',
          '当前为后端独立模式，请运行 npm run dev 或先执行 npm run build 生成前端产物',
        ),
        404,
      );
    }

    const rawHtml = fs.readFileSync(indexPath, 'utf8');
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

  // 生产态托管 apps/web/dist 静态资源与 SPA 回退
  app.get('*', (c) => {
    const webDistDir = getWebDistDir();
    const indexPath = path.join(webDistDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      return c.json(
        formatErrorResponse(
          'WEB_DIST_NOT_FOUND',
          '当前为后端独立模式，请运行 npm run dev 或先执行 npm run build 生成前端产物',
        ),
        404,
      );
    }

    const reqPath = c.req.path;
    const matchedFile = resolveSafeStaticFile(webDistDir, reqPath);
    const isSandboxAsset = reqPath.startsWith('/sandbox/');

    if (matchedFile) {
      const content = fs.readFileSync(matchedFile);
      const headers: Record<string, string> = {
        'Content-Type': getMimeType(matchedFile),
      };
      if (isSandboxAsset) {
        // 离线沙箱 iframe 禁用 allow-same-origin，需允许 null 源跨域加载 wasm 与运行时脚本
        headers['Access-Control-Allow-Origin'] = '*';
        headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
        headers['Cache-Control'] = 'public, max-age=3600';
      } else if (reqPath.startsWith('/assets/')) {
        headers['Cache-Control'] = 'public, max-age=31536000, immutable';
      }
      return new Response(content, { status: 200, headers });
    }

    if (isSandboxAsset || reqPath.startsWith('/assets/')) {
      return c.json(formatErrorResponse('ASSET_NOT_FOUND', `静态资源不存在：${reqPath}`), 404);
    }

    const html = fs.readFileSync(indexPath);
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
