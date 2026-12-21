import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  CustomTemplateListResponse,
  InstalledPluginDetailResponse,
  InstalledPluginItem,
  InstalledPluginListResponse,
  MarketplaceCatalogResponse,
  PluginKind,
  PluginManifest,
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
import {
  isAdminRequest,
  recordAdminConfigAudit,
  requireAdminRoleMiddleware,
} from '../security/adminRoleGuard.js';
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

function extractSafeUrlOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin;
  } catch {
    return '';
  }
}

function sanitizeManifestForNonAdmin(manifest: PluginManifest): PluginManifest {
  const { codeUrl, mcpPreset, ...rest } = manifest;
  return {
    ...rest,
    ...(codeUrl ? { requiresCodeExecution: true } : {}),
    ...(mcpPreset
      ? {
          mcpPreset: {
            slug: mcpPreset.slug,
            transport: mcpPreset.transport,
            approvalPolicy: mcpPreset.approvalPolicy,
          },
        }
      : {}),
  };
}

/**
 * 对非管理员请求脱敏已安装插件敏感信息：清空 maskedSecrets、config、manifest.codeUrl
 * 及任何运行时附加的 codeUrl/lastError 字段，防止泄露内部端点或密钥掩码。
 */
function sanitizeInstalledPluginForNonAdmin(p: InstalledPluginItem): InstalledPluginItem {
  const sanitized: InstalledPluginItem & { codeUrl?: null; lastError?: null } = {
    ...p,
    manifest: sanitizeManifestForNonAdmin(p.manifest),
    config: {},
    maskedSecrets: {},
    ...('codeUrl' in p ? { codeUrl: null } : {}),
    ...('lastError' in p ? { lastError: null } : {}),
  };
  return sanitized;
}

export function createMarketplaceRoutes(): Hono {
  const router = new Hono();

  router.get('/marketplace/catalog', (c) => {
    const db = getDb();
    const isAdmin = isAdminRequest(c);
    const rawKind = (c.req.query('kind') ?? '').trim() as PluginKind;
    const kind = VALID_KINDS.has(rawKind) ? rawKind : undefined;
    const q = (c.req.query('q') ?? '').trim() || undefined;
    const catalog = getMarketplaceCatalog(db, { kind, q });
    const body: MarketplaceCatalogResponse = isAdmin
      ? catalog
      : {
          items: catalog.items.map((item) => ({
            ...item,
            manifest: sanitizeManifestForNonAdmin(item.manifest),
            installedPlugin: item.installedPlugin
              ? sanitizeInstalledPluginForNonAdmin(item.installedPlugin)
              : null,
          })),
          registries: [],
        };
    return c.json(body);
  });

  router.get('/marketplace/installed', (c) => {
    const db = getDb();
    const isAdmin = isAdminRequest(c);
    const rawPlugins = listInstalledPlugins(db);
    const plugins = isAdmin ? rawPlugins : rawPlugins.map(sanitizeInstalledPluginForNonAdmin);
    const body: InstalledPluginListResponse = {
      plugins,
    };
    return c.json(body);
  });

  router.post('/marketplace/install', requireAdminRoleMiddleware, async (c) => {
    const input = await parseBody(c, installPluginSchema);
    const db = getDb();
    const plugin = await installMarketplacePlugin(db, input);
    recordAdminConfigAudit(c, 'admin.marketplace.install', 'plugin', plugin.pluginId, {
      kind: plugin.kind,
      sourceType: plugin.sourceType,
      version: plugin.version,
      confirmCodeExecution: Boolean(input.confirmCodeExecution),
      configKeys: Object.keys(input.config ?? {}),
      secretKeys: Object.entries(input.secrets ?? {})
        .filter(([, v]) => Boolean(v.trim()))
        .map(([k]) => k),
    });
    const body: InstalledPluginDetailResponse = { plugin };
    return c.json(body, 201);
  });

  router.post('/marketplace/upload-code', requireAdminRoleMiddleware, async (c) => {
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
    recordAdminConfigAudit(c, 'admin.marketplace.upload_code', 'plugin', plugin.pluginId, {
      kind: plugin.kind,
      name: plugin.manifest.name,
      version: plugin.version,
      codeSha256: plugin.codeSha256,
      codeBytes: Buffer.byteLength(input.code, 'utf8'),
      permissions: plugin.permissions,
    });
    const body: InstalledPluginDetailResponse = { plugin };
    return c.json(body, 201);
  });

  router.patch('/marketplace/installed/:pluginId', requireAdminRoleMiddleware, async (c) => {
    const pluginId = c.req.param('pluginId');
    const input = await parseBody(c, updateInstalledPluginSchema);
    const db = getDb();
    const plugin = await updateInstalledPlugin(db, pluginId, input);
    recordAdminConfigAudit(c, 'admin.marketplace.update', 'plugin', plugin.pluginId, {
      enabled: plugin.enabled,
      updatedConfigKeys: Object.keys(input.config ?? {}),
      updatedSecretKeys: Object.entries(input.secrets ?? {})
        .filter(([, v]) => Boolean(v.trim()))
        .map(([k]) => k),
      clearedSecretKeys: input.clearSecrets ?? [],
    });
    const body: InstalledPluginDetailResponse = { plugin };
    return c.json(body);
  });

  router.delete('/marketplace/installed/:pluginId', requireAdminRoleMiddleware, async (c) => {
    const pluginId = c.req.param('pluginId');
    const db = getDb();
    await uninstallMarketplacePlugin(db, pluginId);
    recordAdminConfigAudit(c, 'admin.marketplace.uninstall', 'plugin', pluginId, {});
    return c.json({ ok: true });
  });

  router.post('/marketplace/registries', requireAdminRoleMiddleware, async (c) => {
    const input = await parseBody(c, addRegistrySchema);
    const db = getDb();
    const registry = await addMarketplaceRegistry(db, input);
    recordAdminConfigAudit(c, 'admin.marketplace.registry_add', 'marketplace_registry', registry.id, {
      name: registry.name,
      origin: extractSafeUrlOrigin(registry.url),
    });
    return c.json({ registry }, 201);
  });

  router.post('/marketplace/registries/:id/sync', requireAdminRoleMiddleware, async (c) => {
    const registryId = c.req.param('id');
    const db = getDb();
    const result: RegistrySyncResponse = await syncMarketplaceRegistry(
      db,
      registryId,
      c.req.raw.signal,
    );
    recordAdminConfigAudit(c, 'admin.marketplace.registry_sync', 'marketplace_registry', registryId, {
      name: result.registry.name,
      itemCount: result.itemCount,
    });
    return c.json(result);
  });

  router.delete('/marketplace/registries/:id', requireAdminRoleMiddleware, (c) => {
    const registryId = c.req.param('id');
    const db = getDb();
    deleteMarketplaceRegistry(db, registryId);
    recordAdminConfigAudit(c, 'admin.marketplace.registry_delete', 'marketplace_registry', registryId, {});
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
