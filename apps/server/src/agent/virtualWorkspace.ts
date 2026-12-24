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

function findUniqueTrimmedLineMatch(
  normalizedContent: string,
  normalizedSearch: string,
): { startOffset: number; endOffset: number; matchedLine: number; strippedTrailingNewline: boolean } | null {
  const strippedTrailingNewline = normalizedSearch.endsWith('\n');
  const effectiveSearch = strippedTrailingNewline
    ? normalizedSearch.slice(0, -1)
    : normalizedSearch;
  const searchLines = effectiveSearch.split('\n');
  if (searchLines.length === 0) return null;
  const trimmedSearch = searchLines.map((l) => l.trim());
  // 至少包含一个非空有效行，避免全空片段误匹配
  if (!trimmedSearch.some((l) => l.length > 0)) return null;

  const contentLines = normalizedContent.split('\n');
  if (searchLines.length > contentLines.length) return null;

  const lineStartOffsets: number[] = [];
  let acc = 0;
  for (let i = 0; i < contentLines.length; i++) {
    lineStartOffsets.push(acc);
    acc += contentLines[i].length + 1;
  }

  const hits: Array<{ startOffset: number; endOffset: number; matchedLine: number }> = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i++) {
    let allMatch = true;
    for (let j = 0; j < searchLines.length; j++) {
      if (contentLines[i + j].trim() !== trimmedSearch[j]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      const startOffset = lineStartOffsets[i];
      const lastLineIdx = i + searchLines.length - 1;
      const endOffset = lineStartOffsets[lastLineIdx] + contentLines[lastLineIdx].length;
      hits.push({ startOffset, endOffset, matchedLine: i + 1 });
      if (hits.length > 1) {
        return null;
      }
    }
  }

  return hits.length === 1 ? { ...hits[0], strippedTrailingNewline } : null;
}

/**
 * 严格唯一的去水平空白行匹配兜底：
 * 当长坐标数组或表达式仅因空格/逗号后空格（如 `[-168, 70]` vs `[-168,70]`）差异导致精确与去缩进均未命中时，
 * 仅在非空白骨架 >= 16 字符且全文件严格唯一命中 1 次时放行，避免整批原子修补无谓失败。
 */
function findUniqueCompactLineMatch(
  normalizedContent: string,
  normalizedSearch: string,
): { startOffset: number; endOffset: number; matchedLine: number; strippedTrailingNewline: boolean } | null {
  const strippedTrailingNewline = normalizedSearch.endsWith('\n');
  const effectiveSearch = strippedTrailingNewline
    ? normalizedSearch.slice(0, -1)
    : normalizedSearch;
  const searchLines = effectiveSearch.split('\n');
  if (searchLines.length === 0) return null;
  const compactSearch = searchLines.map((l) => l.replace(/[ \t]+/g, ''));
  const totalNonWsChars = compactSearch.reduce((sum, l) => sum + l.length, 0);
  if (totalNonWsChars < 16) return null;

  const contentLines = normalizedContent.split('\n');
  if (searchLines.length > contentLines.length) return null;

  const lineStartOffsets: number[] = [];
  let acc = 0;
  for (let i = 0; i < contentLines.length; i++) {
    lineStartOffsets.push(acc);
    acc += contentLines[i].length + 1;
  }

  const hits: Array<{ startOffset: number; endOffset: number; matchedLine: number }> = [];
  for (let i = 0; i <= contentLines.length - searchLines.length; i++) {
    let allMatch = true;
    for (let j = 0; j < searchLines.length; j++) {
      if (contentLines[i + j].replace(/[ \t]+/g, '') !== compactSearch[j]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      const startOffset = lineStartOffsets[i];
      const lastLineIdx = i + searchLines.length - 1;
      const endOffset = lineStartOffsets[lastLineIdx] + contentLines[lastLineIdx].length;
      hits.push({ startOffset, endOffset, matchedLine: i + 1 });
      if (hits.length > 1) {
        return null;
      }
    }
  }

  return hits.length === 1 ? { ...hits[0], strippedTrailingNewline } : null;
}

function buildMissedSearchDiagnosticHint(
  contentLines: string[],
  normalizedSearch: string,
): string {
  const anchorLine =
    normalizedSearch
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length >= 4) ?? '';
  if (!anchorLine) return '';

  const compactAnchor = anchorLine.replace(/[ \t]+/g, '');
  const probeTokens: string[] = [];
  if (anchorLine.length >= 6) {
    probeTokens.push(anchorLine.slice(0, Math.min(36, anchorLine.length)));
  }
  if (compactAnchor.length >= 8) {
    probeTokens.push(compactAnchor.slice(0, Math.min(24, compactAnchor.length)));
  }
  const identMatches = anchorLine.match(/[a-zA-Z_][a-zA-Z0-9_]{3,}|-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?/g);
  if (identMatches) {
    for (const tok of identMatches.slice(0, 3)) {
      if (!probeTokens.includes(tok)) probeTokens.push(tok);
    }
  }

  const nearby: string[] = [];
  for (let i = 0; i < contentLines.length && nearby.length < 2; i++) {
    const line = contentLines[i];
    const compactLine = line.replace(/[ \t]+/g, '');
    if (
      probeTokens.some((tok) => line.includes(tok) || compactLine.includes(tok))
    ) {
      const preview = line.length > 160 ? `${line.slice(0, 160)}…` : line;
      nearby.push(`L${i + 1}: ${preview}`);
    }
  }

  const searchPreview = anchorLine.length > 72 ? `${anchorLine.slice(0, 72)}…` : anchorLine;
  if (nearby.length > 0) {
    return `（search 首行 "${searchPreview}"，文件中相近行：${nearby.join(' | ')}）`;
  }
  return `（search 首行 "${searchPreview}"，建议先 read_file 核对最新行号或改用 replace_lines）`;
}

export interface MultiPatchEditInput {
  search: string;
  replace: string;
}

export interface MultiPatchResult {
  path: string;
  appliedCount: number;
  matchedLines: number[];
  sizeBytes: number;
  lineCount: number;
  newContent: string;
}

export interface ReplaceLinesResult {
  path: string;
  startLine: number;
  endLine: number;
  replacedLineCount: number;
  sizeBytes: number;
  lineCount: number;
  newContent: string;
}

export interface WorkspaceDiskMirror {
  onWriteFile?: (relPath: string, content: string) => void;
  onDeleteFile?: (relPath: string) => void;
}

/**
 * 工作区文件管理层：从基准版本初始化并维护变更追踪，支持绑定磁盘直写镜像（Disk-First Write-Through），
 * 让每次 write/patch/delete 实时落盘驱动 Vite HMR，同时保留版本快照与回滚兼容。
 */
export class VirtualWorkspace {
  private readonly initialFiles = new Map<string, string>();
  private readonly files = new Map<string, string>();
  private diskMirror: WorkspaceDiskMirror | null = null;

  constructor(
    baseFiles: Array<{ path: string; content: string }> = [],
    diskMirror: WorkspaceDiskMirror | null = null,
  ) {
    this.diskMirror = diskMirror;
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

  setDiskMirror(mirror: WorkspaceDiskMirror | null): void {
    this.diskMirror = mirror;
  }

  /**
   * 将真实磁盘工作区中已存在的基准/脚手架文件同步为初始基线：
   * - 让 list_files / read_file / search_files / patch_file 与磁盘视图保持 100% 一致；
   * - 不覆盖已存在于内存中的修改，也不触发 hasChanges() 误判为空会话有代码变更。
   */
  seedBaselineFile(rawPath: string, content: string): boolean {
    try {
      const cleanPath = sanitizeFilePath(rawPath);
      if (this.files.has(cleanPath)) return false;
      const text = typeof content === 'string' ? content : '';
      if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) return false;
      if (this.files.size + 1 > MAX_FILES_PER_VERSION) return false;
      if (!this.initialFiles.has(cleanPath)) {
        this.initialFiles.set(cleanPath, text);
      }
      this.files.set(cleanPath, text);
      return true;
    } catch {
      return false;
    }
  }

  seedBaselineFiles(
    files: Map<string, string> | Array<{ path: string; content: string }>,
  ): number {
    const entries =
      files instanceof Map
        ? Array.from(files.entries())
        : files.map((f) => [f.path, f.content] as const);
    let added = 0;
    for (const [filePath, content] of entries) {
      if (this.seedBaselineFile(filePath, content)) {
        added += 1;
      }
    }
    return added;
  }

  private mirrorWrite(cleanPath: string, content: string): void {
    if (!this.diskMirror?.onWriteFile) return;
    try {
      this.diskMirror.onWriteFile(cleanPath, content);
    } catch {
      // 磁盘镜像异常不阻断主工作区逻辑，后续 sync 会兜底对齐
    }
  }

  private mirrorDelete(cleanPath: string): void {
    if (!this.diskMirror?.onDeleteFile) return;
    try {
      this.diskMirror.onDeleteFile(cleanPath);
    } catch {
      // ignore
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
        `文件 ${cleanPath} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过单文件 ${Math.round(MAX_FILE_BYTES / 1024)}KB 上限`,
      );
    }

    const existed = this.files.has(cleanPath);
    if (!existed && this.files.size + 1 > MAX_FILES_PER_VERSION) {
      throw new Error(`工作区文件数已达上限 ${MAX_FILES_PER_VERSION} 个，无法新建 ${cleanPath}`);
    }

    this.files.set(cleanPath, text);
    this.mirrorWrite(cleanPath, text);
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
      // 精确匹配 0 命中时，尝试安全行级空白归一化唯一匹配（仅在全文件严格唯一命中 1 次时生效）
      const fuzzyHit = findUniqueTrimmedLineMatch(normalizedContent, normalizedSearch);
      if (fuzzyHit) {
        const updatedContent =
          normalizedContent.slice(0, fuzzyHit.startOffset) +
          normalizedReplace +
          normalizedContent.slice(fuzzyHit.endOffset);
        const sizeBytes = Buffer.byteLength(updatedContent, 'utf8');
        if (sizeBytes > MAX_FILE_BYTES) {
          throw new Error(
            `patch_file 后文件 ${cleanPath} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过单文件 ${Math.round(MAX_FILE_BYTES / 1024)}KB 上限`,
          );
        }
        this.files.set(cleanPath, updatedContent);
        this.mirrorWrite(cleanPath, updatedContent);
        return {
          path: cleanPath,
          matchedLine: fuzzyHit.matchedLine,
          sizeBytes,
          lineCount: countLines(updatedContent),
          newContent: updatedContent,
        };
      }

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
          : `\n建议先调用 read_file({ path: "${cleanPath}" }) 查看最新准确源码，或改用 replace_lines 按行号替换。`;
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
        `patch_file 后文件 ${cleanPath} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过单文件 ${Math.round(MAX_FILE_BYTES / 1024)}KB 上限`,
      );
    }

    this.files.set(cleanPath, updatedContent);
    this.mirrorWrite(cleanPath, updatedContent);
    return {
      path: cleanPath,
      matchedLine,
      sizeBytes,
      lineCount: countLines(updatedContent),
      newContent: updatedContent,
    };
  }

  /**
   * 原子多块局部替换（Fast Apply）：单次工具调用同时修改同一文件的多处独立片段，
   * 先对变更前快照校验所有块唯一且互不重叠，任一失败则整体不落盘并返回清晰纠错明细。
   */
  patchFileMulti(rawPath: string, edits: MultiPatchEditInput[]): MultiPatchResult {
    const cleanPath = sanitizeFilePath(rawPath);
    const existing = this.files.get(cleanPath);
    if (existing === undefined) {
      throw new Error(
        `文件不存在，无法 multi_patch_file：${cleanPath}。请先调用 list_files 核对路径，或使用 write_file 创建新文件。`,
      );
    }
    if (!Array.isArray(edits) || edits.length === 0) {
      throw new Error('multi_patch_file 至少需要提供 1 项 edits');
    }
    if (edits.length > 20) {
      throw new Error('multi_patch_file 单次最多支持 20 处编辑，请分批提交');
    }

    const normalizedContent = existing.replace(/\r\n/g, '\n');
    const contentLines = normalizedContent.split('\n');
    const resolved: Array<{
      index: number;
      startOffset: number;
      endOffset: number;
      matchedLine: number;
      replace: string;
    }> = [];
    const errors: string[] = [];

    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i];
      const normalizedSearch = (edit?.search ?? '').replace(/\r\n/g, '\n');
      const normalizedReplace = (edit?.replace ?? '').replace(/\r\n/g, '\n');
      if (!normalizedSearch) {
        errors.push(`第 ${i + 1} 项编辑缺少 search 文本`);
        continue;
      }

      const exactOffsets: number[] = [];
      let cursor = 0;
      while (cursor <= normalizedContent.length) {
        const idx = normalizedContent.indexOf(normalizedSearch, cursor);
        if (idx === -1) break;
        exactOffsets.push(idx);
        cursor = idx + Math.max(1, normalizedSearch.length);
      }

      if (exactOffsets.length === 1) {
        const startOffset = exactOffsets[0];
        resolved.push({
          index: i + 1,
          startOffset,
          endOffset: startOffset + normalizedSearch.length,
          matchedLine: findLineNumberAtOffset(normalizedContent, startOffset),
          replace: normalizedReplace,
        });
      } else if (exactOffsets.length > 1) {
        errors.push(
          `第 ${i + 1} 项编辑在 ${cleanPath} 中命中 ${exactOffsets.length} 次（须唯一命中 1 次），请补充前后上下文`,
        );
      } else {
        const fuzzyHit =
          findUniqueTrimmedLineMatch(normalizedContent, normalizedSearch) ??
          findUniqueCompactLineMatch(normalizedContent, normalizedSearch);
        if (fuzzyHit) {
          const effectiveReplace =
            fuzzyHit.strippedTrailingNewline && normalizedReplace.endsWith('\n')
              ? normalizedReplace.slice(0, -1)
              : normalizedReplace;
          resolved.push({
            index: i + 1,
            startOffset: fuzzyHit.startOffset,
            endOffset: fuzzyHit.endOffset,
            matchedLine: fuzzyHit.matchedLine,
            replace: effectiveReplace,
          });
        } else {
          const hint =
            errors.length < 3 ? buildMissedSearchDiagnosticHint(contentLines, normalizedSearch) : '';
          errors.push(`第 ${i + 1} 项编辑在 ${cleanPath} 中未匹配到目标片段（命中 0 次）${hint}`);
        }
      }
    }

    if (errors.length > 0) {
      throw new Error(`multi_patch_file 原子校验失败（文件未修改）：\n- ${errors.join('\n- ')}`);
    }

    // 校验各替换区间互不重叠
    const byStart = [...resolved].sort((a, b) => a.startOffset - b.startOffset);
    for (let i = 1; i < byStart.length; i++) {
      const prev = byStart[i - 1];
      const curr = byStart[i];
      if (curr.startOffset < prev.endOffset) {
        throw new Error(
          `multi_patch_file 失败：第 ${prev.index} 项（第 ${prev.matchedLine} 行）与第 ${curr.index} 项（第 ${curr.matchedLine} 行）的匹配区间发生重叠，请合并为同一块编辑`,
        );
      }
    }

    // 从后往前应用偏移替换，保证偏移量稳定
    let updatedContent = normalizedContent;
    for (let i = byStart.length - 1; i >= 0; i--) {
      const item = byStart[i];
      updatedContent =
        updatedContent.slice(0, item.startOffset) +
        item.replace +
        updatedContent.slice(item.endOffset);
    }

    const sizeBytes = Buffer.byteLength(updatedContent, 'utf8');
    if (sizeBytes > MAX_FILE_BYTES) {
      throw new Error(
        `multi_patch_file 后文件 ${cleanPath} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过单文件 ${Math.round(MAX_FILE_BYTES / 1024)}KB 上限`,
      );
    }

    this.files.set(cleanPath, updatedContent);
    this.mirrorWrite(cleanPath, updatedContent);
    return {
      path: cleanPath,
      appliedCount: byStart.length,
      matchedLines: byStart.map((x) => x.matchedLine),
      sizeBytes,
      lineCount: countLines(updatedContent),
      newContent: updatedContent,
    };
  }

  /**
   * 行区间精准替换（1-indexed 闭区间 [startLine, endLine]），
   * 专为配合 read_file 或画布视觉点选 path:line 快速局部修改而设计，免去空格/缩进脆弱匹配失败。
   */
  replaceLines(
    rawPath: string,
    startLine: number,
    endLine: number,
    replacement: string,
  ): ReplaceLinesResult {
    const cleanPath = sanitizeFilePath(rawPath);
    const existing = this.files.get(cleanPath);
    if (existing === undefined) {
      throw new Error(
        `文件不存在，无法 replace_lines：${cleanPath}。请先调用 list_files 核对路径。`,
      );
    }

    const normalizedContent = existing.replace(/\r\n/g, '\n');
    const lines = normalizedContent.split('\n');
    const totalLines = lines.length;

    const start = Math.floor(startLine);
    const end = Math.floor(endLine);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
      throw new Error(
        `replace_lines 行号无效（start_line=${startLine}, end_line=${endLine}），需满足 1 <= start_line <= end_line <= ${totalLines}`,
      );
    }
    if (start > totalLines || end > totalLines) {
      throw new Error(
        `replace_lines 越界：${cleanPath} 当前共 ${totalLines} 行，请求区间为 ${start}-${end}。请先 read_file 核对最新行号。`,
      );
    }

    const normalizedReplacement = replacement.replace(/\r\n/g, '\n');
    const replacementLines =
      normalizedReplacement === '' ? [] : normalizedReplacement.split('\n');
    const nextLines = [
      ...lines.slice(0, start - 1),
      ...replacementLines,
      ...lines.slice(end),
    ];
    const updatedContent = nextLines.join('\n');

    const sizeBytes = Buffer.byteLength(updatedContent, 'utf8');
    if (sizeBytes > MAX_FILE_BYTES) {
      throw new Error(
        `replace_lines 后文件 ${cleanPath} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过单文件 ${Math.round(MAX_FILE_BYTES / 1024)}KB 上限`,
      );
    }

    this.files.set(cleanPath, updatedContent);
    this.mirrorWrite(cleanPath, updatedContent);
    return {
      path: cleanPath,
      startLine: start,
      endLine: end,
      replacedLineCount: end - start + 1,
      sizeBytes,
      lineCount: countLines(updatedContent),
      newContent: updatedContent,
    };
  }

  deleteFile(rawPath: string): { path: string; deleted: boolean } {
    const cleanPath = sanitizeFilePath(rawPath);
    const deleted = this.files.delete(cleanPath);
    if (deleted) {
      this.mirrorDelete(cleanPath);
    }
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
