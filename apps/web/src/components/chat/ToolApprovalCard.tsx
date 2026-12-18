import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Loader2,
  MessageSquarePlus,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AgentToolSource, ApprovalRiskLevel, SubmitApprovalRequest } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import type { PendingApprovalState } from '../../stores/useWorkspaceStore';

interface ToolApprovalCardProps {
  approval: PendingApprovalState;
  submitting: boolean;
  onDecide: (decision: SubmitApprovalRequest['decision'], reason?: string) => Promise<void>;
}

function getRiskLabel(riskLevel: ApprovalRiskLevel, toolSource: AgentToolSource): string {
  if (riskLevel === 'high') {
    if (toolSource === 'skill') return '高风险 · 本地脚本';
    if (toolSource === 'plugin') return '高风险 · 插件代码';
    return '高风险 · 敏感操作';
  }
  if (riskLevel === 'medium') {
    if (toolSource === 'mcp') return '中风险 · 外部工具';
    if (toolSource === 'plugin') return '中风险 · 扩展插件';
    return '中风险 · 外部工具';
  }
  return '低风险 · 只读调用';
}

function getSourceMeta(toolSource: AgentToolSource): { label: string; className: string } {
  switch (toolSource) {
    case 'skill':
      return {
        label: 'Skill 脚本',
        className:
          'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]',
      };
    case 'mcp':
      return {
        label: 'MCP',
        className:
          'border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] text-[var(--accent-focus)]',
      };
    case 'plugin':
      return {
        label: '代码插件',
        className:
          'border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]',
      };
    default:
      return {
        label: '内置工具',
        className:
          'border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
      };
  }
}

export function ToolApprovalCard({ approval, submitting, onDecide }: ToolApprovalCardProps) {
  const [remainingSec, setRemainingSec] = useState<number>(() =>
    Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)),
  );
  const [codeExpanded, setCodeExpanded] = useState(true);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [activeDecision, setActiveDecision] = useState<SubmitApprovalRequest['decision'] | null>(
    null,
  );

  useEffect(() => {
    setCodeExpanded(true);
    setReasonOpen(false);
    setRejectReason('');
    setActiveDecision(null);
  }, [approval.approvalId]);

  useEffect(() => {
    const update = () => {
      setRemainingSec(Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [approval.expiresAt]);

  const argsJson = useMemo(() => {
    if (!approval.argsPreview || Object.keys(approval.argsPreview).length === 0) return null;
    try {
      return JSON.stringify(approval.argsPreview, null, 2);
    } catch {
      return String(approval.argsPreview);
    }
  }, [approval.argsPreview]);

  const isExpired = remainingSec <= 0;
  const isUrgent = remainingSec > 0 && remainingSec <= 15;
  const sourceMeta = getSourceMeta(approval.toolSource);
  const riskLabel = getRiskLabel(approval.riskLevel, approval.toolSource);

  const handleAction = async (decision: SubmitApprovalRequest['decision']) => {
    if (submitting || isExpired) return;
    setActiveDecision(decision);
    try {
      await onDecide(decision, decision === 'reject' ? rejectReason : undefined);
    } finally {
      setActiveDecision(null);
    }
  };

  return (
    <div
      role="region"
      aria-label="工具执行人工审批"
      className="mb-2.5 overflow-hidden rounded-lg border border-[var(--status-warning)]/65 bg-[var(--status-warning-soft)]/55 shadow-xs"
    >
      {/* 顶行：风险等级、来源徽标、工具名与动态倒计时 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--status-warning)]/25 bg-[var(--bg-surface)]/80 px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-semibold',
              approval.riskLevel === 'high'
                ? 'bg-[var(--status-danger-soft)] text-[var(--status-danger)] border border-[var(--status-danger)]/30'
                : 'bg-[var(--status-warning-soft)] text-[var(--status-warning)] border border-[var(--status-warning)]/35',
            )}
          >
            <ShieldAlert className="h-3 w-3 shrink-0" />
            <span>{riskLabel}</span>
          </span>

          <span
            className={cn(
              'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none',
              sourceMeta.className,
            )}
          >
            {sourceMeta.label}
          </span>

          <code className="truncate rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)] border border-[var(--border-subtle)]">
            {approval.toolName}
          </code>
        </div>

        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] font-medium',
            isExpired || isUrgent
              ? 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
              : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] border border-[var(--border-subtle)]',
          )}
        >
          <Clock className="h-3 w-3" />
          <span>{isExpired ? '已超时' : `剩余 ${remainingSec}s`}</span>
        </span>
      </div>

      {/* 内容区：标题说明、参数 JSON 与脚本代码预览 */}
      <div className="space-y-2.5 p-3">
        <div className="space-y-0.5">
          <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-snug">
            {approval.title || `请求执行 ${approval.toolName}`}
          </div>
          {approval.summary && (
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {approval.summary}
            </p>
          )}
        </div>

        {argsJson && (
          <div className="space-y-1">
            <div className="text-[10.5px] font-medium text-[var(--text-muted)]">调用参数</div>
            <pre className="max-h-32 overflow-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-mono text-[11px] leading-[1.5] text-[var(--text-secondary)] whitespace-pre-wrap break-all">
              {argsJson}
            </pre>
          </div>
        )}

        {approval.codePreview && (
          <div className="overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            <button
              type="button"
              onClick={() => setCodeExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Code2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>即将执行的脚本源码预览</span>
              </span>
              <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                <span>{codeExpanded ? '收起' : '展开'}</span>
                {codeExpanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </span>
            </button>
            {codeExpanded && (
              <pre className="max-h-44 overflow-auto px-2.5 py-2 font-mono text-[11px] leading-[1.55] text-[var(--text-primary)] whitespace-pre-wrap break-words">
                {approval.codePreview}
              </pre>
            )}
          </div>
        )}

        {/* 可折叠的拒绝说明输入框 */}
        {reasonOpen && (
          <div className="space-y-1">
            <label
              htmlFor={`approval-reason-${approval.approvalId}`}
              className="text-[11px] font-medium text-[var(--text-secondary)]"
            >
              拒绝说明（可选，将反馈给 Agent 以改走替代方案）
            </label>
            <input
              id={`approval-reason-${approval.approvalId}`}
              type="text"
              disabled={submitting || isExpired}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleAction('reject');
                }
              }}
              placeholder="例如：不需要运行本地脚本，请直接手写语义化色板变量"
              className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-50"
            />
          </div>
        )}

        {/* 决策按钮组 */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={submitting || isExpired}
              onClick={() => void handleAction('approve_once')}
              className="inline-flex h-7.5 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {submitting && activeDecision === 'approve_once' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>允许一次</span>
            </button>

            <button
              type="button"
              disabled={submitting || isExpired}
              onClick={() => void handleAction('approve_session')}
              className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {submitting && activeDecision === 'approve_session' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-success)]" />
              )}
              <span>本会话始终允许</span>
            </button>

            <button
              type="button"
              disabled={submitting || isExpired}
              onClick={() => void handleAction('reject')}
              className="inline-flex h-7.5 items-center gap-1 rounded-md border border-[var(--status-danger)]/45 bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--status-danger)] hover:bg-[var(--status-danger-soft)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {submitting && activeDecision === 'reject' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <X className="h-3.5 w-3.5" />
              )}
              <span>拒绝</span>
            </button>
          </div>

          <button
            type="button"
            disabled={submitting || isExpired}
            onClick={() => setReasonOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            <MessageSquarePlus className="h-3 w-3" />
            <span>{reasonOpen ? '收起说明' : '附带拒绝说明（可选）'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
