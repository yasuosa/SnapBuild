import * as React from 'react';
import { Toaster as Sonner, toast, type ToasterProps } from 'sonner';

function detectDocumentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

function Toaster({ theme, style, ...props }: ToasterProps) {
  const [detectedTheme, setDetectedTheme] = React.useState<'light' | 'dark'>(
    detectDocumentTheme,
  );

  React.useEffect(() => {
    if (theme !== undefined || typeof document === 'undefined') return;
    const sync = () => setDetectedTheme(detectDocumentTheme());
    sync();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, [theme]);

  const resolvedTheme = theme ?? detectedTheme;

  return (
    <Sonner
      theme={resolvedTheme}
      className="toaster group"
      style={
        {
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          ...style,
        } as React.CSSProperties
      }
      {...props}
    />
  );
}

export { Toaster, toast };
