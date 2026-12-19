import {
  MAX_FILE_BYTES,
  MAX_FILES_PER_VERSION,
  sanitizeFilePath,
} from '../security/pathSanitizer.js';

export const MAX_READ_FILE_BYTES = 24 * 1024;

export interface WorkspaceFileSummary {
  path: string;
  sizeBytes: number;
  lineCount: number;
}

export interface WorkspaceReadResult {
  path: string;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  requestedEndLine: number;
}

export interface WorkspaceSearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface WorkspaceChangedSummary {
  created: string[];
  modified: string[];
  deleted: string[];
  totalChanged: number;
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

function formatLinesWithContext(lines: string[], targetLineZeroIdx: number, radius = 2): string {
  const from = Math.max(0, targetLineZeroIdx - radius);
  const to = Math.min(lines.length - 1, targetLineZeroIdx + radius);
  const out: string[] = [];
  for (let i = from; i <= to; i++) {
    const marker = i === targetLineZeroIdx ? '>' : ' ';
    out.push(`${marker} ${i + 1} | ${lines[i]}`);
  }
  return out.join('\n');
}

function sliceUtf8ByBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return text;
  }
  let end = Math.max(0, maxBytes);
  // 切点落在 UTF-8 续字节上时回退至字符起点，避免尾部产生乱码
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  if (end > 0) {
    let leadIdx = end - 1;
    while (leadIdx >= 0 && (buf[leadIdx] & 0xc0) === 0x80) {
      leadIdx -= 1;
    }
    if (leadIdx >= 0) {
      const lead = buf[leadIdx];
      let expectedLen = 1;
      if ((lead & 0xe0) === 0xc0) expectedLen = 2;
      else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
      else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
      if (leadIdx + expectedLen > end) {
        end = leadIdx;
      }
    }
  }
  return buf.subarray(0, end).toString('utf8');
}

function findLineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

/**
 * 内存虚拟工作区：从基准版本拷贝文件集，支持 Agent 多步读/搜/写/局部修补/删除，
 * 所有写操作均经过安全路径清洗与单文件 200KB / 40 文件上限校验，全程零宿主落盘。
 */
export class VirtualWorkspace {
  private readonly initialFiles = new Map<string, string>();
  private readonly files = new Map<string, string>();

  constructor(baseFiles: Array<{ path: string; content: string }> = []) {
    for (const file of baseFiles) {
      try {
        const cleanPath = sanitizeFilePath(file.path);
        const content = typeof file.content === 'string' ? file.content : '';
        this.initialFiles.set(cleanPath, content);
        this.files.set(cleanPath, content);
      } catch {
        // 忽略基准数据中可能存在的异常路径
      }
    }
  }

  listFiles(dir?: string): WorkspaceFileSummary[] {
    let prefix = '';
    if (dir && dir.trim()) {
      prefix = dir
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '');
    }

    const result: WorkspaceFileSummary[] = [];
    for (const [filePath, content] of this.files.entries()) {
      if (prefix && filePath !== prefix && !filePath.startsWith(`${prefix}/`)) {
        continue;
      }
      result.push({
        path: filePath,
        sizeBytes: Buffer.byteLength(content, 'utf8'),
        lineCount: countLines(content),
      });
    }

    return result.sort((a, b) => a.path.localeCompare(b.path));
  }

  readFile(
    rawPath: string,
    startLine?: number,
    endLine?: number,
    maxBytes = MAX_READ_FILE_BYTES,
  ): WorkspaceReadResult {
    const cleanPath = sanitizeFilePath(rawPath);
    const content = this.files.get(cleanPath);
    if (content === undefined) {
      const available = Array.from(this.files.keys()).sort().slice(0, 20);
      throw new Error(
        `文件不存在：${cleanPath}。当前工作区文件：${available.length > 0 ? available.join(', ') : '（空）'}`,
      );
    }

    const lines = content.split(/\r?\n/);
    const totalLines = lines.length;
    const start = Math.max(1, Math.min(totalLines || 1, Math.floor(startLine ?? 1)));
    const requestedEnd = Math.max(start, Math.min(totalLines || 1, Math.floor(endLine ?? totalLines)));
    const byteCap = Math.max(1024, Math.floor(maxBytes));

    const selectedLines: string[] = [];
    let usedBytes = 0;
    let truncated = false;

    for (let i = start - 1; i < requestedEnd; i++) {
      const line = lines[i] ?? '';
      const sepBytes = selectedLines.length > 0 ? 1 : 0;
      const lineBytes = Buffer.byteLength(line, 'utf8');

      if (usedBytes + sepBytes + lineBytes > byteCap) {
        truncated = true;
        if (selectedLines.length === 0) {
          // 极端情况：首行本身（如压缩后的单行文件）就超过 24KB，在安全 UTF-8 字符边界截断
          selectedLines.push(sliceUtf8ByBytes(line, byteCap));
        }
        break;
      }

      selectedLines.push(line);
      usedBytes += sepBytes + lineBytes;
    }

    const actualEnd =
      selectedLines.length > 0 ? start + selectedLines.length - 1 : start;

    return {
      path: cleanPath,
      content: selectedLines.join('\n'),
      startLine: start,
      endLine: actualEnd,
      totalLines,
      truncated,
      requestedEndLine: requestedEnd,
    };
  }

  searchFiles(query: string, pathPrefix?: string, isRegex = false): WorkspaceSearchMatch[] {
    if (!query) {
      throw new Error('search_files 的 query 不能为空');
    }

    let regex: RegExp | null = null;
    if (isRegex) {
      try {
        regex = new RegExp(query, 'i');
      } catch (err) {
        throw new Error(`正则表达式无效：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const normalizedPrefix = pathPrefix
      ? pathPrefix.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '')
      : '';
    const lowerQuery = query.toLowerCase();
    const matches: WorkspaceSearchMatch[] = [];
    const MAX_MATCHES = 50;

    const sortedPaths = Array.from(this.files.keys()).sort((a, b) => a.localeCompare(b));
    for (const filePath of sortedPaths) {
      if (normalizedPrefix && !filePath.startsWith(normalizedPrefix)) {
        continue;
      }
      const content = this.files.get(filePath) ?? '';
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        const hit = regex ? regex.test(lineText) : lineText.toLowerCase().includes(lowerQuery);
        if (hit) {
          matches.push({
            path: filePath,
            line: i + 1,
            text: lineText.length > 200 ? `${lineText.slice(0, 200)}…` : lineText,
          });
          if (matches.length >= MAX_MATCHES) {
            return matches;
          }
        }
      }
    }

    return matches;
  }

  writeFile(
    rawPath: string,
    content: string,
  ): { path: string; action: 'created' | 'updated'; sizeBytes: number; lineCount: number } {
    const cleanPath = sanitizeFilePath(rawPath);
    const text = typeof content === 'string' ? content : '';
    const sizeBytes = Buffer.byteLength(text, 'utf8');
    if (sizeBytes > MAX_FILE_BYTES) {
      throw new Error(
        `文件 ${cleanPath} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过单文件 200KB 上限`,
      );
    }

    const existed = this.files.has(cleanPath);
    if (!existed && this.files.size + 1 > MAX_FILES_PER_VERSION) {
      throw new Error(`工作区文件数已达上限 ${MAX_FILES_PER_VERSION} 个，无法新建 ${cleanPath}`);
    }

    this.files.set(cleanPath, text);
    return {
      path: cleanPath,
      action: existed ? 'updated' : 'created',
      sizeBytes,
      lineCount: countLines(text),
    };
  }

  /**
   * 精确局部替换：要求 search 在目标文件中唯一命中一次（count === 1）。
   * 0 命中或多次命中时返回带行号上下文的清晰纠错提示，便于模型自纠。
   */
  patchFile(
    rawPath: string,
    search: string,
    replace: string,
  ): { path: string; matchedLine: number; sizeBytes: number; lineCount: number; newContent: string } {
    const cleanPath = sanitizeFilePath(rawPath);
    const existing = this.files.get(cleanPath);
    if (existing === undefined) {
      throw new Error(
        `文件不存在，无法 patch_file：${cleanPath}。请先调用 list_files 核对路径，或使用 write_file 创建新文件。`,
      );
    }

    if (!search) {
      throw new Error('patch_file 的 search 参数不能为空');
    }

    // 统一换行符做精确匹配，避免 Windows CRLF 造成无意义的匹配失败
    const normalizedContent = existing.replace(/\r\n/g, '\n');
    const normalizedSearch = search.replace(/\r\n/g, '\n');
    const normalizedReplace = replace.replace(/\r\n/g, '\n');

    const matchOffsets: number[] = [];
    let cursor = 0;
    while (cursor <= normalizedContent.length) {
      const idx = normalizedContent.indexOf(normalizedSearch, cursor);
      if (idx === -1) break;
      matchOffsets.push(idx);
      cursor = idx + Math.max(1, normalizedSearch.length);
    }

    const lines = normalizedContent.split('\n');

    if (matchOffsets.length === 0) {
      const firstAnchorLine =
        normalizedSearch
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l.length >= 4) ?? '';

      const hints: string[] = [];
      if (firstAnchorLine) {
        for (let i = 0; i < lines.length && hints.length < 3; i++) {
          if (lines[i].includes(firstAnchorLine)) {
            hints.push(formatLinesWithContext(lines, i, 2));
          }
        }
      }

      const hintBlock =
        hints.length > 0
          ? `\n文件 ${cleanPath} 中与首行片段相近的上下文：\n${hints.join('\n---\n')}`
          : `\n建议先调用 read_file({ path: "${cleanPath}" }) 查看最新准确源码，或直接使用 write_file 全量更新。`;
      throw new Error(
        `patch_file 失败：在 ${cleanPath} 中未找到完全匹配的 search 片段（命中 0 次）。${hintBlock}`,
      );
    }

    if (matchOffsets.length > 1) {
      const snippets = matchOffsets.slice(0, 5).map((offset, idx) => {
        const lineNum = findLineNumberAtOffset(normalizedContent, offset);
        return `命中 #${idx + 1}（第 ${lineNum} 行）：\n${formatLinesWithContext(lines, lineNum - 1, 2)}`;
      });
      throw new Error(
        `patch_file 失败：search 片段在 ${cleanPath} 中命中了 ${matchOffsets.length} 次（要求唯一命中 1 次）。请补充前后更多上下文行以确保唯一性：\n${snippets.join('\n---\n')}`,
      );
    }

    const matchOffset = matchOffsets[0];
    const matchedLine = findLineNumberAtOffset(normalizedContent, matchOffset);
    const updatedContent =
      normalizedContent.slice(0, matchOffset) +
      normalizedReplace +
      normalizedContent.slice(matchOffset + normalizedSearch.length);

    const sizeBytes = Buffer.byteLength(updatedContent, 'utf8');
    if (sizeBytes > MAX_FILE_BYTES) {
      throw new Error(
        `patch_file 后文件 ${cleanPath} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过单文件 200KB 上限`,
      );
    }

    this.files.set(cleanPath, updatedContent);
    return {
      path: cleanPath,
      matchedLine,
      sizeBytes,
      lineCount: countLines(updatedContent),
      newContent: updatedContent,
    };
  }

  deleteFile(rawPath: string): { path: string; deleted: boolean } {
    const cleanPath = sanitizeFilePath(rawPath);
    const deleted = this.files.delete(cleanPath);
    return { path: cleanPath, deleted };
  }

  hasFile(rawPath: string): boolean {
    try {
      const cleanPath = sanitizeFilePath(rawPath);
      return this.files.has(cleanPath);
    } catch {
      return false;
    }
  }

  getFileContent(rawPath: string): string | undefined {
    try {
      const cleanPath = sanitizeFilePath(rawPath);
      return this.files.get(cleanPath);
    } catch {
      return undefined;
    }
  }

  getChangedSummary(): WorkspaceChangedSummary {
    const created: string[] = [];
    const modified: string[] = [];
    const deleted: string[] = [];

    for (const [filePath, content] of this.files.entries()) {
      const orig = this.initialFiles.get(filePath);
      if (orig === undefined) {
        created.push(filePath);
      } else if (orig !== content) {
        modified.push(filePath);
      }
    }

    for (const origPath of this.initialFiles.keys()) {
      if (!this.files.has(origPath)) {
        deleted.push(origPath);
      }
    }

    created.sort((a, b) => a.localeCompare(b));
    modified.sort((a, b) => a.localeCompare(b));
    deleted.sort((a, b) => a.localeCompare(b));

    return {
      created,
      modified,
      deleted,
      totalChanged: created.length + modified.length + deleted.length,
    };
  }

  hasChanges(): boolean {
    return this.getChangedSummary().totalChanged > 0;
  }

  getAllFiles(): Array<{ path: string; content: string }> {
    return Array.from(this.files.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, content]) => ({ path, content }));
  }

  getFileMap(): Map<string, string> {
    return new Map(this.files);
  }
}
