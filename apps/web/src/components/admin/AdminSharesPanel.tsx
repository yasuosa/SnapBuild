import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FolderTree,
  Heart,
  Loader2,
  Lock,
  Monitor,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Smartphone,
  Star,
  Tablet,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  getLanguageFromPath,
  type AdminShareItem,
  type AdminSharePreviewResponse,
  type ExploreCategory,
  type ExploreReviewStatus,
  type ShareStatus,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { highlightCodeToLines } from '../../lib/highlight';
import { formatRelativeTime } from '../../lib/time';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import type { PreviewViewport } from '../../stores/useWorkspaceStore';
import { FileTree, type FileTreeEntry } from '../code/FileTree';
import { StackBadge } from '../common/StackBadge';
import { compileSandboxHtml } from '../preview/sandboxCompiler';
import { formatDateTime } from './adminFormat';

interface AdminSharesPanelProps {
  onUnauthorized: () => void;
}

const STATUS_TABS: Array<{ id: '' | ShareStatus; label: string }> = [
  { id: '', label: '全部' },
  { id: 'active', label: '活跃' },
  { id: 'reported', label: '已举报' },
  { id: 'disabled', label: '已下架' },
  { id: 'deleted', label: '已删除' },
];

const EXPLORE_STATUS_TABS: Array<{ id: '' | ExploreReviewStatus; label: string }> = [
  { id: '', label: '全部投稿' },
  { id: 'pending', label: '待审核' },
  { id: 'approved', label: '已上架' },
  { id: 'rejected', label: '已驳回' },
];

const EXPLORE_CATEGORY_LABELS: Record<ExploreCategory, string> = {
  landing: '落地页',
  dashboard: '数据看板',
  saas: 'SaaS',
  tool: '效率工具',
  ai: 'AI 应用',
  ecommerce: '电商',
  other: '其他',
};

const PAGE_SIZE = 15;

function createRenderToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `admin-preview-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function StatusBadge({ status }: { status: ShareStatus }) {
  const styles: Record<ShareStatus, { label: string; cls: string }> = {
    active: {
      label: '活跃',
      cls: 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]',
    },
    reported: {
      label: '已举报',
      cls: 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
    },
    disabled: {
      label: '已下架',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    deleted: {
      label: '已删除',
      cls: 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
    },
  };
  const item = styles[status];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none',
        item.cls,
      )}
    >
      {item.label}
    </span>
  );
}

function ExploreStatusBadge({ status }: { status?: ExploreReviewStatus }) {
  const normalized: ExploreReviewStatus = status ?? 'none';
  const styles: Record<ExploreReviewStatus, { label: string; cls: string }> = {
    none: {
      label: '未投稿',
      cls: 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
    },
    pending: {
      label: '待审核',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    approved: {
      label: '已上架',
      cls: 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)] text-[var(--status-success)]',
    },
    rejected: {
      label: '已驳回',
      cls: 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
    },
  };
  const item = styles[normalized];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
        item.cls,
      )}
    >
      {item.label}
    </span>
  );
}

interface SharePreviewDrawerProps {
  shareId: string;
  hasOverlayModal: boolean;
  onClose: () => void;
  onUnauthorized: () => void;
  onRequestDisable: (share: AdminShareItem) => void;
  onRestore: (share: AdminShareItem) => Promise<void>;
  onRequestDelete: (share: AdminShareItem) => void;
  onApproveExplore: (share: AdminShareItem) => Promise<void>;
  onRequestRejectExplore: (share: AdminShareItem) => void;
  refreshSignal: number;
}

function SharePreviewDrawer({
  shareId,
  hasOverlayModal,
  onClose,
  onUnauthorized,
  onRequestDisable,
  onRestore,
  onRequestDelete,
  onApproveExplore,
  onRequestRejectExplore,
  refreshSignal,
}: SharePreviewDrawerProps) {
  const theme = useThemeStore((s) => s.theme);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminSharePreviewResponse | null>(null);
  const [activeTab, setActiveTab] = useState<'preview' | 'files'>('preview');
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [mobileCodeTreeOpen, setMobileCodeTreeOpen] = useState(false);

  // 沙箱编译与运行状态
  const [srcdoc, setSrcdoc] = useState('');
  const [iframeKey, setIframeKey] = useState(0);
  const [compileNonce, setCompileNonce] = useState(0);
  const [sandboxStatus, setSandboxStatus] = useState<'compiling' | 'ready' | 'error'>('compiling');
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const tokenRef = useRef('');

  useEffect(() => {
    if (hasOverlayModal) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [hasOverlayModal, onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSrcdoc('');
    setSandboxError(null);

    void api
      .getAdminSharePreview(shareId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setSelectedFilePath(
          res.files.some((f) => f.path === res.share.entryFile)
            ? res.share.entryFile
            : (res.files[0]?.path ?? null),
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : '加载分享预览快照失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [shareId, refreshSignal, onUnauthorized]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWin = iframeRef.current?.contentWindow;
      if (!iframeWin || event.source !== iframeWin) return;
      const data = event.data as
        | {
            source?: string;
            renderToken?: string;
            type?: 'ready' | 'runtime_error' | 'console';
            payload?: { message?: string };
          }
        | null
        | undefined;
      if (!data || data.source !== 'snapbuild-sandbox') return;
      if (!data.renderToken || data.renderToken !== tokenRef.current) return;
      if (data.type === 'ready') {
        setSandboxStatus('ready');
      } else if (data.type === 'runtime_error') {
        setSandboxStatus('error');
        setSandboxError(data.payload?.message || '页面运行时发生异常');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!detail || detail.files.length === 0) return;
    let cancelled = false;
    const nextToken = createRenderToken();
    tokenRef.current = nextToken;
    setSandboxStatus('compiling');
    setSandboxError(null);

    void compileSandboxHtml({
      frontendStack: detail.share.frontendStack,
      backendStack: detail.share.backendStack,
      entryFile: detail.share.entryFile,
      files: detail.files.map((f) => ({ path: f.path, content: f.content })),
      renderToken: nextToken,
      theme,
      enableInspect: false,
    })
      .then((res) => {
        if (cancelled) return;
        setSrcdoc(res.srcdoc);
        setIframeKey((k) => k + 1);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSandboxStatus('error');
        setSandboxError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [detail, theme, compileNonce]);

  const treeEntries = useMemo<FileTreeEntry[]>(
    () => (detail?.files ?? []).map((f) => ({ path: f.path })),
    [detail?.files],
  );

  const activeFile = useMemo(() => {
    if (!detail || detail.files.length === 0) return null;
    if (selectedFilePath) {
      const hit = detail.files.find((f) => f.path === selectedFilePath);
      if (hit) return hit;
    }
    return detail.files[0];
  }, [detail, selectedFilePath]);

  const highlightedLines = useMemo(() => {
    if (!activeFile || activeTab !== 'files') return [];
    const lang = activeFile.language || getLanguageFromPath(activeFile.path);
    return highlightCodeToLines(activeFile.content, lang);
  }, [activeFile, activeTab]);

  const handleCopyFile = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedPath(true);
      toast.success(`已复制 ${activeFile.path}`);
      window.setTimeout(() => setCopiedPath(false), 1600);
    } catch {
      toast.error('复制失败');
    }
  };

  const share = detail?.share ?? null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]">
      <div className="flex-1" onClick={onClose} />
      <aside className="flex h-full w-full max-w-4xl flex-col border-l border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
        {/* 抽屉顶栏 */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <h3 className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
              {share ? share.title : '分享安全审阅'}
            </h3>
            {share && <StatusBadge status={share.status} />}
            {share && share.exploreStatus && share.exploreStatus !== 'none' && (
              <ExploreStatusBadge status={share.exploreStatus} />
            )}
            {share && (
              <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                /s/{share.slug}
              </span>
            )}
            {share?.hasPassword && (
              <span
                title="该分享已设访问密码，管理员可免密直览"
                className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
              >
                <Lock className="h-3 w-3" />
                <span>设密</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭预览抽屉"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 二级控制栏：预览/文件 Tab + 视口切换 + 快捷审阅处置 */}
        {share && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2">
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                <button
                  type="button"
                  onClick={() => setActiveTab('preview')}
                  className={cn(
                    'inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                    activeTab === 'preview'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                      : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>沙箱预览</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('files')}
                  className={cn(
                    'inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                    activeTab === 'files'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                      : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>源码文件 ({detail?.files.length ?? 0})</span>
                </button>
              </div>

              {activeTab === 'preview' && (
                <div className="hidden sm:inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                  {(
                    [
                      { id: 'desktop', icon: Monitor, label: '桌面' },
                      { id: 'tablet', icon: Tablet, label: '平板' },
                      { id: 'mobile', icon: Smartphone, label: '手机' },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setViewport(opt.id)}
                        title={opt.label}
                        className={cn(
                          'flex h-6.5 w-7 items-center justify-center rounded-md transition-colors cursor-pointer',
                          viewport === opt.id
                            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-default)]'
                            : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setCompileNonce((n) => n + 1)}
                    title="重新编译预览"
                    className="flex h-6.5 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <RotateCw className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {share.status !== 'deleted' &&
                (share.exploreStatus === 'pending' || share.exploreStatus === 'rejected') && (
                  <button
                    type="button"
                    disabled={share.hasPassword}
                    title={share.hasPassword ? '设密分享不支持上架广场' : '通过投稿并上架广场'}
                    onClick={() => void onApproveExplore(share)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-soft)] px-2.5 text-[11.5px] font-medium text-[var(--status-success)] hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    <span>通过上架</span>
                  </button>
                )}
              {share.status !== 'deleted' &&
                (share.exploreStatus === 'pending' || share.exploreStatus === 'approved') && (
                  <button
                    type="button"
                    onClick={() => onRequestRejectExplore(share)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2.5 text-[11.5px] font-medium text-[var(--status-danger)] hover:opacity-90 cursor-pointer"
                  >
                    <XCircle className="h-3 w-3" />
                    <span>驳回投稿</span>
                  </button>
                )}
              {(share.status === 'reported' || share.status === 'disabled') && (
                <button
                  type="button"
                  onClick={() => void onRestore(share)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-soft)] px-2.5 text-[11.5px] font-medium text-[var(--status-success)] hover:opacity-90 cursor-pointer"
                >
                  <Play className="h-3 w-3" />
                  <span>恢复上架</span>
                </button>
              )}
              {(share.status === 'active' || share.status === 'reported') && (
                <button
                  type="button"
                  onClick={() => onRequestDisable(share)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-2.5 text-[11.5px] font-medium text-[var(--status-warning)] hover:opacity-90 cursor-pointer"
                >
                  <Ban className="h-3 w-3" />
                  <span>下架</span>
                </button>
              )}
              {share.status !== 'deleted' && (
                <button
                  type="button"
                  onClick={() => onRequestDelete(share)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2.5 text-[11.5px] font-medium text-[var(--status-danger)] hover:opacity-90 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>删除</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* 举报/下架提示条 */}
        {share && (share.reportCount > 0 || share.disableReason) && (
          <div className="flex flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--status-warning-soft)] px-4 py-2 text-[11.5px] text-[var(--status-warning)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {share.reportCount > 0 && <span>累计被举报 {share.reportCount} 次</span>}
            {share.disableReason && <span>下架原因：{share.disableReason}</span>}
          </div>
        )}

        {/* 抽屉主体 */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
              <span>正在拉取快照文件…</span>
            </div>
          ) : error ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-[13px] text-[var(--status-danger)]">
              <AlertCircle className="h-5 w-5" />
              <span>{error}</span>
            </div>
          ) : activeTab === 'preview' ? (
            <div className="relative flex flex-1 flex-col overflow-hidden stage-dot-grid">
              {sandboxStatus === 'compiling' && !sandboxError && (
                <div className="pointer-events-none absolute right-4 top-3 z-20 flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/90 px-2.5 py-1 text-[11px] text-[var(--text-secondary)] shadow-sm">
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-focus)]" />
                  <span>正在编译离线隔离沙箱…</span>
                </div>
              )}

              {sandboxError && (
                <div className="m-4 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] p-3 text-[12px] text-[var(--status-danger)]">
                  <div className="font-medium">沙箱编译或运行异常</div>
                  <div className="mt-1 font-mono text-[11px] break-all">{sandboxError}</div>
                </div>
              )}

              <div
                className={cn(
                  'relative flex flex-1 items-center justify-center overflow-auto',
                  viewport === 'desktop' ? 'p-0' : 'p-5',
                )}
              >
                {srcdoc && (
                  <div
                    className={cn(
                      'relative overflow-hidden bg-white dark:bg-[#09090b] transition-all',
                      viewport === 'desktop' && 'h-full w-full',
                      viewport === 'tablet' &&
                        'h-full max-h-[900px] w-[768px] max-w-full rounded-xl border border-[var(--border-default)] shadow-xl',
                      viewport === 'mobile' &&
                        'h-[760px] max-h-full w-[390px] max-w-full rounded-[24px] border-[4px] border-[var(--border-strong)] shadow-xl',
                    )}
                  >
                    <iframe
                      key={iframeKey}
                      ref={iframeRef}
                      title={share?.title || '管理员审阅沙箱'}
                      sandbox="allow-scripts allow-forms allow-modals"
                      srcDoc={srcdoc}
                      className="h-full w-full border-0 bg-transparent"
                    />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              <div className="hidden md:flex h-full shrink-0">
                <FileTree
                  entries={treeEntries}
                  selectedPath={activeFile?.path ?? null}
                  onSelect={(p) => setSelectedFilePath(p)}
                />
              </div>

              {mobileCodeTreeOpen && (
                <div
                  className="absolute inset-0 z-20 flex bg-black/50 backdrop-blur-[1px] md:hidden"
                  onClick={() => setMobileCodeTreeOpen(false)}
                >
                  <div className="h-full shadow-2xl" onClick={(e) => e.stopPropagation()}>
                    <FileTree
                      entries={treeEntries}
                      selectedPath={activeFile?.path ?? null}
                      onSelect={(p) => {
                        setSelectedFilePath(p);
                        setMobileCodeTreeOpen(false);
                      }}
                      className="w-[min(260px,80vw)]"
                      onCloseMobile={() => setMobileCodeTreeOpen(false)}
                    />
                  </div>
                </div>
              )}

              <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
                {activeFile ? (
                  <>
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 sm:px-3 py-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {treeEntries.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setMobileCodeTreeOpen(true)}
                            title="切换源码文件"
                            className="flex md:hidden h-6 shrink-0 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer"
                          >
                            <FolderTree className="h-3 w-3" />
                            <span className="font-mono tabular-nums">{treeEntries.length}</span>
                          </button>
                        )}
                        <span className="truncate font-mono text-[11.5px] text-[var(--text-primary)]">
                          {activeFile.path}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyFile()}
                        className="inline-flex h-6 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {copiedPath ? (
                          <Check className="h-3 w-3 text-[var(--status-success)]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedPath ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                    <div className="flex-1 overflow-auto p-3 font-mono text-[12px] leading-[1.6]">
                      {highlightedLines.map((lineHtml, idx) => (
                        <div key={idx} className="flex gap-3 hover:bg-[var(--bg-hover)]/40">
                          <span className="w-9 shrink-0 select-none text-right tabular-nums text-[var(--text-muted)]">
                            {idx + 1}
                          </span>
                          <span
                            className="min-w-0 flex-1 whitespace-pre"
                            dangerouslySetInnerHTML={{ __html: lineHtml || '&nbsp;' }}
                          />
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex flex-1 items-center justify-center text-[12.5px] text-[var(--text-muted)]">
                    该分享快照未包含文件
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

export function AdminSharesPanel({ onUnauthorized }: AdminSharesPanelProps) {
  const [statusFilter, setStatusFilter] = useState<'' | ShareStatus>('');
  const [exploreStatusFilter, setExploreStatusFilter] = useState<'' | ExploreReviewStatus>('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<AdminShareItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  // 预览抽屉、下架弹窗、驳回投稿弹窗、删除确认
  const [previewShareId, setPreviewShareId] = useState<string | null>(null);
  const [drawerRefreshNonce, setDrawerRefreshNonce] = useState(0);
  const [disableTarget, setDisableTarget] = useState<AdminShareItem | null>(null);
  const [disableReason, setDisableReason] = useState('');
  const [rejectTarget, setRejectTarget] = useState<AdminShareItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AdminShareItem | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!disableTarget && !deleteTarget && !rejectTarget) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deleteTarget) {
        setDeleteTarget(null);
      } else if (rejectTarget) {
        setRejectTarget(null);
      } else if (disableTarget) {
        setDisableTarget(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [disableTarget, deleteTarget, rejectTarget]);

  const loadShares = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listAdminShares({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(exploreStatusFilter ? { exploreStatus: exploreStatusFilter } : {}),
        ...(debouncedQuery ? { q: debouncedQuery } : {}),
        page,
        pageSize: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('加载分享列表失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, exploreStatusFilter, debouncedQuery, page, onUnauthorized]);

  useEffect(() => {
    void loadShares();
  }, [loadShares]);

  const handleToggleFeatured = async (share: AdminShareItem) => {
    if (mutatingId) return;
    setMutatingId(share.id);
    try {
      const res = await api.updateAdminShare(share.id, { featured: !share.featured });
      setItems((prev) => prev.map((it) => (it.id === share.id ? res.share : it)));
      toast.success(res.share.featured ? '已设为精选作品' : '已取消精选标记');
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('更新精选状态失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleConfirmDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disableTarget || mutatingId) return;
    const reason = disableReason.trim();
    setMutatingId(disableTarget.id);
    try {
      const res = await api.updateAdminShare(disableTarget.id, {
        status: 'disabled',
        disableReason: reason || '经管理员审核已下架',
      });
      setItems((prev) => prev.map((it) => (it.id === disableTarget.id ? res.share : it)));
      if (previewShareId === disableTarget.id) {
        setDrawerRefreshNonce((n) => n + 1);
      }
      setDisableTarget(null);
      setDisableReason('');
      toast.success('已下架该公开分享');
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('下架操作失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleRestoreShare = async (share: AdminShareItem) => {
    if (mutatingId) return;
    setMutatingId(share.id);
    try {
      const res = await api.updateAdminShare(share.id, {
        status: 'active',
        disableReason: null,
      });
      setItems((prev) => prev.map((it) => (it.id === share.id ? res.share : it)));
      if (previewShareId === share.id) {
        setDrawerRefreshNonce((n) => n + 1);
      }
      toast.success(`已恢复分享 /s/${share.slug} 上架`);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('恢复上架失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleApproveExplore = async (share: AdminShareItem) => {
    if (mutatingId || share.hasPassword) return;
    setMutatingId(share.id);
    try {
      await api.updateAdminShare(share.id, {
        exploreStatus: 'approved',
        exploreRejectReason: null,
      });
      if (previewShareId === share.id) {
        setDrawerRefreshNonce((n) => n + 1);
      }
      toast.success(`已通过审核并将 /s/${share.slug} 上架至作品广场`);
      await loadShares();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('通过上架失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleConfirmRejectExplore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget || mutatingId) return;
    const reason = rejectReason.trim();
    setMutatingId(rejectTarget.id);
    try {
      await api.updateAdminShare(rejectTarget.id, {
        exploreStatus: 'rejected',
        exploreRejectReason: reason || '暂不符合作品广场收录标准',
      });
      if (previewShareId === rejectTarget.id) {
        setDrawerRefreshNonce((n) => n + 1);
      }
      setRejectTarget(null);
      setRejectReason('');
      toast.success('已驳回该广场投稿');
      await loadShares();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('驳回投稿失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || mutatingId) return;
    setMutatingId(deleteTarget.id);
    try {
      await api.deleteAdminShare(deleteTarget.id);
      if (previewShareId === deleteTarget.id) {
        setPreviewShareId(null);
      }
      setDeleteTarget(null);
      toast.success('已删除该分享记录');
      await loadShares();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('删除分享失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">公开分享与内容审核</h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            共 <span className="font-mono tabular-nums">{total}</span> 条分享记录，支持免密隔离沙箱直览与实时上下架处置
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadShares()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          <span>刷新</span>
        </button>
      </div>

      {/* 筛选胶囊 + 搜索框 */}
      <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-[11px] font-medium text-[var(--text-muted)]">
              分享状态
            </span>
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id || 'all'}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(1);
                  }}
                  className={cn(
                    'h-7 rounded-md border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索标题、slug 或描述…"
              className="h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 广场投稿状态筛选 */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
          <span className="mr-0.5 text-[11px] font-medium text-[var(--text-muted)]">
            广场投稿
          </span>
          {EXPLORE_STATUS_TABS.map((tab) => {
            const active = exploreStatusFilter === tab.id;
            return (
              <button
                key={tab.id || 'explore-all'}
                type="button"
                onClick={() => {
                  setExploreStatusFilter(tab.id);
                  setPage(1);
                }}
                className={cn(
                  'h-7 rounded-md border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                  active
                    ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 数据表格 */}
      <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[11px] font-medium text-[var(--text-muted)]">
                <th className="px-4 py-2.5">作品与短链</th>
                <th className="px-3 py-2.5">技术栈</th>
                <th className="px-3 py-2.5">状态</th>
                <th className="px-3 py-2.5">广场审核 / 分类</th>
                <th className="px-3 py-2.5 text-center">精选</th>
                <th className="px-3 py-2.5">访问 / Fork / 赞 / 举报</th>
                <th className="px-3 py-2.5">更新时间</th>
                <th className="px-4 py-2.5 text-right">审阅操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>加载分享数据…</span>
                    </span>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-[var(--text-muted)]">
                    当前筛选条件下暂无分享记录
                  </td>
                </tr>
              ) : (
                items.map((share) => {
                  const busy = mutatingId === share.id;
                  const exploreStatus: ExploreReviewStatus = share.exploreStatus ?? 'none';
                  const categoryLabel =
                    EXPLORE_CATEGORY_LABELS[share.exploreCategory ?? 'other'] ?? '其他';
                  return (
                    <tr
                      key={share.id}
                      className="hover:bg-[var(--bg-hover)]/45 transition-colors"
                    >
                      <td className="max-w-[260px] px-4 py-3 align-top">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {share.title}
                          </span>
                          <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                            v{share.versionNumber}
                          </span>
                          {share.hasPassword && (
                            <Lock
                              className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
                              aria-label="已设密码"
                            />
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <a
                            href={`/s/${share.slug}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-mono hover:text-[var(--accent-focus)] hover:underline"
                          >
                            <span>/s/{share.slug}</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        </div>
                        {share.disableReason && (
                          <div className="mt-1 truncate text-[11px] text-[var(--status-warning)]">
                            下架原因：{share.disableReason}
                          </div>
                        )}
                        {exploreStatus === 'rejected' && share.exploreRejectReason && (
                          <div className="mt-1 truncate text-[11px] text-[var(--status-danger)]">
                            驳回原因：{share.exploreRejectReason}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3 align-top">
                        <StackBadge
                          frontendStack={share.frontendStack}
                          backendStack={share.backendStack}
                          compact
                        />
                      </td>

                      <td className="px-3 py-3 align-top">
                        <StatusBadge status={share.status} />
                      </td>

                      <td className="px-3 py-3 align-top">
                        <div className="flex flex-col items-start gap-1">
                          <ExploreStatusBadge status={exploreStatus} />
                          <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] leading-none text-[var(--text-secondary)]">
                            {categoryLabel}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-3 text-center align-top">
                        <button
                          type="button"
                          disabled={busy || share.status === 'deleted'}
                          onClick={() => void handleToggleFeatured(share)}
                          title={share.featured ? '取消精选' : '设为精选'}
                          className={cn(
                            'inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer disabled:opacity-40',
                            share.featured
                              ? 'text-amber-500 hover:bg-amber-500/10'
                              : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          <Star
                            className={cn('h-4 w-4', share.featured && 'fill-amber-500')}
                          />
                        </button>
                      </td>

                      <td
                        className="px-3 py-3 align-top font-mono tabular-nums text-[11.5px]"
                        title="浏览 / 复刻 / 点赞 / 举报"
                      >
                        <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                          <span>{share.viewCount}</span>
                          <span className="text-[var(--border-strong)]">/</span>
                          <span>{share.forkCount}</span>
                          <span className="text-[var(--border-strong)]">/</span>
                          <span className="inline-flex items-center gap-0.5 text-rose-500/85">
                            <Heart className="h-2.5 w-2.5" />
                            <span>{share.likeCount ?? 0}</span>
                          </span>
                          <span className="text-[var(--border-strong)]">/</span>
                          <span
                            className={cn(
                              share.reportCount > 0
                                ? 'font-semibold text-[var(--status-danger)]'
                                : 'text-[var(--text-muted)]',
                            )}
                          >
                            {share.reportCount}
                          </span>
                        </div>
                      </td>

                      <td
                        className="px-3 py-3 align-top text-[11.5px] text-[var(--text-muted)] whitespace-nowrap"
                        title={formatDateTime(share.updatedAt)}
                      >
                        {formatRelativeTime(share.updatedAt)}
                      </td>

                      <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setPreviewShareId(share.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            <Eye className="h-3 w-3" />
                            <span>预览</span>
                          </button>

                          {share.status !== 'deleted' &&
                            (exploreStatus === 'pending' || exploreStatus === 'rejected') && (
                              <button
                                type="button"
                                disabled={busy || share.hasPassword}
                                title={
                                  share.hasPassword
                                    ? '设密分享不支持上架广场'
                                    : '通过审核并上架到作品广场'
                                }
                                onClick={() => void handleApproveExplore(share)}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-soft)] px-2 text-[11.5px] font-medium text-[var(--status-success)] hover:opacity-90 disabled:opacity-45 cursor-pointer"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                <span>通过上架</span>
                              </button>
                            )}

                          {share.status !== 'deleted' &&
                            (exploreStatus === 'pending' || exploreStatus === 'approved') && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setRejectTarget(share);
                                  setRejectReason(share.exploreRejectReason ?? '');
                                }}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 text-[11.5px] font-medium text-[var(--status-danger)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                              >
                                <XCircle className="h-3 w-3" />
                                <span>驳回投稿</span>
                              </button>
                            )}

                          {(share.status === 'reported' || share.status === 'disabled') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRestoreShare(share)}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-soft)] px-2 text-[11.5px] font-medium text-[var(--status-success)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                              <Play className="h-3 w-3" />
                              <span>恢复上架</span>
                            </button>
                          )}

                          {(share.status === 'active' || share.status === 'reported') && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setDisableTarget(share);
                                setDisableReason(share.disableReason ?? '');
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-2 text-[11.5px] font-medium text-[var(--status-warning)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                              <Ban className="h-3 w-3" />
                              <span>下架</span>
                            </button>
                          )}

                          {share.status !== 'deleted' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setDeleteTarget(share)}
                              title="删除分享"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] text-[var(--text-muted)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 分页条 */}
        {total > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-2.5 text-[12px] text-[var(--text-secondary)]">
            <span className="font-mono tabular-nums">
              第 {page} / {totalPages} 页 · 共 {total} 条
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>上一页</span>
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              >
                <span>下一页</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 右侧预览与源码审阅抽屉 */}
      {previewShareId && (
        <SharePreviewDrawer
          shareId={previewShareId}
          hasOverlayModal={Boolean(disableTarget || deleteTarget || rejectTarget)}
          onClose={() => setPreviewShareId(null)}
          onUnauthorized={onUnauthorized}
          onRequestDisable={(s) => {
            setDisableTarget(s);
            setDisableReason(s.disableReason ?? '');
          }}
          onRestore={handleRestoreShare}
          onRequestDelete={(s) => setDeleteTarget(s)}
          onApproveExplore={handleApproveExplore}
          onRequestRejectExplore={(s) => {
            setRejectTarget(s);
            setRejectReason(s.exploreRejectReason ?? '');
          }}
          refreshSignal={drawerRefreshNonce}
        />
      )}

      {/* 驳回广场投稿填写原因弹窗 */}
      {rejectTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={(e) => void handleConfirmRejectExplore(e)}
            className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
              <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                驳回广场投稿
              </span>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4">
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                驳回后作品 <strong className="text-[var(--text-primary)]">{rejectTarget.title}</strong>（
                <code className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[11.5px] text-[var(--text-primary)]">
                  /s/{rejectTarget.slug}
                </code>
                ）将不会展示在作品广场，原分享短链仍可独立访问。
              </p>
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                  驳回原因（可选，将展示给创作者以便修改重投）
                </label>
                <textarea
                  rows={3}
                  maxLength={300}
                  autoFocus
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="例如：页面存在空白报错 / 示例内容较简略 / 分类或标签不匹配…"
                  className="w-full resize-none rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={Boolean(mutatingId)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--status-danger)] px-3.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {mutatingId === rejectTarget.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>确认驳回</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 下架填写原因弹窗 */}
      {disableTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={(e) => void handleConfirmDisable(e)}
            className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
              <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                下架公开分享
              </span>
              <button
                type="button"
                onClick={() => setDisableTarget(null)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4">
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                下架后访客将无法访问{' '}
                <code className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[11.5px] text-[var(--text-primary)]">
                  /s/{disableTarget.slug}
                </code>
                ，管理员可随时恢复上架。
              </p>
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                  下架原因（记入审计与创作者提示）
                </label>
                <textarea
                  rows={3}
                  autoFocus
                  value={disableReason}
                  onChange={(e) => setDisableReason(e.target.value)}
                  placeholder="例如：包含钓鱼表单 / 侵权素材 / 违反站点规范…"
                  className="w-full resize-none rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
              <button
                type="button"
                onClick={() => setDisableTarget(null)}
                className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={Boolean(mutatingId)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--status-warning)] px-3.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {mutatingId === disableTarget.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>确认下架</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 删除二次确认弹窗 */}
      {deleteTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
              <span className="text-[13.5px] font-semibold text-[var(--status-danger)]">
                确认删除分享记录
              </span>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
              确定要删除分享 <strong className="text-[var(--text-primary)]">{deleteTarget.title}</strong>（
              <code className="font-mono">/s/{deleteTarget.slug}</code>）吗？删除后原公开链接将永久失效。
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={Boolean(mutatingId)}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--status-danger)] px-3.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {mutatingId === deleteTarget.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>确认删除</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
