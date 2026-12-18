export interface ParsedArtifactMeta {
  title: string | null;
  summary: string | null;
  entry: string | null;
}

export interface ParsedFileOp {
  path: string;
  action: 'upsert' | 'delete';
  content: string;
}

export interface ProtocolParserCallbacks {
  onTextDelta?: (delta: string) => void;
  onFileStart?: (path: string, action: 'upsert' | 'delete') => void;
  onFileDelta?: (path: string, delta: string) => void;
  onFileEnd?: (path: string) => void;
}

export interface ProtocolParseResult {
  explanationText: string;
  artifactMeta: ParsedArtifactMeta;
  fileOps: ParsedFileOp[];
  usedFallback: boolean;
}

type ParserState = 'OUTSIDE' | 'IN_ARTIFACT' | 'IN_FILE';

const ARTIFACT_OPEN_PREFIX = '<snap_artifact';
const ARTIFACT_CLOSE_TAG = '</snap_artifact>';
const FILE_OPEN_PREFIX = '<snap_file';
const FILE_CLOSE_TAG = '</snap_file>';

function decodeXmlAttr(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(tagContent: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagContent)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? '';
    attrs[key] = decodeXmlAttr(val).trim();
  }
  return attrs;
}

/**
 * 查找标签闭合的 `>` 位置，跳过引号内的 `>` 字符。
 */
function findTagCloseIndex(source: string, startIndex: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = startIndex; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * 清理模型偶尔在 <snap_file> 首尾包裹的 Markdown 代码围栏（```tsx ... ```）。
 */
export function cleanParsedFileContent(raw: string): string {
  let text = raw;
  // 去掉紧跟在 <snap_file ...> 后的单个前导换行
  if (text.startsWith('\r\n')) {
    text = text.slice(2);
  } else if (text.startsWith('\n')) {
    text = text.slice(1);
  }

  // 仅当整个文件被单个外层围栏包裹时剥离，避免误伤代码内模板字符串
  const fenceMatch = text.match(/^\s*```[a-zA-Z0-9_.\-+]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```\s*$/);
  if (fenceMatch) {
    text = fenceMatch[1];
  }

  return text;
}

function extractFallbackMarkdownFiles(
  rawOutput: string,
  defaultEntryFile: string,
): { fileOps: ParsedFileOp[]; strippedExplanation: string } {
  const fenceRegex = /```([a-zA-Z0-9_.\-+]*)(?:[ \t]+([^\r\n]+))?\r?\n([\s\S]*?)```/g;
  const fileOps: ParsedFileOp[] = [];
  let match: RegExpExecArray | null;
  let blockIndex = 0;

  while ((match = fenceRegex.exec(rawOutput)) !== null) {
    const lang = (match[1] ?? '').toLowerCase();
    const infoRest = (match[2] ?? '').trim();
    const body = match[3] ?? '';
    if (!body.trim()) {
      continue;
    }

    let guessedPath: string | null = null;

    // 1. 检查代码块首行 info 中的路径提示，如 ```tsx src/App.tsx
    const infoPathMatch = infoRest.match(/([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)/);
    if (infoPathMatch) {
      guessedPath = infoPathMatch[1];
    }

    // 2. 检查代码块前一行标题中的路径提示，如 ### `src/App.tsx`
    if (!guessedPath) {
      const beforeBlock = rawOutput.slice(Math.max(0, match.index - 160), match.index);
      const prevLines = beforeBlock.trim().split(/\r?\n/);
      const lastLine = prevLines[prevLines.length - 1] ?? '';
      const headingMatch = lastLine.match(/[`*#\s]*([a-zA-Z0-9_./-]+\.(?:tsx|ts|jsx|js|mjs|vue|html|css|json|py|go|mod|md))[`*\s:：]*$/i);
      if (headingMatch) {
        guessedPath = headingMatch[1];
      }
    }

    // 3. 首块兜底落盘到默认入口文件
    if (!guessedPath && blockIndex === 0) {
      guessedPath = defaultEntryFile;
    } else if (!guessedPath) {
      const extMap: Record<string, string> = {
        tsx: 'tsx',
        ts: 'ts',
        jsx: 'jsx',
        js: 'js',
        css: 'css',
        html: 'html',
        json: 'json',
        py: 'py',
        python: 'py',
        go: 'go',
      };
      const ext = extMap[lang];
      if (ext) {
        guessedPath = `src/extra-${blockIndex}.${ext}`;
      }
    }

    if (guessedPath) {
      fileOps.push({
        path: guessedPath,
        action: 'upsert',
        content: body,
      });
    }
    blockIndex += 1;
  }

  const strippedExplanation = rawOutput.replace(fenceRegex, '').trim();
  return { fileOps, strippedExplanation };
}

/**
 * 增量流式 XML 协议解析器：
 * 精确拆分自然语言说明与 <snap_artifact> / <snap_file>，兼容任意分片边界、
 * 自闭合删除标签、代码围栏清理，以及缺失 XML 协议时的 Markdown 兜底提取。
 */
export class ProtocolStreamParser {
  private readonly callbacks: ProtocolParserCallbacks;
  private readonly defaultEntryFile: string;

  private state: ParserState = 'OUTSIDE';
  private buffer = '';
  private fullRawOutput = '';
  private explanationParts: string[] = [];
  private artifactMeta: ParsedArtifactMeta = { title: null, summary: null, entry: null };
  private readonly fileOps: ParsedFileOp[] = [];
  private currentFile: {
    path: string;
    action: 'upsert' | 'delete';
    rawContent: string;
    emittedAny: boolean;
  } | null = null;

  constructor(defaultEntryFile: string, callbacks: ProtocolParserCallbacks = {}) {
    this.defaultEntryFile = defaultEntryFile;
    this.callbacks = callbacks;
  }

  push(chunk: string): void {
    if (!chunk) {
      return;
    }
    this.fullRawOutput += chunk;
    this.buffer += chunk;
    this.drain();
  }

  getExplanationText(): string {
    return this.explanationParts.join('').trim();
  }

  private emitText(text: string): void {
    if (!text) {
      return;
    }
    this.explanationParts.push(text);
    this.callbacks.onTextDelta?.(text);
  }

  private emitFileDelta(delta: string): void {
    if (!this.currentFile || this.currentFile.action !== 'upsert' || !delta) {
      return;
    }
    let toEmit = delta;
    if (!this.currentFile.emittedAny) {
      if (toEmit.startsWith('\r\n')) {
        toEmit = toEmit.slice(2);
      } else if (toEmit.startsWith('\n')) {
        toEmit = toEmit.slice(1);
      }
      if (!toEmit) {
        return;
      }
      this.currentFile.emittedAny = true;
    }
    this.callbacks.onFileDelta?.(this.currentFile.path, toEmit);
  }

  private drain(): void {
    while (this.buffer.length > 0) {
      if (this.state === 'OUTSIDE') {
        const idx = this.buffer.indexOf(ARTIFACT_OPEN_PREFIX);
        if (idx !== -1) {
          if (idx > 0) {
            this.emitText(this.buffer.slice(0, idx));
            this.buffer = this.buffer.slice(idx);
          }
          const closeIdx = findTagCloseIndex(this.buffer, ARTIFACT_OPEN_PREFIX.length);
          if (closeIdx === -1) {
            // 等待后续分片补全 <snap_artifact ...>
            return;
          }
          const tagText = this.buffer.slice(0, closeIdx + 1);
          const attrs = parseAttributes(tagText);
          if (attrs.title) this.artifactMeta.title = attrs.title;
          if (attrs.summary) this.artifactMeta.summary = attrs.summary;
          if (attrs.entry) this.artifactMeta.entry = attrs.entry;

          this.buffer = this.buffer.slice(closeIdx + 1);
          this.state = 'IN_ARTIFACT';
          continue;
        }

        // 未找到完整前缀时，检查尾部是否可能是 <snap_artifact 的不完整前缀
        const lastLt = this.buffer.lastIndexOf('<');
        if (lastLt !== -1 && this.buffer.length - lastLt < ARTIFACT_OPEN_PREFIX.length) {
          const tail = this.buffer.slice(lastLt);
          if (ARTIFACT_OPEN_PREFIX.startsWith(tail)) {
            if (lastLt > 0) {
              this.emitText(this.buffer.slice(0, lastLt));
              this.buffer = tail;
            }
            return;
          }
        }

        this.emitText(this.buffer);
        this.buffer = '';
        return;
      }

      if (this.state === 'IN_ARTIFACT') {
        const fileIdx = this.buffer.indexOf(FILE_OPEN_PREFIX);
        const closeArtifactIdx = this.buffer.indexOf(ARTIFACT_CLOSE_TAG);

        const nextIsClose =
          closeArtifactIdx !== -1 && (fileIdx === -1 || closeArtifactIdx < fileIdx);

        if (nextIsClose) {
          this.buffer = this.buffer.slice(closeArtifactIdx + ARTIFACT_CLOSE_TAG.length);
          this.state = 'OUTSIDE';
          continue;
        }

        if (fileIdx !== -1) {
          if (fileIdx > 0) {
            this.buffer = this.buffer.slice(fileIdx);
          }
          const closeIdx = findTagCloseIndex(this.buffer, FILE_OPEN_PREFIX.length);
          if (closeIdx === -1) {
            return;
          }
          const tagText = this.buffer.slice(0, closeIdx + 1);
          const selfClosing = /\/\s*>$/.test(tagText);
          const attrs = parseAttributes(tagText);
          const filePath = attrs.path ?? '';
          const action: 'upsert' | 'delete' = attrs.action === 'delete' ? 'delete' : 'upsert';

          this.buffer = this.buffer.slice(closeIdx + 1);

          if (!filePath) {
            continue;
          }

          this.callbacks.onFileStart?.(filePath, action);

          if (selfClosing) {
            this.fileOps.push({ path: filePath, action, content: '' });
            this.callbacks.onFileEnd?.(filePath);
            continue;
          }

          this.currentFile = {
            path: filePath,
            action,
            rawContent: '',
            emittedAny: false,
          };
          this.state = 'IN_FILE';
          continue;
        }

        // 保留尾部可能的不完整标签前缀（<snap_file 或 </snap_artifact>）
        const lastLt = this.buffer.lastIndexOf('<');
        if (lastLt !== -1) {
          const tail = this.buffer.slice(lastLt);
          if (FILE_OPEN_PREFIX.startsWith(tail) || ARTIFACT_CLOSE_TAG.startsWith(tail)) {
            this.buffer = tail;
            return;
          }
        }
        this.buffer = '';
        return;
      }

      // state === 'IN_FILE'
      const closeIdx = this.buffer.indexOf(FILE_CLOSE_TAG);
      if (closeIdx !== -1) {
        const beforeClose = this.buffer.slice(0, closeIdx);
        this.buffer = this.buffer.slice(closeIdx + FILE_CLOSE_TAG.length);

        if (this.currentFile) {
          this.currentFile.rawContent += beforeClose;
          this.emitFileDelta(beforeClose);
          const finalizedContent =
            this.currentFile.action === 'delete'
              ? ''
              : cleanParsedFileContent(this.currentFile.rawContent);
          this.fileOps.push({
            path: this.currentFile.path,
            action: this.currentFile.action,
            content: finalizedContent,
          });
          this.callbacks.onFileEnd?.(this.currentFile.path);
          this.currentFile = null;
        }
        this.state = 'IN_ARTIFACT';
        continue;
      }

      // 扣留尾部最多 (FILE_CLOSE_TAG.length - 1) 字符，避免截断的 </snap_file> 漏进 file_delta
      const holdBack = FILE_CLOSE_TAG.length - 1;
      if (this.buffer.length <= holdBack) {
        return;
      }
      const safeChunk = this.buffer.slice(0, this.buffer.length - holdBack);
      this.buffer = this.buffer.slice(this.buffer.length - holdBack);

      if (this.currentFile) {
        this.currentFile.rawContent += safeChunk;
        this.emitFileDelta(safeChunk);
      }
      return;
    }
  }

  finish(): ProtocolParseResult {
    if (this.state === 'OUTSIDE' && this.buffer.length > 0) {
      this.emitText(this.buffer);
      this.buffer = '';
    } else if (this.state === 'IN_FILE' && this.currentFile) {
      // 容错：若上游流在未输出闭合 </snap_file> 前结束，仍尽量回收已有代码内容
      if (this.buffer.length > 0) {
        this.currentFile.rawContent += this.buffer;
        this.emitFileDelta(this.buffer);
        this.buffer = '';
      }
      const finalizedContent =
        this.currentFile.action === 'delete'
          ? ''
          : cleanParsedFileContent(this.currentFile.rawContent);
      this.fileOps.push({
        path: this.currentFile.path,
        action: this.currentFile.action,
        content: finalizedContent,
      });
      this.callbacks.onFileEnd?.(this.currentFile.path);
      this.currentFile = null;
      this.state = 'OUTSIDE';
    }

    let usedFallback = false;
    let explanationText = this.getExplanationText();

    if (this.fileOps.length === 0 && this.fullRawOutput.includes('```')) {
      const fallback = extractFallbackMarkdownFiles(this.fullRawOutput, this.defaultEntryFile);
      if (fallback.fileOps.length > 0) {
        usedFallback = true;
        for (const op of fallback.fileOps) {
          this.fileOps.push(op);
          this.callbacks.onFileStart?.(op.path, op.action);
          this.callbacks.onFileDelta?.(op.path, op.content);
          this.callbacks.onFileEnd?.(op.path);
        }
        if (fallback.strippedExplanation) {
          explanationText = fallback.strippedExplanation;
        }
      }
    }

    return {
      explanationText,
      artifactMeta: this.artifactMeta,
      fileOps: this.fileOps,
      usedFallback,
    };
  }
}
