import { detectImageMagic, parseImageDimensions } from './attachmentService.js';

const DEFAULT_MAX_DIMENSION = 1600;
const DEFAULT_WEBP_QUALITY = 84;
const DEFAULT_MIN_BYTES_TO_OPTIMIZE = 200 * 1024;

export interface OptimizeGeneratedImageOptions {
  maxDimension?: number;
  quality?: number;
  minBytesToOptimize?: number;
}

export interface OptimizeGeneratedImageResult {
  buffer: Buffer;
  optimized: boolean;
  originalBytes: number;
  finalBytes: number;
  format: 'webp' | 'original';
}

/**
 * 将高分辨率或大体积的 AI 生成图片按需等比缩放并压缩为 WebP，降低磁盘占用与预览加载延迟。
 * 小于体积阈值且尺寸未超限的图片零开销直通返回；遇到解码异常或原生库缺失时静默回退原图。
 */
export async function optimizeGeneratedImageBuffer(
  buffer: Buffer,
  options?: OptimizeGeneratedImageOptions,
): Promise<OptimizeGeneratedImageResult> {
  const originalBytes = buffer.length;
  const passthrough: OptimizeGeneratedImageResult = {
    buffer,
    optimized: false,
    originalBytes,
    finalBytes: originalBytes,
    format: 'original',
  };

  if (originalBytes === 0) {
    return passthrough;
  }

  const detected = detectImageMagic(buffer);
  if (!detected) {
    return passthrough;
  }

  const maxDimension = Math.max(64, Math.floor(options?.maxDimension ?? DEFAULT_MAX_DIMENSION));
  const quality = Math.max(1, Math.min(100, Math.round(options?.quality ?? DEFAULT_WEBP_QUALITY)));
  const minBytesToOptimize = Math.max(
    0,
    Math.floor(options?.minBytesToOptimize ?? DEFAULT_MIN_BYTES_TO_OPTIMIZE),
  );

  const { width, height } = parseImageDimensions(buffer, detected.mimeType);
  const widthWithinLimit = width === null || width <= maxDimension;
  const heightWithinLimit = height === null || height <= maxDimension;

  // 体积低于阈值且宽高均在上限内时直接保留原图，避免给小图标或轻量测试样本引入额外编解码耗时
  if (originalBytes < minBytesToOptimize && widthWithinLimit && heightWithinLimit) {
    return passthrough;
  }

  try {
    const { default: sharp } = await import('sharp');
    const outBuf = await sharp(buffer)
      .rotate()
      .resize({
        width: maxDimension,
        height: maxDimension,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality, effort: 4 })
      .toBuffer();

    if (outBuf.length > 0 && outBuf.length < originalBytes) {
      return {
        buffer: outBuf,
        optimized: true,
        originalBytes,
        finalBytes: outBuf.length,
        format: 'webp',
      };
    }
  } catch {
    // 原生 sharp 不可用或个别非标位图解码异常时，回退原始图片字节不阻断生图主链路
  }

  return passthrough;
}
