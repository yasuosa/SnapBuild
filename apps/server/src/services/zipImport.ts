import zlib from 'node:zlib';
import type { SkillFileKind } from '@snapbuild/shared';
import { AppError } from '../utils/httpError.js';

export const MAX_ZIP_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_SKILL_BUNDLE_TOTAL_BYTES = 4 * 1024 * 1024;
export const MAX_SKILL_BUNDLE_FILES = 30;
export const MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES = 200 * 1024;
export const MAX_SKILL_MD_FILE_BYTES = 64 * 1024;
export const MAX_SKILL_BUNDLE_PATH_SEGMENTS = 4;

const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.py']);
const RESOURCE_EXTENSIONS = new Set(['.md', '.txt', '.json', '.css', '.ts', '.tsx', '.svg']);

// 预计算 IEEE 802.3 CRC32 查找表
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getExtension(filename: string): string {
  const lower = filename.toLowerCase();
  const slashIdx = lower.lastIndexOf('/');
  const base = slashIdx === -1 ? lower : lower.slice(slashIdx + 1);
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) {
    return '';
  }
  return base.slice(dotIdx);
}

/**
 * 校验 Skill 附属文件路径（不含 SKILL.md），强制目录与扩展名白名单并阻断路径穿越与隐藏文件。
 */
export function validateSkillBundleFilePath(rawPath: string): {
  path: string;
  kind: SkillFileKind;
} {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new AppError(400, 'INVALID_SKILL_FILE_PATH', 'Skill 附属文件路径不能为空');
  }
  if (rawPath.includes('\0') || /[\x00-\x1f]/.test(rawPath)) {
    throw new AppError(400, 'INVALID_SKILL_FILE_PATH', '文件路径包含非法控制字符');
  }

  const normalized = rawPath.trim().replace(/\\/g, '/');
  if (
    normalized.startsWith('/') ||
    normalized.startsWith('//') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new AppError(400, 'INVALID_SKILL_FILE_PATH', `禁止使用绝对路径：${rawPath}`);
  }
  if (normalized.endsWith('/')) {
    throw new AppError(400, 'INVALID_SKILL_FILE_PATH', `路径不能指向目录：${rawPath}`);
  }

  const segments = normalized.split('/');
  if (segments.length < 2) {
    throw new AppError(
      400,
      'INVALID_SKILL_FILE_PATH',
      `附属文件必须位于 scripts/、references/ 或 assets/ 目录下：${rawPath}`,
    );
  }
  if (segments.length > MAX_SKILL_BUNDLE_PATH_SEGMENTS) {
    throw new AppError(
      400,
      'INVALID_SKILL_FILE_PATH',
      `附属文件路径嵌套层级过深（最多允许 ${MAX_SKILL_BUNDLE_PATH_SEGMENTS} 段）：${rawPath}`,
    );
  }

  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new AppError(400, 'INVALID_SKILL_FILE_PATH', `路径包含非法目录段：${rawPath}`);
    }
    if (seg.startsWith('.')) {
      throw new AppError(400, 'INVALID_SKILL_FILE_PATH', `禁止包含隐藏文件或目录：${rawPath}`);
    }
  }

  const topDir = segments[0];
  const finalPath = segments.join('/');
  const ext = getExtension(finalPath);

  if (topDir === 'scripts') {
    if (!SCRIPT_EXTENSIONS.has(ext)) {
      throw new AppError(
        400,
        'INVALID_SKILL_FILE_EXTENSION',
        `scripts/ 目录仅允许 .mjs/.js/.py 脚本文件：${finalPath}`,
      );
    }
    return { path: finalPath, kind: 'script' };
  }

  if (topDir === 'references' || topDir === 'assets') {
    if (!RESOURCE_EXTENSIONS.has(ext)) {
      throw new AppError(
        400,
        'INVALID_SKILL_FILE_EXTENSION',
        `${topDir}/ 目录仅允许 .md/.txt/.json/.css/.ts/.tsx/.svg 文件：${finalPath}`,
      );
    }
    return { path: finalPath, kind: topDir === 'references' ? 'reference' : 'asset' };
  }

  throw new AppError(
    400,
    'INVALID_SKILL_FILE_PATH',
    `仅允许 scripts/、references/、assets/ 子目录，非法路径：${finalPath}`,
  );
}

export interface ExtractedSkillBundleFile {
  path: string;
  kind: SkillFileKind;
  content: string;
  sizeBytes: number;
}

export interface ExtractedSkillZipResult {
  skillMd: string;
  files: ExtractedSkillBundleFile[];
  suggestedSlug: string | null;
}

interface RawZipFileEntry {
  rawPath: string;
  segments: string[];
  data: Buffer;
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        return i;
      }
    }
  }
  return -1;
}

function validateRawZipPath(rawName: string): { isDir: boolean; segments: string[]; clean: string } {
  if (!rawName || rawName.includes('\0') || /[\x00-\x1f]/.test(rawName)) {
    throw new AppError(400, 'INVALID_ZIP_ENTRY', 'ZIP 包内包含非法控制字符文件名');
  }
  const normalized = rawName.replace(/\\/g, '/');
  if (
    normalized.startsWith('/') ||
    normalized.startsWith('//') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new AppError(400, 'INVALID_ZIP_ENTRY', `ZIP 包禁止包含绝对路径：${rawName}`);
  }

  const isDir = normalized.endsWith('/');
  const trimmed = isDir ? normalized.replace(/\/+$/, '') : normalized;
  if (!trimmed) {
    return { isDir: true, segments: [], clean: '' };
  }

  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new AppError(400, 'INVALID_ZIP_ENTRY', `ZIP 包禁止路径穿越或空目录段：${rawName}`);
    }
    if (seg.startsWith('.')) {
      throw new AppError(400, 'INVALID_ZIP_ENTRY', `ZIP 包禁止包含隐藏文件或目录：${rawName}`);
    }
  }

  return { isDir, segments, clean: segments.join('/') };
}

/**
 * 零第三方依赖 PKZIP (Store=0 / Deflate=8) 安全解析器，用于 Skill Bundle 2.0 导入。
 */
export function extractSkillZip(input: Uint8Array | Buffer): ExtractedSkillZipResult {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);

  if (buf.byteLength < 22) {
    throw new AppError(400, 'INVALID_ZIP', '上传内容不是有效的 ZIP 压缩包');
  }
  if (buf.byteLength > MAX_ZIP_UPLOAD_BYTES) {
    throw new AppError(
      400,
      'ZIP_TOO_LARGE',
      `ZIP 包大小为 ${Math.ceil(buf.byteLength / 1024)}KB，超过 2MB 上限`,
    );
  }

  const eocdOffset = findEocdOffset(buf);
  if (eocdOffset === -1) {
    throw new AppError(400, 'INVALID_ZIP', '未找到有效的 ZIP 中央目录结束记录（EOCD）');
  }

  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const centralDirDisk = buf.readUInt16LE(eocdOffset + 6);
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || centralDirDisk !== 0) {
    throw new AppError(400, 'INVALID_ZIP', '不支持分卷压缩的 ZIP 文件');
  }
  if (
    entryCount === 0xffff ||
    centralDirSize === 0xffffffff ||
    centralDirOffset === 0xffffffff
  ) {
    throw new AppError(400, 'INVALID_ZIP', '暂不支持 ZIP64 格式');
  }
  if (centralDirOffset + centralDirSize > eocdOffset) {
    throw new AppError(400, 'INVALID_ZIP', 'ZIP 中央目录偏移越界，压缩包可能已损坏');
  }

  const rawEntries: RawZipFileEntry[] = [];
  let cursor = centralDirOffset;
  let totalDecompressedBytes = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > centralDirOffset + centralDirSize) {
      throw new AppError(400, 'INVALID_ZIP', 'ZIP 中央目录条目截断');
    }
    const sig = buf.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      throw new AppError(400, 'INVALID_ZIP', 'ZIP 中央目录条目标记无效');
    }

    const versionMadeBy = buf.readUInt16LE(cursor + 4);
    const flags = buf.readUInt16LE(cursor + 8);
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd + extraLen + commentLen > centralDirOffset + centralDirSize) {
      throw new AppError(400, 'INVALID_ZIP', 'ZIP 文件名元数据越界');
    }

    const rawName = buf.subarray(nameStart, nameEnd).toString('utf8');
    cursor = nameEnd + extraLen + commentLen;

    if ((flags & 0x0001) !== 0) {
      throw new AppError(400, 'ZIP_ENCRYPTED_FORBIDDEN', `不支持加密 ZIP 条目：${rawName}`);
    }

    // 拦截 Unix(3) 与 macOS(19) 符号链接条目（S_IFLNK = 0o120000）
    const hostOs = versionMadeBy >> 8;
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if ((hostOs === 3 || hostOs === 19) && unixMode === 0o120000) {
      throw new AppError(400, 'ZIP_SYMLINK_FORBIDDEN', `安全策略禁止 ZIP 包含符号链接：${rawName}`);
    }

    const parsedPath = validateRawZipPath(rawName);
    if (parsedPath.isDir) {
      continue;
    }

    if (rawEntries.length >= MAX_SKILL_BUNDLE_FILES) {
      throw new AppError(
        400,
        'ZIP_TOO_MANY_FILES',
        `Skill 包内文件数超过上限（最多 ${MAX_SKILL_BUNDLE_FILES} 个文件）`,
      );
    }

    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new AppError(
        400,
        'ZIP_UNSUPPORTED_METHOD',
        `不支持的压缩方式（method=${compressionMethod}），仅支持 Store(0) 与 Deflate(8)`,
      );
    }

    if (uncompressedSize > MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES) {
      throw new AppError(
        400,
        'ZIP_FILE_TOO_LARGE',
        `文件 ${parsedPath.clean} 超过单文件 200KB 上限`,
      );
    }

    if (localHeaderOffset + 30 > buf.length) {
      throw new AppError(400, 'INVALID_ZIP', `本地文件头偏移越界：${parsedPath.clean}`);
    }
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new AppError(400, 'INVALID_ZIP', `本地文件头标记无效：${parsedPath.clean}`);
    }

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new AppError(400, 'INVALID_ZIP', `压缩数据块越界：${parsedPath.clean}`);
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let decompressed: Buffer;
    if (compressionMethod === 0) {
      decompressed = Buffer.from(compressedSlice);
    } else {
      try {
        decompressed = zlib.inflateRawSync(compressedSlice, {
          maxOutputLength: MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES + 1,
        });
      } catch (err) {
        throw new AppError(
          400,
          'ZIP_INFLATE_FAILED',
          `解压文件 ${parsedPath.clean} 失败（可能超出单文件体积限制或数据损坏）：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (decompressed.byteLength > MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES) {
      throw new AppError(
        400,
        'ZIP_FILE_TOO_LARGE',
        `文件 ${parsedPath.clean} 实际解压大小为 ${Math.ceil(decompressed.byteLength / 1024)}KB，超过单文件 200KB 上限`,
      );
    }

    totalDecompressedBytes += decompressed.byteLength;
    if (totalDecompressedBytes > MAX_SKILL_BUNDLE_TOTAL_BYTES) {
      throw new AppError(
        400,
        'ZIP_TOTAL_TOO_LARGE',
        `ZIP 包解压总大小超过 4MB 安全上限`,
      );
    }

    const actualCrc = computeCrc32(decompressed);
    if (actualCrc !== expectedCrc) {
      throw new AppError(400, 'ZIP_CRC_MISMATCH', `文件 ${parsedPath.clean} CRC32 校验失败`);
    }

    if (decompressed.includes(0)) {
      throw new AppError(
        400,
        'ZIP_BINARY_FORBIDDEN',
        `文件 ${parsedPath.clean} 包含二进制空字节，仅允许文本源码与资源文件`,
      );
    }

    rawEntries.push({
      rawPath: parsedPath.clean,
      segments: parsedPath.segments,
      data: decompressed,
    });
  }

  if (rawEntries.length === 0) {
    throw new AppError(400, 'ZIP_EMPTY', 'ZIP 包内不包含任何有效文件');
  }

  // 若全部文件均位于同一个顶层目录下，自动剥离该唯一顶层包装目录
  let suggestedSlug: string | null = null;
  const hasRootSkillMd = rawEntries.some(
    (entry) => entry.segments.length === 1 && entry.segments[0] === 'SKILL.md',
  );
  const firstSegment = rawEntries[0].segments[0];
  const allInsideSingleTopDir =
    !hasRootSkillMd &&
    rawEntries.every((entry) => entry.segments.length >= 2 && entry.segments[0] === firstSegment);

  if (allInsideSingleTopDir) {
    suggestedSlug = firstSegment;
  }

  let skillMd: string | null = null;
  const bundleFilesMap = new Map<string, ExtractedSkillBundleFile>();

  for (const entry of rawEntries) {
    const relSegments = allInsideSingleTopDir ? entry.segments.slice(1) : entry.segments;
    const relPath = relSegments.join('/');
    const text = entry.data.toString('utf8');

    if (relSegments.length === 1) {
      if (relPath !== 'SKILL.md') {
        throw new AppError(
          400,
          'INVALID_SKILL_BUNDLE_FILE',
          `Skill 包根目录仅允许存在 SKILL.md，非法文件：${relPath}`,
        );
      }
      if (entry.data.byteLength > MAX_SKILL_MD_FILE_BYTES) {
        throw new AppError(400, 'SKILL_CONTENT_TOO_LARGE', 'SKILL.md 体积超过 64KB 上限');
      }
      skillMd = text;
      continue;
    }

    const validated = validateSkillBundleFilePath(relPath);
    bundleFilesMap.set(validated.path, {
      path: validated.path,
      kind: validated.kind,
      content: text,
      sizeBytes: entry.data.byteLength,
    });
  }

  if (!skillMd || !skillMd.trim()) {
    throw new AppError(400, 'SKILL_MD_MISSING', 'ZIP 包中未找到有效的 SKILL.md 文件');
  }

  const files = Array.from(bundleFilesMap.values()).sort((a, b) => a.path.localeCompare(b.path));
  return {
    skillMd,
    files,
    suggestedSlug,
  };
}
