import { Hono } from 'hono';
import { z } from 'zod';
import type {
  DeleteCustomProviderResponse,
  ModelRoutingResponse,
  ProviderSettingsItem,
  ProviderSettingsListResponse,
  TestProviderResponse,
  UpdateProviderConfigResponse,
  UserByokSettingsResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { providerRegistry } from '../llm/registry.js';
import {
  isAdminRequest,
  recordAdminConfigAudit,
  requireAdminRoleMiddleware,
} from '../security/adminRoleGuard.js';
import { getEffectiveOwnerId, requireAuthenticatedUser } from '../security/userAuth.js';
import {
  deleteUserByokProvider,
  getUserByokSettings,
  testUserByokProvider,
  toggleUserByokMode,
  updateUserByokProvider,
} from '../services/byokService.js';
import { imageConfigService } from '../services/imageConfigService.js';
import { modelRoutingService } from '../services/modelRoutingService.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';

const configValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const apiFormatSchema = z.enum(['openai', 'anthropic', 'gemini']);

const createCustomProviderSchema = z.object({
  id: z.string().trim().max(60).optional(),
  name: z.string().trim().min(1, '请填写模型配置名称').max(80, '名称不能超过 80 字符'),
  description: z.string().trim().max(300, '备注说明不能超过 300 字符').optional(),
  apiFormat: apiFormatSchema,
  config: z.record(configValueSchema).optional(),
  secrets: z.record(z.string()).optional(),
  enabled: z.boolean().optional(),
  setActive: z.boolean().optional(),
});

const updateProviderSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(80, '名称不能超过 80 字符').optional(),
  description: z.string().trim().max(300, '备注说明不能超过 300 字符').optional(),
  apiFormat: apiFormatSchema.optional(),
  config: z.record(configValueSchema).optional(),
  secrets: z.record(z.string()).optional(),
  clearSecrets: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
  setActive: z.boolean().optional(),
});

const testCustomProviderSchema = z.object({
  apiFormat: apiFormatSchema,
  config: z.record(configValueSchema).optional(),
  secrets: z.record(z.string()).optional(),
  clearSecrets: z.array(z.string()).optional(),
});

const updateUserByokSchema = z.object({
  config: z.record(configValueSchema).optional(),
  secrets: z.record(z.string()).optional(),
  clearSecrets: z.array(z.string()).optional(),
  setActive: z.boolean().optional(),
  usePersonalKey: z.boolean().optional(),
});

const toggleByokSchema = z.object({
  usePersonalKey: z.boolean(),
});

const testProviderSchema = z
  .object({
    apiFormat: apiFormatSchema.optional(),
    config: z.record(configValueSchema).optional(),
    secrets: z.record(z.string()).optional(),
    clearSecrets: z.array(z.string()).optional(),
  })
  .optional();

const modelRoleSlotSchema = z.object({
  providerId: z.string().trim().max(80, '模型提供方标识不能超过 80 字符').nullable(),
  model: z.string().trim().max(160, '模型名称不能超过 160 字符').nullable().optional(),
});

const updateModelRoutingSchema = z.object({
  enableDualAgent: z.boolean().optional(),
  enableStuckConsult: z.boolean().optional(),
  enableVisionBridge: z.boolean().optional(),
  thinking: modelRoleSlotSchema.optional(),
  execution: modelRoleSlotSchema.optional(),
  vision: modelRoleSlotSchema.optional(),
  speech: modelRoleSlotSchema.optional(),
});

/**
 * 对非管理员请求脱敏全局 Provider 配置：隐藏 maskedSecrets 与自定义代理 URL，
 * 仅保留 isConfigured、默认配置及安全的非敏感选项字段。
 */
function sanitizeProviderItemForNonAdmin(item: ProviderSettingsItem): ProviderSettingsItem {
  const safeConfig: Record<string, string | number | boolean> = {};
  const urlKeys = new Set<string>(['baseUrl']);
  const secretKeys = new Set<string>();

  for (const field of item.meta.configSchema) {
    if (field.secret) {
      secretKeys.add(field.key);
      continue;
    }
    if (field.type === 'url') {
      urlKeys.add(field.key);
      if (field.defaultValue !== undefined) {
        safeConfig[field.key] = field.defaultValue;
      }
      continue;
    }
    if (field.defaultValue !== undefined) {
      safeConfig[field.key] = field.defaultValue;
    }
  }

  for (const [k, v] of Object.entries(item.config)) {
    if (secretKeys.has(k) || urlKeys.has(k) || k.toLowerCase().includes('url')) {
      continue;
    }
    safeConfig[k] = v;
  }

  return {
    ...item,
    config: safeConfig,
    maskedSecrets: {},
  };
}

export function createSettingsRoutes(): Hono {
  const router = new Hono();

  router.get('/settings/providers', (c) => {
    const db = getDb();
    const isAdmin = isAdminRequest(c);
    const allowUserByok = siteConfigService.getConfig(db).allowUserByok;
    const rawProviders = providerRegistry.getProviderSettingsList();
    // 管理员在后台看到全部渠道（含已停用）便于启停管理；普通用户仅看到已启用的模型渠道
    const providers = isAdmin
      ? rawProviders
      : rawProviders.filter((p) => p.enabled).map(sanitizeProviderItemForNonAdmin);

    const body: ProviderSettingsListResponse = {
      providers,
      activeProviderId: providerRegistry.getActiveProviderId(),
      canEditGlobal: isAdmin,
      allowUserByok,
      modelRouting: modelRoutingService.getConfig(db),
      speechCapabilities: modelRoutingService.resolveSpeechCapabilities(db),
      mediaCapabilities: imageConfigService.getCapabilities(db),
    };
    return c.json(body);
  });

  router.get('/settings/model-routing', (c) => {
    const db = getDb();
    const isAdmin = isAdminRequest(c);
    const body: ModelRoutingResponse = modelRoutingService.getModelRoutingResponse(db, isAdmin);
    return c.json(body);
  });

  router.put('/settings/model-routing', requireAdminRoleMiddleware, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = updateModelRoutingSchema.parse(raw);
    const db = getDb();
    const updated = modelRoutingService.updateConfig(db, input);

    recordAdminConfigAudit(c, 'admin.model_routing.update', 'model_routing', 'global', {
      enableDualAgent: updated.enableDualAgent,
      enableStuckConsult: updated.enableStuckConsult,
      enableVisionBridge: updated.enableVisionBridge,
      thinkingProviderId: updated.thinking.providerId,
      thinkingModel: updated.thinking.model ?? null,
      executionProviderId: updated.execution.providerId,
      executionModel: updated.execution.model ?? null,
      visionProviderId: updated.vision.providerId,
      visionModel: updated.vision.model ?? null,
      speechProviderId: updated.speech.providerId,
      speechModel: updated.speech.model ?? null,
    });

    const body: ModelRoutingResponse = modelRoutingService.getModelRoutingResponse(db, true);
    return c.json(body);
  });

  router.post('/settings/providers', requireAdminRoleMiddleware, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = createCustomProviderSchema.parse(raw);

    const created = providerRegistry.createCustomProvider(input);
    const secretKeys = Object.entries(input.secrets ?? {})
      .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
      .map(([key]) => key);
    recordAdminConfigAudit(c, 'admin.provider.create', 'provider', created.provider.meta.id, {
      name: created.provider.meta.name,
      apiFormat: input.apiFormat,
      setActive: Boolean(input.setActive),
      configKeys: Object.keys(input.config ?? {}),
      secretKeys,
      activeProviderId: created.activeProviderId,
    });
    const body: UpdateProviderConfigResponse = created;
    return c.json(body, 201);
  });

  router.post('/settings/providers/test-custom', requireAdminRoleMiddleware, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = testCustomProviderSchema.parse(raw);
    const result: TestProviderResponse = await providerRegistry.testAdhocCustomProvider(
      input,
      c.req.raw.signal,
    );
    return c.json(result);
  });

  router.put('/settings/providers/:providerId', requireAdminRoleMiddleware, async (c) => {
    const providerId = c.req.param('providerId');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = updateProviderSchema.parse(raw);

    const updated = providerRegistry.updateProviderConfig(providerId, input);
    const updatedSecretKeys = Object.entries(input.secrets ?? {})
      .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
      .map(([key]) => key);
    recordAdminConfigAudit(c, 'admin.provider.update', 'provider', providerId, {
      ...(input.name ? { name: input.name } : {}),
      ...(input.apiFormat ? { apiFormat: input.apiFormat } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      setActive: Boolean(input.setActive),
      updatedConfigKeys: Object.keys(input.config ?? {}),
      updatedSecretKeys,
      clearedSecretKeys: input.clearSecrets ?? [],
      activeProviderId: updated.activeProviderId,
    });
    const body: UpdateProviderConfigResponse = updated;
    return c.json(body);
  });

  router.delete('/settings/providers/:providerId', requireAdminRoleMiddleware, (c) => {
    const providerId = c.req.param('providerId');
    const result: DeleteCustomProviderResponse = providerRegistry.deleteCustomProvider(providerId);
    recordAdminConfigAudit(c, 'admin.provider.delete', 'provider', providerId, {
      activeProviderId: result.activeProviderId,
    });
    return c.json(result);
  });

  router.post('/settings/providers/:providerId/test', requireAdminRoleMiddleware, async (c) => {
    const providerId = c.req.param('providerId');
    let overrides:
      | {
          apiFormat?: 'openai' | 'anthropic' | 'gemini';
          config?: Record<string, string | number | boolean>;
          secrets?: Record<string, string>;
          clearSecrets?: string[];
        }
      | undefined;

    // 允许空请求体（测试已保存配置）或附带表单临时配置进行连接探测
    const contentType = c.req.header('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const text = await c.req.text();
      if (text.trim()) {
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
        }
        overrides = testProviderSchema.parse(raw);
      }
    }

    const result: TestProviderResponse = await providerRegistry.testProviderConnection(
      providerId,
      overrides,
      c.req.raw.signal,
    );
    return c.json(result);
  });

  // ==================== 登录用户个人 BYOK 接口 ====================

  router.get('/settings/my-providers', (c) => {
    requireAuthenticatedUser(c);
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const body: UserByokSettingsResponse = getUserByokSettings(db, ownerId);
    return c.json(body);
  });

  router.put('/settings/my-providers/:providerId', async (c) => {
    requireAuthenticatedUser(c);
    const providerId = c.req.param('providerId');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = updateUserByokSchema.parse(raw);
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const body: UserByokSettingsResponse = await updateUserByokProvider(
      db,
      ownerId,
      providerId,
      input,
    );
    return c.json(body);
  });

  router.delete('/settings/my-providers/:providerId', (c) => {
    requireAuthenticatedUser(c);
    const providerId = c.req.param('providerId');
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const body: UserByokSettingsResponse = deleteUserByokProvider(db, ownerId, providerId);
    return c.json(body);
  });

  router.post('/settings/my-providers/:providerId/test', async (c) => {
    requireAuthenticatedUser(c);
    const providerId = c.req.param('providerId');
    let overrides:
      | {
          config?: Record<string, string | number | boolean>;
          secrets?: Record<string, string>;
          clearSecrets?: string[];
        }
      | undefined;

    const contentType = c.req.header('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const text = await c.req.text();
      if (text.trim()) {
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
        }
        overrides = testProviderSchema.parse(raw);
      }
    }

    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const result: TestProviderResponse = await testUserByokProvider(
      db,
      ownerId,
      providerId,
      overrides,
      c.req.raw.signal,
    );
    return c.json(result);
  });

  router.post('/settings/my-byok/toggle', async (c) => {
    requireAuthenticatedUser(c);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = toggleByokSchema.parse(raw);
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const body: UserByokSettingsResponse = toggleUserByokMode(db, ownerId, input.usePersonalKey);
    return c.json(body);
  });

  return router;
}
