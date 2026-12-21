import { AlertCircle, Check, Loader2, Mic, Square, X } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { UseVoiceInputReturn } from '../../hooks/useVoiceInput';

function formatVoiceTimer(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const ASCII_WORD_END_RE = /[A-Za-z0-9]$/;
const ASCII_WORD_START_RE = /^[A-Za-z0-9]/;
const CJK_END_RE = /[\u4e00-\u9fff]$/;
const CJK_START_RE = /^[\u4e00-\u9fff]/;
const ASCII_PUNCT_END_RE = /[,.;:!?]$/;

function needsSpaceBetween(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (/\s$/.test(left) || /^\s/.test(right)) return false;
  // 英文单词/数字与英文/中文相邻，或英文标点后紧接词字符时自动补 1 个空格
  if (ASCII_WORD_END_RE.test(left) && (ASCII_WORD_START_RE.test(right) || CJK_START_RE.test(right))) {
    return true;
  }
  if (CJK_END_RE.test(left) && ASCII_WORD_START_RE.test(right)) {
    return true;
  }
  if (ASCII_PUNCT_END_RE.test(left) && (ASCII_WORD_START_RE.test(right) || CJK_START_RE.test(right))) {
    return true;
  }
  return false;
}

/**
 * 将语音转写结果插入到当前 textarea 光标位置（保留前后已有文字并自动处理空格），
 * 随后自动聚焦并把光标定位到插入文本末尾，绝不自动提交发送。
 */
export function insertTranscriptAtTextareaCursor(params: {
  textarea: HTMLTextAreaElement | null;
  currentValue: string;
  transcript: string;
  onChange: (nextValue: string, nextCaret: number) => void;
}): void {
  const { textarea, currentValue, transcript, onChange } = params;
  const cleanTranscript = transcript.trim();
  if (!cleanTranscript) return;

  const hasSelection =
    textarea !== null &&
    typeof textarea.selectionStart === 'number' &&
    typeof textarea.selectionEnd === 'number';
  const start = hasSelection ? textarea.selectionStart : currentValue.length;
  const end = hasSelection ? textarea.selectionEnd : currentValue.length;

  const before = currentValue.slice(0, start);
  const after = currentValue.slice(end);
  const leadingSpace = needsSpaceBetween(before, cleanTranscript) ? ' ' : '';
  const trailingSpace = needsSpaceBetween(cleanTranscript, after) ? ' ' : '';

  const nextValue = `${before}${leadingSpace}${cleanTranscript}${trailingSpace}${after}`;
  const nextCaret = before.length + leadingSpace.length + cleanTranscript.length;

  onChange(nextValue, nextCaret);

  if (typeof window !== 'undefined') {
    window.requestAnimationFrame(() => {
      if (!textarea) return;
      textarea.focus();
      try {
        textarea.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // ignore selection errors on detached inputs
      }
    });
  }
}

export interface VoiceInputButtonProps {
  voice: UseVoiceInputReturn;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * 独立语音输入触发按钮：紧邻「发送 / 开始生成」按钮左侧。
 */
export function VoiceInputButton({
  voice,
  disabled = false,
  size = 'sm',
  className,
}: VoiceInputButtonProps) {
  const isRecording = voice.status === 'recording';
  const isTranscribing = voice.status === 'transcribing';
  const isDisabled = disabled || isTranscribing;

  const title = isRecording
    ? '点击结束录音并转写文字'
    : isTranscribing
      ? '正在将语音转写为文字…'
      : voice.providerLabel
        ? `语音输入（${voice.providerLabel}）`
        : '语音输入';

  const handleClick = () => {
    if (isDisabled) return;
    if (isRecording) {
      voice.stop();
    } else {
      void voice.start();
    }
  };

  return (
    <button
      type="button"
      disabled={isDisabled}
      onClick={handleClick}
      title={title}
      aria-label={title}
      aria-pressed={isRecording}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
        size === 'md' ? 'h-8 w-8 rounded-lg' : 'h-7 w-7',
        isRecording
          ? 'border-[var(--status-danger)]/50 bg-[var(--status-danger-soft)] text-[var(--status-danger)] hover:brightness-95'
          : isTranscribing
            ? 'border-[var(--accent-focus)]/40 bg-[var(--accent-soft)] text-[var(--accent-focus)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
        className,
      )}
    >
      {isRecording && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-2 w-2"
        >
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--status-danger)] opacity-75" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--status-danger)]" />
        </span>
      )}

      {isTranscribing ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : isRecording ? (
        <Square className="h-3 w-3 fill-current" />
      ) : (
        <Mic className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

export interface VoiceRecordingStatusBarProps {
  voice: UseVoiceInputReturn;
  className?: string;
}

const VOLUME_BAR_WEIGHTS = [0.45, 0.8, 1.0, 0.72, 0.5] as const;

/**
 * 紧凑高质感语音录音 / 转写 / 错误状态条：挂载于输入框内部底部工具栏正上方。
 */
export function VoiceRecordingStatusBar({ voice, className }: VoiceRecordingStatusBarProps) {
  const { status, activeEngine, durationSec, maxDurationSec, volumeLevel, interimText, errorMessage } =
    voice;

  if (status === 'idle' && !errorMessage) {
    return null;
  }

  if (status === 'idle' && errorMessage) {
    return (
      <div
        role="alert"
        className={cn(
          'mx-2.5 mb-2 flex items-start justify-between gap-2 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[11.5px] leading-snug text-[var(--status-warning)]',
          className,
        )}
      >
        <div className="flex min-w-0 items-start gap-1.5">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{errorMessage}</span>
        </div>
        <button
          type="button"
          onClick={voice.clearError}
          aria-label="关闭语音提示"
          className="shrink-0 rounded p-0.5 opacity-80 hover:bg-black/5 hover:opacity-100 transition-opacity cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (status === 'transcribing') {
    return (
      <div
        className={cn(
          'mx-2.5 mb-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)]/60 px-2.5 py-1.5 text-[11.5px]',
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2 text-[var(--accent-focus)]">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span className="truncate font-medium">正在转写语音为文字…</span>
        </div>
        <button
          type="button"
          onClick={voice.cancel}
          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          <X className="h-3 w-3" />
          <span>取消</span>
        </button>
      </div>
    );
  }

  const isNearLimit = maxDurationSec - durationSec <= 10;

  return (
    <div
      className={cn(
        'mx-2.5 mb-2 space-y-1.5 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)]/70 px-2.5 py-2',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {/* 红点脉冲 */}
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--status-danger)] opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--status-danger)]" />
          </span>

          {/* 实时音量跳动条 */}
          <div
            aria-hidden="true"
            className="flex h-4 shrink-0 items-center gap-[2px]"
          >
            {VOLUME_BAR_WEIGHTS.map((weight, idx) => {
              const heightPct = Math.round(
                Math.min(100, Math.max(20, 20 + volumeLevel * 80 * weight)),
              );
              return (
                <span
                  key={idx}
                  style={{ height: `${heightPct}%` }}
                  className="w-[2.5px] rounded-full bg-[var(--status-danger)] transition-[height] duration-75"
                />
              );
            })}
          </div>

          {/* 计时 */}
          <span
            className={cn(
              'shrink-0 font-mono tabular-nums text-[11.5px] font-semibold',
              isNearLimit ? 'text-[var(--status-danger)]' : 'text-[var(--text-primary)]',
            )}
          >
            {formatVoiceTimer(durationSec)} / {formatVoiceTimer(maxDurationSec)}
          </span>

          <span className="hidden sm:inline truncate text-[11px] text-[var(--text-secondary)]">
            {activeEngine === 'server' ? '正在录音 · 服务端转写' : '正在听写 · 浏览器原生识别'}
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={voice.cancel}
            title="取消并丢弃本次录音"
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="h-3 w-3" />
            <span>取消</span>
          </button>
          <button
            type="button"
            onClick={voice.stop}
            title="结束录音并将识别文字插入输入框"
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
          >
            <Check className="h-3 w-3" />
            <span>{activeEngine === 'server' ? '完成转写' : '完成输入'}</span>
          </button>
        </div>
      </div>

      {/* 浏览器原生识别实时预览文字 */}
      {activeEngine === 'browser' && (
        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
          {interimText ? (
            <p className="line-clamp-2 break-words text-[var(--text-primary)]">{interimText}</p>
          ) : (
            <p className="text-[var(--text-muted)]">请开始说话，识别结果将实时显示在这里…</p>
          )}
        </div>
      )}
    </div>
  );
}
