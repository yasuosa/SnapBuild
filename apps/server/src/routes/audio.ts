import { Hono } from 'hono';
import { z } from 'zod';
import type {
  SpeechServiceConfigResponse,
  TestProviderResponse,
  TestSpeechServiceConfigRequest,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  isAdminRequest,
  recordAdminConfigAudit,
  requireAdminRoleMiddleware,
} from '../security/adminRoleGuard.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import {
  getCurrentUser,
  getEffectiveOwnerId,
  requireAuthenticatedUser,
} from '../security/userAuth.js';
import {
  audioTranscribeService,
  testSpeechConnection,
} from '../services/audioTranscribeService.js';
import {
  MAX_AUDIO_DURATION_SEC,
  MAX_AUDIO_FILE_SIZE_BYTES,
  modelRoutingService,
} from '../services/modelRoutingService.js';
import { siteConfigService } from '../services/siteConfigService.js';
import {
  MAX_SPEECH_API_KEY_LEN,
  MAX_SPEECH_BASE_URL_LEN,
  MAX_SPEECH_MODEL_LEN,
  MAX_SPEECH_PROVIDER_NAME_LEN,
  STANDALONE_SPEECH_PROVIDER_ID,
  speechConfigService,
} from '../services/speechConfigService.js';
import { AppError } from '../utils/httpError.js';

// 为 multipart boundary 与少量文本字段（language/prompt）预留的头部开销上限
const MULTIPART_OVERHEAD_BYTES = 512 * 1024;
const SPEECH_LANGUAGE_RE = /^[a-zA-Z-]{2,16}$/;

const speechPresetSchema = z.enum(['siliconflow', 'openai', 'groq', 'custom']);

const updateSpeechConfigSchema = z.object({
  enabled: z.boolean().optional(),
  preset: speechPresetSchema.optional(),
  providerName: z
    .string()
    .trim()
    .max(MAX_SPEECH_PROVIDER_NAME_LEN, `服务名称不能超过 ${MAX_SPEECH_PROVIDER_NAME_LEN} 个字符`)
    .optional(),
  baseUrl: z
    .string()
    .trim()
    .max(MAX_SPEECH_BASE_URL_LEN, `接口地址不能超过 ${MAX_SPEECH_BASE_URL_LEN} 个字符`)
    .optional(),
  model: z
    .string()
    .trim()
    .max(MAX_SPEECH_MODEL_LEN, `模型名称不能超过 ${MAX_SPEECH_MODEL_LEN} 个字符`)
    .optional(),
  language: z
    .string()
    .trim()
    .refine(
      (val) => val === '' || val.toLowerCase() === 'auto' || SPEECH_LANGUAGE_RE.test(val),
      '默认语言格式无效，仅允许留空、auto 或标准语言代码（如 zh、en、zh-CN）',
    )
    .optional(),
  apiKey: z
    .string()
    .max(MAX_SPEECH_API_KEY_LEN, `API Key 长度不能超过 ${MAX_SPEECH_API_KEY_LEN} 个字符`)
    .optional(),
  clearApiKey: z.boolean().optional(),
});

const testSpeechConfigSchema = z
  .object({
    baseUrl: z
      .string()
      .trim()
      .max(MAX_SPEECH_BASE_URL_LEN, `接口地址不能超过 ${MAX_SPEECH_BASE_URL_LEN} 个字符`)
      .optional(),
    model: z
      .string()
      .trim()
      .max(MAX_SPEECH_MODEL_LEN, `模型名称不能超过 ${MAX_SPEECH_MODEL_LEN} 个字符`)
      .optional(),
    apiKey: z
      .string()
      .max(MAX_SPEECH_API_KEY_LEN, `API Key 长度不能超过 ${MAX_SPEECH_API_KEY_LEN} 个字符`)
      .optional(),
    clearApiKey: z.boolean().optional(),
  })
  .optional();

function formatMaxAudioSizeMb(): string {
  const mb = MAX_AUDIO_FILE_SIZE_BYTES / (1024 * 1024);
  return Number.isInteger(mb) ? `${mb}MB` : `${mb.toFixed(1)}MB`;
}

export function createAudioRoutes(): Hono {
  const router = new Hono();

  router.get('/audio/capabilities', (c) => {
    const capabilities = modelRoutingService.resolveSpeechCapabilities(getDb());
    return c.json(capabilities);
  });

  router.get('/audio/config', (c) => {
    const db = getDb();
    const isAdmin = isAdminRequest(c);
    const body: SpeechServiceConfigResponse = {
      config: speechConfigService.getConfigView(db, isAdmin),
      capabilities: modelRoutingService.resolveSpeechCapabilities(db),
      canEditGlobal: isAdmin,
    };
    return c.json(body);
  });

  router.put('/audio/config', requireAdminRoleMiddleware, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = updateSpeechConfigSchema.parse(raw);
    const db = getDb();
    const updatedConfig = speechConfigService.updateConfig(db, input);

    const clearedApiKey = Boolean(input.clearApiKey && !(input.apiKey && input.apiKey.trim()));
    recordAdminConfigAudit(c, 'admin.speech.update', 'speech', STANDALONE_SPEECH_PROVIDER_ID, {
      enabled: updatedConfig.enabled,
      preset: updatedConfig.preset,
      model: updatedConfig.model,
      hasApiKey: updatedConfig.hasApiKey,
      clearedApiKey,
    });

    const body: SpeechServiceConfigResponse = {
      config: updatedConfig,
      capabilities: modelRoutingService.resolveSpeechCapabilities(db),
      canEditGlobal: true,
    };
    return c.json(body);
  });

  router.post('/audio/test', requireAdminRoleMiddleware, async (c) => {
    let draft: TestSpeechServiceConfigRequest | undefined;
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
        draft = testSpeechConfigSchema.parse(raw);
      }
    }

    const result: TestProviderResponse = await testSpeechConnection(
      getDb(),
      draft,
      c.req.raw?.signal,
    );
    return c.json(result);
  });

  router.post('/audio/transcribe', async (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }

    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
      throw new AppError(
        400,
        'INVALID_MULTIPART',
        '语音转写请求必须使用 multipart/form-data 格式提交',
      );
    }

    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (
        Number.isFinite(contentLength) &&
        contentLength > MAX_AUDIO_FILE_SIZE_BYTES + MULTIPART_OVERHEAD_BYTES
      ) {
        throw new AppError(
          413,
          'AUDIO_TOO_LARGE',
          `音频文件体积超过 ${formatMaxAudioSizeMb()} 上限（建议单段录音不超过 ${MAX_AUDIO_DURATION_SEC} 秒）`,
        );
      }
    }

    // 已登录用户按账号归属限流避免同出口 NAT 误伤，未登录请求按 IP 哈希限流防止清 Cookie 绕过
    const currentUser = getCurrentUser(c);
    const rateLimitKey = currentUser
      ? `owner:${getEffectiveOwnerId(c)}`
      : `ip:${hashIp(getClientIp(c))}`;

    // 在解析 multipart body 前执行滑窗限流，避免高频请求消耗内存解析表单
    audioTranscribeService.consumeRateLimit(rateLimitKey);

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new AppError(400, 'INVALID_MULTIPART', '无法解析 multipart/form-data 表单数据');
    }

    const rawFile = formData.get('file');
    if (!rawFile || typeof rawFile === 'string' || typeof rawFile.arrayBuffer !== 'function') {
      throw new AppError(400, 'MISSING_AUDIO_FILE', '请通过 file 字段上传音频文件');
    }

    if (rawFile.size <= 0) {
      throw new AppError(400, 'EMPTY_AUDIO_FILE', '上传的音频文件为空，请重新录制后再试');
    }
    if (rawFile.size > MAX_AUDIO_FILE_SIZE_BYTES) {
      throw new AppError(
        413,
        'AUDIO_TOO_LARGE',
        `音频文件体积超过 ${formatMaxAudioSizeMb()} 上限（建议单段录音不超过 ${MAX_AUDIO_DURATION_SEC} 秒）`,
      );
    }

    const rawLanguage = formData.get('language');
    const language = typeof rawLanguage === 'string' ? rawLanguage : undefined;

    const rawPrompt = formData.get('prompt');
    const prompt = typeof rawPrompt === 'string' ? rawPrompt : undefined;

    const audioData = await rawFile.arrayBuffer();
    const result = await audioTranscribeService.transcribeAudio(db, {
      audioData,
      mimeType: typeof rawFile.type === 'string' ? rawFile.type : '',
      fileName: typeof rawFile.name === 'string' ? rawFile.name : '',
      language,
      prompt,
      rateLimitKey,
      skipRateLimit: true,
      signal: c.req.raw?.signal,
    });

    return c.json(result);
  });

  return router;
}
