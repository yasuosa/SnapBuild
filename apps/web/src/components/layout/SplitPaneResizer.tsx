import { useCallback, useEffect, useRef } from 'react';
import { cn } from '../../lib/cn';

interface SplitPaneResizerProps {
  currentWidth: number;
  minWidth?: number;
  maxWidth?: number;
  defaultWidth: number;
  onWidthChange: (width: number) => void;
  onResizingChange: (resizing: boolean) => void;
}

export function SplitPaneResizer({
  currentWidth,
  minWidth = 320,
  maxWidth = 540,
  defaultWidth,
  onWidthChange,
  onResizingChange,
}: SplitPaneResizerProps) {
  const draggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(currentWidth);

  const stopDragging = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    onResizingChange(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, [onResizingChange]);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!draggingRef.current) return;
      const delta = e.clientX - startXRef.current;
      const next = Math.min(maxWidth, Math.max(minWidth, startWidthRef.current + delta));
      onWidthChange(Math.round(next));
    };

    const handlePointerUp = () => {
      stopDragging();
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [maxWidth, minWidth, onWidthChange, stopDragging]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    startXRef.current = e.clientX;
    startWidthRef.current = currentWidth;
    onResizingChange(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="调整对话区与预览区宽度"
      title="拖拽调整栏宽，双击恢复默认比例"
      onPointerDown={handlePointerDown}
      onDoubleClick={() => onWidthChange(defaultWidth)}
      className={cn(
        'group relative z-20 flex w-[5px] shrink-0 cursor-col-resize items-center justify-center bg-transparent transition-colors',
      )}
    >
      <div className="h-full w-px bg-[var(--border-subtle)] group-hover:w-[2px] group-hover:bg-[var(--accent-focus)] transition-all" />
    </div>
  );
}
