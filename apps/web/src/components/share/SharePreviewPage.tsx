import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  Code2,
  Compass,
  Copy,
  Eye,
  EyeOff,
  Flag,
  FolderTree,
  GitFork,
  Heart,
  Loader2,
  Lock,
  Monitor,
  Moon,
  MoreHorizontal,
  RotateCw,
  ShieldAlert,
  Smartphone,
  Sun,
  Tablet,
  X,
} from 'lucide-react';
import {
  getLanguageFromPath,
  type PublicShareFile,
  type PublicShareMeta,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { highlightCodeToLines } from '../../lib/highlight';
import {
  clearPendingAction,
  consumePendingAction,
  peekPendingAction,
  savePendingAction,
  useAuthStore,
} from '../../stores/useAuthStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import type { PreviewViewport } from '../../stores/useWorkspaceStore';
import { AuthGatePage } from '../auth/AuthGatePage';
import { FileTree, type FileTreeEntry } from '../code/FileTree';
import { StackBadge } from '../common/StackBadge';
import { compileSandboxHtml } from '../preview/sandboxCompiler';

interface SharePreviewPageProps {
  slug: string;
  onNavigate?: (path: string) => void;
}

type PageStatus = 'loading' | 'locked' | 'ready' | 'not_found' | 'disabled' | 'error';

const VIEWPORT_OPTIONS: Array<{
  id: PreviewViewport;
  label: string;
  sizeHint: string;
  icon: typeof Monitor;
}> = [
  { id: 'desktop', label: '桌面', sizeHint: '100%', icon: Monitor },
  { id: 'tablet', label: '平板', sizeHint: '768px', icon: Tablet },
  { id: 'mobile', label: '手机', sizeHint: '390×844', icon: Smartphone },
];

const REPORT_REASONS = ['钓鱼欺诈', '版权侵权', '不当内容', '其他'] as const;

function createRenderToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `share-tok-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function SnapBuildMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]',
        className,
      )}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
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

export function SharePreviewPage({ slug, onNavigate }: SharePreviewPageProps) {
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  const authInitialized = useAuthStore((s) => s.initialized);
  const authenticated = useAuthStore((s) => s.authenticated);
  const authConfig = useAuthStore((s) => s.authConfig);
  const fetchMe = useAuthStore((s) => s.fetchMe);

  const [status, setStatus] = useState<PageStatus>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [share, setShare] = useState<PublicShareMeta | null>(null);
  const [files, setFiles] = useState<PublicShareFile[]>([]);

  // 密码解锁状态
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');

  // 沙箱预览状态
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [srcdoc, setSrcdoc] = useState('');
  const [iframeKey, setIframeKey] = useState(0);
  const [compileNonce, setCompileNonce] = useState(0);
  const [sandboxStatus, setSandboxStatus] = useState<'compiling' | 'ready' | 'error'>('compiling');
  const [sandboxError, setSandboxError] = useState<{
    phase: 'compile' | 'runtime';
    message: string;
    stack?: string;
  } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeTokenRef = useRef('');
  // 递增请求序号，防止 slug 快速切换时过期异步响应覆写新页面状态
  const requestSeqRef = useRef(0);

  // 防钓鱼安全提示微条（默认展示，可点击关闭）
  const [safetyBannerVisible, setSafetyBannerVisible] = useState(true);

  // 右侧只读代码抽屉
  const [codeDrawerOpen, setCodeDrawerOpen] = useState(false);
  const [mobileCodeTreeOpen, setMobileCodeTreeOpen] = useState(false);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [copiedFile, setCopiedFile] = useState(false);
  const [promoDismissed, setPromoDismissed] = useState(false);

  // 点赞、复刻与更多菜单
  const [liking, setLiking] = useState(false);
  const [forking, setForking] = useState(false);
  const [forkAuthModalOpen, setForkAuthModalOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const autoForkConsumedRef = useRef(false);

  // 举报弹窗
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportReason, setReportReason] = useState<(typeof REPORT_REASONS)[number]>('不当内容');
  const [reportDetail, setReportDetail] = useState('');
  const [reporting, setReporting] = useState(false);

  const loadShare = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setStatus('loading');
    setErrorMessage('');
    setPasswordInput('');
    setUnlockError('');
    setSrcdoc('');
    setSandboxError(null);
    setCodeDrawerOpen(false);
    try {
      const res = await api.getPublicShare(slug);
      if (seq !== requestSeqRef.current) return;
      setShare(res.share);
      if (res.locked) {
        setFiles([]);
        setStatus('locked');
      } else {
        const nextFiles = res.files ?? [];
        setFiles(nextFiles);
        setSelectedFilePath(
          nextFiles.some((f) => f.path === res.share.entryFile)
            ? res.share.entryFile
            : (nextFiles[0]?.path ?? null),
        );
        setStatus('ready');
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiClientError) {
        if (err.status === 404) {
          setStatus('not_found');
          return;
        }
        if (
          err.status === 410 ||
          err.code === 'SHARE_EXPIRED' ||
          err.code === 'SHARE_DISABLED' ||
          err.code === 'SHARE_REVOKED' ||
          err.code === 'SHARE_DELETED'
        ) {
          setStatus('disabled');
          return;
        }
        setErrorMessage(err.message);
      } else {
        setErrorMessage(err instanceof Error ? err.message : '加载公开分享失败');
      }
      setStatus('error');
    }
  }, [slug]);

  useEffect(() => {
    void loadShare();
  }, [loadShare]);

  // 静默同步当前登录态与站点 requireLogin 策略，不阻塞公开作品加载
  useEffect(() => {
    void fetchMe();
  }, [fetchMe]);

  useEffect(() => {
    if (share?.title) {
      document.title = `${share.title} · SnapBuild`;
    } else {
      document.title = 'SnapBuild · 公开作品预览';
    }
  }, [share?.title]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!codeDrawerOpen && !reportModalOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (reportModalOpen && !reporting) setReportModalOpen(false);
        else if (codeDrawerOpen) setCodeDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [codeDrawerOpen, reportModalOpen, reporting]);

  // 严格校验 event.source 与当前 renderToken 接收沙箱状态
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;
      const data = event.data as
        | {
            source?: string;
            renderToken?: string;
            type?: 'ready' | 'runtime_error' | 'console';
            payload?: { message?: string; stack?: string };
          }
        | null
        | undefined;
      if (!data || data.source !== 'snapbuild-sandbox') return;
      if (!data.renderToken || data.renderToken !== activeTokenRef.current) return;

      if (data.type === 'ready') {
        setSandboxStatus('ready');
      } else if (data.type === 'runtime_error') {
        setSandboxStatus('error');
        setSandboxError({
          phase: 'runtime',
          message: data.payload?.message || '页面运行过程中发生异常',
          stack: data.payload?.stack,
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // 就绪态：优先加载服务端 Vite 真实静态构建产物，旧版分享回退至离线隔离沙箱 srcdoc
  useEffect(() => {
    if (status !== 'ready' || !share) return;
    if (share.staticPreviewUrl) {
      setSrcdoc('');
      setSandboxStatus('compiling');
      setSandboxError(null);
      setIframeKey((k) => k + 1);
      return;
    }
    if (files.length === 0) return;

    let cancelled = false;
    const nextToken = createRenderToken();
    activeTokenRef.current = nextToken;
    setSandboxStatus('compiling');
    setSandboxError(null);

    void compileSandboxHtml({
      frontendStack: share.frontendStack,
      backendStack: share.backendStack,
      entryFile: share.entryFile,
      files: files.map((f) => ({ path: f.path, content: f.content })),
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
        setSandboxError({
          phase: 'compile',
          message: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [status, share, files, theme, compileNonce]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    const pwd = passwordInput.trim();
    if (!pwd || unlocking) return;
    const seq = ++requestSeqRef.current;
    setUnlocking(true);
    setUnlockError('');
    try {
      const res = await api.unlockPublicShare(slug, pwd);
      if (seq !== requestSeqRef.current) return;
      setShare(res.share);
      if (res.locked) {
        setUnlockError('密码验证未通过，请重试');
        return;
      }
      const nextFiles = res.files ?? [];
      setFiles(nextFiles);
      setSelectedFilePath(
        nextFiles.some((f) => f.path === res.share.entryFile)
          ? res.share.entryFile
          : (nextFiles[0]?.path ?? null),
      );
      setStatus('ready');
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (err instanceof ApiClientError) {
        if (err.status === 429) {
          setUnlockError(err.message || '尝试次数过多，请稍后再试');
        } else {
          setUnlockError(err.message || '访问密码不正确，请重新输入');
        }
      } else {
        setUnlockError(err instanceof Error ? err.message : '解锁请求失败');
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setUnlocking(false);
      }
    }
  };

  const executeFork = useCallback(async () => {
    if (forking) return;
    setForking(true);
    try {
      const res = await api.forkPublicShare(slug);
      toast.success('复刻成功，正在进入你的工作台…');
      window.location.href = `/?session=${encodeURIComponent(res.session.id)}`;
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401 && err.code === 'AUTH_REQUIRED') {
        savePendingAction({ type: 'fork', slug });
        setForking(false);
        setForkAuthModalOpen(true);
        return;
      }
      const msg = err instanceof Error ? err.message : '复刻作品失败';
      toast.error('一键复刻失败', msg);
      setForking(false);
    }
  }, [forking, slug]);

  // 若用户在分享页触发登录（含 OAuth 回调回到当前分享页），就绪后自动消费 pending fork 动作
  useEffect(() => {
    if (!authInitialized || !authenticated || status !== 'ready' || !share?.allowFork) return;
    if (autoForkConsumedRef.current) return;
    const pending = peekPendingAction();
    if (pending?.type === 'fork' && pending.slug === slug) {
      autoForkConsumedRef.current = true;
      consumePendingAction();
      void executeFork();
    }
  }, [authInitialized, authenticated, status, share?.allowFork, slug, executeFork]);

  const handleFork = async () => {
    if (!share || !share.allowFork || forking) return;
    if (authConfig.requireLogin && !authenticated) {
      savePendingAction({ type: 'fork', slug });
      setForkAuthModalOpen(true);
      return;
    }
    await executeFork();
  };

  const handleToggleLike = async () => {
    if (!share || liking) return;
    const prevLiked = Boolean(share.likedByMe);
    const prevCount = share.likeCount ?? 0;
    const optimisticLiked = !prevLiked;
    const optimisticCount = Math.max(0, prevCount + (optimisticLiked ? 1 : -1));

    setLiking(true);
    setShare((prev) =>
      prev ? { ...prev, likedByMe: optimisticLiked, likeCount: optimisticCount } : prev,
    );

    try {
      const res = await api.toggleShareLike(slug);
      setShare((prev) =>
        prev ? { ...prev, likedByMe: res.liked, likeCount: res.likeCount } : prev,
      );
    } catch (err) {
      setShare((prev) =>
        prev ? { ...prev, likedByMe: prevLiked, likeCount: prevCount } : prev,
      );
      toast.error('点赞失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLiking(false);
    }
  };

  const handleNavigateExplore = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0 && onNavigate) {
      e.preventDefault();
      onNavigate('/explore');
    }
  };

  const handleCopyShareUrl = async () => {
    setMoreMenuOpen(false);
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success('已复制当前分享链接');
    } catch {
      toast.error('复制失败，请手动复制地址栏链接');
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reporting) return;
    const detail = reportDetail.trim();
    const combined = detail ? `${reportReason}：${detail}` : reportReason;
    setReporting(true);
    try {
      await api.reportPublicShare(slug, combined);
      toast.success('感谢反馈，我们已收到你的举报');
      setReportModalOpen(false);
      setReportDetail('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '提交举报失败';
      toast.error('举报提交失败', msg);
    } finally {
      setReporting(false);
    }
  };

  const activeFile = useMemo(() => {
    if (files.length === 0) return null;
    if (selectedFilePath) {
      const hit = files.find((f) => f.path === selectedFilePath);
      if (hit) return hit;
    }
    return files[0];
  }, [files, selectedFilePath]);

  const highlightedLines = useMemo(() => {
    if (!activeFile || !codeDrawerOpen) return [];
    const lang = activeFile.language || getLanguageFromPath(activeFile.path);
    return highlightCodeToLines(activeFile.content, lang);
  }, [activeFile, codeDrawerOpen]);

  const treeEntries = useMemo<FileTreeEntry[]>(
    () => files.map((f) => ({ path: f.path })),
    [files],
  );

  const handleCopyActiveFile = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedFile(true);
      toast.success(`已复制 ${activeFile.path}`);
      window.setTimeout(() => setCopiedFile(false), 1800);
    } catch {
      toast.error('复制失败');
    }
  };

  // 加载态
  if (status === 'loading') {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <SnapBuildMark className="h-7 w-7 rounded-md" />
        <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
          <span>正在加载公开作品预览…</span>
        </div>
      </div>
    );
  }

  // 密码保护态
  if (status === 'locked') {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center bg-[var(--bg-canvas)] p-4 sm:p-6 text-[var(--text-primary)]">
        <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
            <a
              href="/"
              className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)] hover:opacity-85"
            >
              <SnapBuildMark />
              <span>SnapBuild</span>
            </a>
            {share && (
              <StackBadge
                frontendStack={share.frontendStack}
                backendStack={share.backendStack}
                compact
              />
            )}
          </div>

          <form onSubmit={(e) => void handleUnlock(e)} className="space-y-4 p-6">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]">
                <Lock className="h-4 w-4" />
              </div>
              <div className="min-w-0 space-y-1">
                <h1 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                  {share?.title || '受保护的分享作品'}
                </h1>
                <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  该作品已开启访问密码保护，请输入密码以解锁隔离沙箱预览。
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="share-unlock-password"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                访问密码
              </label>
              <div className="relative">
                <input
                  id="share-unlock-password"
                  type={showPassword ? 'text' : 'password'}
                  autoFocus
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    if (unlockError) setUnlockError('');
                  }}
                  placeholder="请输入分享访问密码…"
                  className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-10 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {unlockError && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{unlockError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!passwordInput.trim() || unlocking}
              className="flex h-9.5 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {unlocking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowRight className="h-3.5 w-3.5" />
              )}
              <span>验证并查看预览</span>
            </button>

            <div className="pt-1 text-center">
              <a
                href="/"
                className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
              >
                返回 SnapBuild 工作台
              </a>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // 404 / 已撤销 / 过期下线 / 异常状态
  if (status === 'not_found' || status === 'disabled' || status === 'error') {
    const titleText =
      status === 'not_found'
        ? '该分享链接不存在'
        : status === 'disabled'
          ? '该分享作品已下线或已过期'
          : '加载作品时发生异常';
    const descText =
      status === 'not_found'
        ? '未找到对应作品记录，请检查分享链接是否完整或向创作者确认最新地址。'
        : status === 'disabled'
          ? '创作者已撤销公开分享，或该分享链接已超过有效访问期限。'
          : errorMessage || '网络请求异常，请稍后重试。';

    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center bg-[var(--bg-canvas)] p-4 sm:p-6 text-[var(--text-primary)]">
        <div className="w-full max-w-md rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-7 text-center shadow-xl space-y-4">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
            {status === 'error' ? (
              <AlertTriangle className="h-5 w-5 text-[var(--status-danger)]" />
            ) : (
              <AlertCircle className="h-5 w-5 text-[var(--text-muted)]" />
            )}
          </div>

          <div className="space-y-1.5">
            <h1 className="text-[16px] font-semibold text-[var(--text-primary)]">{titleText}</h1>
            <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">{descText}</p>
          </div>

          <div className="flex items-center justify-center gap-2 pt-2">
            {status === 'error' && (
              <button
                type="button"
                onClick={() => void loadShare()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>重新加载</span>
              </button>
            )}
            <a
              href="/"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors"
            >
              <span>使用 SnapBuild 创建新应用</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>
    );
  }

  // 正常预览态
  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 44px 极薄顶栏 */}
      <header className="relative z-30 flex h-11 shrink-0 items-center justify-between gap-1.5 sm:gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 sm:px-3 select-none">
        {/* 左区：品牌 + 作品标题 + 版本微标 + 技术栈 */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
          <a
            href="/"
            className="flex shrink-0 items-center gap-2 rounded-md px-1 sm:px-1.5 py-1 hover:bg-[var(--bg-hover)] transition-colors"
          >
            <SnapBuildMark />
            <span className="hidden sm:inline text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              SnapBuild
            </span>
          </a>

          <span className="hidden sm:inline text-[var(--border-strong)]">/</span>

          <h1
            title={share?.description || share?.title}
            className="truncate text-[12.5px] sm:text-[13px] font-medium text-[var(--text-primary)]"
          >
            {share?.title}
          </h1>

          {share && (
            <>
              <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 sm:px-1.5 py-0.5 font-mono tabular-nums text-[10px] sm:text-[10.5px] text-[var(--text-secondary)]">
                v{share.versionNumber}
              </span>
              <StackBadge
                frontendStack={share.frontendStack}
                backendStack={share.backendStack}
                compact
                className="hidden sm:inline-flex"
              />
            </>
          )}
        </div>

        {/* 中区：桌面端三段视口切换 */}
        <div className="hidden md:flex shrink-0 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
          {VIEWPORT_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = viewport === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                title={`${opt.label}视图（${opt.sizeHint}）`}
                onClick={() => setViewport(opt.id)}
                className={cn(
                  'inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors cursor-pointer',
                  active
                    ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                    : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">{opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* 右区：作品广场轻链接 + 点赞 + 查看源码 + 一键复刻 + 更多操作 */}
        <div className="flex shrink-0 sm:flex-1 items-center justify-end gap-1 sm:gap-1.5">
          <a
            href="/explore"
            onClick={handleNavigateExplore}
            title="前往作品广场发现更多作品"
            className="hidden sm:inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
          >
            <Compass className="h-3.5 w-3.5" />
            <span className="hidden md:inline">作品广场</span>
          </a>

          {share && (
            <button
              type="button"
              disabled={liking}
              onClick={() => void handleToggleLike()}
              title={share.likedByMe ? '取消点赞' : '为该作品点赞'}
              aria-pressed={Boolean(share.likedByMe)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-md border px-1.5 sm:px-2 font-mono tabular-nums text-[11.5px] sm:text-[12px] transition-colors cursor-pointer disabled:opacity-60',
                share.likedByMe
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-500'
                  : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <Heart
                className={cn(
                  'h-3.5 w-3.5',
                  share.likedByMe && 'fill-rose-500 text-rose-500',
                )}
              />
              <span>{share.likeCount ?? 0}</span>
            </button>
          )}

          {share?.allowCodeView && (
            <button
              type="button"
              onClick={() => setCodeDrawerOpen((prev) => !prev)}
              aria-label="查看源码"
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 sm:px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                codeDrawerOpen
                  ? 'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <Code2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">查看源码</span>
            </button>
          )}

          {share?.allowFork && (
            <button
              type="button"
              disabled={forking}
              onClick={() => void handleFork()}
              className="inline-flex h-7 items-center gap-1 sm:gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-2 sm:px-2.5 text-[11.5px] sm:text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {forking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <GitFork className="h-3.5 w-3.5" />
              )}
              <span className="sm:hidden">复刻</span>
              <span className="hidden sm:inline">一键复刻</span>
            </button>
          )}

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              title="更多操作"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 top-full z-50 mt-1.5 w-44 overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 shadow-xl">
                <a
                  href="/explore"
                  onClick={(e) => {
                    setMoreMenuOpen(false);
                    handleNavigateExplore(e);
                  }}
                  className="flex sm:hidden w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                >
                  <Compass className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>前往作品广场</span>
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopyShareUrl()}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>复制分享链接</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleTheme();
                    setMoreMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  {theme === 'dark' ? (
                    <Sun className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  ) : (
                    <Moon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  )}
                  <span>{theme === 'dark' ? '切换亮色主题' : '切换深色主题'}</span>
                </button>
                <div className="my-1 h-px bg-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setReportModalOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                >
                  <Flag className="h-3.5 w-3.5" />
                  <span>举报不良内容</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 克制可关闭的防钓鱼安全提示微条 */}
      {safetyBannerVisible && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 text-[11px] text-[var(--text-muted)] select-none">
          <div className="flex min-w-0 items-center gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span className="truncate">
              此交互页面由用户通过 SnapBuild 生成，请勿在页面内输入真实账号密码或敏感信息
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSafetyBannerVisible(false)}
            aria-label="关闭安全提示"
            title="关闭提示"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* 全画布隔离沙箱预览舞台 */}
      <main className="relative flex min-h-0 flex-1 overflow-hidden stage-dot-grid">
        {sandboxStatus === 'compiling' && !sandboxError && (
          <div className="pointer-events-none absolute right-4 top-3 z-20 flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/90 px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] shadow-sm backdrop-blur">
            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-focus)]" />
            <span>正在编译隔离沙箱…</span>
          </div>
        )}

        <div
          className={cn(
            'relative flex flex-1 items-center justify-center overflow-auto',
            viewport === 'desktop' ? 'p-0' : 'p-0 sm:p-6',
          )}
        >
          {share?.staticPreviewUrl ? (
            <div
              className={cn(
                'relative overflow-hidden bg-white dark:bg-[#09090b] transition-all duration-200',
                viewport === 'desktop' && 'h-full w-full',
                viewport === 'tablet' &&
                  'h-full w-full sm:max-h-[1024px] sm:w-[768px] sm:max-w-full sm:rounded-xl sm:border sm:border-[var(--border-default)] sm:shadow-2xl',
                viewport === 'mobile' &&
                  'h-full w-full sm:h-[844px] sm:max-h-full sm:w-[390px] sm:max-w-full sm:rounded-[28px] sm:border-[4px] sm:border-[var(--border-strong)] sm:shadow-2xl',
              )}
            >
              <iframe
                key={`static-${iframeKey}-${share.staticPreviewUrl}`}
                ref={iframeRef}
                title={share.title || 'SnapBuild 公开作品预览'}
                sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
                src={share.staticPreviewUrl}
                onLoad={() => setSandboxStatus('ready')}
                className="h-full w-full border-0 bg-transparent"
              />
            </div>
          ) : srcdoc ? (
            <div
              className={cn(
                'relative overflow-hidden bg-white dark:bg-[#09090b] transition-all duration-200',
                viewport === 'desktop' && 'h-full w-full',
                viewport === 'tablet' &&
                  'h-full w-full sm:max-h-[1024px] sm:w-[768px] sm:max-w-full sm:rounded-xl sm:border sm:border-[var(--border-default)] sm:shadow-2xl',
                viewport === 'mobile' &&
                  'h-full w-full sm:h-[844px] sm:max-h-full sm:w-[390px] sm:max-w-full sm:rounded-[28px] sm:border-[4px] sm:border-[var(--border-strong)] sm:shadow-2xl',
              )}
            >
              <iframe
                key={iframeKey}
                ref={iframeRef}
                title={share?.title || 'SnapBuild 公开作品预览'}
                sandbox="allow-scripts allow-forms allow-modals"
                srcDoc={srcdoc}
                className="h-full w-full border-0 bg-transparent"
              />
            </div>
          ) : !sandboxError ? (
            <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
              <span>初始化离线渲染环境…</span>
            </div>
          ) : null}

          {/* 沙箱错误浮层 */}
          {sandboxError && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--bg-canvas)]/85 p-6 backdrop-blur-[2px]">
              <div className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
                <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] bg-[var(--status-danger-soft)] px-4 py-3">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-danger)]" />
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {sandboxError.phase === 'compile' ? '预览编译失败' : '沙箱运行时异常'}
                  </span>
                </div>
                <div className="space-y-3 p-4">
                  <div className="max-h-40 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] text-[var(--status-danger)] break-words">
                    {sandboxError.message}
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    {share?.allowCodeView && (
                      <button
                        type="button"
                        onClick={() => setCodeDrawerOpen(true)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Code2 className="h-3.5 w-3.5" />
                        <span>查看源码</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setCompileNonce((n) => n + 1)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      <span>重试编译</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 右下角克制推广胶囊（移动端适配安全区且支持手动关闭，不遮挡作品底部导航） */}
        {!promoDismissed && (
          <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom,0px))] right-3 sm:bottom-4 sm:right-4 z-30 flex items-center gap-1.5 sm:gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/92 py-1 sm:py-1.5 pl-2 sm:pl-2.5 pr-1.5 sm:pr-2 shadow-lg backdrop-blur">
            <SnapBuildMark className="h-4.5 w-4.5 rounded" />
            <span className="text-[11px] sm:text-[11.5px] font-medium text-[var(--text-secondary)]">
              <span className="hidden sm:inline">Built with </span>SnapBuild
            </span>
            {share?.allowFork ? (
              <button
                type="button"
                disabled={forking}
                onClick={() => void handleFork()}
                className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--action-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {forking ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <GitFork className="h-3 w-3" />
                )}
                <span>一键复刻</span>
              </button>
            ) : (
              <a
                href="/"
                className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--action-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors"
              >
                <span>我也要做一个</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => setPromoDismissed(true)}
              aria-label="收起推广胶囊"
              className="flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </main>

      {/* 右侧滑出只读代码抽屉 */}
      {share?.allowCodeView && codeDrawerOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1px]"
          onClick={() => setCodeDrawerOpen(false)}
        >
          <aside
            className="flex h-full w-full max-w-[780px] flex-col border-l border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 sm:px-4">
              <div className="flex min-w-0 items-center gap-2">
                <Code2 className="h-4 w-4 shrink-0 text-[var(--text-primary)]" />
                <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                  只读源码浏览
                </span>
                <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                  {files.length} 文件
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {activeFile && (
                  <button
                    type="button"
                    onClick={() => void handleCopyActiveFile()}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 sm:px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {copiedFile ? (
                      <Check className="h-3 w-3 text-[var(--status-success)]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span className="sm:hidden">{copiedFile ? '已复制' : '复制'}</span>
                    <span className="hidden sm:inline">{copiedFile ? '已复制' : '复制当前文件'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCodeDrawerOpen(false)}
                  className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              {files.length > 1 && (
                <div className="hidden md:flex h-full shrink-0">
                  <FileTree
                    entries={treeEntries}
                    selectedPath={activeFile?.path ?? null}
                    onSelect={(path) => setSelectedFilePath(path)}
                  />
                </div>
              )}

              {files.length > 1 && mobileCodeTreeOpen && (
                <div
                  className="absolute inset-0 z-20 flex bg-black/50 backdrop-blur-[1px] md:hidden"
                  onClick={() => setMobileCodeTreeOpen(false)}
                >
                  <div className="h-full shadow-2xl" onClick={(e) => e.stopPropagation()}>
                    <FileTree
                      entries={treeEntries}
                      selectedPath={activeFile?.path ?? null}
                      onSelect={(path) => {
                        setSelectedFilePath(path);
                        setMobileCodeTreeOpen(false);
                      }}
                      className="w-[min(260px,80vw)]"
                      onCloseMobile={() => setMobileCodeTreeOpen(false)}
                    />
                  </div>
                </div>
              )}

              <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
                {activeFile && (
                  <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 sm:px-3">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {files.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setMobileCodeTreeOpen(true)}
                          title="切换源码文件"
                          className="flex md:hidden h-6 shrink-0 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer"
                        >
                          <FolderTree className="h-3 w-3" />
                          <span className="font-mono tabular-nums">{files.length}</span>
                        </button>
                      )}
                      <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                        {activeFile.path}
                      </span>
                    </div>
                    <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">
                      {activeFile.language || getLanguageFromPath(activeFile.path)}
                    </span>
                  </div>
                )}

                <div className="flex-1 overflow-auto py-3 font-mono text-[12.5px] leading-[1.65]">
                  <table className="w-full border-collapse">
                    <tbody>
                      {highlightedLines.map((lineHtml, idx) => (
                        <tr key={idx} className="hover:bg-[var(--bg-subtle)]/40">
                          <td className="w-12 shrink-0 select-none pr-4 pl-3 text-right align-top tabular-nums text-[11px] text-[var(--text-muted)]">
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
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* 匿名举报弹窗 */}
      {reportModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!reporting) setReportModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Flag className="h-4 w-4 text-[var(--status-danger)]" />
                <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                  举报公开分享内容
                </h2>
              </div>
              <button
                type="button"
                disabled={reporting}
                onClick={() => setReportModalOpen(false)}
                className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitReport(e)} className="space-y-4 p-5">
              <div className="space-y-2">
                <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                  请选择举报原因
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {REPORT_REASONS.map((reason) => {
                    const checked = reportReason === reason;
                    return (
                      <button
                        key={reason}
                        type="button"
                        onClick={() => setReportReason(reason)}
                        className={cn(
                          'flex items-center justify-between rounded-lg border px-3 py-2 text-[12.5px] transition-colors cursor-pointer',
                          checked
                            ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)]',
                        )}
                      >
                        <span>{reason}</span>
                        {checked && <Check className="h-3.5 w-3.5" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                  补充说明（可选）
                </label>
                <textarea
                  rows={3}
                  maxLength={300}
                  value={reportDetail}
                  onChange={(e) => setReportDetail(e.target.value)}
                  placeholder="补充具体违规位置或说明，帮助我们更快核实处理…"
                  className="w-full resize-none rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={reporting}
                  onClick={() => setReportModalOpen(false)}
                  className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={reporting}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--status-danger)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {reporting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>提交举报</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 未登录一键复刻触发的页内延迟登录弹窗，登录成功后自动完成复刻 */}
      {forkAuthModalOpen && !authenticated && (
        <AuthGatePage
          mode="modal"
          initialTab="login"
          hint="登录后将自动为你复刻该作品"
          onClose={() => {
            clearPendingAction();
            setForkAuthModalOpen(false);
          }}
          onAuthenticated={() => {
            setForkAuthModalOpen(false);
            autoForkConsumedRef.current = true;
            consumePendingAction();
            void executeFork();
          }}
        />
      )}
    </div>
  );
}

export default SharePreviewPage;
