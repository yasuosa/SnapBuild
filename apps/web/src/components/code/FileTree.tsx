import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '../../lib/cn';

export interface FileTreeEntry {
  path: string;
  isStreaming?: boolean;
  isDirty?: boolean;
  isNew?: boolean;
}

interface TreeNode {
  name: string;
  path: string;
  kind: 'folder' | 'file';
  children: TreeNode[];
  isStreaming?: boolean;
  isDirty?: boolean;
  isNew?: boolean;
}

function buildTree(entries: FileTreeEntry[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', kind: 'folder', children: [] };

  for (const entry of entries) {
    const normalized = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normalized.split('/').filter(Boolean);
    let current = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      const nodePath = parts.slice(0, i + 1).join('/');

      let child = current.children.find(
        (c) => c.name === part && c.kind === (isFile ? 'file' : 'folder'),
      );
      if (!child) {
        child = {
          name: part,
          path: nodePath,
          kind: isFile ? 'file' : 'folder',
          children: [],
          isStreaming: isFile ? entry.isStreaming : false,
          isDirty: isFile ? entry.isDirty : false,
          isNew: isFile ? entry.isNew : false,
        };
        current.children.push(child);
      } else if (isFile) {
        child.isStreaming = entry.isStreaming;
        child.isDirty = entry.isDirty;
        child.isNew = entry.isNew;
      }
      current = child;
    }
  }

  const sortNodes = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      // 优先展示 frontend / src，再展示 backend
      const priority = (n: TreeNode) => {
        if (n.kind !== 'folder') return 10;
        if (n.name === 'frontend') return 1;
        if (n.name === 'src') return 2;
        if (n.name === 'backend') return 3;
        return 5;
      };
      const diff = priority(a) - priority(b);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) {
      if (node.children.length > 0) sortNodes(node.children);
    }
    return nodes;
  };

  return sortNodes(root.children);
}

function getFileIcon(name: string) {
  const lower = name.toLowerCase();
  if (
    lower.endsWith('.json') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.yml')
  ) {
    return FileJson;
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    return FileText;
  }
  return FileCode2;
}

interface FileTreeProps {
  entries: FileTreeEntry[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  editable?: boolean;
  entryFile?: string | null;
  onCreateFile?: (path: string) => boolean | void;
  onRenameFile?: (oldPath: string, newPath: string) => boolean | void;
  onDeleteFile?: (path: string) => void;
  className?: string;
  onCloseMobile?: () => void;
}

export function FileTree({
  entries,
  selectedPath,
  onSelect,
  editable = false,
  entryFile,
  onCreateFile,
  onRenameFile,
  onDeleteFile,
  className,
  onCloseMobile,
}: FileTreeProps) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const createInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const tree = useMemo(() => buildTree(entries), [entries]);

  useEffect(() => {
    if (!editable) {
      setCreating(false);
      setNewFilePath('');
      setRenamingPath(null);
      setRenameValue('');
    }
  }, [editable]);

  useEffect(() => {
    if (creating) {
      requestAnimationFrame(() => createInputRef.current?.focus());
    }
  }, [creating]);

  useEffect(() => {
    if (renamingPath) {
      requestAnimationFrame(() => {
        const input = renameInputRef.current;
        if (!input) return;
        input.focus();
        const slashIdx = renameValue.lastIndexOf('/');
        const dotIdx = renameValue.lastIndexOf('.');
        const selStart = slashIdx >= 0 ? slashIdx + 1 : 0;
        const selEnd = dotIdx > selStart ? dotIdx : renameValue.length;
        input.setSelectionRange(selStart, selEnd);
      });
    }
  }, [renamingPath]);

  const toggleFolder = (folderPath: string) => {
    setCollapsed((prev) => ({ ...prev, [folderPath]: !prev[folderPath] }));
  };

  const handleConfirmCreate = () => {
    const trimmed = newFilePath.trim();
    if (!trimmed) {
      setCreating(false);
      return;
    }
    const result = onCreateFile?.(trimmed);
    if (result !== false) {
      setNewFilePath('');
      setCreating(false);
    }
  };

  const startRename = (path: string) => {
    setCreating(false);
    setRenamingPath(path);
    setRenameValue(path);
  };

  const handleConfirmRename = () => {
    if (!renamingPath) return;
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === renamingPath) {
      setRenamingPath(null);
      setRenameValue('');
      return;
    }
    const result = onRenameFile?.(renamingPath, trimmed);
    if (result !== false) {
      setRenamingPath(null);
      setRenameValue('');
    }
  };

  const handleDeleteClick = (path: string) => {
    if (!onDeleteFile) return;
    if (entries.length <= 1) return;
    if (entryFile && path === entryFile) {
      const ok = window.confirm(
        `「${path}」是当前项目入口文件，删除后可能导致预览无法编译。确定要删除吗？`,
      );
      if (!ok) return;
    }
    onDeleteFile(path);
  };

  const renderNodes = (nodes: TreeNode[], depth: number) => {
    return nodes.map((node) => {
      if (node.kind === 'folder') {
        const isClosed = Boolean(collapsed[node.path]);
        return (
          <div key={`dir-${node.path}`}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {isClosed ? (
                <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
              )}
              {isClosed ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
            {!isClosed && node.children.length > 0 && (
              <div>{renderNodes(node.children, depth + 1)}</div>
            )}
          </div>
        );
      }

      const Icon = getFileIcon(node.name);
      const active = selectedPath === node.path;
      const isRenamingThis = editable && renamingPath === node.path;
      const isModifiedOrNew = Boolean(node.isDirty || node.isNew);
      const canDelete = entries.length > 1;

      if (isRenamingThis) {
        return (
          <div
            key={`file-rename-${node.path}`}
            style={{ paddingLeft: `${depth * 12 + 16}px` }}
            className="flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] py-1 pr-1.5"
          >
            <input
              ref={renameInputRef}
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleConfirmRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setRenamingPath(null);
                  setRenameValue('');
                }
              }}
              onBlur={() => {
                if (renameValue.trim() === renamingPath || !renameValue.trim()) {
                  setRenamingPath(null);
                  setRenameValue('');
                }
              }}
              className="min-w-0 flex-1 rounded border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)] outline-none"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleConfirmRename}
              title="确认重命名"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--status-success)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Check className="h-3 w-3" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setRenamingPath(null);
                setRenameValue('');
              }}
              title="取消"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      }

      return (
        <div
          key={`file-${node.path}`}
          role="button"
          tabIndex={0}
          onClick={() => onSelect(node.path)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelect(node.path);
            }
          }}
          style={{ paddingLeft: `${depth * 12 + 20}px` }}
          className={cn(
            'group flex w-full items-center justify-between gap-1 rounded-md py-1 pr-1.5 text-left text-[12px] transition-colors cursor-pointer',
            active
              ? 'bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon
              className={cn(
                'h-3.5 w-3.5 shrink-0',
                active ? 'text-[var(--accent-focus)]' : 'text-[var(--text-muted)]',
              )}
            />
            <span className="truncate font-mono text-[11.5px]" title={node.path}>
              {node.name}
            </span>
          </span>

          <span className="flex shrink-0 items-center gap-0.5">
            {editable && (onRenameFile || onDeleteFile) && (
              <span className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                {onRenameFile && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      startRename(node.path);
                    }}
                    title={`重命名 ${node.path}`}
                    className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Pencil className="h-2.5 w-2.5" />
                  </button>
                )}
                {onDeleteFile && (
                  <button
                    type="button"
                    disabled={!canDelete}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteClick(node.path);
                    }}
                    title={canDelete ? `删除 ${node.path}` : '项目至少保留一个文件'}
                    className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            )}
            {node.isStreaming && (
              <span
                title="正在流式写入"
                className="mx-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-focus)]"
              />
            )}
            {isModifiedOrNew && (
              <span
                title={node.isNew ? '新增草稿文件（未保存）' : '未保存修改'}
                className="mx-0.5 h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]"
              />
            )}
          </span>
        </div>
      );
    });
  };

  return (
    <div
      className={cn(
        'flex h-full w-56 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] select-none',
        className,
      )}
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] px-3">
        <div className="flex items-center gap-1.5">
          <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">文件树</span>
          <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
            {entries.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {editable && onCreateFile && (
            <button
              type="button"
              onClick={() => {
                setRenamingPath(null);
                setCreating((prev) => !prev);
              }}
              title="新建文件"
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors cursor-pointer',
                creating
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <FilePlus className="h-3.5 w-3.5" />
              <span>新建</span>
            </button>
          )}
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="关闭文件列表"
              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer md:hidden"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {editable && creating && onCreateFile && (
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 py-1.5">
          <input
            ref={createInputRef}
            type="text"
            value={newFilePath}
            onChange={(e) => setNewFilePath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleConfirmCreate();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setCreating(false);
                setNewFilePath('');
              }
            }}
            placeholder="src/components/New.tsx"
            className="min-w-0 flex-1 rounded border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          <button
            type="button"
            onClick={handleConfirmCreate}
            title="确认新建"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--status-success)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Check className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => {
              setCreating(false);
              setNewFilePath('');
            }}
            title="取消"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">{renderNodes(tree, 0)}</div>
    </div>
  );
}
