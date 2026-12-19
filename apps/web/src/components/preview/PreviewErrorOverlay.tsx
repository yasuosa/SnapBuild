import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  History,
  RotateCw,
  Sparkles,
} from 'lucide-react';
import {
  useWorkspaceStore,
  type PreviewErrorState,
} from '../../stores/useWorkspaceStore';
import { toast } from '../../stores/useToastStore';

export interface FixPreviewErrorPayload {
  message: string;
  stack?: string;
  consoleLogs?: string[];
  autoHeal?: boolean;
}

interface PreviewErrorOverlayProps {
  error: PreviewErrorState;
  isGenerating: boolean;
  hasPreviousVersion: boolean;
  onFixWithAI?: (overrideError: FixPreviewErrorPayload) => void;
  onRetryCompile: () => void;
  onJumpToCode: (fileHint?: string) => void;
  onRollbackPrevious: () => void;
}

function extractFileHint(error: PreviewErrorState): string | undefined {
  const combined = `${error.message}\n${error.stack ?? ''}`;
  const match = /([A-Za-z0-9_./-]+\.(?:tsx|ts|jsx|js|vue|html|css))(?::\d+)?/.exec(combined);
  return match?.[1];
}

export function PreviewErrorOverlay({
  error,
  isGenerating,
  hasPreviousVersion,
  onFixWithAI,
  onRetryCompile,
  onJumpToCode,
  onRollbackPrevious,
}: PreviewErrorOverlayProps) {
  const consoleLogs = useWorkspaceStore((s) => s.consoleLogs);
  const fixPreviewError = useWorkspaceStore((s) => s.fixPreviewError);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const fileHint = extractFileHint(error);
  const fullText = error.stack ? `${error.message}\n\n${error.stack}` : error.message;
  const attachedLogCount = Math.min(consoleLogs.length, 15);

  const handleFixWithAI = () => {
    if (isGenerating) return;
    const recentLogs = consoleLogs
      .slice(-15)
      .map((entry) => `[${entry.level.toUpperCase()}] ${entry.args.join(' ')}`);
    const payload: FixPreviewErrorPayload = {
      message: error.message,
      ...(error.stack ? { stack: error.stack } : {}),
      ...(recentLogs.length > 0 ? { consoleLogs: recentLogs } : {}),
    };
    if (onFixWithAI) {
      onFixWithAI(payload);
    } else {
      void fixPreviewError(payload);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullText);
      setCopied(true);
      toast.success('已复制完整错误信息');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--bg-canvas)]/85 p-6 backdrop-blur-[2px]">
      <div className="w-full max-w-xl rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden">
        {/* 头部状态条 */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--status-danger-soft)] px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--status-danger)]/15 text-[var(--status-danger)]">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {error.phase === 'compile' ? '预览编译失败' : '沙箱运行时异常'}
                </span>
                {fileHint && (
                  <span className="truncate rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                    {fileHint}
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-[var(--text-secondary)]">
                沙箱已安全拦截错误，你可以一键交由 AI 自动诊断修复或切到代码视图排查。
              </p>
            </div>
          </div>
        </div>

        {/* 错误摘要与可展开堆栈 */}
        <div className="p-4 space-y-3">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-relaxed text-[var(--status-danger)] break-words max-h-36 overflow-y-auto">
            {error.message}
          </div>

          {error.stack && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden">
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="flex w-full items-center justify-between px-3 py-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <span>完整堆栈详情</span>
                {expanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
              {expanded && (
                <pre className="max-h-48 overflow-auto border-t border-[var(--border-subtle)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-all">
                  {error.stack}
                </pre>
              )}
            </div>
          )}

          {attachedLogCount > 0 && (
            <p className="text-[11px] text-[var(--text-muted)]">
              一键修复时将自动附带最近{' '}
              <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                {attachedLogCount}
              </span>{' '}
              条控制台日志上下文。
            </p>
          )}

          {/* 主操作区 */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isGenerating}
                onClick={handleFixWithAI}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>交给 AI 一键修复</span>
              </button>

              <button
                type="button"
                onClick={onRetryCompile}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>重试编译</span>
              </button>

              <button
                type="button"
                onClick={() => onJumpToCode(fileHint)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>定位代码</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--status-success)]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? '已复制' : '复制报错'}</span>
              </button>

              {hasPreviousVersion && (
                <button
                  type="button"
                  onClick={onRollbackPrevious}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <History className="h-3.5 w-3.5" />
                  <span>回退上一版本</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
