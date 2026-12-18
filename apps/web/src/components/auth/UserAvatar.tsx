import { useEffect, useState } from 'react';
import { cn } from '../../lib/cn';
import { getAvatarGradient, getUserInitials } from './authHelpers';

interface UserAvatarProps {
  avatarUrl?: string | null;
  displayName?: string | null;
  email?: string | null;
  seed?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<UserAvatarProps['size']>, string> = {
  xs: 'h-5 w-5 text-[10px]',
  sm: 'h-6 w-6 text-[11px]',
  md: 'h-8 w-8 text-[12px]',
  lg: 'h-12 w-12 text-[15px]',
  xl: 'h-[72px] w-[72px] text-[22px]',
};

export function UserAvatar({
  avatarUrl,
  displayName,
  email,
  seed,
  size = 'sm',
  className,
}: UserAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const initials = getUserInitials(displayName, email);
  const gradient = getAvatarGradient(seed || email || displayName);

  if (avatarUrl && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={displayName || '用户头像'}
        onError={() => setImgFailed(true)}
        className={cn(
          'shrink-0 rounded-full object-cover ring-1 ring-[var(--border-default)] bg-[var(--bg-subtle)]',
          SIZE_CLASSES[size],
          className,
        )}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br font-semibold text-white ring-1 ring-black/10 dark:ring-white/10 select-none',
        gradient,
        SIZE_CLASSES[size],
        className,
      )}
    >
      {initials}
    </span>
  );
}
