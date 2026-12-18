import {
  getBackendStackOption,
  getFrontendStackOption,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import { cn } from '../../lib/cn';

interface StackBadgeProps {
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  compact?: boolean;
  className?: string;
}

export function StackBadge({
  frontendStack,
  backendStack,
  compact = false,
  className,
}: StackBadgeProps) {
  const fe = getFrontendStackOption(frontendStack);
  const be = getBackendStackOption(backendStack);
  const label = backendStack === 'none' ? fe.shortLabel : `${fe.shortLabel} + ${be.shortLabel}`;

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center whitespace-nowrap rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] font-mono text-[var(--text-secondary)]',
        compact ? 'px-1.5 py-0.5 text-[10px] leading-none' : 'px-2 py-0.5 text-[11px] leading-tight',
        className,
      )}
    >
      {label}
    </span>
  );
}
