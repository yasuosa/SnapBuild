import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  Code2,
  Copy,
  Download,
  FileDown,
  Loader2,
  Pencil,
  Save,
  X,
} from 'lucide-react';
import { getLanguageFromPath } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { highlightCodeToLines } from '../../lib/highlight';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { FileTree, type FileTreeEntry } from './FileTree';

interface DisplayFile {
  path: string;
  content: string;
  language: string;
  isStreaming: boolean;
}

export function CodeViewer() {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const streamingFiles = useWorkspaceStore((s) => s.streamingFiles);
  const streamingFileOrder = useWorkspaceStore((s) => s.streamingFileOrder);
  const streamingActiveFilePath = useWorkspaceStore((s) => s.streamingActiveFilePath);
  const saveManualEdit = useWorkspaceStore((s) => s.saveManualEdit);

  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [draftContents, setDraftContents] = useState<Record<string, string>>({});
  const [userScrolledUp, setUserScrolledUp] = useState(false);

  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );

  // 合并已保存版本文件与当前流式写入文件（流式态实时可见）
  const displayFiles = useMemo<DisplayFile[]>(() => {
    const baseFiles = viewingVersionId ? versionFilesCache[viewingVersionId] ?? [] : [];
    const map = new Map<string, DisplayFile>();

    for (const file of baseFiles) {
      map.set(file.path, {
        path: file.path,
        content: file.content,
        language: file.language || getLanguageFromPath(file.path),
        isStreaming: false,
      });
    }

    if (isGenerating && streamingFileOrder.length > 0) {
      for (const path of streamingFileOrder) {
        const sf = streamingFiles[path];
        if (!sf) continue;
        if (sf.action === 'delete') {
          map.delete(path);
        } else {
          map.set(path, {
            path,
            content: sf.content,
            language: getLanguageFromPath(path),
            isStreaming: path === streamingActiveFilePath && !sf.completed,
          });
        }
      }
    }

    return Array.from(map.values());
  }, [
    viewingVersionId,
    versionFilesCache,
    isGenerating,
    streamingFileOrder,
    streamingFiles,
    streamingActiveFilePath,
  ]);

  // 版本切换或开始生成时退出编辑模式
  useEffect(() => {
    setIsEditing(false);
    setDraftContents({});
  }, [viewingVersionId, isGenerating]);

  const activeFile = useMemo(() => {
    if (displayFiles.length === 0) return null;
    if (selectedFilePath) {
      const hit = displayFiles.find((f) => f.path === selectedFilePath);
      if (hit) return hit;
    }
    if (viewingVersion?.entryFile) {
      const entry = displayFiles.find((f) => f.path === viewingVersion.entryFile);
      if (entry) return entry;
    }
    return displayFiles[0];
  }, [displayFiles, selectedFilePath, viewingVersion?.entryFile]);

  const activeContent = activeFile
    ? isEditing && activeFile.path in draftContents
      ? draftContents[activeFile.path]
      : activeFile.content
    : '';

  const highlightedLines = useMemo(() => {
    if (!activeFile || isEditing) return [];
    return highlightCodeToLines(activeFile.content, activeFile.language);
  }, [activeFile, isEditing]);

  const lineCount = activeContent ? activeContent.split('\n').length : 0;

  // 流式写入期间自动吸底；用户主动上滑后暂停吸底并浮现「回到底部」按钮
  const handleCodeScroll = () => {
    const el = codeScrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setUserScrolledUp(distance > 48);
  };

  useEffect(() => {
    if (!isGenerating || !activeFile?.isStreaming || userScrolledUp) return;
    const el = codeScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [isGenerating, activeFile?.isStreaming, activeFile?.content, userScrolledUp]);

  const scrollToBottom = () => {
    const el = codeScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setUserScrolledUp(false);
  };

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopied(true);
      toast.success(`已复制 ${activeFile.path}`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  const handleDownloadSingleFile = () => {
    if (!activeFile) return;
    const filename = activeFile.path.split('/').pop() || 'code.txt';
    const blob = new Blob([activeContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`已下载 ${filename}`);
  };

  const handleExportZip = async () => {
    if (!currentSession || !viewingVersionId || exporting) return;
    setExporting(true);
    try {
      const verNum = viewingVersion?.versionNumber ?? 1;
      await api.exportVersionZip(
        currentSession.id,
        viewingVersionId,
        `snapbuild-v${verNum}.zip`,
      );
      toast.success(`已导出项目压缩包（v${verNum}）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导出 ZIP 失败';
      toast.error('导出项目失败', msg);
    } finally {
      setExporting(false);
    }
  };

  const enterEditMode = () => {
    if (!activeFile || isGenerating) return;
    const initialDrafts: Record<string, string> = {};
    for (const f of displayFiles) {
      initialDrafts[f.path] = f.content;
    }
    setDraftContents(initialDrafts);
    setIsEditing(true);
  };

  const cancelEditMode = () => {
    setIsEditing(false);
    setDraftContents({});
  };

  const dirtyPaths = useMemo(() => {
    if (!isEditing) return new Set<string>();
    const set = new Set<string>();
    for (const f of displayFiles) {
      if (f.path in draftContents && draftContents[f.path] !== f.content) {
        set.add(f.path);
      }
    }
    return set;
  }, [isEditing, displayFiles, draftContents]);

  const handleSaveManual = async () => {
    if (!isEditing || savingEdit || displayFiles.length === 0) return;
    setSavingEdit(true);
    try {
      const payload = displayFiles.map((f) => ({
        path: f.path,
        content: f.path in draftContents ? draftContents[f.path] : f.content,
      }));
      const changedList = Array.from(dirtyPaths);
      const summary =
        changedList.length > 0
          ? `手动修改 ${changedList.slice(0, 2).join(', ')}${changedList.length > 2 ? ` 等 ${changedList.length} 个文件` : ''}`
          : '手动保存代码快照';
      const ok = await saveManualEdit(payload, summary);
      if (ok) {
        setIsEditing(false);
        setDraftContents({});
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && activeFile) {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${activeContent.slice(0, start)}  ${activeContent.slice(end)}`;
      setDraftContents((prev) => ({ ...prev, [activeFile.path]: next }));
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  const treeEntries = useMemo<FileTreeEntry[]>(
    () =>
      displayFiles.map((f) => ({
        path: f.path,
        isStreaming: f.isStreaming,
        isDirty: dirtyPaths.has(f.path),
      })),
    [displayFiles, dirtyPaths],
  );

  if (displayFiles.length === 0) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-[var(--bg-canvas)] text-center px-6">
        <Code2 className="h-6 w-6 text-[var(--text-muted)]" />
        <p className="text-[13px] font-medium text-[var(--text-primary)]">暂无可展示的源码文件</p>
        <p className="text-[12px] text-[var(--text-muted)]">
          发送需求后，前后端全部生成文件将按目录结构展示在这里。
        </p>
      </div>
    );
  }

  // 单文件时自动隐藏左侧文件树不占宽
  const showFileTree = displayFiles.length > 1;

  return (
    <div className="flex h-full w-full min-h-0 overflow-hidden bg-[var(--bg-canvas)]">
      {showFileTree && (
        <FileTree
          entries={treeEntries}
          selectedPath={activeFile?.path ?? null}
          onSelect={(path) => {
            setSelectedFilePath(path);
            setUserScrolledUp(false);
          }}
        />
      )}

      {/* 右侧代码查看与编辑区 */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 文件操作顶栏 */}
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
              {activeFile?.path}
            </span>
            <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">
              {activeFile?.language}
            </span>
            <span className="hidden sm:inline font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
              {lineCount} 行
            </span>
            {activeFile?.isStreaming && (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-focus)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                写入中
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isEditing ? (
              <>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={cancelEditMode}
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  <span>取消</span>
                </button>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => void handleSaveManual()}
                  className="inline-flex h-6 items-center gap-1 rounded bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {savingEdit ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Save className="h-3 w-3" />
                  )}
                  <span>
                    保存为新版本{dirtyPaths.size > 0 ? ` (${dirtyPaths.size})` : ''}
                  </span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  {copied ? (
                    <Check className="h-3 w-3 text-[var(--status-success)]" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span className="hidden sm:inline">{copied ? '已复制' : '复制'}</span>
                </button>

                <button
                  type="button"
                  disabled={isGenerating || !viewingVersionId}
                  onClick={enterEditMode}
                  title="手动编辑源码并保存为新版本"
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Pencil className="h-3 w-3" />
                  <span className="hidden md:inline">编辑</span>
                </button>

                <button
                  type="button"
                  onClick={handleDownloadSingleFile}
                  title="下载当前文件"
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <FileDown className="h-3 w-3" />
                  <span className="hidden xl:inline">下载文件</span>
                </button>

                {viewingVersionId && (
                  <button
                    type="button"
                    disabled={exporting || isGenerating}
                    onClick={() => void handleExportZip()}
                    title="导出完整项目 ZIP"
                    className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    {exporting ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Download className="h-3 w-3" />
                    )}
                    <span className="hidden sm:inline">导出项目 ZIP</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* 代码主体：在线编辑框 / highlight.js 语法高亮视图 */}
        {isEditing && activeFile ? (
          <textarea
            value={activeContent}
            onChange={(e) =>
              setDraftContents((prev) => ({
                ...prev,
                [activeFile.path]: e.target.value,
              }))
            }
            onKeyDown={handleEditorKeyDown}
            spellCheck={false}
            className="h-full w-full flex-1 resize-none bg-[var(--bg-canvas)] p-4 font-mono text-[12.5px] leading-[1.65] text-[var(--text-primary)] outline-none"
          />
        ) : (
          <div
            ref={codeScrollRef}
            onScroll={handleCodeScroll}
            className="flex-1 overflow-auto bg-[var(--bg-canvas)] py-3 font-mono text-[12.5px] leading-[1.65]"
          >
            <table className="w-full border-collapse">
              <tbody>
                {highlightedLines.map((lineHtml, idx) => (
                  <tr key={idx} className="hover:bg-[var(--bg-subtle)]/40">
                    <td className="w-12 shrink-0 select-none pr-4 pl-3 text-right align-top tabular-nums text-[11.5px] text-[var(--text-muted)]">
                      {idx + 1}
                    </td>
                    <td
                      className="pr-4 whitespace-pre text-[var(--hl-text)] hljs"
                      dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }}
                    />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* 流式写入时用户上滑后浮现「回到底部」按钮 */}
        {!isEditing && userScrolledUp && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-4 right-5 inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] shadow-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>回到底部</span>
          </button>
        )}
      </div>
    </div>
  );
}
