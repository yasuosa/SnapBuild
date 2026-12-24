import { Hono } from 'hono';
import { z } from 'zod';
import {
  readDynamicPackageBundle,
  resolveDynamicPackages,
} from '../services/dynamicPackageService.js';
import { AppError } from '../utils/httpError.js';

const resolvePackagesSchema = z.object({
  specifiers: z.array(z.string().trim().min(1).max(180)).min(1).max(15),
});

const PKG_RATE_WINDOW_MS = 60_000;
const PKG_RATE_LIMIT_PER_IP = 30;
const pkgRateBuckets = new Map<string, { count: number; resetAt: number }>();

function assertPkgRateLimit(clientKey: string): void {
  const now = Date.now();
  const cur = pkgRateBuckets.get(clientKey);
  if (!cur || now >= cur.resetAt) {
    pkgRateBuckets.set(clientKey, { count: 1, resetAt: now + PKG_RATE_WINDOW_MS });
    return;
  }
  if (cur.count >= PKG_RATE_LIMIT_PER_IP) {
    throw new AppError(429, 'RATE_LIMITED', '旧版依赖解析请求过于频繁，请稍后再试');
  }
  cur.count += 1;
}

const SUBRESOURCE_ERROR_HEADERS: Record<string, string> = {
  'Content-Type': 'application/octet-stream',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};

export function createPackageRoutes(): Hono {
  const router = new Hono();

  /**
   * 兼容旧版离线快照的按需依赖解析端点（附带单 IP 限流护栏，新会话默认使用真实工作区 Vite 沙箱）。
   */
  router.post('/public/pkg/resolve', async (c) => {
    const clientIp =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip')?.trim() ||
      'local';
    assertPkgRateLimit(clientIp);
    const body = await c.req.json().catch(() => null);
    const parsed = resolvePackagesSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', '请提供 1~15 个合法的 npm 依赖包名');
    }

    const result = await resolveDynamicPackages(parsed.data.specifiers);
    return c.json(result, 200, {
      'Cache-Control': 'no-store',
    });
  });

  const serveBundle = (bundleKey: string, kind: 'js' | 'css', ifNoneMatch?: string) => {
    const bundle = readDynamicPackageBundle(bundleKey, kind);
    if (!bundle) {
      return new Response(null, {
        status: 404,
        headers: {
          ...SUBRESOURCE_ERROR_HEADERS,
          'X-SnapBuild-Error': 'PKG_BUNDLE_NOT_FOUND',
        },
      });
    }

    const headers: Record<string, string> = {
      'Content-Type': bundle.contentType,
      'Content-Length': String(bundle.content.byteLength),
      ETag: bundle.etag,
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    };

    if (ifNoneMatch && ifNoneMatch.trim() === bundle.etag) {
      return new Response(null, { status: 304, headers });
    }

    return new Response(new Uint8Array(bundle.content), {
      status: 200,
      headers,
    });
  };

  router.get('/public/pkg/:bundleKey/bundle.js', (c) => {
    const bundleKey = c.req.param('bundleKey') ?? '';
    return serveBundle(bundleKey, 'js', c.req.header('if-none-match'));
  });

  router.get('/public/pkg/:bundleKey/bundle.css', (c) => {
    const bundleKey = c.req.param('bundleKey') ?? '';
    return serveBundle(bundleKey, 'css', c.req.header('if-none-match'));
  });

  return router;
}
