import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import type { BackendStack, FrontendStack } from '@snapbuild/shared';
import { getDb } from '../../db/index.js';
import { getShareRecordBySlug } from '../../db/repositories.js';
import { parseCookieHeader } from '../../security/anonIdentity.js';
import { createSafeFileWebStream } from '../../utils/fileStream.js';
import { getSharesDir, isPathInsideDir } from '../../utils/paths.js';
import {
  cleanupOrphanShareStaticBundles,
  getShareStaticDir,
  getShareStaticPreviewUrl,
  hasShareStaticBundle,
  isValidShareSlug,
  removeShareStaticBundle,
} from '../../utils/sharePaths.js';
import { getShareUnlockCookieName, verifyShareUnlockToken } from '../shareService.js';
import { workspaceSandboxManager } from './workspaceSandboxManager.js';

export {
  cleanupOrphanShareStaticBundles,
  getShareStaticDir,
  getShareStaticPreviewUrl,
  hasShareStaticBundle,
  isValidShareSlug,
  removeShareStaticBundle,
};

const STATIC_MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function getStaticMime(filePath: string): string {
  return STATIC_MIME_MAP[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * 为公开分享执行真实 `vite build --base /share-assets/<slug>/` 并原子落盘到 `data/shares/<slug>/`，
 * 让 `/s/:slug` 与作品广场缩略图 100% 忠实呈现工作区真实 Vite 效果（任意 npm 依赖、Vue SFC、public 静态资产与签名图）。
 */
export async function buildStaticBundleForShare(params: {
  db: DatabaseSync;
  slug: string;
  sessionId: string | null;
  files: Array<{ path: string; content: string }>;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  title: string;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; staticPreviewUrl: string | null; error?: string }> {
  const cleanSlug = params.slug.trim().toLowerCase();
  const targetDir = getShareStaticDir(cleanSlug);
  if (!targetDir) {
    return { ok: false, staticPreviewUrl: null, error: '非法分享 slug' };
  }
  if (workspaceSandboxManager.getEngineMode() !== 'workspace') {
    return { ok: false, staticPreviewUrl: null, error: '当前处于 legacy 离线沙箱模式' };
  }

  const sharesRoot = getSharesDir();
  const tmpOutDir = path.join(sharesRoot, `.tmp-${cleanSlug}-${Date.now()}`);
  fs.mkdirSync(tmpOutDir, { recursive: true });

  try {
    const buildRes = await workspaceSandboxManager.buildStaticBundleToDir({
      db: params.db,
      sessionId: params.sessionId || `share-build-${cleanSlug}`,
      files: params.files,
      frontendStack: params.frontendStack,
      backendStack: params.backendStack,
      entryFile: params.entryFile,
      title: params.title,
      basePath: `/share-assets/${cleanSlug}/`,
      outDir: tmpOutDir,
      signal: params.signal,
    });

    if (!buildRes.ok || !fs.existsSync(path.join(tmpOutDir, 'index.html'))) {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
      return {
        ok: false,
        staticPreviewUrl: null,
        error: buildRes.error || 'Vite 静态构建未产出 index.html',
      };
    }

    // 原子替换目标静态目录
    const backupDir = `${targetDir}.old-${Date.now()}`;
    const hadOld = fs.existsSync(targetDir);
    if (hadOld) {
      fs.renameSync(targetDir, backupDir);
    }
    try {
      fs.renameSync(tmpOutDir, targetDir);
      if (hadOld) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (swapErr) {
      if (hadOld && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
        try {
          fs.renameSync(backupDir, targetDir);
        } catch {
          // ignore
        }
      }
      throw swapErr;
    }

    return {
      ok: true,
      staticPreviewUrl: `/share-assets/${cleanSlug}/`,
    };
  } catch (err) {
    try {
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    return {
      ok: false,
      staticPreviewUrl: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function resolveSafeShareFile(
  shareDir: string,
  subPath: string,
): Promise<{ filePath: string; stat: fs.Stats; isIndexHtml: boolean } | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(subPath);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(shareDir);
  const candidate = path.resolve(resolvedRoot, rel || 'index.html');
  if (!isPathInsideDir(candidate, resolvedRoot)) {
    return null;
  }
  try {
    const stat = await fs.promises.stat(candidate);
    if (!stat.isFile()) return null;
    const realRoot = fs.realpathSync(resolvedRoot);
    const realFile = fs.realpathSync(candidate);
    if (!isPathInsideDir(realFile, realRoot)) return null;
    return {
      filePath: realFile,
      stat,
      isIndexHtml: realFile === path.join(realRoot, 'index.html'),
    };
  } catch {
    return null;
  }
}

/**
 * 挂载于 `/share-assets/:slug/*` 的公开分享 Vite 静态构建产物托管路由：
 * - 强校验分享记录未过期/未下架，带密码分享必须携带有效解锁 Cookie 才允许读取；
 * - 支持真实静态资产与客户端路由 SPA fallback 到 index.html。
 */
export function createShareStaticAssetRoutes(): Hono {
  const router = new Hono();

  const serveShareStatic = async (c: Context) => {
    const rawSlug = (c.req.param('slug') ?? '').trim().toLowerCase();
    const shareDir = getShareStaticDir(rawSlug);
    if (!shareDir || !fs.existsSync(path.join(shareDir, 'index.html'))) {
      return c.text('Share static bundle not found', 404);
    }

    const urlObj = new URL(c.req.url);
    const prefix = `/share-assets/${rawSlug}`;
    if (urlObj.pathname === prefix) {
      return c.redirect(`${prefix}/${urlObj.search}`, 302);
    }

    const db = getDb();
    const share = getShareRecordBySlug(db, rawSlug);
    if (
      !share ||
      share.status !== 'active' ||
      (share.expiresAt !== null && share.expiresAt <= Date.now())
    ) {
      return c.text('Share unavailable', 410);
    }

    if (share.passwordHash) {
      const cookies = parseCookieHeader(c.req.header('cookie'));
      const unlockToken = cookies[getShareUnlockCookieName(share.slug)];
      if (!verifyShareUnlockToken(unlockToken, share)) {
        return c.text('Share password required', 401);
      }
    }

    const subPath = urlObj.pathname.startsWith(prefix)
      ? urlObj.pathname.slice(prefix.length) || '/'
      : '/';

    let matched = await resolveSafeShareFile(shareDir, subPath);
    if (!matched && !path.extname(subPath)) {
      matched = await resolveSafeShareFile(shareDir, '/index.html');
    }
    if (!matched) {
      return c.text('Asset not found', 404);
    }

    const isHashedAsset = subPath.startsWith('/assets/');
    const headers: Record<string, string> = {
      'Content-Type': getStaticMime(matched.filePath),
      'Content-Length': String(matched.stat.size),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': isHashedAsset
        ? 'public, max-age=31536000, immutable'
        : matched.isIndexHtml
          ? 'no-cache'
          : 'public, max-age=3600',
    };

    if (c.req.method.toUpperCase() === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }

    const stream = createSafeFileWebStream(matched.filePath, c.req.raw.signal);
    return new Response(stream, { status: 200, headers });
  };

  router.get('/share-assets/:slug', serveShareStatic);
  router.get('/share-assets/:slug/*', serveShareStatic);
  return router;
}
