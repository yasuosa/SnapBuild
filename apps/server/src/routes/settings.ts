import { Hono } from 'hono';
import { z } from 'zod';
import type {
  ProviderSettingsListResponse,
  TestProviderResponse,
  UpdateProviderConfigResponse,
} from '@snapbuild/shared';
import { providerRegistry } from '../llm/registry.js';
import { AppError } from '../utils/httpError.js';

const configValueSchema = z.union([z.string(), z.number(), z.boolean()]);

const updateProviderSchema = z.object({
  config: z.record(configValueSchema).optional(),
  secrets: z.record(z.string()).optional(),
  clearSecrets: z.array(z.string()).optional(),
  setActive: z.boolean().optional(),
});

const testProviderSchema = z
  .object({
    config: z.record(configValueSchema).optional(),
    secrets: z.record(z.string()).optional(),
    clearSecrets: z.array(z.string()).optional(),
  })
  .optional();

export function createSettingsRoutes(): Hono {
  const router = new Hono();

  router.get('/settings/providers', (c) => {
    const body: ProviderSettingsListResponse = {
      providers: providerRegistry.getProviderSettingsList(),
      activeProviderId: providerRegistry.getActiveProviderId(),
    };
    return c.json(body);
  });

  router.put('/settings/providers/:providerId', async (c) => {
    const providerId = c.req.param('providerId');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = updateProviderSchema.parse(raw);

    const updated = providerRegistry.updateProviderConfig(providerId, input);
    const body: UpdateProviderConfigResponse = updated;
    return c.json(body);
  });

  router.post('/settings/providers/:providerId/test', async (c) => {
    const providerId = c.req.param('providerId');
    let overrides:
      | {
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

  return router;
}
