import type { AttachmentKind, MessageAttachment } from '@snapbuild/shared';

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_BYTES = 200 * 1024;
export const MAX_DRAFT_IMAGES = 4;
export const MAX_DRAFT_TEXT_FILES = 40;

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
  '__pycache__',
  'target',
  '.venv',
  'venv',
  '.DS_Store',
  'Thumbs.db',
]);

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

const SUPPORTED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const UNSUPPORTED_BINARY_EXTS = new Set([
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.rar',
  '.7z',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.wmv',
  '.flv',
  '.mp3',
  '.wav',
  '.flac',
  '.aac',
  '.ogg',
  '.m4a',
  '.ico',
  '.icns',
  '.bmp',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
  '.avif',
  '.psd',
  '.ai',
  '.sketch',
  '.fig',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.wasm',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.pyc',
  '.pyo',
  '.class',
  '.jar',
  '.war',
  '.o',
  '.a',
  '.lib',
  '.obj',
  '.dmg',
  '.pkg',
  '.msi',
  '.apk',
  '.ipa',
]);

export interface SkippedAttachmentItem {
  name: string;
  reason: string;
}

export interface PreparedAttachmentBatch {
  files: File[];
  relativePaths: string[];
  skipped: SkippedAttachmentItem[];
}

export interface FolderAttachmentGroup {
  folderName: string;
  files: MessageAttachment[];
  totalBytes: number;
}

export interface GroupedAttachments {
  images: MessageAttachment[];
  folders: FolderAttachmentGroup[];
  standaloneFiles: MessageAttachment[];
}

// 兼容浏览器 FileSystemEntry 非标准拖拽目录接口的本地类型声明
interface WebkitFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}

interface WebkitFileSystemFileEntry extends WebkitFileSystemEntry {
  isFile: true;
  file: (successCallback: (file: File) => void, errorCallback?: (err: DOMException) => void) => void;
}

interface WebkitFileSystemDirectoryReader {
  readEntries: (
    successCallback: (entries: WebkitFileSystemEntry[]) => void,
    errorCallback?: (err: DOMException) => void,
  ) => void;
}

interface WebkitFileSystemDirectoryEntry extends WebkitFileSystemEntry {
  isDirectory: true;
  createReader: () => WebkitFileSystemDirectoryReader;
}

type DataTransferItemWithEntry = DataTransferItem & {
  webkitGetAsEntry?: () => WebkitFileSystemEntry | null;
};

type FileWithWebkitPath = File & {
  webkitRelativePath?: string;
};

export function normalizeAttachmentPath(rawPath: string, fallbackName: string): string {
  const cleaned = rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
    .trim();
  return cleaned || fallbackName || 'untitled';
}

export function getAttachmentFolderPrefix(relativePath: string): string | null {
  const normalized = normalizeAttachmentPath(relativePath, '');
  const slashIdx = normalized.indexOf('/');
  if (slashIdx <= 0) return null;
  return normalized.slice(0, slashIdx);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function getFileExtension(name: string): string {
  const base = name.split('/').pop() ?? name;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return '';
  return base.slice(dotIdx).toLowerCase();
}

function findIgnoredSegment(relativePath: string): string | null {
  const segments = relativePath.split('/').filter(Boolean);
  for (const seg of segments) {
    if (IGNORED_PATH_SEGMENTS.has(seg)) {
      return seg;
    }
  }
  return null;
}

export function classifyAttachmentFile(
  file: File,
  relativePath?: string,
): { kind: AttachmentKind } | { skipReason: string } {
  const pathToCheck = normalizeAttachmentPath(relativePath ?? file.name, file.name);
  const ignored = findIgnoredSegment(pathToCheck);
  if (ignored) {
    return { skipReason: `已忽略目录或系统文件（${ignored}）` };
  }

  const ext = getFileExtension(pathToCheck);
  const mime = (file.type || '').toLowerCase();

  // 明确拒绝 SVG 图片，避免多模态模型或渲染安全隐患
  if (ext === '.svg' || mime === 'image/svg+xml') {
    return { skipReason: '不支持 SVG 图片附件，请转换为 PNG / JPEG / WebP 后上传' };
  }

  // 支持的栅格图片格式
  if (SUPPORTED_IMAGE_MIMES.has(mime) || SUPPORTED_IMAGE_EXTS.has(ext)) {
    if (file.size === 0) {
      return { skipReason: '图片文件内容为空' };
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return { skipReason: `图片超过 4MB 上限（当前 ${formatBytes(file.size)}）` };
    }
    return { kind: 'image' };
  }

  // 其他不受支持的图片格式
  if (mime.startsWith('image/')) {
    return { skipReason: `暂不支持的图片格式（${ext || mime}），仅支持 PNG/JPEG/WebP/GIF` };
  }

  // 常见二进制/音视频/文档/压缩包格式拦截
  if (
    UNSUPPORTED_BINARY_EXTS.has(ext) ||
    mime.startsWith('video/') ||
    mime.startsWith('audio/') ||
    mime === 'application/pdf' ||
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed' ||
    mime === 'application/gzip' ||
    mime === 'application/octet-stream' && ext !== '' && UNSUPPORTED_BINARY_EXTS.has(ext)
  ) {
    return { skipReason: `不支持的二进制文件类型（${ext || mime}）` };
  }

  // 文本与源码文件预检
  if (file.size > MAX_TEXT_BYTES) {
    return { skipReason: `文本文件超过 200KB 上限（当前 ${formatBytes(file.size)}）` };
  }

  return { kind: 'text' };
}

function findIgnoredDirPath(relativePath: string): { segment: string; dirPath: string } | null {
  const segments = relativePath.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (IGNORED_PATH_SEGMENTS.has(seg)) {
      const isDir = i < segments.length - 1;
      const prefix = segments.slice(0, i + 1).join('/');
      return {
        segment: seg,
        dirPath: isDir ? `${prefix}/` : prefix,
      };
    }
  }
  return null;
}

/**
 * 统一对候选文件列表执行忽略规则、格式与体积预检。
 */
export function prepareCandidateFiles(
  candidates: Array<{ file: File; relativePath: string }>,
  initialSkipped: SkippedAttachmentItem[] = [],
): PreparedAttachmentBatch {
  const files: File[] = [];
  const relativePaths: string[] = [];
  const skipped: SkippedAttachmentItem[] = [...initialSkipped];
  const seenIgnoredDirs = new Set<string>(initialSkipped.map((item) => item.name));

  for (const candidate of candidates) {
    const rel = normalizeAttachmentPath(candidate.relativePath, candidate.file.name);
    const ignoredDir = findIgnoredDirPath(rel);
    if (ignoredDir) {
      if (!seenIgnoredDirs.has(ignoredDir.dirPath)) {
        seenIgnoredDirs.add(ignoredDir.dirPath);
        skipped.push({
          name: ignoredDir.dirPath,
          reason: `已自动忽略目录/系统文件（${ignoredDir.segment}）`,
        });
      }
      continue;
    }

    const verdict = classifyAttachmentFile(candidate.file, rel);
    if ('skipReason' in verdict) {
      skipped.push({ name: rel, reason: verdict.skipReason });
      continue;
    }
    files.push(candidate.file);
    relativePaths.push(rel);
  }

  return { files, relativePaths, skipped };
}

/**
 * 来源 1：文件 / 文件夹选择器（支持 <input multiple> 与 <input webkitdirectory multiple>）
 */
export function prepareFileListForUpload(fileList: FileList | File[]): PreparedAttachmentBatch {
  const arr = Array.from(fileList);
  const candidates = arr.map((raw) => {
    const file = raw as FileWithWebkitPath;
    const rawRel =
      typeof file.webkitRelativePath === 'string' && file.webkitRelativePath.trim()
        ? file.webkitRelativePath
        : file.name;
    return {
      file,
      relativePath: normalizeAttachmentPath(rawRel, file.name),
    };
  });
  return prepareCandidateFiles(candidates);
}

/**
 * 来源 2：剪贴板粘贴事件（支持 Ctrl+V 直接粘贴截图或本地复制的文件）
 */
export function extractClipboardAttachmentFiles(
  clipboardData: DataTransfer | null,
): PreparedAttachmentBatch | null {
  if (!clipboardData) return null;

  const collected: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) collected.push(file);
      }
    }
  } else if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      collected.push(clipboardData.files[i]);
    }
  }

  if (collected.length === 0) return null;

  const stamp = new Date();
  const timePart = [
    String(stamp.getHours()).padStart(2, '0'),
    String(stamp.getMinutes()).padStart(2, '0'),
    String(stamp.getSeconds()).padStart(2, '0'),
  ].join('');

  const candidates = collected.map((file, idx) => {
    let finalFile = file;
    const isGenericImage =
      (!file.name || file.name === 'image.png' || file.name === 'blob') &&
      file.type.startsWith('image/');
    if (isGenericImage) {
      const ext = file.type === 'image/jpeg'
        ? 'jpg'
        : file.type === 'image/webp'
          ? 'webp'
          : file.type === 'image/gif'
            ? 'gif'
            : 'png';
      const named = `clipboard-${timePart}${collected.length > 1 ? `-${idx + 1}` : ''}.${ext}`;
      finalFile = new File([file], named, {
        type: file.type || 'image/png',
        lastModified: file.lastModified || Date.now(),
      });
    }
    return {
      file: finalFile,
      relativePath: finalFile.name,
    };
  });

  return prepareCandidateFiles(candidates);
}

function readAllDirectoryEntries(
  reader: WebkitFileSystemDirectoryReader,
): Promise<WebkitFileSystemEntry[]> {
  return new Promise((resolve) => {
    const all: WebkitFileSystemEntry[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          // 浏览器规范要求循环调用 readEntries 直到返回空数组才能拿到完整目录项
          if (!batch || batch.length === 0) {
            resolve(all);
            return;
          }
          all.push(...batch);
          readBatch();
        },
        () => {
          resolve(all);
        },
      );
    };
    readBatch();
  });
}

function readFileEntry(entry: WebkitFileSystemFileEntry): Promise<File | null> {
  return new Promise((resolve) => {
    entry.file(
      (file) => resolve(file),
      () => resolve(null),
    );
  });
}

async function traverseEntry(
  entry: WebkitFileSystemEntry,
  parentPath: string,
  candidates: Array<{ file: File; relativePath: string }>,
  skipped: SkippedAttachmentItem[],
): Promise<void> {
  const relPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;

  if (IGNORED_PATH_SEGMENTS.has(entry.name)) {
    skipped.push({
      name: entry.isDirectory ? `${relPath}/` : relPath,
      reason: `已自动忽略目录/系统文件（${entry.name}）`,
    });
    return;
  }

  if (entry.isFile) {
    const file = await readFileEntry(entry as WebkitFileSystemFileEntry);
    if (file) {
      candidates.push({ file, relativePath: relPath });
    }
    return;
  }

  if (entry.isDirectory) {
    const dirEntry = entry as WebkitFileSystemDirectoryEntry;
    const reader = dirEntry.createReader();
    const children = await readAllDirectoryEntries(reader);
    for (const child of children) {
      await traverseEntry(child, relPath, candidates, skipped);
    }
  }
}

/**
 * 来源 3：拖拽事件（支持多图、多文件、以及整个文件夹递归扫描）
 */
export async function extractDataTransferAttachmentFiles(
  dataTransfer: DataTransfer,
): Promise<PreparedAttachmentBatch> {
  // 必须在同步事件阶段立即提取 Entry，跨 await 后 DataTransferItemList 会被浏览器清空
  const rawEntries: WebkitFileSystemEntry[] = [];
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const item = dataTransfer.items[i] as DataTransferItemWithEntry;
      if (item.kind !== 'file') continue;
      if (typeof item.webkitGetAsEntry === 'function') {
        const entry = item.webkitGetAsEntry();
        if (entry) {
          rawEntries.push(entry);
        }
      }
    }
  }

  if (rawEntries.length > 0) {
    const candidates: Array<{ file: File; relativePath: string }> = [];
    const preSkipped: SkippedAttachmentItem[] = [];
    for (const entry of rawEntries) {
      await traverseEntry(entry, '', candidates, preSkipped);
    }
    return prepareCandidateFiles(candidates, preSkipped);
  }

  // 不支持 webkitGetAsEntry 时降级读取 dataTransfer.files
  return prepareFileListForUpload(dataTransfer.files);
}

/**
 * 将附件列表拆分为：图片、按顶层目录聚合的文件夹组、独立文本/代码文件
 */
export function groupAttachmentsByFolder(attachments: MessageAttachment[]): GroupedAttachments {
  const images: MessageAttachment[] = [];
  const folderMap = new Map<string, MessageAttachment[]>();
  const folderOrder: string[] = [];
  const standaloneFiles: MessageAttachment[] = [];

  for (const att of attachments) {
    if (att.kind === 'image') {
      images.push(att);
      continue;
    }
    const folderPrefix = getAttachmentFolderPrefix(att.relativePath || att.name);
    if (folderPrefix) {
      let list = folderMap.get(folderPrefix);
      if (!list) {
        list = [];
        folderMap.set(folderPrefix, list);
        folderOrder.push(folderPrefix);
      }
      list.push(att);
    } else {
      standaloneFiles.push(att);
    }
  }

  const folders: FolderAttachmentGroup[] = folderOrder.map((folderName) => {
    const files = folderMap.get(folderName) ?? [];
    const totalBytes = files.reduce((sum, f) => sum + Math.max(0, f.sizeBytes), 0);
    return { folderName, files, totalBytes };
  });

  return { images, folders, standaloneFiles };
}

export function buildSkippedNotice(skipped: SkippedAttachmentItem[]): string | null {
  if (skipped.length === 0) return null;
  const preview = skipped
    .slice(0, 2)
    .map((item) => `${item.name}（${item.reason}）`)
    .join('、');
  const suffix = skipped.length > 2 ? ` 等 ${skipped.length} 项` : '';
  return `已跳过：${preview}${suffix}`;
}
