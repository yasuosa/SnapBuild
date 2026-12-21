import { Hono } from 'hono';
import { getDb } from '../db/index.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import {
  getCurrentUser,
  getEffectiveOwnerId,
  requireAuthenticatedUser,
} from '../security/userAuth.js';
import { audioTranscribeService } from '../services/audioTranscribeService.js';
import {
  MAX_AUDIO_DURATION_SEC,
  MAX_AUDIO_FILE_SIZE_BYTES,
  modelRoutingService,
} from '../services/modelRoutingService.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';

// 为 multipart boundary 与少量文本字段（language/prompt）预留的头部开销上限
const MULTIPART_OVERHEAD_BYTES = 512 * 1024;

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
