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
   * 公开按需解析并打包浏览器端 npm 依赖（预览工作台与公开分享页 /s/:slug 共用）。
   */
  router.post('/public/pkg/resolve', async (c) => {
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
