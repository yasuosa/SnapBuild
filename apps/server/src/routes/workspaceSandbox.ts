import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getSession } from '../db/repositories.js';
import { getEffectiveOwnerId, requireAuthenticatedUser } from '../security/userAuth.js';
import { workspaceSandboxManager } from '../services/sandbox/workspaceSandboxManager.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';

const startSandboxSchema = z
  .object({
    versionId: z.string().trim().max(80).optional(),
  })
  .optional();

const execSandboxSchema = z.object({
  command: z.string().trim().min(1).max(2000),
  cwdSubdir: z.string().trim().max(180).optional(),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
});

export function createWorkspaceSandboxRoutes(): Hono {
  const router = new Hono();

  router.get('/sandbox/capabilities', (c) => {
    return c.json(workspaceSandboxManager.getCapabilities());
  });

  router.get('/sandbox/:sessionId/status', (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    return c.json(workspaceSandboxManager.getStatus(sessionId, ownerId));
  });

  router.post('/sandbox/:sessionId/start', async (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    let parsed: { versionId?: string } | undefined;
    const ct = (c.req.header('content-type') ?? '').toLowerCase();
    if (ct.includes('application/json')) {
      const text = await c.req.text();
      if (text.trim()) {
        parsed = startSandboxSchema.parse(JSON.parse(text));
      }
    }
    const status = await workspaceSandboxManager.ensureLivePreview({
      db,
      sessionId,
      ownerId,
      versionId: parsed?.versionId,
      signal: c.req.raw.signal,
    });
    return c.json(status);
  });

  router.post('/sandbox/:sessionId/stop', async (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    const session = getSession(db, sessionId, ownerId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或无访问权限');
    }
    await workspaceSandboxManager.stopSession(sessionId);
    return c.json(workspaceSandboxManager.getStatus(sessionId, ownerId));
  });

  router.post('/sandbox/:sessionId/exec', async (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    const session = getSession(db, sessionId, ownerId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或无访问权限');
    }
    const body = execSandboxSchema.parse(await c.req.json());
    const result = await workspaceSandboxManager.execCommand(sessionId, body.command, {
      cwdSubdir: body.cwdSubdir,
      timeoutMs: body.timeoutMs,
      signal: c.req.raw.signal,
    });
    return c.json(result);
  });

  return router;
}

/**
 * 挂载在根路径 `/preview/:sessionId/:token/*` 的真实流式反向代理路由（支持 SSE / Cookie / Authorization）。
 */
export function createPreviewProxyRoutes(): Hono {
  const router = new Hono();

  const handleProxy = async (c: import('hono').Context) => {
    const sessionId = c.req.param('sessionId') ?? '';
    const token = c.req.param('token') ?? '';
    const urlObj = new URL(c.req.url);
    const prefix = `/preview/${sessionId}/${token}`;
    const method = c.req.method.toUpperCase();
    // 缺少尾部斜杠时统一 302 补齐，确保相对路径资源与路由始终解析在预览前缀之内
    if (urlObj.pathname === prefix && (method === 'GET' || method === 'HEAD')) {
      return c.redirect(`${prefix}/${urlObj.search}`, 302);
    }
    const subPath = `${urlObj.pathname.startsWith(prefix) ? urlObj.pathname.slice(prefix.length) || '/' : '/'}${urlObj.search}`;
    return workspaceSandboxManager.proxyHttpRequest({
      sessionId,
      proxyToken: token,
      subPath,
      method,
      headers: c.req.raw.headers,
      body: c.req.raw.body,
      signal: c.req.raw.signal,
    });
  };

  router.all('/preview/:sessionId/:token', handleProxy);
  router.all('/preview/:sessionId/:token/*', handleProxy);
  return router;
}
