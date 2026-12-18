import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Loader2,
  MinusCircle,
  RefreshCw,
} from 'lucide-react';
import { cn } from '../../lib/cn';

export type StepStatus = 'pending' | 'running' | 'done' | 'warning' | 'skipped';

interface GenerationStepsCardProps {
  isStreaming: boolean;
  reasoningText: string;
  hasTextOrFiles: boolean;
  fileCount: number;
  completedFileCount: number;
  hasResultVersion: boolean;
  versionNumber?: number;
  elapsedSec: number;
  isAbortedOrError?: boolean;
  onRetryGenerateCode?: () => void;
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'done') {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />;
  }
  if (status === 'running') {
    return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />;
  }
  if (status === 'warning') {
    return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />;
  }
  if (status === 'skipped') {
    return <MinusCircle className="h-3.5 w-3.5 shrink-0 text-[var(--text-disabled)]" />;
  }
  return <Circle className="h-3.5 w-3.5 shrink-0 text-[var(--text-disabled)]" />;
}

export function GenerationStepsCard({
  isStreaming,
  reasoningText,
  hasTextOrFiles,
  fileCount,
  completedFileCount,
  hasResultVersion,
  versionNumber,
  elapsedSec,
  isAbortedOrError = false,
  onRetryGenerateCode,
}: GenerationStepsCardProps) {
  const isThinkingPhase = isStreaming && !hasTextOrFiles;
  const [reasoningOpen, setReasoningOpen] = useState(isThinkingPhase);
  const userToggledRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!userToggledRef.current) {
      setReasoningOpen(isThinkingPhase);
    }
  }, [isThinkingPhase]);

  useEffect(() => {
    if (reasoningOpen && isThinkingPhase && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [reasoningText, reasoningOpen, isThinkingPhase]);

  const noCodeProduced = !isStreaming && !isAbortedOrError && !hasResultVersion && fileCount === 0;

  const step1Status: StepStatus =
    hasTextOrFiles || hasResultVersion || !isStreaming ? 'done' : 'running';

  const step2Status: StepStatus = hasResultVersion
    ? 'done'
    : isStreaming
      ? fileCount > 0 || hasTextOrFiles
        ? 'running'
        : 'pending'
      : isAbortedOrError
        ? 'skipped'
        : fileCount > 0
          ? 'done'
          : 'warning';

  const step3Status: StepStatus = hasResultVersion
    ? 'done'
    : isStreaming
      ? fileCount > 0 && completedFileCount === fileCount
        ? 'running'
        : 'pending'
      : 'skipped';

  return (
    <div className="mb-2.5 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
      <div className="space-y-1.5 px-3 py-2.5">
        {/* 步骤 1：需求分析与方案规划 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <div className="flex min-w-0 items-center gap-2">
              <StepIcon status={step1Status} />
              <span
                className={cn(
                  'truncate font-medium',
                  step1Status === 'running'
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]',
                )}
              >
                {step1Status === 'running' ? '分析需求与规划组件架构…' : '完成需求分析与架构规划'}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {reasoningText && (
                <button
                  type="button"
                  onClick={() => {
                    userToggledRef.current = true;
                    setReasoningOpen((prev) => !prev);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <Brain className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>{reasoningText.length.toLocaleString()} 字</span>
                  {reasoningOpen ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </button>
              )}
              {isStreaming && elapsedSec > 0 && step1Status === 'running' && (
                <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                  {elapsedSec}s
                </span>
              )}
            </div>
          </div>

          {reasoningText && reasoningOpen && (
            <div
              ref={scrollRef}
              className="ml-5 max-h-36 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2.5 py-2 text-[11.5px] leading-[1.55] text-[var(--text-muted)] whitespace-pre-wrap break-words"
            >
              {reasoningText}
            </div>
          )}
        </div>

        {/* 步骤 2：编写与变更代码文件 */}
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <div className="flex min-w-0 items-center gap-2">
            <StepIcon status={step2Status} />
            <span
              className={cn(
                'truncate',
                step2Status === 'running'
                  ? 'font-medium text-[var(--text-primary)]'
                  : step2Status === 'warning'
                    ? 'font-medium text-[var(--status-warning)]'
                    : step2Status === 'done'
                      ? 'text-[var(--text-secondary)]'
                      : 'text-[var(--text-muted)]',
              )}
            >
              {step2Status === 'running'
                ? fileCount > 0
                  ? `正在流式编写代码（已完成 ${completedFileCount}/${fileCount} 个文件）`
                  : '正在生成文件结构并输出源码…'
                : step2Status === 'warning'
                  ? '本次回复未包含代码文件变更'
                  : step2Status === 'done'
                    ? `已写入 ${fileCount || completedFileCount} 个代码文件`
                    : isAbortedOrError
                      ? '代码编写未完成'
                      : '等待编写代码文件'}
            </span>
          </div>

          {noCodeProduced && onRetryGenerateCode && (
            <button
              type="button"
              onClick={onRetryGenerateCode}
              className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-2 text-[11px] font-medium text-[var(--status-warning)] hover:opacity-90 transition-opacity cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
              <span>立即生成代码</span>
            </button>
          )}
        </div>

        {/* 步骤 3：保存快照与沙箱预览 */}
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <div className="flex min-w-0 items-center gap-2">
            <StepIcon status={step3Status} />
            <span
              className={cn(
                'truncate',
                step3Status === 'running'
                  ? 'font-medium text-[var(--text-primary)]'
                  : step3Status === 'done'
                    ? 'text-[var(--text-secondary)]'
                    : 'text-[var(--text-muted)]',
              )}
            >
              {step3Status === 'done'
                ? `已落盘版本 v${versionNumber ?? ''} 并更新实时预览`
                : step3Status === 'running'
                  ? '正在落盘版本快照并编译离线沙箱…'
                  : step3Status === 'skipped'
                    ? '未生成新版本快照'
                    : '落盘版本快照与在线沙箱渲染'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
