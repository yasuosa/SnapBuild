import { AppError } from '../utils/httpError.js';

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_FILES_PER_VERSION = 200;

const ALLOWED_EXTENSIONS = new Set([
  '.tsx',
  '.ts',
  '.jsx',
  '.js',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.html',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.json',
  '.py',
  '.go',
  '.mod',
  '.sum',
  '.txt',
  '.md',
  '.mdx',
  '.toml',
  '.yaml',
  '.yml',
  '.svg',
  '.glsl',
  '.vert',
  '.frag',
  '.wgsl',
  '.sql',
  '.prisma',
  '.graphql',
  '.gql',
  '.csv',
  '.xml',
  '.sh',
  '.ini',
  '.conf',
  '.env',
]);

const ALLOWED_EXACT_BASENAMES = new Set([
  '.env.example',
  '.gitignore',
  '.npmrc',
  '.prettierrc',
  '.eslintrc',
  '.editorconfig',
  'dockerfile',
  'makefile',
  'procfile',
  'license',
  'readme',
]);

function isAllowedFilename(normalizedPath: string): boolean {
  const lower = normalizedPath.toLowerCase();
  const baseName = lower.slice(lower.lastIndexOf('/') + 1);
  if (ALLOWED_EXACT_BASENAMES.has(baseName)) {
    return true;
  }
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx <= 0) {
    return false;
  }
  const ext = baseName.slice(dotIdx);
  return ALLOWED_EXTENSIONS.has(ext);
}

/**
 * 统一规范并校验虚拟项目内文件路径，阻断路径穿越、绝对路径与不安全扩展名。
 */
export function sanitizeFilePath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new AppError(400, 'INVALID_FILE_PATH', '文件路径必须为字符串');
  }

  if (rawPath.includes('\0') || /[\x00-\x1f]/.test(rawPath)) {
    throw new AppError(400, 'INVALID_FILE_PATH', '文件路径包含非法控制字符');
  }

  let normalized = rawPath.trim().replace(/\\/g, '/');

  // 禁止 Windows 盘符或 UNC 路径
  if (/^[a-zA-Z]:/.test(normalized) || normalized.startsWith('//')) {
    throw new AppError(400, 'INVALID_FILE_PATH', `禁止使用绝对路径: ${rawPath}`);
  }

  // 去除前导 ./ 和 /
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/^\/+/, '');

  if (!normalized || normalized.endsWith('/')) {
    throw new AppError(400, 'INVALID_FILE_PATH', `文件路径为空或指向目录: ${rawPath}`);
  }

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new AppError(400, 'INVALID_FILE_PATH', `路径包含非法目录段: ${rawPath}`);
    }
    const lowerSeg = seg.toLowerCase();
    if (lowerSeg === '.git' || lowerSeg === 'node_modules') {
      throw new AppError(400, 'INVALID_FILE_PATH', `禁止写入受保护目录: ${rawPath}`);
    }
  }

  const finalPath = segments.join('/');
  if (!isAllowedFilename(finalPath)) {
    throw new AppError(400, 'INVALID_FILE_EXTENSION', `不支持的文件扩展名: ${finalPath}`);
  }

  return finalPath;
}

export interface SanitizedFileInput {
  path: string;
  content: string;
}

export function validateVersionFiles(files: Array<{ path: string; content: string }>): SanitizedFileInput[] {
  const deduped = new Map<string, string>();

  for (const file of files) {
    const cleanPath = sanitizeFilePath(file.path);
    const content = typeof file.content === 'string' ? file.content : '';
    const byteSize = Buffer.byteLength(content, 'utf8');
    if (byteSize > MAX_FILE_BYTES) {
      throw new AppError(
        400,
        'FILE_TOO_LARGE',
        `文件 ${cleanPath} 大小为 ${Math.ceil(byteSize / 1024)}KB，超过单文件 200KB 上限`,
      );
    }
    deduped.set(cleanPath, content);
  }

  if (deduped.size === 0) {
    throw new AppError(400, 'EMPTY_FILES', '版本至少需要包含一个有效文件');
  }

  if (deduped.size > MAX_FILES_PER_VERSION) {
    throw new AppError(
      400,
      'TOO_MANY_FILES',
      `单版本文件数 ${deduped.size} 超过 ${MAX_FILES_PER_VERSION} 个上限`,
    );
  }

  return Array.from(deduped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, content]) => ({ path, content }));
}
