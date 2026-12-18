import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
} from 'lucide-react';
import { cn } from '../../lib/cn';

export interface FileTreeEntry {
  path: string;
  isStreaming?: boolean;
  isDirty?: boolean;
}

interface TreeNode {
  name: string;
  path: string;
  kind: 'folder' | 'file';
  children: TreeNode[];
  isStreaming?: boolean;
  isDirty?: boolean;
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
        };
        current.children.push(child);
      } else if (isFile) {
        child.isStreaming = entry.isStreaming;
        child.isDirty = entry.isDirty;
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
  if (lower.endsWith('.json') || lower.endsWith('.toml') || lower.endsWith('.yaml') || lower.endsWith('.yml')) {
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
}

export function FileTree({ entries, selectedPath, onSelect }: FileTreeProps) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const tree = useMemo(() => buildTree(entries), [entries]);

  const toggleFolder = (folderPath: string) => {
    setCollapsed((prev) => ({ ...prev, [folderPath]: !prev[folderPath] }));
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

      return (
        <button
          key={`file-${node.path}`}
          type="button"
          onClick={() => onSelect(node.path)}
          style={{ paddingLeft: `${depth * 12 + 20}px` }}
          className={cn(
            'flex w-full items-center justify-between gap-1.5 rounded-md py-1 pr-2 text-left text-[12px] transition-colors cursor-pointer',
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
            <span className="truncate font-mono text-[11.5px]">{node.name}</span>
          </span>

          <span className="flex shrink-0 items-center gap-1">
            {node.isStreaming && (
              <span
                title="正在流式写入"
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-focus)]"
              />
            )}
            {node.isDirty && (
              <span
                title="未保存修改"
                className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]"
              />
            )}
          </span>
        </button>
      );
    });
  };

  return (
    <div className="flex h-full w-56 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] select-none">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">文件树</span>
        <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
          {entries.length}
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">{renderNodes(tree, 0)}</div>
    </div>
  );
}
