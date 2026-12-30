import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getSession } from '../db/repositories.js';
import { getEffectiveOwnerId, requireAuthenticatedUser } from '../security/userAuth.js';
import { workspaceSandboxManager } from '../services/sandbox/workspaceSandboxManager.js';
import {
  listWorkspaceSqliteDatabases,
  queryWorkspaceSqliteTable,
  readWorkspaceEnvVars,
  writeWorkspaceEnvVars,
} from '../services/sandbox/workspaceOpsService.js';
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

const syncDraftsSchema = z.object({
  versionId: z.string().trim().max(80).optional(),
  files: z.record(z.string().max(260), z.string().max(1_000_000)).optional(),
  deletedPaths: z.array(z.string().max(260)).max(100).optional(),
  restoreBaseVersion: z.boolean().optional(),
  syncSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  syncClientId: z.string().trim().max(80).optional(),
  workspaceEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});

const updateEnvSchema = z.object({
  entries: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(64),
        value: z.string().max(2000),
      }),
    )
    .max(60),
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

  router.post('/sandbox/:sessionId/sync-drafts', async (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const body = syncDraftsSchema.parse(raw);
    if (body.files && Object.keys(body.files).length > 100) {
      throw new AppError(400, 'TOO_MANY_DRAFT_FILES', '单次草稿热同步最多支持 100 个文件');
    }
    const result = workspaceSandboxManager.syncDraftFilesToLiveWorkspace({
      db,
      sessionId,
      ownerId,
      versionId: body.versionId,
      files: body.files,
      deletedPaths: body.deletedPaths,
      restoreBaseVersion: body.restoreBaseVersion,
      syncSeq: body.syncSeq,
      syncClientId: body.syncClientId,
      workspaceEpoch: body.workspaceEpoch,
    });
    return c.json(result);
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

  // ==================== 会话私有 .env 环境变量配置（绝不随 ZIP/GitHub 导出） ====================

  router.get('/sandbox/:sessionId/env', (c) => {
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
    return c.json({ entries: readWorkspaceEnvVars(sessionId) });
  });

  router.put('/sandbox/:sessionId/env', async (c) => {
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
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const body = updateEnvSchema.parse(raw);
    const entries = writeWorkspaceEnvVars(sessionId, body.entries);
    return c.json({ entries });
  });

  // ==================== 工作区 SQLite 只读数据表检视 ====================

  router.get('/sandbox/:sessionId/databases', (c) => {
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
    return c.json({ databases: listWorkspaceSqliteDatabases(sessionId) });
  });

  router.get('/sandbox/:sessionId/databases/table', (c) => {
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
    const file = (c.req.query('file') ?? '').trim();
    const table = (c.req.query('table') ?? '').trim();
    const rawLimit = Number(c.req.query('limit') ?? 50);
    if (!file || !table) {
      throw new AppError(400, 'MISSING_DB_PARAMS', '请提供 file 与 table 查询参数');
    }
    const preview = queryWorkspaceSqliteTable(
      sessionId,
      file,
      table,
      Number.isFinite(rawLimit) ? rawLimit : 50,
    );
    return c.json(preview);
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
