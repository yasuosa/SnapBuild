import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  Code2,
  Copy,
  Download,
  FileDown,
  FolderTree,
  Loader2,
  Pencil,
  RotateCcw,
  Save,
  X,
} from 'lucide-react';
import { getLanguageFromPath } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { highlightCodeToLines } from '../../lib/highlight';
import { toast } from '../../stores/useToastStore';
import { useStreamStore } from '../../stores/useStreamStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { FileTree, type FileTreeEntry } from './FileTree';

interface DisplayFile {
  path: string;
  content: string;
  language: string;
  isStreaming: boolean;
  isDirty: boolean;
  isNew: boolean;
}

// 透明 textarea 与底层高亮 pre 严格共享同一套像素级排版参数，避免长文件行高累积偏移
const EDITOR_LINE_HEIGHT_PX = 21;
const EDITOR_FONT_STYLE: React.CSSProperties = {
  fontFamily:
    "'JetBrains Mono', 'Fira Code', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  fontSize: '12.5px',
  lineHeight: `${EDITOR_LINE_HEIGHT_PX}px`,
  tabSize: 2,
  letterSpacing: '0px',
  fontVariantLigatures: 'none',
};

export function CodeViewer() {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const streamingFiles = useStreamStore((s) => s.streamingFiles);
  const streamingFileOrder = useStreamStore((s) => s.streamingFileOrder);
  const streamingActiveFilePath = useStreamStore((s) => s.streamingActiveFilePath);

  const draftFiles = useWorkspaceStore((s) => s.draftFiles);
  const draftDeletedPaths = useWorkspaceStore((s) => s.draftDeletedPaths);
  const setDraftFile = useWorkspaceStore((s) => s.setDraftFile);
  const createDraftFile = useWorkspaceStore((s) => s.createDraftFile);
  const renameDraftFile = useWorkspaceStore((s) => s.renameDraftFile);
  const deleteDraftFile = useWorkspaceStore((s) => s.deleteDraftFile);
  const discardDraftFiles = useWorkspaceStore((s) => s.discardDraftFiles);
  const commitDraftFiles = useWorkspaceStore((s) => s.commitDraftFiles);

  const isHistoryReadonly = Boolean(
    viewingVersionId && activeVersionId && viewingVersionId !== activeVersionId,
  );
  const canEdit = Boolean(viewingVersionId) && !isGenerating && !isHistoryReadonly;

  const hasInitialDrafts =
    Object.keys(draftFiles).length > 0 || draftDeletedPaths.length > 0;

  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [isEditing, setIsEditing] = useState(() => hasInitialDrafts && canEdit);
  const [savingEdit, setSavingEdit] = useState(false);
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);

  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const editorPreRef = useRef<HTMLPreElement | null>(null);
  const editorGutterRef = useRef<HTMLDivElement | null>(null);

  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );

  const baseFilesMap = useMemo(() => {
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const map = new Map<string, { content: string; language: string }>();
    for (const file of baseFiles) {
      map.set(file.path, {
        content: file.content,
        language: file.language || getLanguageFromPath(file.path),
      });
    }
    return map;
  }, [viewingVersionId, versionFilesCache]);

  // 合并已保存版本文件、持久内存草稿与流式写入文件
  const displayFiles = useMemo<DisplayFile[]>(() => {
    const map = new Map<string, DisplayFile>();

    for (const [path, info] of baseFilesMap.entries()) {
      map.set(path, {
        path,
        content: info.content,
        language: info.language,
        isStreaming: false,
        isDirty: false,
        isNew: false,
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
            isDirty: false,
            isNew: false,
          });
        }
      }
      return Array.from(map.values());
    }

    for (const delPath of draftDeletedPaths) {
      map.delete(delPath);
    }

    for (const [path, content] of Object.entries(draftFiles)) {
      const baseInfo = baseFilesMap.get(path);
      const isNew = !baseInfo;
      const isDirty = isNew || baseInfo.content !== content;
      map.set(path, {
        path,
        content,
        language: baseInfo?.language || getLanguageFromPath(path),
        isStreaming: false,
        isDirty,
        isNew,
      });
    }

    return Array.from(map.values());
  }, [
    baseFilesMap,
    isGenerating,
    streamingFileOrder,
    streamingFiles,
    streamingActiveFilePath,
    draftDeletedPaths,
    draftFiles,
  ]);

  const unsavedCount = useMemo(() => {
    if (isGenerating) return 0;
    let count = 0;
    for (const [path, content] of Object.entries(draftFiles)) {
      const base = baseFilesMap.get(path);
      if (!base || base.content !== content) {
        count += 1;
      }
    }
    for (const delPath of draftDeletedPaths) {
      if (baseFilesMap.has(delPath) && !(delPath in draftFiles)) {
        count += 1;
      }
    }
    return count;
  }, [isGenerating, draftFiles, draftDeletedPaths, baseFilesMap]);

  const hasUnsavedDrafts = unsavedCount > 0;

  // 生成中或历史只读态自动关闭编辑态
  useEffect(() => {
    if (!canEdit && isEditing) {
      setIsEditing(false);
    }
  }, [canEdit, isEditing]);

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

  const activeContent = activeFile?.content ?? '';

  const highlightedLines = useMemo(() => {
    if (!activeFile) return [];
    return highlightCodeToLines(activeFile.content, activeFile.language);
  }, [activeFile]);

  const lineCount = activeContent ? activeContent.split('\n').length : 1;

  // 切换文件时同步重置编辑叠层滚动位置
  useLayoutEffect(() => {
    if (!isEditing) return;
    const ta = editorTextareaRef.current;
    if (ta) {
      ta.scrollTop = 0;
      ta.scrollLeft = 0;
    }
    if (editorPreRef.current) {
      editorPreRef.current.scrollTop = 0;
      editorPreRef.current.scrollLeft = 0;
    }
    if (editorGutterRef.current) {
      editorGutterRef.current.scrollTop = 0;
    }
  }, [activeFile?.path, isEditing]);

  const syncEditorScroll = () => {
    const ta = editorTextareaRef.current;
    if (!ta) return;
    if (editorPreRef.current) {
      editorPreRef.current.scrollTop = ta.scrollTop;
      editorPreRef.current.scrollLeft = ta.scrollLeft;
    }
    if (editorGutterRef.current) {
      editorGutterRef.current.scrollTop = ta.scrollTop;
    }
  };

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
    if (!activeFile || !canEdit) return;
    setIsEditing(true);
    requestAnimationFrame(() => editorTextareaRef.current?.focus());
  };

  const handleDiscardDrafts = () => {
    discardDraftFiles();
    setIsEditing(false);
    toast.info('已放弃未保存的代码草稿');
  };

  const handleSaveDrafts = async () => {
    if (!canEdit || savingEdit || !hasUnsavedDrafts) return;
    setSavingEdit(true);
    try {
      // 默认开启 verifyBuild: true 预检，未通过时保留草稿并弹窗提示
      const ok = await commitDraftFiles(true);
      if (ok) {
        setIsEditing(false);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (hasUnsavedDrafts) {
        void handleSaveDrafts();
      } else {
        toast.info('当前没有待保存的修改');
      }
      return;
    }

    if (e.key === 'Tab' && activeFile) {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;

      if (e.shiftKey) {
        // Shift+Tab 减少当前行首最多 2 空格缩进
        const lineStart = activeContent.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const linePrefix = activeContent.slice(lineStart, lineStart + 2);
        const removeCount = linePrefix.startsWith('  ') ? 2 : linePrefix.startsWith(' ') ? 1 : 0;
        if (removeCount > 0) {
          const next =
            activeContent.slice(0, lineStart) + activeContent.slice(lineStart + removeCount);
          setDraftFile(activeFile.path, next);
          const nextStart = Math.max(lineStart, start - removeCount);
          const nextEnd = Math.max(lineStart, end - removeCount);
          requestAnimationFrame(() => {
            target.selectionStart = nextStart;
            target.selectionEnd = nextEnd;
            syncEditorScroll();
          });
        }
        return;
      }

      const next = `${activeContent.slice(0, start)}  ${activeContent.slice(end)}`;
      setDraftFile(activeFile.path, next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
        syncEditorScroll();
      });
    }
  };

  const handleCreateFile = (path: string): boolean => {
    const ok = createDraftFile(path, '');
    if (ok && canEdit) {
      setIsEditing(true);
      requestAnimationFrame(() => editorTextareaRef.current?.focus());
    }
    return ok;
  };

  const handleRenameFile = (oldPath: string, newPath: string): boolean => {
    return renameDraftFile(oldPath, newPath);
  };

  const handleDeleteFile = (path: string) => {
    deleteDraftFile(path);
  };

  const treeEntries = useMemo<FileTreeEntry[]>(
    () =>
      displayFiles.map((f) => ({
        path: f.path,
        isStreaming: f.isStreaming,
        isDirty: f.isDirty,
        isNew: f.isNew,
      })),
    [displayFiles],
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

  // 可编辑态始终展示文件树以提供「新建文件」入口；只读单文件时自动隐藏省宽
  const showFileTree = displayFiles.length > 1 || canEdit;

  return (
    <div
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && canEdit) {
          e.preventDefault();
          if (hasUnsavedDrafts) {
            void handleSaveDrafts();
          }
        }
      }}
      className="relative flex h-full w-full min-h-0 overflow-hidden bg-[var(--bg-canvas)]"
    >
      {showFileTree && (
        <div className="hidden md:flex h-full shrink-0">
          <FileTree
            entries={treeEntries}
            selectedPath={activeFile?.path ?? null}
            onSelect={(path) => {
              setSelectedFilePath(path);
              setUserScrolledUp(false);
            }}
            editable={canEdit}
            entryFile={viewingVersion?.entryFile}
            onCreateFile={handleCreateFile}
            onRenameFile={handleRenameFile}
            onDeleteFile={handleDeleteFile}
          />
        </div>
      )}

      {/* 移动端滑出文件树抽屉，确保代码阅读与编辑在窄屏占据 100% 宽度 */}
      {showFileTree && mobileTreeOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/50 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileTreeOpen(false)}
        >
          <div className="h-full shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <FileTree
              entries={treeEntries}
              selectedPath={activeFile?.path ?? null}
              onSelect={(path) => {
                setSelectedFilePath(path);
                setUserScrolledUp(false);
                setMobileTreeOpen(false);
              }}
              editable={canEdit}
              entryFile={viewingVersion?.entryFile}
              onCreateFile={(newPath) => {
                const ok = handleCreateFile(newPath);
                if (ok) {
                  setMobileTreeOpen(false);
                }
                return ok;
              }}
              onRenameFile={handleRenameFile}
              onDeleteFile={handleDeleteFile}
              className="w-[min(270px,82vw)]"
              onCloseMobile={() => setMobileTreeOpen(false)}
            />
          </div>
        </div>
      )}

      {/* 右侧代码查看与高亮叠层编辑区 */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 文件操作顶栏 */}
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 sm:px-3">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            {showFileTree && (
              <button
                type="button"
                onClick={() => setMobileTreeOpen(true)}
                title="切换文件列表"
                className="flex md:hidden h-6 shrink-0 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer"
              >
                <FolderTree className="h-3 w-3" />
                <span className="font-mono tabular-nums">{displayFiles.length}</span>
              </button>
            )}
            <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
              {activeFile?.path}
            </span>
            <span className="hidden sm:inline rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">
              {activeFile?.language}
            </span>
            <span className="hidden sm:inline font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
              {lineCount} 行
            </span>
            {activeFile?.isStreaming && (
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--accent-focus)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                写入中
              </span>
            )}
            {hasUnsavedDrafts && !isGenerating && (
              <span
                title="草稿保存在本地内存中，切回预览或变更页不会丢失；保存为新版本后立即生效"
                className="hidden sm:inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warning)]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />
                <span>{unsavedCount} 个未保存变更</span>
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {hasUnsavedDrafts && canEdit ? (
              <>
                {!isEditing && (
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={enterEditMode}
                    title="继续编辑源码"
                    className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <Pencil className="h-3 w-3" />
                    <span className="hidden md:inline">继续编辑</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={handleDiscardDrafts}
                  title="放弃全部未保存的草稿改动"
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>放弃</span>
                </button>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => void handleSaveDrafts()}
                  title="通过构建预检并保存为新版本（Ctrl/Cmd + S）"
                  className="inline-flex h-6 items-center gap-1 rounded bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {savingEdit ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Save className="h-3 w-3" />
                  )}
                  <span className="sm:hidden">保存 ({unsavedCount})</span>
                  <span className="hidden sm:inline">保存为新版本 ({unsavedCount})</span>
                </button>
              </>
            ) : isEditing && canEdit ? (
              <>
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  <span>退出编辑</span>
                </button>
                <button
                  type="button"
                  disabled
                  title="修改任意代码后即可按 Ctrl/Cmd + S 保存为新版本"
                  className="inline-flex h-6 items-center gap-1 rounded bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] opacity-45 cursor-not-allowed"
                >
                  <Save className="h-3 w-3" />
                  <span>保存为新版本</span>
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
                  disabled={!canEdit}
                  onClick={enterEditMode}
                  title={
                    isHistoryReadonly
                      ? '当前处于历史只读版本，请先切回最新版本再编辑'
                      : isGenerating
                        ? '正在生成中，请稍候'
                        : '手动编辑源码并保存为新版本（支持语法高亮与 Ctrl/Cmd+S）'
                  }
                  className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-subtle)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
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

        {/* 代码主体：透明 textarea + 同步滚动高亮 pre 叠层编辑态 / 只读高亮视图 */}
        {isEditing && canEdit && activeFile ? (
          <div className="flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)]">
            {/* 同步垂直滚动行号栏 */}
            <div
              ref={editorGutterRef}
              aria-hidden="true"
              className="w-12 shrink-0 overflow-hidden select-none border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]/45"
            >
              <div style={{ paddingTop: '12px', paddingBottom: '48px' }}>
                {highlightedLines.map((_, idx) => (
                  <div
                    key={idx}
                    style={{ height: `${EDITOR_LINE_HEIGHT_PX}px`, lineHeight: `${EDITOR_LINE_HEIGHT_PX}px` }}
                    className="pr-3 pl-2 text-right font-mono tabular-nums text-[11.5px] text-[var(--text-muted)]"
                  >
                    {idx + 1}
                  </div>
                ))}
              </div>
            </div>

            {/* 精确像素叠层容器 */}
            <div className="relative min-w-0 flex-1 overflow-hidden">
              <pre
                ref={editorPreRef}
                aria-hidden="true"
                style={EDITOR_FONT_STYLE}
                className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre hljs select-none"
              >
                <div
                  style={{ padding: '12px 16px 48px 16px' }}
                  className="inline-block min-w-full"
                >
                  {highlightedLines.map((lineHtml, idx) => (
                    <div
                      key={idx}
                      style={{
                        height: `${EDITOR_LINE_HEIGHT_PX}px`,
                        lineHeight: `${EDITOR_LINE_HEIGHT_PX}px`,
                      }}
                      dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }}
                    />
                  ))}
                </div>
              </pre>

              <textarea
                ref={editorTextareaRef}
                value={activeContent}
                onChange={(e) => setDraftFile(activeFile.path, e.target.value)}
                onScroll={syncEditorScroll}
                onKeyDown={handleEditorKeyDown}
                wrap="off"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                style={{
                  ...EDITOR_FONT_STYLE,
                  padding: '12px 16px 48px 16px',
                  color: 'transparent',
                  WebkitTextFillColor: 'transparent',
                  caretColor: 'var(--text-primary)',
                }}
                className="snap-code-editor-textarea relative z-10 h-full w-full resize-none overflow-auto whitespace-pre bg-transparent outline-none selection:bg-[var(--accent-focus)]/25"
              />
            </div>
          </div>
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
