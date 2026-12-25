import type { DatabaseSync } from 'node:sqlite';
import type {
  TestImageServiceConfigRequest,
  TestProviderResponse,
} from '@snapbuild/shared';
import { validateExternalUrl } from '../security/urlGuard.js';
import { AppError } from '../utils/httpError.js';
import { detectImageMagic, persistSessionImageBuffer } from './attachmentService.js';
import {
  MAX_MEDIA_IMAGES_PER_RUN,
  imageConfigService,
  isLoopbackImageUrl,
} from './imageConfigService.js';
import { optimizeGeneratedImageBuffer } from './imageOptimizer.js';

export { MAX_MEDIA_IMAGES_PER_RUN };
export const MAX_MEDIA_IMAGE_BYTES = 10 * 1024 * 1024;
export const MEDIA_GENERATION_TIMEOUT_MS = 90_000;
export const MEDIA_DOWNLOAD_TIMEOUT_MS = 25_000;
export const MEDIA_TEST_TIMEOUT_MS = 15_000;

const MAX_REDIRECT_HOPS = 3;
const MAX_JSON_RESPONSE_BYTES = 24 * 1024 * 1024; // 兼容返回高分辨率 base64 PNG 的 JSON 响应
const MAX_ERROR_BODY_BYTES = 64 * 1024;

export type MediaAspectRatio = '1:1' | '16:9' | '4:3' | '3:4';
export type StockOrientation = 'landscape' | 'portrait' | 'squarish';

/**
 * 单次 Agent 运行的图片生成/图库落盘预算计数器（并发安全：Node 单线程同步扣减）。
 */
export class MediaRunBudget {
  private used = 0;
  constructor(public readonly maxImages: number = MAX_MEDIA_IMAGES_PER_RUN) {}

  getUsed(): number {
    return this.used;
  }

  getRemaining(): number {
    return Math.max(0, this.maxImages - this.used);
  }

  /** 预占最多 requested 张配额，返回实际成功预占的数量 */
  reserve(requested: number): number {
    const count = Math.max(0, Math.floor(requested));
    const remaining = this.getRemaining();
    const granted = Math.min(count, remaining);
    this.used += granted;
    return granted;
  }

  /** 失败或下载落盘未完成时返还对应预占数量 */
  release(count: number): void {
    const n = Math.max(0, Math.floor(count));
    this.used = Math.max(0, this.used - n);
  }
}

export interface GenerateImageAssetInput {
  sessionId: string | null;
  ownerId: string | null;
  messageId?: string | null;
  prompt: string;
  aspectRatio?: MediaAspectRatio;
  style?: string;
  signal?: AbortSignal;
  budget?: MediaRunBudget;
}

export interface GenerateImageAssetResult {
  ok: boolean;
  configured: boolean;
  budgetExceeded?: boolean;
  virtualUrl?: string;
  attachmentId?: string;
  name?: string;
  relativePath?: string;
  mimeType?: string;
  sizeBytes?: number;
  width?: number | null;
  height?: number | null;
  alt?: string;
  fallbackUrl?: string;
  hint?: string;
  error?: string;
}

export interface StockImageItemResult {
  virtualUrl: string;
  attachmentId: string;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  alt: string;
  credit: string;
}

export interface SearchStockImagesInput {
  sessionId: string | null;
  ownerId: string | null;
  messageId?: string | null;
  query: string;
  orientation?: StockOrientation;
  count?: number;
  signal?: AbortSignal;
  budget?: MediaRunBudget;
  /** 仅供自动化测试注入本地 mock 服务地址 */
  testOverrides?: {
    unsplashBaseUrl?: string;
    pexelsBaseUrl?: string;
    allowLoopbackDownload?: boolean;
  };
}

export interface SearchStockImagesResult {
  ok: boolean;
  configured: boolean;
  budgetExceeded?: boolean;
  provider?: 'unsplash' | 'pexels' | 'none';
  items: StockImageItemResult[];
  fallbackUrl?: string;
  fallbackHint?: string;
  error?: string;
}

function getAspectDimensions(aspectRatio?: MediaAspectRatio): {
  placeholderWidth: number;
  placeholderHeight: number;
  openaiSize: string;
  genericSize: string;
} {
  switch (aspectRatio) {
    case '16:9':
      return {
        placeholderWidth: 1280,
        placeholderHeight: 720,
        openaiSize: '1536x1024',
        genericSize: '1280x720',
      };
    case '4:3':
      return {
        placeholderWidth: 960,
        placeholderHeight: 720,
        openaiSize: '1536x1024',
        genericSize: '1024x768',
      };
    case '3:4':
      return {
        placeholderWidth: 720,
        placeholderHeight: 960,
        openaiSize: '1024x1536',
        genericSize: '768x1024',
      };
    case '1:1':
    default:
      return {
        placeholderWidth: 800,
        placeholderHeight: 800,
        openaiSize: '1024x1024',
        genericSize: '1024x1024',
      };
  }
}

export function buildPlaceholderFallbackUrl(
  query: string,
  aspectRatio?: MediaAspectRatio,
): string {
  const dims = getAspectDimensions(aspectRatio);
  const cleanQuery = query.replace(/\s+/g, ' ').trim().slice(0, 80) || 'visual';
  return `/placeholder.svg?height=${dims.placeholderHeight}&width=${dims.placeholderWidth}&query=${encodeURIComponent(cleanQuery)}`;
}

function resolveImagesGenerationEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new AppError(503, 'IMAGE_SERVICE_NOT_CONFIGURED', '生图服务未配置接口地址');
  }
  if (/\/images\/generations$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/images/generations`;
}

function resolveModelsProbeEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (/\/images\/generations$/i.test(trimmed)) {
    return trimmed.replace(/\/images\/generations$/i, '/models');
  }
  if (/\/models$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/models`;
}

function sanitizeMediaErrorDetail(rawText: string, secrets: string[]): string {
  if (!rawText) return '';
  let detail = '';
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { message?: string } | string;
      message?: string;
      detail?: string;
      errors?: string[];
    };
    if (typeof parsed.error === 'string') {
      detail = parsed.error;
    } else if (typeof parsed.error?.message === 'string') {
      detail = parsed.error.message;
    } else if (typeof parsed.message === 'string') {
      detail = parsed.message;
    } else if (typeof parsed.detail === 'string') {
      detail = parsed.detail;
    } else if (Array.isArray(parsed.errors) && typeof parsed.errors[0] === 'string') {
      detail = parsed.errors[0];
    }
  } catch {
    const trimmed = rawText.trim();
    if (!/^<!doctype\s+html/i.test(trimmed) && !/^<html[\s>]/i.test(trimmed)) {
      detail = trimmed;
    }
  }

  let sanitized = detail.replace(/\s+/g, ' ').trim();
  for (const secret of secrets) {
    const s = secret.trim();
    if (s.length >= 6) {
      sanitized = sanitized.split(s).join('[REDACTED]');
    }
  }
  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/Client-ID\s+[A-Za-z0-9._\-~+/]+=*/gi, 'Client-ID [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');

  return sanitized.slice(0, 220);
}

async function readResponseBufferBounded(
  response: Response,
  maxBytes: number,
  overflowMessage: string,
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      void response.body?.cancel().catch(() => {});
      throw new AppError(400, 'MEDIA_PAYLOAD_TOO_LARGE', overflowMessage);
    }
  }
  if (!response.body) {
    return Buffer.alloc(0);
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new AppError(400, 'MEDIA_PAYLOAD_TOO_LARGE', overflowMessage);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

function extractFetchFailureDetail(err: unknown): string {
  if (!(err instanceof Error)) {
    return String(err);
  }
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const rec = cause as { code?: unknown; message?: unknown };
    const code = typeof rec.code === 'string' && rec.code.trim() ? rec.code.trim() : '';
    const msg = typeof rec.message === 'string' && rec.message.trim() ? rec.message.trim() : '';
    if (code && msg && !msg.includes(code)) {
      return `${code}: ${msg}`;
    }
    if (msg) return msg;
    if (code) return code;
  }
  return err.message || '网络请求异常';
}

function shouldPreferB64JsonFormat(preset: string, model: string): boolean {
  const m = model.trim().toLowerCase();
  // OpenAI gpt-image-* 原生默认返回 b64_json，显式传 response_format 会被官方接口 400 拒绝
  if (/^(?:openai\/)?gpt-image-/.test(m)) {
    return false;
  }
  // 硅基流动生图接口固定返回临时 URL，不接受 OpenAI response_format 字段
  if (preset === 'siliconflow') {
    return false;
  }
  return true;
}

function isResponseFormatParamRejected(status: number, detail: string): boolean {
  if (status !== 400 && status !== 422) {
    return false;
  }
  if (/safety|content_policy|moderation|nsfw|quota|balance|billing|insufficient/i.test(detail)) {
    return false;
  }
  if (!detail) {
    return true;
  }
  return /response_format|unknown parameter|unrecognized|extra inputs|unexpected keyword|unsupported.*format|invalid.*parameter/i.test(
    detail,
  );
}

/**
 * SSRF 安全图片二进制下载器：禁用自动跳转，每跳重走 validateExternalUrl 校验（最多 3 跳），
 * 流式限制体积 <= MAX_MEDIA_IMAGE_BYTES。
 */
async function safeDownloadImageBytes(
  rawUrl: string,
  options: {
    allowLoopback: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<Buffer> {
  const timeoutMs = options.timeoutMs ?? MEDIA_DOWNLOAD_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  let currentUrl = rawUrl.trim();
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const validated = await validateExternalUrl(currentUrl, {
      allowLoopback: options.allowLoopback,
      strictNoLoopback: !options.allowLoopback,
    });

    let response: Response;
    try {
      response = await fetch(validated.href, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'image/png, image/jpeg, image/webp, image/gif, image/*;q=0.8',
        },
        signal: combinedSignal,
      });
    } catch (err) {
      const reason = extractFetchFailureDetail(err);
      throw new AppError(
        502,
        'MEDIA_DOWNLOAD_FAILED',
        `下载结果图片失败（${validated.hostname}）：${reason}`,
      );
    }

    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      const location = response.headers.get('location');
      void response.body?.cancel().catch(() => {});
      if (!location) {
        throw new AppError(
          502,
          'MEDIA_DOWNLOAD_FAILED',
          `下载结果图片失败（${validated.hostname}）：重定向缺少 Location 头`,
        );
      }
      if (hop >= MAX_REDIRECT_HOPS) {
        throw new AppError(
          502,
          'MEDIA_DOWNLOAD_FAILED',
          `下载结果图片失败（${validated.hostname}）：重定向次数超限`,
        );
      }
      currentUrl = new URL(location, validated.href).href;
      continue;
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new AppError(
        502,
        'MEDIA_DOWNLOAD_FAILED',
        `下载结果图片失败（${validated.hostname}，HTTP ${response.status}）`,
      );
    }

    return readResponseBufferBounded(
      response,
      MAX_MEDIA_IMAGE_BYTES,
      `下载图片体积超过 ${Math.ceil(MAX_MEDIA_IMAGE_BYTES / (1024 * 1024))}MB 安全上限`,
    );
  }

  throw new AppError(502, 'MEDIA_DOWNLOAD_FAILED', '下载结果图片失败：重定向次数超限');
}

function decodeBase64Image(rawB64: string): Buffer {
  const cleaned = rawB64.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  if (!cleaned) {
    throw new AppError(502, 'MEDIA_INVALID_B64', '上游返回的 base64 图片数据为空');
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.byteLength === 0) {
    throw new AppError(502, 'MEDIA_INVALID_B64', '上游返回的 base64 图片解码失败');
  }
  if (buf.byteLength > MAX_MEDIA_IMAGE_BYTES) {
    throw new AppError(
      400,
      'MEDIA_PAYLOAD_TOO_LARGE',
      `生成图片体积超过 ${Math.ceil(MAX_MEDIA_IMAGE_BYTES / (1024 * 1024))}MB 上限`,
    );
  }
  return buf;
}

/**
 * 调用已配置的独立图片生成服务（兼容 OpenAI Images / SiliconFlow Flux / 自定义兼容网关），
 * 落盘为当前会话签名图片并返回 `/__snap_asset__/...`；未配置时平滑返回 placeholder 降级指引。
 */
export interface FetchPublicMediaAssetInput {
  sessionId: string | null;
  ownerId: string | null;
  messageId?: string | null;
  url: string;
  name?: string;
  signal?: AbortSignal;
  budget?: MediaRunBudget;
  allowLoopback?: boolean;
}

export interface FetchPublicMediaAssetResult {
  ok: boolean;
  budgetExceeded?: boolean;
  virtualUrl?: string;
  attachmentId?: string;
  name?: string;
  relativePath?: string;
  mimeType?: string;
  sizeBytes?: number;
  width?: number | null;
  height?: number | null;
  error?: string;
}

/**
 * 安全下载任意公开 HTTPS 图片或 3D 贴图（如 NASA 纹理、Poly Haven、jsDelivr、Wikimedia 等）并落盘为同源签名素材 `/__snap_asset__/...`：
 * 严格经过 SSRF 防护、重定向逐跳重检、<= 10MB 流式限额与真实图片魔数校验，无需配置 AI 生图 Key 即可使用。
 */
export async function fetchPublicMediaAsset(
  db: DatabaseSync,
  input: FetchPublicMediaAssetInput,
): Promise<FetchPublicMediaAssetResult> {
  const rawUrl = input.url.trim();
  if (!rawUrl) {
    return { ok: false, error: '缺少必填参数 url' };
  }

  let reserved = 0;
  if (input.budget) {
    reserved = input.budget.reserve(1);
    if (reserved === 0) {
      return {
        ok: false,
        budgetExceeded: true,
        error: `本轮媒体下载/生图已达上限（最多 ${input.budget.maxImages} 张）`,
      };
    }
  }

  try {
    const bytes = await safeDownloadImageBytes(rawUrl, {
      allowLoopback: Boolean(input.allowLoopback),
      timeoutMs: MEDIA_DOWNLOAD_TIMEOUT_MS,
      signal: input.signal,
    });
    const safeName =
      (input.name?.trim() || pathBaseFromUrl(rawUrl) || `media-${Date.now().toString(36)}.png`)
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .slice(0, 64) || 'media-asset.png';

    const saved = persistSessionImageBuffer(db, {
      sessionId: input.sessionId,
      ownerId: input.ownerId,
      messageId: input.messageId ?? null,
      buffer: bytes,
      nameHint: safeName,
      maxBytes: MAX_MEDIA_IMAGE_BYTES,
    });

    return {
      ok: true,
      virtualUrl: saved.virtualUrl,
      attachmentId: saved.id,
      name: saved.name,
      relativePath: saved.relativePath,
      mimeType: saved.mimeType,
      sizeBytes: saved.sizeBytes,
      width: saved.width,
      height: saved.height,
    };
  } catch (err) {
    if (input.budget && reserved > 0) {
      input.budget.release(reserved);
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function pathBaseFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const seg = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
    return seg.slice(0, 60);
  } catch {
    return '';
  }
}

export async function generateImageAsset(
  db: DatabaseSync,
  input: GenerateImageAssetInput,
): Promise<GenerateImageAssetResult> {
  const rawPrompt = input.prompt.trim().slice(0, 1600);
  const aspectRatio = input.aspectRatio;
  const fallbackUrl = buildPlaceholderFallbackUrl(rawPrompt, aspectRatio);

  if (!rawPrompt) {
    return {
      ok: false,
      configured: true,
      fallbackUrl,
      error: '缺少生图提示词 prompt',
    };
  }

  const runtime = imageConfigService.getImageRuntime(db);
  if (!runtime) {
    return {
      ok: false,
      configured: false,
      fallbackUrl,
      hint: `当前站点尚未配置 AI 生图服务，已自动降级。请使用离线占位图 "${fallbackUrl}" 或精致的排版与真实交互卡片呈现视觉锚点，严禁手绘大尺寸简笔画 SVG 冒充照片，也严禁手写无根据的外网图片链接。`,
    };
  }

  if (input.budget) {
    const granted = input.budget.reserve(1);
    if (granted === 0) {
      return {
        ok: false,
        configured: true,
        budgetExceeded: true,
        fallbackUrl,
        hint: `本轮生成图片数量已达上限（最多 ${input.budget.maxImages} 张），请复用已生成的 /__snap_asset__/... 图片或使用 "${fallbackUrl}" 完成其余卡片。`,
      };
    }
  }

  let persisted = false;
  try {
    const endpoint = resolveImagesGenerationEndpoint(runtime.baseUrl);
    const isLoopbackGateway = isLoopbackImageUrl(runtime.baseUrl);
    const validatedEndpoint = await validateExternalUrl(endpoint, {
      allowLoopback: isLoopbackGateway,
      strictNoLoopback: !isLoopbackGateway,
    });

    const dims = getAspectDimensions(aspectRatio);
    const size = aspectRatio
      ? runtime.preset === 'openai'
        ? dims.openaiSize
        : dims.genericSize
      : runtime.defaultSize || dims.genericSize;

    const styledPrompt = input.style?.trim()
      ? `${rawPrompt}. Visual style: ${input.style.trim().slice(0, 160)}`
      : rawPrompt;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (runtime.apiKey) {
      headers.Authorization = `Bearer ${runtime.apiKey}`;
    }

    const timeoutSignal = AbortSignal.timeout(MEDIA_GENERATION_TIMEOUT_MS);
    const combinedSignal = input.signal
      ? AbortSignal.any([input.signal, timeoutSignal])
      : timeoutSignal;

    // 优先请求 b64_json 由中转网关直接内联返回图片字节，避免国内服务器二次直连海外临时图床（如 imgen.x.ai）遇阻；
    // 若个别上游网关返回 400/422 拒绝 response_format 参数，自动剥离该字段重试一次。
    const basePayload: Record<string, unknown> = {
      model: runtime.model,
      prompt: styledPrompt,
      n: 1,
      size,
    };
    const preferB64 = shouldPreferB64JsonFormat(runtime.preset, runtime.model);
    const postGeneration = async (withB64Format: boolean): Promise<Response> => {
      const payload = withB64Format
        ? { ...basePayload, response_format: 'b64_json' }
        : basePayload;
      try {
        return await fetch(validatedEndpoint.href, {
          method: 'POST',
          redirect: 'error',
          headers,
          body: JSON.stringify(payload),
          signal: combinedSignal,
        });
      } catch (err) {
        const reason = extractFetchFailureDetail(err);
        throw new AppError(
          502,
          'MEDIA_GENERATION_NETWORK_ERROR',
          `请求生图接口失败（${validatedEndpoint.hostname}）：${reason}`,
        );
      }
    };

    let response = await postGeneration(preferB64);

    if (!response.ok) {
      const errBuf = await readResponseBufferBounded(
        response,
        MAX_ERROR_BODY_BYTES,
        '上游错误响应过大',
      ).catch(() => Buffer.alloc(0));
      const detail = sanitizeMediaErrorDetail(errBuf.toString('utf8'), [runtime.apiKey]);

      if (preferB64 && isResponseFormatParamRejected(response.status, detail)) {
        response = await postGeneration(false);
        if (!response.ok) {
          const retryErrBuf = await readResponseBufferBounded(
            response,
            MAX_ERROR_BODY_BYTES,
            '上游错误响应过大',
          ).catch(() => Buffer.alloc(0));
          const retryDetail = sanitizeMediaErrorDetail(retryErrBuf.toString('utf8'), [
            runtime.apiKey,
          ]);
          return {
            ok: false,
            configured: true,
            fallbackUrl,
            error: `生图上游请求失败（HTTP ${response.status}）${retryDetail ? `：${retryDetail}` : ''}`,
            hint: `生图接口暂不可用，请平滑降级使用离线占位图 "${fallbackUrl}" 或高质感排版/交互视图，切勿手绘大尺寸 SVG 简笔画冒充照片。`,
          };
        }
      } else {
        return {
          ok: false,
          configured: true,
          fallbackUrl,
          error: `生图上游请求失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`,
          hint: `生图接口暂不可用，请平滑降级使用离线占位图 "${fallbackUrl}" 或高质感排版/交互视图，切勿手绘大尺寸 SVG 简笔画冒充照片。`,
        };
      }
    }

    const bodyBuf = await readResponseBufferBounded(
      response,
      MAX_JSON_RESPONSE_BYTES,
      '生图响应体超出安全上限',
    );
    const parsed = JSON.parse(bodyBuf.toString('utf8')) as {
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
      images?: Array<{ b64_json?: string; url?: string }>;
    };

    const first = parsed.data?.[0] ?? parsed.images?.[0];
    if (!first || (!first.b64_json && !first.url)) {
      return {
        ok: false,
        configured: true,
        fallbackUrl,
        error: '生图上游响应缺少 b64_json 或 url 字段',
        hint: `请平滑降级使用离线占位图 "${fallbackUrl}" 或高质感排版/交互视图，切勿手绘大尺寸 SVG 简笔画冒充照片。`,
      };
    }

    let imageBytes: Buffer;
    if (typeof first.b64_json === 'string' && first.b64_json.trim()) {
      imageBytes = decodeBase64Image(first.b64_json);
    } else if (typeof first.url === 'string' && first.url.trim()) {
      const allowLoopbackDownload = isLoopbackGateway && isLoopbackImageUrl(first.url);
      imageBytes = await safeDownloadImageBytes(first.url, {
        allowLoopback: allowLoopbackDownload,
        signal: input.signal,
      });
    } else {
      throw new AppError(502, 'MEDIA_EMPTY_IMAGE', '上游未返回有效图片内容');
    }

    // 在进入 sharp 压缩前先校验图片魔数，确保伪造或损坏载荷立刻失败
    if (!detectImageMagic(imageBytes)) {
      throw new AppError(
        400,
        'INVALID_IMAGE_MAGIC',
        '载荷未通过图片文件头魔数校验（仅支持真实 PNG、JPEG、GIF、WebP 图片）',
      );
    }

    const opt = await optimizeGeneratedImageBuffer(imageBytes);
    if (opt.optimized && opt.originalBytes > 0) {
      const savedRatio = (opt.originalBytes - opt.finalBytes) / opt.originalBytes;
      if (savedRatio > 0.4) {
        const origKb = (opt.originalBytes / 1024).toFixed(1);
        const finalKb = (opt.finalBytes / 1024).toFixed(1);
        const pct = Math.round(savedRatio * 100);
        console.info(`[media] 生成图片已优化为 WebP：${origKb} KB -> ${finalKb} KB（压缩 ${pct}%）`);
      }
    }

    const saved = persistSessionImageBuffer(db, {
      buffer: opt.buffer,
      ownerId: input.ownerId,
      sessionId: input.sessionId,
      messageId: input.messageId ?? null,
      nameHint: rawPrompt.slice(0, 32),
      maxBytes: MAX_MEDIA_IMAGE_BYTES,
    });
    persisted = true;

    return {
      ok: true,
      configured: true,
      virtualUrl: saved.virtualUrl,
      attachmentId: saved.id,
      name: saved.name,
      relativePath: saved.relativePath,
      mimeType: saved.mimeType,
      sizeBytes: saved.sizeBytes,
      width: saved.width,
      height: saved.height,
      alt: rawPrompt.slice(0, 120),
    };
  } catch (err) {
    const rawDetail =
      err instanceof AppError ? err.message : extractFetchFailureDetail(err);
    const msg = sanitizeMediaErrorDetail(rawDetail, [runtime.apiKey]);
    return {
      ok: false,
      configured: true,
      fallbackUrl,
      error: msg || '生图调用失败',
      hint: `图片生成失败（${msg || '网络异常'}），请改用离线占位图 "${fallbackUrl}" 或高质感排版/交互卡片继续完成页面，切勿手绘大尺寸 SVG 简笔画冒充照片。`,
    };
  } finally {
    if (!persisted && input.budget) {
      input.budget.release(1);
    }
  }
}

function orientationToAspect(orientation?: StockOrientation): MediaAspectRatio {
  if (orientation === 'portrait') return '3:4';
  if (orientation === 'squarish') return '1:1';
  return '16:9';
}

/**
 * 调用已配置的图库服务（Unsplash / Pexels）检索实景照片，并发下载并通过 SSRF + 魔数校验落盘为
 * 当前会话签名图片 `/__snap_asset__/...`；未配置时平滑返回降级提示。
 */
export async function searchStockImages(
  db: DatabaseSync,
  input: SearchStockImagesInput,
): Promise<SearchStockImagesResult> {
  const query = input.query.trim().slice(0, 160);
  const requestedCount = Math.max(1, Math.min(3, Math.floor(input.count ?? 1)));
  const fallbackUrl = buildPlaceholderFallbackUrl(query, orientationToAspect(input.orientation));

  if (!query) {
    return {
      ok: false,
      configured: true,
      items: [],
      fallbackUrl,
      error: '缺少图库检索关键词 query',
    };
  }

  const stockRt = imageConfigService.getStockRuntime(db);
  if (!stockRt) {
    return {
      ok: false,
      configured: false,
      provider: 'none',
      items: [],
      fallbackUrl,
      fallbackHint: `当前站点尚未配置 Unsplash/Pexels 图库检索服务。若已配置 AI 生图请优先调用 generate_image；否则请平滑降级使用离线占位图 "${fallbackUrl}" 或高质感排版/交互卡片，严禁手绘大尺寸 SVG 冒充照片或编造外网图床链接。`,
    };
  }

  const effectiveCount = input.budget ? input.budget.reserve(requestedCount) : requestedCount;
  if (effectiveCount === 0) {
    return {
      ok: false,
      configured: true,
      budgetExceeded: true,
      provider: stockRt.provider,
      items: [],
      fallbackUrl,
      fallbackHint: `本轮媒体图片落盘配额已达上限（最多 ${input.budget?.maxImages ?? MAX_MEDIA_IMAGES_PER_RUN} 张），请复用已获得的 /__snap_asset__/... 路径或使用 "${fallbackUrl}"。`,
    };
  }

  let persistedCount = 0;
  try {
    const allowLoopbackTest = Boolean(input.testOverrides?.allowLoopbackDownload);
    let searchUrl: string;
    const headers: Record<string, string> = { Accept: 'application/json' };

    if (stockRt.provider === 'unsplash') {
      const base = (input.testOverrides?.unsplashBaseUrl ?? 'https://api.unsplash.com').replace(
        /\/+$/,
        '',
      );
      const qs = new URLSearchParams({
        query,
        per_page: String(effectiveCount),
      });
      if (input.orientation) {
        qs.set('orientation', input.orientation);
      }
      searchUrl = `${base}/search/photos?${qs.toString()}`;
      headers.Authorization = `Client-ID ${stockRt.apiKey}`;
      headers['Accept-Version'] = 'v1';
    } else {
      const base = (input.testOverrides?.pexelsBaseUrl ?? 'https://api.pexels.com').replace(
        /\/+$/,
        '',
      );
      const qs = new URLSearchParams({
        query,
        per_page: String(effectiveCount),
      });
      if (input.orientation) {
        qs.set('orientation', input.orientation === 'squarish' ? 'square' : input.orientation);
      }
      searchUrl = `${base}/v1/search?${qs.toString()}`;
      headers.Authorization = stockRt.apiKey;
    }

    const validatedSearchUrl = await validateExternalUrl(searchUrl, {
      allowLoopback: allowLoopbackTest,
      strictNoLoopback: !allowLoopbackTest,
    });

    const timeoutSignal = AbortSignal.timeout(MEDIA_DOWNLOAD_TIMEOUT_MS);
    const combinedSignal = input.signal
      ? AbortSignal.any([input.signal, timeoutSignal])
      : timeoutSignal;

    const searchRes = await fetch(validatedSearchUrl.href, {
      method: 'GET',
      redirect: 'error',
      headers,
      signal: combinedSignal,
    });

    if (!searchRes.ok) {
      const errBuf = await readResponseBufferBounded(
        searchRes,
        MAX_ERROR_BODY_BYTES,
        '图库错误响应过大',
      ).catch(() => Buffer.alloc(0));
      const detail = sanitizeMediaErrorDetail(errBuf.toString('utf8'), [stockRt.apiKey]);
      return {
        ok: false,
        configured: true,
        provider: stockRt.provider,
        items: [],
        fallbackUrl,
        error: `图库检索请求失败（HTTP ${searchRes.status}）${detail ? `：${detail}` : ''}`,
        fallbackHint: `图库服务暂不可用，请平滑降级使用离线占位图 "${fallbackUrl}" 或高质感排版/交互卡片，切勿手绘大尺寸 SVG 简笔画冒充照片。`,
      };
    }

    const bodyBuf = await readResponseBufferBounded(
      searchRes,
      2 * 1024 * 1024,
      '图库检索结果响应过大',
    );
    const parsed = JSON.parse(bodyBuf.toString('utf8')) as {
      results?: Array<{
        urls?: { regular?: string; small?: string };
        alt_description?: string | null;
        description?: string | null;
        user?: { name?: string };
      }>;
      photos?: Array<{
        src?: { large?: string; medium?: string };
        alt?: string | null;
        photographer?: string;
      }>;
    };

    const candidates: Array<{ url: string; alt: string; credit: string }> = [];
    if (stockRt.provider === 'unsplash') {
      for (const item of (parsed.results ?? []).slice(0, effectiveCount)) {
        const imgUrl = item.urls?.regular || item.urls?.small || '';
        if (!imgUrl) continue;
        candidates.push({
          url: imgUrl,
          alt: (item.alt_description || item.description || query).trim().slice(0, 120),
          credit: item.user?.name ? `Photo by ${item.user.name} on Unsplash` : 'Unsplash',
        });
      }
    } else {
      for (const item of (parsed.photos ?? []).slice(0, effectiveCount)) {
        const imgUrl = item.src?.large || item.src?.medium || '';
        if (!imgUrl) continue;
        candidates.push({
          url: imgUrl,
          alt: (item.alt || query).trim().slice(0, 120),
          credit: item.photographer ? `Photo by ${item.photographer} on Pexels` : 'Pexels',
        });
      }
    }

    if (candidates.length === 0) {
      return {
        ok: false,
        configured: true,
        provider: stockRt.provider,
        items: [],
        fallbackUrl,
        fallbackHint: `未在图库中检索到与「${query}」匹配的照片，可更换更简洁的英文关键词重试，或直接使用 "${fallbackUrl}"。`,
      };
    }

    const downloaded = await Promise.all(
      candidates.map(async (cand, idx): Promise<StockImageItemResult | null> => {
        try {
          const bytes = await safeDownloadImageBytes(cand.url, {
            allowLoopback: allowLoopbackTest && isLoopbackImageUrl(cand.url),
            signal: input.signal,
          });
          const saved = persistSessionImageBuffer(db, {
            buffer: bytes,
            ownerId: input.ownerId,
            sessionId: input.sessionId,
            messageId: input.messageId ?? null,
            nameHint: `${query.slice(0, 24)}-${idx + 1}`,
            maxBytes: MAX_MEDIA_IMAGE_BYTES,
          });
          return {
            virtualUrl: saved.virtualUrl,
            attachmentId: saved.id,
            name: saved.name,
            relativePath: saved.relativePath,
            mimeType: saved.mimeType,
            sizeBytes: saved.sizeBytes,
            width: saved.width,
            height: saved.height,
            alt: cand.alt,
            credit: cand.credit,
          };
        } catch {
          return null;
        }
      }),
    );

    const items = downloaded.filter((x): x is StockImageItemResult => x !== null);
    persistedCount = items.length;

    if (items.length === 0) {
      return {
        ok: false,
        configured: true,
        provider: stockRt.provider,
        items: [],
        fallbackUrl,
        error: '图库检索到候选图片但下载或魔数校验均未通过',
        fallbackHint: `请平滑降级使用离线占位图 "${fallbackUrl}" 或高质感排版/交互卡片，切勿手绘大尺寸 SVG 简笔画冒充照片。`,
      };
    }

    return {
      ok: true,
      configured: true,
      provider: stockRt.provider,
      items,
    };
  } catch (err) {
    const msg = sanitizeMediaErrorDetail(
      err instanceof Error ? err.message : String(err),
      [stockRt.apiKey],
    );
    return {
      ok: false,
      configured: true,
      provider: stockRt.provider,
      items: [],
      fallbackUrl,
      error: msg || '图库检索异常',
      fallbackHint: `图库检索失败（${msg || '网络异常'}），请改用 "${fallbackUrl}" 或其他可用图片资源。`,
    };
  } finally {
    if (input.budget && persistedCount < effectiveCount) {
      input.budget.release(effectiveCount - persistedCount);
    }
  }
}

/**
 * 独立测试生图服务或图库检索服务连通性：
 * - 生图服务轻量探测 `/models`（零生图费用，精准验证地址、网络与鉴权）；
 * - 图库服务发送 1 条最小检索探针验证 Unsplash / Pexels API Key。
 */
export async function testMediaServiceConnection(
  db: DatabaseSync,
  draft?: TestImageServiceConfigRequest,
  signal?: AbortSignal,
  testOverrides?: {
    unsplashBaseUrl?: string;
    pexelsBaseUrl?: string;
    allowLoopback?: boolean;
  },
): Promise<TestProviderResponse> {
  const startedAt = Date.now();
  const elapsed = () => Math.max(0, Date.now() - startedAt);

  const resolved = imageConfigService.resolveDraftForTest(db, draft);

  if (resolved.target === 'stock') {
    if (resolved.stockProvider === 'none') {
      return {
        ok: false,
        message: '请先选择图库服务商（Unsplash 或 Pexels）',
        latencyMs: elapsed(),
      };
    }
    if (!resolved.stockApiKey) {
      return {
        ok: false,
        message: `请先填写 ${resolved.stockProvider === 'unsplash' ? 'Unsplash Access Key' : 'Pexels API Key'}`,
        latencyMs: elapsed(),
      };
    }

    const allowLoopback = Boolean(testOverrides?.allowLoopback);
    const probeUrl =
      resolved.stockProvider === 'unsplash'
        ? `${(testOverrides?.unsplashBaseUrl ?? 'https://api.unsplash.com').replace(/\/+$/, '')}/search/photos?query=minimal&per_page=1`
        : `${(testOverrides?.pexelsBaseUrl ?? 'https://api.pexels.com').replace(/\/+$/, '')}/v1/search?query=minimal&per_page=1`;

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (resolved.stockProvider === 'unsplash') {
      headers.Authorization = `Client-ID ${resolved.stockApiKey}`;
      headers['Accept-Version'] = 'v1';
    } else {
      headers.Authorization = resolved.stockApiKey;
    }

    try {
      const validated = await validateExternalUrl(probeUrl, {
        allowLoopback,
        strictNoLoopback: !allowLoopback,
      });
      const timeoutSignal = AbortSignal.timeout(MEDIA_TEST_TIMEOUT_MS);
      const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      const res = await fetch(validated.href, {
        method: 'GET',
        redirect: 'error',
        headers,
        signal: combinedSignal,
      });
      if (!res.ok) {
        const errBuf = await readResponseBufferBounded(res, MAX_ERROR_BODY_BYTES, '').catch(() =>
          Buffer.alloc(0),
        );
        const detail = sanitizeMediaErrorDetail(errBuf.toString('utf8'), [resolved.stockApiKey]);
        return {
          ok: false,
          message:
            res.status === 401 || res.status === 403
              ? `图库 API Key 无效或无权限（HTTP ${res.status}）${detail ? `：${detail}` : ''}`
              : `图库服务连通性探测失败（HTTP ${res.status}）${detail ? `：${detail}` : ''}`,
          latencyMs: elapsed(),
        };
      }
      await readResponseBufferBounded(res, MAX_ERROR_BODY_BYTES, '').catch(() => Buffer.alloc(0));
      return {
        ok: true,
        message: `${resolved.stockProvider === 'unsplash' ? 'Unsplash' : 'Pexels'} 图库连接成功`,
        latencyMs: elapsed(),
      };
    } catch (err) {
      const detail = sanitizeMediaErrorDetail(
        err instanceof Error ? err.message : String(err),
        [resolved.stockApiKey],
      );
      return {
        ok: false,
        message: detail ? `无法连接图库服务：${detail}` : '无法连接图库服务，请检查网络与 API Key',
        latencyMs: elapsed(),
      };
    }
  }

  // target === 'image'
  if (!resolved.baseUrl) {
    return {
      ok: false,
      message: '请先填写生图服务接口地址（Base URL）',
      latencyMs: elapsed(),
    };
  }
  if (!resolved.model) {
    return {
      ok: false,
      message: '请先填写生图模型名称',
      latencyMs: elapsed(),
    };
  }

  const isLoopbackGateway = isLoopbackImageUrl(resolved.baseUrl);
  if (!isLoopbackGateway && !resolved.apiKey) {
    return {
      ok: false,
      message: '请先填写 API Key 再测试生图服务连接',
      latencyMs: elapsed(),
    };
  }

  let validatedProbeUrl: URL;
  try {
    const probeEndpoint = resolveModelsProbeEndpoint(resolved.baseUrl);
    validatedProbeUrl = await validateExternalUrl(probeEndpoint, {
      allowLoopback: isLoopbackGateway,
      strictNoLoopback: !isLoopbackGateway,
    });
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : '生图服务接口地址无效',
      latencyMs: elapsed(),
    };
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (resolved.apiKey) {
    headers.Authorization = `Bearer ${resolved.apiKey}`;
  }

  const timeoutSignal = AbortSignal.timeout(MEDIA_TEST_TIMEOUT_MS);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  try {
    const res = await fetch(validatedProbeUrl.href, {
      method: 'GET',
      redirect: 'error',
      headers,
      signal: combinedSignal,
    });

    if (!res.ok) {
      const errBuf = await readResponseBufferBounded(res, MAX_ERROR_BODY_BYTES, '').catch(() =>
        Buffer.alloc(0),
      );
      const detail = sanitizeMediaErrorDetail(errBuf.toString('utf8'), [resolved.apiKey]);
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          message: `生图服务 API Key 无效或无权限（HTTP ${res.status}）${detail ? `：${detail}` : ''}`,
          latencyMs: elapsed(),
        };
      }
      return {
        ok: false,
        message: `生图服务连通性探测失败（HTTP ${res.status}）${detail ? `：${detail}` : ''}`,
        latencyMs: elapsed(),
      };
    }

    const rawBuf = await readResponseBufferBounded(res, MAX_ERROR_BODY_BYTES, '').catch(() =>
      Buffer.alloc(0),
    );
    const rawText = rawBuf.toString('utf8').trim();
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (
      contentType === 'text/html' ||
      /^<!doctype\s+html/i.test(rawText) ||
      /^<html[\s>]/i.test(rawText)
    ) {
      return {
        ok: false,
        message: '生图服务上游返回了非预期 HTML 页面，请检查 Base URL 配置是否正确',
        latencyMs: elapsed(),
      };
    }

    return {
      ok: true,
      message: `生图服务连接成功（模型：${resolved.model}）`,
      latencyMs: elapsed(),
    };
  } catch (err) {
    if (timeoutSignal.aborted || (err instanceof Error && err.name === 'TimeoutError')) {
      return {
        ok: false,
        message: '生图服务连接探测超时（15秒），请检查网络或接口地址',
        latencyMs: elapsed(),
      };
    }
    const detail = sanitizeMediaErrorDetail(
      err instanceof Error ? err.message : String(err),
      [resolved.apiKey],
    );
    return {
      ok: false,
      message: detail ? `无法连接生图服务：${detail}` : '无法连接生图服务，请检查网络与地址配置',
      latencyMs: elapsed(),
    };
  }
}
