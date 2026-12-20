import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import type { MessageAttachment } from '@snapbuild/shared';
import { formatBytes } from '../../lib/attachmentFiles';

interface ImageLightboxModalProps {
  images: MessageAttachment[];
  activeIndex: number | null;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

export function ImageLightboxModal({
  images,
  activeIndex,
  onChangeIndex,
  onClose,
}: ImageLightboxModalProps) {
  const isOpen = activeIndex !== null && activeIndex >= 0 && activeIndex < images.length;
  const current = isOpen ? images[activeIndex] : null;

  useEffect(() => {
    if (!isOpen || activeIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && images.length > 1) {
        e.preventDefault();
        onChangeIndex((activeIndex - 1 + images.length) % images.length);
      } else if (e.key === 'ArrowRight' && images.length > 1) {
        e.preventDefault();
        onChangeIndex((activeIndex + 1) % images.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, activeIndex, images.length, onChangeIndex, onClose]);

  if (!isOpen || !current || typeof document === 'undefined') return null;

  const src = current.contentUrl || `/api/attachments/${encodeURIComponent(current.id)}/content`;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={current.name}
      onClick={onClose}
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/82 p-4 sm:p-6 backdrop-blur-sm"
    >
      {/* 顶部信息与操作栏 */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="mb-3 flex w-full max-w-5xl items-center justify-between gap-3 rounded-lg border border-white/10 bg-zinc-900/85 px-3.5 py-2 text-zinc-100 shadow-lg"
      >
        <div className="flex min-w-0 items-center gap-2.5 text-[12.5px]">
          <span className="truncate font-medium">{current.name}</span>
          {current.width && current.height && (
            <span className="shrink-0 font-mono tabular-nums text-[11px] text-zinc-400">
              {current.width} × {current.height}
            </span>
          )}
          <span className="shrink-0 font-mono tabular-nums text-[11px] text-zinc-400">
            {formatBytes(current.sizeBytes)}
          </span>
          {images.length > 1 && activeIndex !== null && (
            <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] text-zinc-200">
              {activeIndex + 1} / {images.length}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            title="在新标签页打开原图"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2 text-[11.5px] text-zinc-200 hover:bg-white/15 transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">打开原图</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭大图预览"
            className="flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-white/5 text-zinc-200 hover:bg-white/15 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 主图画布与左右翻页 */}
      <div className="relative flex min-h-0 flex-1 w-full max-w-5xl items-center justify-center">
        {images.length > 1 && activeIndex !== null && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex((activeIndex - 1 + images.length) % images.length);
            }}
            aria-label="上一张"
            className="absolute left-2 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-zinc-900/80 text-white hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}

        <img
          src={src}
          alt={current.name}
          onClick={(e) => e.stopPropagation()}
          className="max-h-[82dvh] max-w-full rounded-lg border border-white/10 object-contain shadow-2xl select-none"
        />

        {images.length > 1 && activeIndex !== null && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex((activeIndex + 1) % images.length);
            }}
            aria-label="下一张"
            className="absolute right-2 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-zinc-900/80 text-white hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
