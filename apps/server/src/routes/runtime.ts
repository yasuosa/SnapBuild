import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getEffectiveOwnerId, requireAuthenticatedUser } from '../security/userAuth.js';
import { fullstackRuntimeManager } from '../services/runtime/runtimeManager.js';
import { siteConfigService } from '../services/siteConfigService.js';

const startRuntimeSchema = z
  .object({
    versionId: z.string().trim().max(80).optional(),
  })
  .optional();

export function createRuntimeRoutes(): Hono {
  const router = new Hono();

  router.get('/runtime/capabilities', (c) => {
    const db = getDb();
    return c.json(fullstackRuntimeManager.getCapabilities(db));
  });

  router.get('/runtime/:sessionId/status', (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    return c.json(fullstackRuntimeManager.getStatus(db, sessionId, ownerId));
  });

  router.post('/runtime/:sessionId/start', async (c) => {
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
        parsed = startRuntimeSchema.parse(JSON.parse(text));
      }
    }
    const status = await fullstackRuntimeManager.startForSession(db, {
      sessionId,
      ownerId,
      versionId: parsed?.versionId,
    });
    return c.json(status);
  });

  router.post('/runtime/:sessionId/stop', async (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    await fullstackRuntimeManager.stopInstance(sessionId, ownerId);
    return c.json(fullstackRuntimeManager.getStatus(db, sessionId, ownerId));
  });

  router.options('/runtime/:sessionId/proxy/:token/*', () => {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS,HEAD',
        'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Requested-With',
      },
    });
  });

  // 128 位临时能力令牌代理端点：供无 Cookie 的隔离沙箱 iframe 调用该会话专属的 L2 后端实例
  router.all('/runtime/:sessionId/proxy/:token/*', async (c) => {
    const sessionId = c.req.param('sessionId');
    const proxyToken = c.req.param('token');
    const urlObj = new URL(c.req.url);
    const prefix = `/api/runtime/${sessionId}/proxy/${proxyToken}`;
    const subPath = `${urlObj.pathname.startsWith(prefix) ? urlObj.pathname.slice(prefix.length) || '/' : '/'}${urlObj.search}`;

    const method = c.req.method.toUpperCase();
    const body =
      method !== 'GET' && method !== 'HEAD' ? await c.req.arrayBuffer() : undefined;

    const proxied = await fullstackRuntimeManager.proxyRequest({
      sessionId,
      proxyToken,
      subPath,
      method,
      headers: c.req.raw.headers,
      body,
      signal: c.req.raw.signal,
    });

    return new Response(proxied.body, {
      status: proxied.status,
      headers: proxied.headers,
    });
  });

  return router;
}
