import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  Folder,
  Loader2,
  X,
  ZoomIn,
} from 'lucide-react';
import type { MessageAttachment } from '@snapbuild/shared';
import { formatBytes, groupAttachmentsByFolder } from '../../lib/attachmentFiles';
import { cn } from '../../lib/cn';
import { ImageLightboxModal } from './ImageLightboxModal';

interface AttachmentTrayProps {
  attachments: MessageAttachment[];
  readonly?: boolean;
  uploading?: boolean;
  notice?: string | null;
  disabled?: boolean;
  onRemoveAttachment?: (id: string) => void;
  onRemoveFolder?: (folderPrefix: string) => void;
  onClearNotice?: () => void;
  className?: string;
}

function isCodeLikeFile(name: string): boolean {
  const lower = name.toLowerCase();
  return /\.(tsx?|jsx?|mjs|cjs|vue|svelte|css|scss|less|html|json|py|go|rs|java|kt|rb|php|sh|sql|yaml|yml|toml|xml)$/.test(
    lower,
  );
}

export function AttachmentTray({
  attachments,
  readonly = false,
  uploading = false,
  notice = null,
  disabled = false,
  onRemoveAttachment,
  onRemoveFolder,
  onClearNotice,
  className,
}: AttachmentTrayProps) {
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const grouped = useMemo(() => groupAttachmentsByFolder(attachments), [attachments]);

  const hasItems = attachments.length > 0;
  if (!hasItems && !uploading && !notice) return null;

  const toggleFolder = (folderName: string) => {
    setExpandedFolders((prev) => ({ ...prev, [folderName]: !prev[folderName] }));
  };

  return (
    <div className={cn('space-y-2', className)}>
      {/* 图片缩略图 + 文件夹胶囊 + 独立文件芯片 + 上传中胶囊 */}
      {(hasItems || uploading) && (
        <div className="flex flex-wrap items-center gap-2">
          {/* 1. 48x48 图片缩略图 */}
          {grouped.images.map((img, idx) => {
            const src = img.contentUrl || `/api/attachments/${encodeURIComponent(img.id)}/content`;
            return (
              <div
                key={img.id}
                className="group relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] shadow-2xs"
              >
                <button
                  type="button"
                  onClick={() => setLightboxIndex(idx)}
                  title={`${img.name}（${formatBytes(img.sizeBytes)}）· 点击查看大图`}
                  className="relative block h-full w-full cursor-pointer focus:outline-none"
                >
                  <img
                    src={src}
                    alt={img.name}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                  />
                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                    <ZoomIn className="h-3.5 w-3.5 text-white" />
                  </span>
                </button>

                {!readonly && onRemoveAttachment && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveAttachment(img.id);
                    }}
                    aria-label={`移除图片 ${img.name}`}
                    className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/75 text-white opacity-100 sm:opacity-0 shadow transition-opacity sm:group-hover:opacity-100 hover:bg-black cursor-pointer disabled:opacity-40"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            );
          })}

          {/* 2. 智能折叠文件夹胶囊 */}
          {grouped.folders.map((folder) => {
            const expanded = Boolean(expandedFolders[folder.folderName]);
            return (
              <div
                key={folder.folderName}
                className={cn(
                  'inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] transition-colors',
                  expanded
                    ? 'border-[var(--accent-focus)]/45 bg-[var(--accent-soft)] text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-strong)]',
                )}
              >
                <button
                  type="button"
                  onClick={() => toggleFolder(folder.folderName)}
                  title={`展开查看 ${folder.folderName} 内的 ${folder.files.length} 个文件`}
                  className="flex min-w-0 items-center gap-1.5 cursor-pointer"
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  <span className="max-w-[140px] truncate font-medium">{folder.folderName}</span>
                  <span className="shrink-0 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                    ({folder.files.length} 个文件 · {formatBytes(folder.totalBytes)})
                  </span>
                  {expanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  )}
                </button>

                {!readonly && onRemoveFolder && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveFolder(folder.folderName);
                    }}
                    aria-label={`移除整个文件夹 ${folder.folderName}`}
                    title="移除整个文件夹"
                    className="ml-0.5 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] transition-colors cursor-pointer disabled:opacity-40"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}

          {/* 3. 独立文本/代码文件芯片 */}
          {grouped.standaloneFiles.map((file) => {
            const Icon = isCodeLikeFile(file.name) ? FileCode2 : FileText;
            return (
              <div
                key={file.id}
                title={`${file.relativePath || file.name}（${formatBytes(file.sizeBytes)}${file.lineCount ? ` · ${file.lineCount} 行` : ''}）`}
                className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11.5px] text-[var(--text-primary)]"
              >
                <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span className="min-w-0 truncate font-mono text-[11px]">{file.name}</span>
                <span className="shrink-0 font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
                  {formatBytes(file.sizeBytes)}
                </span>
                {!readonly && onRemoveAttachment && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onRemoveAttachment(file.id)}
                    aria-label={`移除文件 ${file.name}`}
                    className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] transition-colors cursor-pointer disabled:opacity-40"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}

          {/* 上传中轻量加载态 */}
          {uploading && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] px-2.5 py-1 text-[11.5px] text-[var(--accent-focus)]">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>正在上传附件…</span>
            </div>
          )}
        </div>
      )}

      {/* 已展开的文件夹明细面板 */}
      {grouped.folders.map((folder) => {
        if (!expandedFolders[folder.folderName]) return null;
        return (
          <div
            key={`panel-${folder.folderName}`}
            className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
              <span className="flex min-w-0 items-center gap-1.5 font-medium">
                <Folder className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                <span className="truncate">{folder.folderName}/</span>
                <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                  {folder.files.length} 个文件 · {formatBytes(folder.totalBytes)}
                </span>
              </span>
              {!readonly && onRemoveFolder && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onRemoveFolder(folder.folderName)}
                  className="shrink-0 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer disabled:opacity-40"
                >
                  移除整组
                </button>
              )}
            </div>
            <div className="max-h-36 overflow-y-auto divide-y divide-[var(--border-subtle)]/60">
              {folder.files.map((item) => {
                const subPath = item.relativePath.startsWith(`${folder.folderName}/`)
                  ? item.relativePath.slice(folder.folderName.length + 1)
                  : item.relativePath;
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1 text-[11px] hover:bg-[var(--bg-hover)]/50"
                  >
                    <span className="min-w-0 truncate font-mono text-[var(--text-primary)]">
                      {subPath}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.lineCount !== null && item.lineCount !== undefined && (
                        <span className="font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
                          {item.lineCount} 行
                        </span>
                      )}
                      <span className="font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
                        {formatBytes(item.sizeBytes)}
                      </span>
                      {!readonly && onRemoveAttachment && (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => onRemoveAttachment(item.id)}
                          aria-label={`移除 ${item.relativePath}`}
                          className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] cursor-pointer disabled:opacity-40"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {/* 忽略/跳过提示条 */}
      {notice && !readonly && (
        <div className="flex items-start justify-between gap-2 rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]">
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words leading-relaxed">{notice}</span>
          </div>
          {onClearNotice && (
            <button
              type="button"
              onClick={onClearNotice}
              aria-label="关闭提示"
              className="shrink-0 rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {/* 原图高清 Lightbox 弹窗 */}
      <ImageLightboxModal
        images={grouped.images}
        activeIndex={lightboxIndex}
        onChangeIndex={setLightboxIndex}
        onClose={() => setLightboxIndex(null)}
      />
    </div>
  );
}
