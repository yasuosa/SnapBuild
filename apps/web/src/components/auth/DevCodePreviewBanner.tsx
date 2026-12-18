import { Check, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../lib/cn';

interface DevCodePreviewBannerProps {
  code: string;
  onFill: (code: string) => void;
  className?: string;
}

export function DevCodePreviewBanner({ code, onFill, className }: DevCodePreviewBannerProps) {
  const [filled, setFilled] = useState(false);

  const handleFill = () => {
    onFill(code);
    setFilled(true);
    window.setTimeout(() => setFilled(false), 1600);
  };

  return (
    <div
      className={cn(
        'rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] p-3 text-[12px] space-y-2',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--status-warning)]">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">本机预览验证码</span>
          <span className="rounded border border-[var(--status-warning)]/30 bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[13px] font-semibold tracking-[0.2em] text-[var(--text-primary)] tabular-nums">
            {code}
          </span>
        </div>
        <button
          type="button"
          onClick={handleFill}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          {filled ? (
            <>
              <Check className="h-3 w-3 text-[var(--status-success)]" />
              <span>已填入</span>
            </>
          ) : (
            <span>一键填入</span>
          )}
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
        当前未启用外部 SMTP 发信，系统以本机预览模式直接展示验证码。正式环境可在{' '}
        <a
          href="/admin"
          className="font-medium text-[var(--text-primary)] underline underline-offset-2 hover:text-[var(--accent-focus)]"
        >
          /admin
        </a>{' '}
        配置 SMTP 真实发信。
      </p>
    </div>
  );
}
