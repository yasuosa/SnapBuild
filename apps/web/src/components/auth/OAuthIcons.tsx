import { cn } from '../../lib/cn';

export function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn('h-4 w-4', className)}
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      />
    </svg>
  );
}

export function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn('h-4 w-4', className)}
    >
      <path
        d="M21.805 10.023H12v3.955h5.617c-.242 1.29-.976 2.382-2.076 3.112v2.587h3.356c1.964-1.808 3.096-4.47 3.096-7.638 0-.688-.062-1.36-.188-2.016z"
        fill="#4285F4"
      />
      <path
        d="M12 22c2.798 0 5.146-.928 6.86-2.523l-3.356-2.587c-.928.622-2.116.99-3.504.99-2.694 0-4.976-1.82-5.792-4.265H2.742v2.67C4.448 19.672 7.95 22 12 22z"
        fill="#34A853"
      />
      <path
        d="M6.208 13.615A6.013 6.013 0 015.89 12c0-.56.114-1.104.318-1.615v-2.67H2.742A9.992 9.992 0 002 12c0 1.612.386 3.136 1.07 4.485l3.138-2.87z"
        fill="#FBBC05"
      />
      <path
        d="M12 6.12c1.522 0 2.888.524 3.963 1.55l2.974-2.974C17.14 3.02 14.792 2 12 2 7.95 2 4.448 4.328 2.742 7.715l3.466 2.67C7.024 7.94 9.306 6.12 12 6.12z"
        fill="#EA4335"
      />
    </svg>
  );
}

export function SnapBuildBrandMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]',
        className,
      )}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M3 4.5L8 2L13 4.5V11.5L8 14L3 11.5V4.5Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="M8 2V14" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </span>
  );
}
