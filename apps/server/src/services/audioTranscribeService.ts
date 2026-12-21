import type { DatabaseSync } from 'node:sqlite';
import type { AudioTranscribeResponse } from '@snapbuild/shared';
import { validateExternalUrl } from '../security/urlGuard.js';
import { AppError } from '../utils/httpError.js';
import {
  MAX_AUDIO_DURATION_SEC,
  MAX_AUDIO_FILE_SIZE_BYTES,
  modelRoutingService,
} from './modelRoutingService.js';

export const AUDIO_RATE_LIMIT_WINDOW_MS = 60_000;
export const AUDIO_RATE_LIMIT_MAX_REQUESTS = 10;
export const AUDIO_UPSTREAM_TIMEOUT_MS = 25_000;

const RATE_LIMIT_PRUNE_INTERVAL_MS = 60_000;
const RATE_LIMIT_PRUNE_SIZE_THRESHOLD = 500;
const RATE_LIMIT_MAX_BUCKETS = 5_000;
const MAX_UPSTREAM_SUCCESS_BODY_BYTES = 1024 * 1024;
const MAX_UPSTREAM_ERROR_BODY_BYTES = 64 * 1024;
const MAX_PROMPT_LENGTH = 200;
const LANGUAGE_CODE_RE = /^[a-zA-Z-]{2,16}$/;

export interface NormalizedAudioMeta {
  extension: string;
  mimeType: string;
  cleanFileName: string;
}

export interface TranscribeAudioInput {
  audioData: ArrayBuffer | Uint8Array;
  mimeType?: string;
  fileName?: string;
  language?: string;
  prompt?: string;
  rateLimitKey: string;
  skipRateLimit?: boolean;
  signal?: AbortSignal;
}

interface AudioFormatSpec {
  extension: string;
  mimeType: string;
}

const ALLOWED_AUDIO_MIME_MAP: Record<string, AudioFormatSpec> = {
  'audio/webm': { extension: '.webm', mimeType: 'audio/webm' },
  'video/webm': { extension: '.webm', mimeType: 'audio/webm' },
  'audio/mp4': { extension: '.m4a', mimeType: 'audio/mp4' },
  'audio/m4a': { extension: '.m4a', mimeType: 'audio/mp4' },
  'audio/x-m4a': { extension: '.m4a', mimeType: 'audio/mp4' },
  'video/mp4': { extension: '.m4a', mimeType: 'audio/mp4' },
  'audio/ogg': { extension: '.ogg', mimeType: 'audio/ogg' },
  'application/ogg': { extension: '.ogg', mimeType: 'audio/ogg' },
  'audio/wav': { extension: '.wav', mimeType: 'audio/wav' },
  'audio/wave': { extension: '.wav', mimeType: 'audio/wav' },
  'audio/x-wav': { extension: '.wav', mimeType: 'audio/wav' },
  'audio/mpeg': { extension: '.mp3', mimeType: 'audio/mpeg' },
  'audio/mp3': { extension: '.mp3', mimeType: 'audio/mpeg' },
  'audio/flac': { extension: '.flac', mimeType: 'audio/flac' },
  'audio/x-flac': { extension: '.flac', mimeType: 'audio/flac' },
};

const ALLOWED_AUDIO_EXT_MAP: Record<string, AudioFormatSpec> = {
  '.webm': { extension: '.webm', mimeType: 'audio/webm' },
  '.m4a': { extension: '.m4a', mimeType: 'audio/mp4' },
  '.mp4': { extension: '.m4a', mimeType: 'audio/mp4' },
  '.ogg': { extension: '.ogg', mimeType: 'audio/ogg' },
  '.wav': { extension: '.wav', mimeType: 'audio/wav' },
  '.mp3': { extension: '.mp3', mimeType: 'audio/mpeg' },
  '.flac': { extension: '.flac', mimeType: 'audio/flac' },
};

function formatMaxFileSizeMb(): string {
  const mb = MAX_AUDIO_FILE_SIZE_BYTES / (1024 * 1024);
  return Number.isInteger(mb) ? `${mb}MB` : `${mb.toFixed(1)}MB`;
}

function extractLowercaseExtension(fileName?: string): string {
  if (!fileName) {
    return '';
  }
  const trimmed = fileName.trim();
  if (!trimmed) {
    return '';
  }
  // 剥离可能夹带的路径分隔符，仅取最后一段的后缀
  const baseName = trimmed.split(/[\\/]/).pop() ?? '';
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === baseName.length - 1) {
    return '';
  }
  return baseName.slice(dotIdx).toLowerCase();
}

/**
 * 严格校验音频 MIME 类型与文件名后缀：
 * - 非空且具体的 MIME 剥离参数（如 ;codecs=opus）后必须命中白名单，禁止用伪造后缀绕过；
 * - 浏览器传空 type（经 multipart 序列化可能表现为 '' 或 application/octet-stream）时，按合法音频后缀兜底映射；
 * - 返回固定干净文件名（如 voice.webm / voice.m4a），杜绝透传客户端原始文件名。
 */
export function resolveAudioFormat(mimeType?: string, fileName?: string): NormalizedAudioMeta {
  const normalizedMime = (mimeType ?? '').split(';')[0].trim().toLowerCase();

  if (normalizedMime && normalizedMime !== 'application/octet-stream') {
    const matched = ALLOWED_AUDIO_MIME_MAP[normalizedMime];
    if (!matched) {
      throw new AppError(
        400,
        'UNSUPPORTED_AUDIO_TYPE',
        `不支持的音频格式（${normalizedMime}），仅支持 webm、m4a、ogg、wav、mp3、flac 音频`,
      );
    }
    return {
      extension: matched.extension,
      mimeType: matched.mimeType,
      cleanFileName: `voice${matched.extension}`,
    };
  }

  const ext = extractLowercaseExtension(fileName);
  const fallback = ext ? ALLOWED_AUDIO_EXT_MAP[ext] : undefined;
  if (!fallback) {
    throw new AppError(
      400,
      'UNSUPPORTED_AUDIO_TYPE',
      '无法识别音频格式，仅支持 webm、m4a、ogg、wav、mp3、flac 音频',
    );
  }

  return {
    extension: fallback.extension,
    mimeType: fallback.mimeType,
    cleanFileName: `voice${fallback.extension}`,
  };
}

/**
 * 归一化 OpenAI 兼容语音转写接口地址，兼容填写根 /v1、/chat/completions 或完整 /audio/transcriptions 路径。
 */
export function resolveTranscriptionEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new AppError(503, 'SPEECH_NOT_CONFIGURED', '语音转写服务未配置有效的接口地址');
  }
  if (/\/audio\/transcriptions$/i.test(trimmed)) {
    return trimmed;
  }
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed.replace(/\/chat\/completions$/i, '/audio/transcriptions');
  }
  return `${trimmed}/audio/transcriptions`;
}

async function validateSpeechEndpoint(endpoint: string, isByok: boolean): Promise<string> {
  if (isByok) {
    const validated = await validateExternalUrl(endpoint, {
      allowLoopback: false,
      strictNoLoopback: true,
    });
    return validated.href;
  }

  // 平台管理员配置允许本地回环或内网部署的 Whisper / FunASR 兼容网关，但仍限制协议为 http/https
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new AppError(400, 'INVALID_SPEECH_ENDPOINT', '语音转写上游接口地址格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError(
      400,
      'URL_PROTOCOL_FORBIDDEN',
      '语音转写接口地址仅支持 http:// 或 https:// 协议',
    );
  }
  if (!parsed.hostname) {
    throw new AppError(400, 'INVALID_SPEECH_ENDPOINT', '语音转写上游接口地址缺少有效主机名');
  }
  return parsed.href;
}

function normalizeLanguageParam(raw?: string): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') {
    return undefined;
  }
  if (!LANGUAGE_CODE_RE.test(trimmed)) {
    throw new AppError(
      400,
      'INVALID_AUDIO_LANGUAGE',
      '语言参数格式无效，请使用标准语言代码（如 zh、en、zh-CN）',
    );
  }
  return trimmed;
}

function normalizePromptParam(raw?: string): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim().slice(0, MAX_PROMPT_LENGTH);
  return trimmed || undefined;
}

function toBlobPart(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data;
  }
  if (
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
  ) {
    return data.buffer;
  }
  return data.slice().buffer;
}

async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
  throwOnExceed: boolean,
): Promise<string> {
  if (!response.body) {
    return '';
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (totalBytes + value.byteLength > maxBytes) {
        if (throwOnExceed) {
          await reader.cancel().catch(() => {});
          throw new AppError(
            502,
            'AUDIO_UPSTREAM_INVALID_RESPONSE',
            '语音转写上游响应体过大，已中止读取',
          );
        }
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes).toString('utf8');
}

function sanitizeUpstreamErrorDetail(rawText: string, apiKey: string): string {
  if (!rawText) {
    return '';
  }

  let detail = '';
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { message?: string } | string;
      message?: string;
      detail?: string;
    };
    if (typeof parsed.error === 'string') {
      detail = parsed.error;
    } else if (typeof parsed.error?.message === 'string') {
      detail = parsed.error.message;
    } else if (typeof parsed.message === 'string') {
      detail = parsed.message;
    } else if (typeof parsed.detail === 'string') {
      detail = parsed.detail;
    }
  } catch {
    const trimmed = rawText.trim();
    if (!/^<!doctype\s+html/i.test(trimmed) && !/^<html[\s>]/i.test(trimmed)) {
      detail = trimmed;
    }
  }

  if (!detail) {
    return '';
  }

  let sanitized = detail.replace(/\s+/g, ' ').trim();
  const trimmedKey = apiKey.trim();
  if (trimmedKey.length >= 6) {
    sanitized = sanitized.split(trimmedKey).join('[REDACTED]');
  }
  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');

  return sanitized.slice(0, 200);
}

function mapUpstreamHttpError(status: number, rawBody: string, apiKey: string): AppError {
  const detail = sanitizeUpstreamErrorDetail(rawBody, apiKey);
  const suffix = detail ? `：${detail}` : '';

  if (status === 401 || status === 403) {
    // 映射为 502 而非 401，避免前端将上游语音密钥失效误判为站点账号登录过期
    return new AppError(
      502,
      'AUDIO_UPSTREAM_AUTH_FAILED',
      `语音转写服务密钥无效或无访问权限，请检查模型配置中的 API Key${suffix}`,
    );
  }
  if (status === 404) {
    return new AppError(
      502,
      'AUDIO_UPSTREAM_NOT_FOUND',
      `语音转写接口或模型不存在，请检查 Base URL 与模型名称配置${suffix}`,
    );
  }
  if (status === 413) {
    return new AppError(
      413,
      'AUDIO_TOO_LARGE',
      `音频文件超过上游语音服务大小限制，请缩短录音时长后重试${suffix}`,
    );
  }
  if (status === 415) {
    return new AppError(
      400,
      'UNSUPPORTED_AUDIO_TYPE',
      `上游语音服务不支持当前音频格式${suffix}`,
    );
  }
  if (status === 400 || status === 422) {
    return new AppError(
      400,
      'AUDIO_UPSTREAM_BAD_REQUEST',
      `语音转写请求参数被上游拒绝${suffix}`,
    );
  }
  if (status === 429) {
    return new AppError(
      429,
      'AUDIO_UPSTREAM_RATE_LIMITED',
      `语音转写上游服务触发限流或配额不足，请稍后再试${suffix}`,
    );
  }
  if (status === 408 || status === 504) {
    return new AppError(
      504,
      'AUDIO_TRANSCRIBE_TIMEOUT',
      `语音转写上游服务响应超时，请稍后再试${suffix}`,
    );
  }
  if (status >= 500) {
    return new AppError(
      502,
      'AUDIO_UPSTREAM_ERROR',
      `语音转写上游服务暂时不可用（HTTP ${status}），请稍后重试${suffix}`,
    );
  }
  return new AppError(
    502,
    'AUDIO_UPSTREAM_ERROR',
    `语音转写上游请求失败（HTTP ${status}）${suffix}`,
  );
}

function parseUpstreamTranscript(
  rawBody: string,
  contentTypeHeader: string,
): { text: string; language?: string } {
  const contentType = contentTypeHeader.split(';')[0].trim().toLowerCase();
  const trimmed = rawBody.trim();

  if (contentType === 'text/html' || /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    throw new AppError(
      502,
      'AUDIO_UPSTREAM_INVALID_RESPONSE',
      '语音转写上游返回了非预期 HTML 页面，请检查接口地址配置是否正确',
    );
  }

  const looksLikeJson = contentType === 'application/json' || contentType.endsWith('+json') || trimmed.startsWith('{');
  if (looksLikeJson && trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as {
        text?: unknown;
        language?: unknown;
        data?: { text?: unknown; language?: unknown };
      };
      if (parsed && typeof parsed === 'object') {
        const directText = typeof parsed.text === 'string' ? parsed.text : undefined;
        const nestedText =
          directText === undefined && typeof parsed.data?.text === 'string'
            ? parsed.data.text
            : undefined;
        const text = directText ?? nestedText;
        if (text !== undefined) {
          const rawLang =
            typeof parsed.language === 'string'
              ? parsed.language
              : typeof parsed.data?.language === 'string'
                ? parsed.data.language
                : undefined;
          const language = rawLang?.trim() || undefined;
          return { text: text.trim(), ...(language ? { language } : {}) };
        }
      }
      if (contentType === 'application/json' || contentType.endsWith('+json')) {
        throw new AppError(
          502,
          'AUDIO_UPSTREAM_INVALID_RESPONSE',
          '语音转写上游 JSON 响应缺少 text 字段',
        );
      }
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      if (contentType === 'application/json' || contentType.endsWith('+json')) {
        throw new AppError(
          502,
          'AUDIO_UPSTREAM_INVALID_RESPONSE',
          '语音转写上游返回了无法解析的 JSON 响应',
        );
      }
    }
  }

  return { text: trimmed };
}

class AudioTranscribeService {
  private readonly rateBuckets = new Map<string, number[]>();
  private lastPrunedAt = 0;

  private pruneRateBuckets(now: number, force = false): void {
    const shouldPrune =
      force ||
      now - this.lastPrunedAt >= RATE_LIMIT_PRUNE_INTERVAL_MS ||
      this.rateBuckets.size >= RATE_LIMIT_PRUNE_SIZE_THRESHOLD;
    if (!shouldPrune) {
      return;
    }

    this.lastPrunedAt = now;
    for (const [key, timestamps] of this.rateBuckets.entries()) {
      const valid = timestamps.filter((ts) => now - ts < AUDIO_RATE_LIMIT_WINDOW_MS);
      if (valid.length === 0) {
        this.rateBuckets.delete(key);
      } else {
        this.rateBuckets.set(key, valid);
      }
    }

    // 兜底容量硬顶，防止海量随机键打满内存
    while (this.rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
      const oldestKey = this.rateBuckets.keys().next().value;
      if (!oldestKey) {
        break;
      }
      this.rateBuckets.delete(oldestKey);
    }
  }

  /**
   * 独立 60 秒滑窗限流：每个 ownerId（或匿名 IP 哈希）最多 10 次语音转写请求。
   */
  consumeRateLimit(rateLimitKey: string, now = Date.now()): void {
    const normalizedKey = rateLimitKey.trim() || 'anonymous';
    this.pruneRateBuckets(now);

    const existing = (this.rateBuckets.get(normalizedKey) ?? []).filter(
      (ts) => now - ts < AUDIO_RATE_LIMIT_WINDOW_MS,
    );

    if (existing.length >= AUDIO_RATE_LIMIT_MAX_REQUESTS) {
      this.rateBuckets.set(normalizedKey, existing);
      throw new AppError(429, 'AUDIO_RATE_LIMITED', '语音转写请求过于频繁，请稍后再试');
    }

    existing.push(now);
    this.rateBuckets.set(normalizedKey, existing);
  }

  /**
   * 纯内存语音转写代理：严禁写磁盘临时文件，校验音频格式/体积与上游地址后直接通过 multipart 转发。
   */
  async transcribeAudio(
    db: DatabaseSync,
    input: TranscribeAudioInput,
  ): Promise<AudioTranscribeResponse> {
    if (!input.skipRateLimit) {
      this.consumeRateLimit(input.rateLimitKey);
    }

    const byteLength = input.audioData.byteLength;
    if (byteLength <= 0) {
      throw new AppError(400, 'EMPTY_AUDIO_FILE', '上传的音频文件为空，请重新录制后再试');
    }
    if (byteLength > MAX_AUDIO_FILE_SIZE_BYTES) {
      throw new AppError(
        413,
        'AUDIO_TOO_LARGE',
        `音频文件体积超过 ${formatMaxFileSizeMb()} 上限（建议单段录音不超过 ${MAX_AUDIO_DURATION_SEC} 秒）`,
      );
    }

    const audioFormat = resolveAudioFormat(input.mimeType, input.fileName);
    const language = normalizeLanguageParam(input.language);
    const prompt = normalizePromptParam(input.prompt);

    const runtime = modelRoutingService.resolveSpeechRuntime(db);
    if (!runtime || !runtime.baseUrl?.trim() || !runtime.model?.trim()) {
      throw new AppError(
        503,
        'SPEECH_NOT_CONFIGURED',
        '当前站点尚未配置可用的服务端语音转写模型，请联系管理员或在模型设置中配置',
      );
    }

    const rawEndpoint = resolveTranscriptionEndpoint(runtime.baseUrl);
    const validatedEndpoint = await validateSpeechEndpoint(rawEndpoint, runtime.isByok);
    const apiKey = (runtime.apiKey ?? '').trim();

    const upstreamForm = new FormData();
    const audioBlob = new Blob([toBlobPart(input.audioData)], { type: audioFormat.mimeType });
    upstreamForm.append('file', audioBlob, audioFormat.cleanFileName);
    upstreamForm.append('model', runtime.model.trim());
    upstreamForm.append('response_format', 'json');
    if (language) {
      upstreamForm.append('language', language);
    }
    if (prompt) {
      upstreamForm.append('prompt', prompt);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const timeoutSignal = AbortSignal.timeout(AUDIO_UPSTREAM_TIMEOUT_MS);
    const combinedSignal = input.signal
      ? AbortSignal.any([input.signal, timeoutSignal])
      : timeoutSignal;

    const startedAt = Date.now();
    let response: Response;
    try {
      // 禁用自动重定向，防止恶意或误配置端点借助 302/307 绕过 SSRF 校验
      response = await fetch(validatedEndpoint, {
        method: 'POST',
        redirect: 'error',
        headers,
        body: upstreamForm,
        signal: combinedSignal,
      });
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      if (
        timeoutSignal.aborted ||
        (err instanceof Error && err.name === 'TimeoutError')
      ) {
        throw new AppError(
          504,
          'AUDIO_TRANSCRIBE_TIMEOUT',
          '语音转写服务响应超时（25秒），请稍后重试或缩短录音时长',
        );
      }
      if (input.signal?.aborted) {
        throw new AppError(408, 'AUDIO_TRANSCRIBE_ABORTED', '语音转写请求已取消');
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeDetail = sanitizeUpstreamErrorDetail(rawMsg, apiKey);
      throw new AppError(
        502,
        'AUDIO_UPSTREAM_NETWORK_ERROR',
        safeDetail
          ? `无法连接语音转写上游服务：${safeDetail}`
          : '无法连接语音转写上游服务，请检查网络或模型地址配置',
      );
    }

    if (!response.ok) {
      const errorText = await readResponseTextBounded(
        response,
        MAX_UPSTREAM_ERROR_BODY_BYTES,
        false,
      ).catch(() => '');
      throw mapUpstreamHttpError(response.status, errorText, apiKey);
    }

    let rawBody: string;
    try {
      rawBody = await readResponseTextBounded(response, MAX_UPSTREAM_SUCCESS_BODY_BYTES, true);
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      if (timeoutSignal.aborted) {
        throw new AppError(
          504,
          'AUDIO_TRANSCRIBE_TIMEOUT',
          '读取语音转写上游响应超时（25秒），请稍后重试',
        );
      }
      if (input.signal?.aborted) {
        throw new AppError(408, 'AUDIO_TRANSCRIBE_ABORTED', '语音转写请求已取消');
      }
      throw new AppError(502, 'AUDIO_UPSTREAM_INVALID_RESPONSE', '读取语音转写上游响应失败');
    }

    const parsed = parseUpstreamTranscript(rawBody, response.headers.get('content-type') ?? '');
    const durationMs = Math.max(0, Date.now() - startedAt);

    return {
      text: parsed.text,
      providerId: runtime.providerId,
      model: runtime.model.trim(),
      durationMs,
      ...(parsed.language ? { language: parsed.language } : {}),
    };
  }
}

export const audioTranscribeService = new AudioTranscribeService();
