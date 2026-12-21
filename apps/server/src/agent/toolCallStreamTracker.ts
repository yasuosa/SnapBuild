import type { AgentToolSource } from '@snapbuild/shared';
import { sanitizeFilePath } from '../security/pathSanitizer.js';

const META_STRING_KEYS = new Set([
  'path',
  'filePath',
  'file',
  'target_path',
  'attachment_path',
  'slug',
  'script',
  'query',
  'entry_file',
  'command',
  'title',
]);

const MAX_META_VALUE_LEN = 512;
const MAX_PENDING_CONTENT_BUFFER = 512 * 1024;
const CONTENT_FLUSH_CHARS = 96;
const CONTENT_FLUSH_INTERVAL_MS = 45;
const PROGRESS_EMIT_INTERVAL_MS = 380;
const PROGRESS_EMIT_BYTES = 700;

type ScannerState =
  | 'ROOT'
  | 'OBJ_EXPECT_KEY_OR_END'
  | 'KEY_STRING'
  | 'EXPECT_COLON'
  | 'EXPECT_VALUE'
  | 'VALUE_STRING'
  | 'SKIP_PRIMITIVE'
  | 'SKIP_COMPOSITE'
  | 'OBJ_AFTER_VALUE'
  | 'DONE';

interface IncrementalJsonCallbacks {
  onMetaField: (key: string, value: string) => void;
  onContentDelta: (delta: string) => void;
  onContentComplete: () => void;
}

/**
 * 增量解析流式工具调用 JSON 参数的顶层字符串字段：
 * - 精准提取 path / slug / script / query / entry_file 等元信息，首包即感知目标文件；
 * - 对 write_file 的 content 字段逐字符还原 JSON 转义（含跨分片 \n / \" / \uXXXX 与代理对），实现逐行代码直播。
 */
class IncrementalToolArgsScanner {
  private state: ScannerState = 'ROOT';
  private inEscape = false;
  private unicodeBuf: string | null = null;
  private currentKey = '';
  private metaBuf = '';
  private trackContent: boolean;
  private contentEmitChunk = '';
  private pendingHighSurrogate = '';

  // 嵌套复合结构跳过状态（用于忽略数组/嵌套对象内的冒号与花括号）
  private compositeDepth = 0;
  private compositeInString = false;
  private compositeEscape = false;

  constructor(
    trackContent: boolean,
    private readonly callbacks: IncrementalJsonCallbacks,
  ) {
    this.trackContent = trackContent;
  }

  setTrackContent(enabled: boolean): void {
    this.trackContent = enabled;
  }

  push(chunk: string): void {
    if (!chunk || this.state === 'DONE') {
      return;
    }

    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];

      if (this.state === 'DONE') {
        break;
      }

      if (this.state === 'ROOT') {
        if (ch === '{') {
          this.state = 'OBJ_EXPECT_KEY_OR_END';
        }
        continue;
      }

      if (this.state === 'OBJ_EXPECT_KEY_OR_END') {
        if (ch === '"') {
          this.currentKey = '';
          this.inEscape = false;
          this.unicodeBuf = null;
          this.state = 'KEY_STRING';
        } else if (ch === '}') {
          this.state = 'DONE';
        }
        continue;
      }

      if (this.state === 'KEY_STRING') {
        const decoded = this.feedStringChar(ch);
        if (decoded === null) {
          continue;
        }
        if (decoded === 'STRING_END') {
          this.state = 'EXPECT_COLON';
          continue;
        }
        if (this.currentKey.length < 64) {
          this.currentKey += decoded;
        }
        continue;
      }

      if (this.state === 'EXPECT_COLON') {
        if (ch === ':') {
          this.state = 'EXPECT_VALUE';
        }
        continue;
      }

      if (this.state === 'EXPECT_VALUE') {
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
          continue;
        }
        if (ch === '"') {
          this.metaBuf = '';
          this.inEscape = false;
          this.unicodeBuf = null;
          this.pendingHighSurrogate = '';
          this.state = 'VALUE_STRING';
        } else if (ch === '{' || ch === '[') {
          this.compositeDepth = 1;
          this.compositeInString = false;
          this.compositeEscape = false;
          this.state = 'SKIP_COMPOSITE';
        } else {
          this.state = 'SKIP_PRIMITIVE';
        }
        continue;
      }

      if (this.state === 'VALUE_STRING') {
        const decoded = this.feedStringChar(ch);
        if (decoded === null) {
          continue;
        }
        if (decoded === 'STRING_END') {
          if (this.trackContent && this.currentKey === 'content') {
            if (this.pendingHighSurrogate) {
              this.contentEmitChunk += this.pendingHighSurrogate;
              this.pendingHighSurrogate = '';
            }
            this.flushContentChunk();
            this.callbacks.onContentComplete();
          } else if (META_STRING_KEYS.has(this.currentKey) && this.metaBuf.trim()) {
            this.callbacks.onMetaField(this.currentKey, this.metaBuf.trim());
          }
          this.state = 'OBJ_AFTER_VALUE';
          continue;
        }

        if (this.trackContent && this.currentKey === 'content') {
          this.appendContentChar(decoded);
        } else if (META_STRING_KEYS.has(this.currentKey)) {
          if (this.metaBuf.length < MAX_META_VALUE_LEN) {
            this.metaBuf += decoded;
          }
        }
        continue;
      }

      if (this.state === 'SKIP_PRIMITIVE') {
        if (ch === ',') {
          this.state = 'OBJ_EXPECT_KEY_OR_END';
        } else if (ch === '}') {
          this.state = 'DONE';
        }
        continue;
      }

      if (this.state === 'SKIP_COMPOSITE') {
        if (this.compositeInString) {
          if (this.compositeEscape) {
            this.compositeEscape = false;
          } else if (ch === '\\') {
            this.compositeEscape = true;
          } else if (ch === '"') {
            this.compositeInString = false;
          }
        } else {
          if (ch === '"') {
            this.compositeInString = true;
          } else if (ch === '{' || ch === '[') {
            this.compositeDepth += 1;
          } else if (ch === '}' || ch === ']') {
            this.compositeDepth -= 1;
            if (this.compositeDepth <= 0) {
              this.state = 'OBJ_AFTER_VALUE';
            }
          }
        }
        continue;
      }

      if (this.state === 'OBJ_AFTER_VALUE') {
        if (ch === ',') {
          this.state = 'OBJ_EXPECT_KEY_OR_END';
        } else if (ch === '}') {
          this.state = 'DONE';
        }
      }
    }

    if (this.contentEmitChunk.length > 0) {
      this.flushContentChunk();
    }
  }

  private feedStringChar(ch: string): string | 'STRING_END' | null {
    if (this.unicodeBuf !== null) {
      this.unicodeBuf += ch;
      if (this.unicodeBuf.length < 4) {
        return null;
      }
      const hex = this.unicodeBuf;
      this.unicodeBuf = null;
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    }

    if (this.inEscape) {
      this.inEscape = false;
      switch (ch) {
        case '"':
          return '"';
        case '\\':
          return '\\';
        case '/':
          return '/';
        case 'b':
          return '\b';
        case 'f':
          return '\f';
        case 'n':
          return '\n';
        case 'r':
          return '\r';
        case 't':
          return '\t';
        case 'u':
          this.unicodeBuf = '';
          return null;
        default:
          return ch;
      }
    }

    if (ch === '\\') {
      this.inEscape = true;
      return null;
    }
    if (ch === '"') {
      return 'STRING_END';
    }
    return ch;
  }

  private appendContentChar(ch: string): void {
    const code = ch.charCodeAt(0);
    if (this.pendingHighSurrogate) {
      this.contentEmitChunk += this.pendingHighSurrogate + ch;
      this.pendingHighSurrogate = '';
      return;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      this.pendingHighSurrogate = ch;
      return;
    }
    this.contentEmitChunk += ch;
  }

  private flushContentChunk(): void {
    if (!this.contentEmitChunk) return;
    const delta = this.contentEmitChunk;
    this.contentEmitChunk = '';
    this.callbacks.onContentDelta(delta);
  }
}

export interface StreamedFileRecord {
  path: string;
  content: string;
  ended: boolean;
}

export interface ToolCallStreamTrackerOptions {
  maxToolCalls: number;
  resolveToolSource: (toolName: string) => AgentToolSource;
  isKnownToolName: (toolName: string) => boolean;
  onToolCallPreview: (payload: {
    callId: string;
    toolName: string;
    toolSource: AgentToolSource;
    argsPreview: Record<string, unknown>;
  }) => void;
  onFileStart: (path: string, action: 'upsert' | 'delete') => void;
  onFileDelta: (path: string, delta: string) => void;
  onFileEnd: (path: string) => void;
}

interface SlotState {
  index: number;
  callId: string;
  name: string;
  rawArgBytes: number;
  meta: Record<string, string>;
  toolCallEmitted: boolean;
  lastProgressEmitAt: number;
  lastProgressBytes: number;
  scanner: IncrementalToolArgsScanner;
  // write_file 实时代码流状态
  sanitizedFilePath: string | null;
  fileStartEmitted: boolean;
  fileEndEmitted: boolean;
  pendingContentBeforePath: string;
  pendingDeltaChunk: string;
  lastContentFlushAt: number;
  fullStreamedContent: string;
  streamedLineCount: number;
  contentCompleted: boolean;
}

/**
 * 跟踪单轮 Agent 模型输出中的并行 tool_calls 流式分片，实时推送：
 * 1. 左侧时间线工具开始/路径/字节进度（复用 tool_call 事件按 callId 原地更新）；
 * 2. 右侧实时写码区的 write_file 逐行流式源码（file_start / file_delta / file_end）。
 */
export class ToolCallStreamTracker {
  private readonly slots = new Map<number, SlotState>();
  private activeSlotIndex: number | null = null;
  private readonly ignoredIndices = new Set<number>();
  private suppressFileStreams = false;

  constructor(private readonly opts: ToolCallStreamTrackerOptions) {}

  hasSuppressedFileStreams(): boolean {
    return this.suppressFileStreams;
  }

  private activateFileStreamSuppression(): void {
    if (this.suppressFileStreams) {
      return;
    }
    // 一旦同轮检测到 ask_user_question，立即抑制后续写文件流，避免右侧代码画布闪现将被延后跳过的未落地文件
    this.suppressFileStreams = true;
    for (const slot of this.slots.values()) {
      slot.scanner.setTrackContent(false);
      slot.pendingContentBeforePath = '';
      slot.pendingDeltaChunk = '';
      if (slot.fileStartEmitted && !slot.fileEndEmitted && slot.sanitizedFilePath) {
        slot.fileEndEmitted = true;
        this.opts.onFileEnd(slot.sanitizedFilePath);
      }
    }
  }

  pushDelta(delta: {
    index: number;
    callId: string;
    name?: string;
    argumentsDelta?: string;
  }): void {
    const { index } = delta;
    if (this.ignoredIndices.has(index)) {
      return;
    }

    let slot = this.slots.get(index);
    if (!slot) {
      if (this.slots.size >= this.opts.maxToolCalls) {
        this.ignoredIndices.add(index);
        return;
      }

      // 当并行调用切入下一个新槽位时，冲刷前一个槽位剩余缓冲并提前收敛其文件流状态
      if (this.activeSlotIndex !== null && this.activeSlotIndex !== index) {
        const prev = this.slots.get(this.activeSlotIndex);
        if (prev) {
          this.flushSlotContent(prev, true);
          if (prev.fileStartEmitted && !prev.fileEndEmitted && prev.contentCompleted) {
            this.closeSlotFile(prev);
          }
        }
      }

      const initialName = delta.name?.trim() ?? '';
      if (initialName === 'ask_user_question') {
        this.activateFileStreamSuppression();
      }
      slot = this.createSlot(index, delta.callId, initialName);
      this.slots.set(index, slot);
    }

    this.activeSlotIndex = index;

    if (delta.callId && delta.callId !== slot.callId) {
      slot.callId = delta.callId;
    }
    if (delta.name) {
      const nextName = delta.name.trim();
      if (nextName && nextName !== slot.name) {
        slot.name = nextName;
        if (slot.name === 'ask_user_question') {
          this.activateFileStreamSuppression();
        }
        slot.scanner.setTrackContent(!this.suppressFileStreams && slot.name === 'write_file');
      }
    }

    const hasArgsDelta = Boolean(delta.argumentsDelta && delta.argumentsDelta.length > 0);
    if (hasArgsDelta && delta.argumentsDelta) {
      slot.rawArgBytes += Buffer.byteLength(delta.argumentsDelta, 'utf8');
      slot.scanner.push(delta.argumentsDelta);
    }

    const nameReady =
      Boolean(slot.name) && (hasArgsDelta || this.opts.isKnownToolName(slot.name));

    if (nameReady && !slot.toolCallEmitted) {
      this.emitSlotToolPreview(slot);
    } else if (nameReady && slot.toolCallEmitted && hasArgsDelta) {
      const now = Date.now();
      if (
        slot.rawArgBytes - slot.lastProgressBytes >= PROGRESS_EMIT_BYTES &&
        now - slot.lastProgressEmitAt >= PROGRESS_EMIT_INTERVAL_MS
      ) {
        this.emitSlotToolPreview(slot);
      }
    }
  }

  finishStep(): Map<string, StreamedFileRecord> {
    const result = new Map<string, StreamedFileRecord>();
    for (const slot of this.slots.values()) {
      this.flushSlotContent(slot, true);
      if (slot.fileStartEmitted && !slot.fileEndEmitted) {
        this.closeSlotFile(slot);
      }
      if (slot.fileStartEmitted && slot.sanitizedFilePath) {
        result.set(slot.callId, {
          path: slot.sanitizedFilePath,
          content: slot.fullStreamedContent,
          ended: slot.fileEndEmitted,
        });
      }
    }
    return result;
  }

  private createSlot(index: number, callId: string, name: string): SlotState {
    const slot: SlotState = {
      index,
      callId,
      name,
      rawArgBytes: 0,
      meta: {},
      toolCallEmitted: false,
      lastProgressEmitAt: 0,
      lastProgressBytes: 0,
      scanner: null as unknown as IncrementalToolArgsScanner,
      sanitizedFilePath: null,
      fileStartEmitted: false,
      fileEndEmitted: false,
      pendingContentBeforePath: '',
      pendingDeltaChunk: '',
      lastContentFlushAt: 0,
      fullStreamedContent: '',
      streamedLineCount: 0,
      contentCompleted: false,
    };

    slot.scanner = new IncrementalToolArgsScanner(
      !this.suppressFileStreams && name === 'write_file',
      {
      onMetaField: (key, value) => {
        slot.meta[key] = value;
        if ((key === 'path' || key === 'filePath' || key === 'file') && slot.name === 'write_file') {
          this.tryStartWriteFileStream(slot, value);
        }
        if (slot.name) {
          this.emitSlotToolPreview(slot);
        }
      },
      onContentDelta: (textDelta) => {
        this.handleContentDelta(slot, textDelta);
      },
      onContentComplete: () => {
        slot.contentCompleted = true;
        this.flushSlotContent(slot, true);
        if (slot.fileStartEmitted && !slot.fileEndEmitted) {
          this.closeSlotFile(slot);
        }
        if (slot.name) {
          this.emitSlotToolPreview(slot);
        }
      },
    });

    return slot;
  }

  private tryStartWriteFileStream(slot: SlotState, rawPath: string): void {
    if (this.suppressFileStreams || slot.fileStartEmitted) return;
    let cleanPath: string;
    try {
      cleanPath = sanitizeFilePath(rawPath);
    } catch {
      return;
    }
    slot.sanitizedFilePath = cleanPath;
    slot.fileStartEmitted = true;
    this.opts.onFileStart(cleanPath, 'upsert');

    if (slot.pendingContentBeforePath) {
      const buffered = slot.pendingContentBeforePath;
      slot.pendingContentBeforePath = '';
      this.appendLiveFileDelta(slot, buffered, true);
    }
    if (slot.contentCompleted && !slot.fileEndEmitted) {
      this.closeSlotFile(slot);
    }
  }

  private handleContentDelta(slot: SlotState, textDelta: string): void {
    if (this.suppressFileStreams || !textDelta || slot.name !== 'write_file') return;

    if (!slot.fileStartEmitted) {
      if (slot.pendingContentBeforePath.length < MAX_PENDING_CONTENT_BUFFER) {
        slot.pendingContentBeforePath += textDelta;
      }
      return;
    }

    this.appendLiveFileDelta(slot, textDelta, false);
  }

  private appendLiveFileDelta(slot: SlotState, textDelta: string, forceFlush: boolean): void {
    slot.fullStreamedContent += textDelta;
    for (let i = 0; i < textDelta.length; i++) {
      if (textDelta.charCodeAt(i) === 10) {
        slot.streamedLineCount += 1;
      }
    }
    slot.pendingDeltaChunk += textDelta;
    this.flushSlotContent(slot, forceFlush);
  }

  private flushSlotContent(slot: SlotState, force: boolean): void {
    if (
      this.suppressFileStreams ||
      !slot.fileStartEmitted ||
      !slot.sanitizedFilePath ||
      !slot.pendingDeltaChunk
    ) {
      return;
    }
    const now = Date.now();
    if (
      !force &&
      slot.pendingDeltaChunk.length < CONTENT_FLUSH_CHARS &&
      now - slot.lastContentFlushAt < CONTENT_FLUSH_INTERVAL_MS
    ) {
      return;
    }
    const out = slot.pendingDeltaChunk;
    slot.pendingDeltaChunk = '';
    slot.lastContentFlushAt = now;
    this.opts.onFileDelta(slot.sanitizedFilePath, out);
  }

  private closeSlotFile(slot: SlotState): void {
    if (!slot.fileStartEmitted || slot.fileEndEmitted || !slot.sanitizedFilePath) {
      return;
    }
    this.flushSlotContent(slot, true);
    slot.fileEndEmitted = true;
    this.opts.onFileEnd(slot.sanitizedFilePath);
  }

  private emitSlotToolPreview(slot: SlotState): void {
    if (!slot.name) return;
    const argsPreview: Record<string, unknown> = {
      ...slot.meta,
      streaming: true,
      ...(slot.contentCompleted ? { streamCompleted: true } : {}),
    };
    if (slot.sanitizedFilePath) {
      argsPreview.path = slot.sanitizedFilePath;
    }
    if (slot.rawArgBytes > 0) {
      argsPreview.streamBytes = slot.rawArgBytes;
    }
    if (slot.name === 'write_file' && slot.fullStreamedContent.length > 0) {
      argsPreview.streamLines = slot.streamedLineCount + 1;
    }

    slot.toolCallEmitted = true;
    slot.lastProgressEmitAt = Date.now();
    slot.lastProgressBytes = slot.rawArgBytes;

    this.opts.onToolCallPreview({
      callId: slot.callId,
      toolName: slot.name,
      toolSource: this.opts.resolveToolSource(slot.name),
      argsPreview,
    });
  }
}
