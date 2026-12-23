import { Hono } from 'hono';
import { z } from 'zod';
import type {
  ImageServiceConfigResponse,
  TestImageServiceConfigRequest,
  TestProviderResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  isAdminRequest,
  recordAdminConfigAudit,
  requireAdminRoleMiddleware,
} from '../security/adminRoleGuard.js';
import {
  MAX_IMAGE_API_KEY_LEN,
  MAX_IMAGE_BASE_URL_LEN,
  MAX_IMAGE_MODEL_LEN,
  MAX_IMAGE_PROVIDER_NAME_LEN,
  MAX_IMAGE_SIZE_LEN,
  STANDALONE_IMAGE_PROVIDER_ID,
  imageConfigService,
} from '../services/imageConfigService.js';
import { testMediaServiceConnection } from '../services/mediaAssetService.js';
import { AppError } from '../utils/httpError.js';

const imagePresetSchema = z.enum(['openai', 'siliconflow', 'custom']);
const stockProviderSchema = z.enum(['none', 'unsplash', 'pexels']);

const updateImageConfigSchema = z.object({
  enabled: z.boolean().optional(),
  preset: imagePresetSchema.optional(),
  providerName: z
    .string()
    .trim()
    .max(MAX_IMAGE_PROVIDER_NAME_LEN, `服务名称不能超过 ${MAX_IMAGE_PROVIDER_NAME_LEN} 个字符`)
    .optional(),
  baseUrl: z
    .string()
    .trim()
    .max(MAX_IMAGE_BASE_URL_LEN, `接口地址不能超过 ${MAX_IMAGE_BASE_URL_LEN} 个字符`)
    .optional(),
  model: z
    .string()
    .trim()
    .max(MAX_IMAGE_MODEL_LEN, `模型名称不能超过 ${MAX_IMAGE_MODEL_LEN} 个字符`)
    .optional(),
  defaultSize: z
    .string()
    .trim()
    .max(MAX_IMAGE_SIZE_LEN, `默认尺寸不能超过 ${MAX_IMAGE_SIZE_LEN} 个字符`)
    .optional(),
  apiKey: z
    .string()
    .max(MAX_IMAGE_API_KEY_LEN, `API Key 长度不能超过 ${MAX_IMAGE_API_KEY_LEN} 个字符`)
    .optional(),
  clearApiKey: z.boolean().optional(),
  stockProvider: stockProviderSchema.optional(),
  stockApiKey: z
    .string()
    .max(MAX_IMAGE_API_KEY_LEN, `图库 API Key 长度不能超过 ${MAX_IMAGE_API_KEY_LEN} 个字符`)
    .optional(),
  clearStockApiKey: z.boolean().optional(),
});

const testImageConfigSchema = z
  .object({
    target: z.enum(['image', 'stock']).optional(),
    baseUrl: z
      .string()
      .trim()
      .max(MAX_IMAGE_BASE_URL_LEN, `接口地址不能超过 ${MAX_IMAGE_BASE_URL_LEN} 个字符`)
      .optional(),
    model: z
      .string()
      .trim()
      .max(MAX_IMAGE_MODEL_LEN, `模型名称不能超过 ${MAX_IMAGE_MODEL_LEN} 个字符`)
      .optional(),
    apiKey: z
      .string()
      .max(MAX_IMAGE_API_KEY_LEN, `API Key 长度不能超过 ${MAX_IMAGE_API_KEY_LEN} 个字符`)
      .optional(),
    clearApiKey: z.boolean().optional(),
    stockProvider: stockProviderSchema.optional(),
    stockApiKey: z
      .string()
      .max(MAX_IMAGE_API_KEY_LEN, `图库 API Key 长度不能超过 ${MAX_IMAGE_API_KEY_LEN} 个字符`)
      .optional(),
    clearStockApiKey: z.boolean().optional(),
  })
  .optional();

export function createMediaRoutes(): Hono {
  const router = new Hono();

  router.get('/media/capabilities', (c) => {
    const capabilities = imageConfigService.getCapabilities(getDb());
    return c.json(capabilities);
  });

  router.get('/media/config', (c) => {
    const db = getDb();
    const isAdmin = isAdminRequest(c);
    const body: ImageServiceConfigResponse = {
      config: imageConfigService.getConfigView(db, isAdmin),
      capabilities: imageConfigService.getCapabilities(db),
      canEditGlobal: isAdmin,
    };
    return c.json(body);
  });

  router.put('/media/config', requireAdminRoleMiddleware, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = updateImageConfigSchema.parse(raw);
    const db = getDb();
    const updatedConfig = imageConfigService.updateConfig(db, input);

    const clearedApiKey = Boolean(input.clearApiKey && !(input.apiKey && input.apiKey.trim()));
    const clearedStockApiKey = Boolean(
      input.clearStockApiKey && !(input.stockApiKey && input.stockApiKey.trim()),
    );
    recordAdminConfigAudit(c, 'admin.media.update', 'media', STANDALONE_IMAGE_PROVIDER_ID, {
      enabled: updatedConfig.enabled,
      preset: updatedConfig.preset,
      model: updatedConfig.model,
      defaultSize: updatedConfig.defaultSize,
      hasApiKey: updatedConfig.hasApiKey,
      clearedApiKey,
      stockProvider: updatedConfig.stockProvider,
      hasStockApiKey: updatedConfig.hasStockApiKey,
      clearedStockApiKey,
    });

    const body: ImageServiceConfigResponse = {
      config: updatedConfig,
      capabilities: imageConfigService.getCapabilities(db),
      canEditGlobal: true,
    };
    return c.json(body);
  });

  router.post('/media/test', requireAdminRoleMiddleware, async (c) => {
    let draft: TestImageServiceConfigRequest | undefined;
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      const text = await c.req.text();
      if (text.trim()) {
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
        }
        draft = testImageConfigSchema.parse(raw);
      }
    }

    const result: TestProviderResponse = await testMediaServiceConnection(
      getDb(),
      draft,
      c.req.raw?.signal,
    );
    return c.json(result);
  });

  return router;
}
