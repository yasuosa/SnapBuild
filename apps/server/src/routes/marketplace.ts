import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  CustomTemplateListResponse,
  InstalledPluginDetailResponse,
  InstalledPluginListResponse,
  MarketplaceCatalogResponse,
  PluginKind,
  RegistrySyncResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { listCustomTemplates } from '../db/repositories.js';
import {
  PLUGIN_ID_RE,
  addMarketplaceRegistry,
  deleteMarketplaceRegistry,
  getMarketplaceCatalog,
  installMarketplacePlugin,
  listInstalledPlugins,
  syncMarketplaceRegistry,
  uninstallMarketplacePlugin,
  updateInstalledPlugin,
  uploadCustomCodePlugin,
} from '../services/marketplaceService.js';
import { AppError } from '../utils/httpError.js';

const configValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const permissionSchema = z.enum(['network', 'env', 'workspace_read']);

const installPluginSchema = z.object({
  pluginId: z.string().trim().min(1, '请指定 pluginId').max(80),
  confirmCodeExecution: z.boolean().optional(),
  config: z.record(configValueSchema).optional(),
  secrets: z.record(z.string().max(4000)).optional(),
});

const uploadCodePluginSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(PLUGIN_ID_RE, '插件 ID 必须以小写字母或数字开头，长度 2~61，仅允许小写字母、数字和连字符'),
  kind: z.enum(['provider', 'tool']),
  name: z.string().trim().min(1, '请填写插件名称').max(100),
  description: z.string().trim().max(500).optional().default(''),
  version: z.string().trim().max(40).optional(),
  author: z.string().trim().max(80).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  permissions: z.array(permissionSchema).max(6).optional(),
  code: z.string().min(1, '请提供插件 ESM 源码'),
  sha256: z.string().trim().max(128).optional(),
  confirmCodeExecution: z.boolean().optional(),
});

const updateInstalledPluginSchema = z.object({
  enabled: z.boolean().optional(),
  config: z.record(configValueSchema).optional(),
  secrets: z.record(z.string().max(4000)).optional(),
  clearSecrets: z.array(z.string()).optional(),
});

const addRegistrySchema = z.object({
  name: z.string().trim().min(1, '请填写远程源名称').max(80),
  url: z.string().trim().min(1, '请填写远程源 JSON URL').max(1000),
});

async function parseBody<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
  }
  return schema.parse(raw);
}

const VALID_KINDS = new Set<PluginKind>(['provider', 'tool', 'mcp', 'skill', 'template']);

export function createMarketplaceRoutes(): Hono {
  const router = new Hono();

  router.get('/marketplace/catalog', (c) => {
    const db = getDb();
    const rawKind = (c.req.query('kind') ?? '').trim() as PluginKind;
    const kind = VALID_KINDS.has(rawKind) ? rawKind : undefined;
    const q = (c.req.query('q') ?? '').trim() || undefined;
    const body: MarketplaceCatalogResponse = getMarketplaceCatalog(db, { kind, q });
    return c.json(body);
  });

  router.get('/marketplace/installed', (c) => {
    const db = getDb();
    const body: InstalledPluginListResponse = {
      plugins: listInstalledPlugins(db),
    };
    return c.json(body);
  });

  router.post('/marketplace/install', async (c) => {
    const input = await parseBody(c, installPluginSchema);
    const db = getDb();
    const plugin = await installMarketplacePlugin(db, input);
    const body: InstalledPluginDetailResponse = { plugin };
    return c.json(body, 201);
  });

  router.post('/marketplace/upload-code', async (c) => {
    const input = await parseBody(c, uploadCodePluginSchema);
    if (input.confirmCodeExecution !== true) {
      throw new AppError(
        400,
        'CODE_EXECUTION_APPROVAL_REQUIRED',
        '上传并执行第三方代码插件必须显式确认风险（confirmCodeExecution: true）',
      );
    }
    const db = getDb();
    const plugin = await uploadCustomCodePlugin(db, {
      ...input,
      confirmCodeExecution: true,
    });
    const body: InstalledPluginDetailResponse = { plugin };
    return c.json(body, 201);
  });

  router.patch('/marketplace/installed/:pluginId', async (c) => {
    const pluginId = c.req.param('pluginId');
    const input = await parseBody(c, updateInstalledPluginSchema);
    const db = getDb();
    const plugin = await updateInstalledPlugin(db, pluginId, input);
    const body: InstalledPluginDetailResponse = { plugin };
    return c.json(body);
  });

  router.delete('/marketplace/installed/:pluginId', async (c) => {
    const pluginId = c.req.param('pluginId');
    const db = getDb();
    await uninstallMarketplacePlugin(db, pluginId);
    return c.json({ ok: true });
  });

  router.post('/marketplace/registries', async (c) => {
    const input = await parseBody(c, addRegistrySchema);
    const db = getDb();
    const registry = await addMarketplaceRegistry(db, input);
    return c.json({ registry }, 201);
  });

  router.post('/marketplace/registries/:id/sync', async (c) => {
    const registryId = c.req.param('id');
    const db = getDb();
    const result: RegistrySyncResponse = await syncMarketplaceRegistry(
      db,
      registryId,
      c.req.raw.signal,
    );
    return c.json(result);
  });

  router.delete('/marketplace/registries/:id', (c) => {
    const registryId = c.req.param('id');
    const db = getDb();
    deleteMarketplaceRegistry(db, registryId);
    return c.json({ ok: true });
  });

  router.get('/templates', (c) => {
    const db = getDb();
    const body: CustomTemplateListResponse = {
      templates: listCustomTemplates(db, true),
    };
    return c.json(body);
  });

  return router;
}
