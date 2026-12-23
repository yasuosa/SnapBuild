import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Code2,
  Compass,
  Copy,
  ExternalLink,
  Eye,
  FolderTree,
  GitFork,
  Heart,
  Layers,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  RotateCw,
  Search,
  Shield,
  Smartphone,
  Sparkles,
  Sun,
  Tablet,
  User,
  X,
} from 'lucide-react';
import {
  FRONTEND_STACKS,
  getLanguageFromPath,
  type ExploreCategory,
  type FrontendStack,
  type PublicExploreResponse,
  type PublicShareDetail,
  type PublicShowcaseItem,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { highlightCodeToLines } from '../../lib/highlight';
import { savePendingAction, useAuthStore } from '../../stores/useAuthStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore, type PreviewViewport } from '../../stores/useWorkspaceStore';
import { SnapBuildBrandMark } from '../auth/OAuthIcons';
import { UserAvatar } from '../auth/UserAvatar';
import { FileTree, type FileTreeEntry } from '../code/FileTree';
import { StackBadge } from '../common/StackBadge';
import { compileSandboxHtml } from '../preview/sandboxCompiler';
import { ExploreLiveThumbnail } from './ExploreLiveThumbnail';
import { peekExploreShareCache, putExploreShareCache } from './exploreThumbnailCache';

export interface ExplorePageProps {
  onNavigate?: (path: string) => void;
}

type ExploreSort = 'featured' | 'popular' | 'newest';

const PAGE_SIZE = 12;
const PREFILL_PROMPT_STORAGE_KEY = 'snapbuild_prefill_prompt';

const DEFAULT_CATEGORIES: Array<{ id: ExploreCategory; label: string; count: number }> = [
  { id: 'landing', label: '落地页', count: 0 },
  { id: 'dashboard', label: '数据看板', count: 0 },
  { id: 'saas', label: 'SaaS', count: 0 },
  { id: 'tool', label: '效率工具', count: 0 },
  { id: 'ai', label: 'AI 应用', count: 0 },
  { id: 'ecommerce', label: '电商', count: 0 },
  { id: 'other', label: '其他', count: 0 },
];

const CATEGORY_LABEL_MAP: Record<ExploreCategory, string> = {
  landing: '落地页',
  dashboard: '数据看板',
  saas: 'SaaS',
  tool: '效率工具',
  ai: 'AI 应用',
  ecommerce: '电商',
  other: '其他',
};

const SORT_OPTIONS: Array<{ id: ExploreSort; label: string }> = [
  { id: 'featured', label: '精选' },
  { id: 'popular', label: '热门复刻' },
  { id: 'newest', label: '最新' },
];

const STACK_FILTER_OPTIONS: Array<{ id: '' | FrontendStack; label: string }> = [
  { id: '', label: '全部技术栈' },
  ...FRONTEND_STACKS.map((s) => ({ id: s.id, label: s.shortLabel })),
];

const VIEWPORT_OPTIONS: Array<{
  id: PreviewViewport;
  label: string;
  icon: typeof Monitor;
}> = [
  { id: 'desktop', label: '桌面', icon: Monitor },
  { id: 'tablet', label: '平板', icon: Tablet },
  { id: 'mobile', label: '手机', icon: Smartphone },
];

// 低饱和度技术栈色彩映射（深浅双主题克制协调）
const STACK_TONES: Record<
  FrontendStack,
  { surface: string; accent: string; soft: string; dot: string }
> = {
  'react-ts': {
    surface: 'from-sky-500/[0.07] via-slate-500/[0.03] to-transparent',
    accent: 'bg-sky-500/45',
    soft: 'bg-sky-500/15',
    dot: 'bg-sky-500/60',
  },
  'react-js': {
    surface: 'from-amber-500/[0.07] via-stone-500/[0.03] to-transparent',
    accent: 'bg-amber-500/45',
    soft: 'bg-amber-500/15',
    dot: 'bg-amber-500/60',
  },
  'vue-ts': {
    surface: 'from-emerald-500/[0.07] via-teal-500/[0.03] to-transparent',
    accent: 'bg-emerald-500/45',
    soft: 'bg-emerald-500/15',
    dot: 'bg-emerald-500/60',
  },
  html: {
    surface: 'from-indigo-500/[0.07] via-zinc-500/[0.03] to-transparent',
    accent: 'bg-indigo-500/45',
    soft: 'bg-indigo-500/15',
    dot: 'bg-indigo-500/60',
  },
};

function createRenderToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `explore-tok-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function navigateFallback(target: string, onNavigate?: (path: string) => void): void {
  if (onNavigate) {
    onNavigate(target);
    return;
  }
  if (typeof window === 'undefined') return;
  window.history.pushState(null, '', target);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function CategoryWireframe({
  category,
  tone,
}: {
  category: ExploreCategory;
  tone: { accent: string; soft: string };
}) {
  if (category === 'dashboard') {
    return (
      <div className="flex h-full gap-2">
        <div className="w-8 shrink-0 space-y-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5">
          <div className={cn('h-1.5 w-full rounded-full', tone.accent)} />
          <div className="h-1 w-4/5 rounded-full bg-[var(--border-default)]" />
          <div className="h-1 w-3/5 rounded-full bg-[var(--border-default)]" />
          <div className="h-1 w-4/5 rounded-full bg-[var(--border-default)]" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="grid grid-cols-3 gap-1.5">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-1.5 space-y-1"
              >
                <div className="h-1 w-1/2 rounded-full bg-[var(--border-default)]" />
                <div
                  className={cn(
                    'h-2 w-3/4 rounded-sm',
                    i === 0 ? tone.soft : 'bg-[var(--bg-subtle)]',
                  )}
                />
              </div>
            ))}
          </div>
          <div className="flex flex-1 items-end gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2.5 py-2">
            {[38, 62, 48, 82, 58, 92, 70].map((h, idx) => (
              <div
                key={idx}
                style={{ height: `${h}%` }}
                className={cn(
                  'flex-1 rounded-t-[2px]',
                  idx === 5 ? tone.accent : 'bg-[var(--border-default)]/75',
                )}
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (category === 'landing') {
    return (
      <div className="flex h-full flex-col justify-between gap-2">
        <div className="flex flex-col items-center justify-center gap-1.5 pt-1 text-center">
          <div className={cn('h-1.5 w-12 rounded-full', tone.soft)} />
          <div className="h-2.5 w-36 rounded-sm bg-[var(--text-primary)]/18" />
          <div className="h-1.5 w-28 rounded-full bg-[var(--border-default)]" />
          <div className="mt-0.5 flex items-center gap-1.5">
            <div className={cn('h-3.5 w-11 rounded', tone.accent)} />
            <div className="h-3.5 w-10 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)]" />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-1.5 space-y-1"
            >
              <div className={cn('h-2 w-2 rounded-sm', tone.soft)} />
              <div className="h-1 w-4/5 rounded-full bg-[var(--border-default)]" />
              <div className="h-1 w-3/5 rounded-full bg-[var(--border-subtle)]" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (category === 'saas') {
    return (
      <div className="flex h-full flex-col gap-1.5">
        <div className="flex items-center justify-between rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2 py-1">
          <div className="flex items-center gap-1.5">
            <div className={cn('h-2 w-2 rounded-full', tone.accent)} />
            <div className="h-1.5 w-16 rounded-full bg-[var(--border-default)]" />
          </div>
          <div className={cn('h-2.5 w-8 rounded-sm', tone.soft)} />
        </div>
        <div className="grid flex-1 grid-cols-3 gap-1.5">
          {[2, 3, 2].map((rows, col) => (
            <div
              key={col}
              className="flex flex-col gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-1.5"
            >
              <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]/60" />
              {Array.from({ length: rows }).map((_, r) => (
                <div
                  key={r}
                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 space-y-1"
                >
                  <div className="h-1 w-4/5 rounded-full bg-[var(--border-default)]" />
                  <div
                    className={cn(
                      'h-1 w-1/2 rounded-full',
                      col === 1 && r === 0 ? tone.accent : 'bg-[var(--border-subtle)]',
                    )}
                  />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (category === 'ai') {
    return (
      <div className="flex h-full flex-col justify-between gap-1.5">
        <div className="space-y-1.5 pt-0.5">
          <div className="ml-auto w-3/5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 py-1.5">
            <div className="h-1.5 w-4/5 rounded-full bg-[var(--border-default)]" />
          </div>
          <div className="w-4/5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/85 px-2 py-1.5 space-y-1">
            <div className="flex items-center gap-1">
              <div className={cn('h-1.5 w-1.5 rounded-full', tone.accent)} />
              <div className="h-1.5 w-2/3 rounded-full bg-[var(--text-primary)]/18" />
            </div>
            <div className="h-1 w-full rounded-full bg-[var(--border-default)]" />
            <div className="h-1 w-3/4 rounded-full bg-[var(--border-subtle)]" />
          </div>
        </div>
        <div className="flex items-center justify-between rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1">
          <div className="h-1.5 w-24 rounded-full bg-[var(--border-default)]" />
          <div className={cn('h-3 w-3 rounded', tone.accent)} />
        </div>
      </div>
    );
  }

  if (category === 'ecommerce') {
    return (
      <div className="grid h-full grid-cols-3 gap-1.5">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="flex flex-col justify-between rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-1.5"
          >
            <div
              className={cn(
                'flex-1 rounded-sm mb-1.5',
                i === 1 ? tone.soft : 'bg-[var(--bg-subtle)]',
              )}
            />
            <div className="space-y-1">
              <div className="h-1.5 w-4/5 rounded-full bg-[var(--border-default)]" />
              <div className="flex items-center justify-between">
                <div className={cn('h-1.5 w-7 rounded-full', tone.accent)} />
                <div className="h-2.5 w-2.5 rounded-sm bg-[var(--border-subtle)]" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (category === 'tool') {
    return (
      <div className="grid h-full grid-cols-5 gap-1.5">
        <div className="col-span-2 flex flex-col gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-1.5">
          <div className="h-1.5 w-10 rounded-full bg-[var(--border-strong)]/60" />
          <div className="h-3 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
          <div className="h-3 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
          <div className={cn('mt-auto h-3.5 rounded', tone.accent)} />
        </div>
        <div className="col-span-3 flex flex-col gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-1.5">
          <div className="flex items-center gap-1">
            <div className={cn('h-1.5 w-8 rounded-full', tone.soft)} />
            <div className="h-1.5 w-8 rounded-full bg-[var(--border-subtle)]" />
          </div>
          <div className="flex-1 rounded border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/70" />
        </div>
      </div>
    );
  }

  return (
    <div className="grid h-full grid-cols-2 gap-1.5">
      <div className="flex flex-col justify-between rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-2">
        <div className={cn('h-2.5 w-10 rounded-sm', tone.soft)} />
        <div className="space-y-1">
          <div className="h-1.5 w-4/5 rounded-full bg-[var(--border-default)]" />
          <div className="h-1 w-3/5 rounded-full bg-[var(--border-subtle)]" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-1.5">
          <div className={cn('h-1.5 w-2/3 rounded-full', tone.accent)} />
        </div>
        <div className="flex-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-1.5">
          <div className="h-1.5 w-1/2 rounded-full bg-[var(--border-default)]" />
        </div>
      </div>
    </div>
  );
}

function ExploreCardCover({ item }: { item: PublicShowcaseItem }) {
  const tone = STACK_TONES[item.frontendStack] ?? STACK_TONES['react-ts'];
  const category = item.exploreCategory ?? 'other';
  const categoryLabel = CATEGORY_LABEL_MAP[category] ?? '其他';

  return (
    <div
      className={cn(
        'relative aspect-[16/10] w-full overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-stage)] bg-gradient-to-br select-none',
        tone.surface,
      )}
    >
      {/* 微点阵纹理背景 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-45"
        style={{
          backgroundImage: 'radial-gradient(var(--bg-stage-dot) 1px, transparent 1px)',
          backgroundSize: '14px 14px',
        }}
      />

      {/* 骨架层：实时缩略图就绪后淡入覆盖在其上方 */}
      <div className="absolute inset-0 px-3.5 pb-3.5 pt-[42px]">
      {/* 迷你浏览器骨架预览卡 */}
      <div className="relative z-10 flex h-full flex-col overflow-hidden rounded-lg border border-[var(--border-default)]/80 bg-[var(--bg-surface)]/95 shadow-xs transition-transform duration-300 group-hover:scale-[1.015]">
        <div className="flex h-5 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 px-2">
          <div className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--border-strong)]/70" />
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--border-strong)]/50" />
            <span className={cn('h-1.5 w-1.5 rounded-full', tone.dot)} />
          </div>
          <span className="truncate max-w-[140px] font-mono text-[9px] text-[var(--text-muted)]">
            /s/{item.slug}
          </span>
        </div>
        <div className="min-h-0 flex-1 p-2">
          <CategoryWireframe category={category} tone={tone} />
        </div>
      </div>
      </div>

      {/* 视口懒加载的实时沙箱缩略图（不可交互，点击仍打开快速预览抽屉） */}
      <ExploreLiveThumbnail item={item} />

      {/* 顶角状态标识（实时缩略图之上仍保持可见） */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 p-3.5">
        <div className="flex items-center gap-1.5">
          {item.featured && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-focus)]/30 bg-[var(--bg-surface)]/92 px-2 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-focus)] shadow-xs backdrop-blur-xs">
              <Sparkles className="h-2.5 w-2.5" />
              <span>精选</span>
            </span>
          )}
        </div>
        <span className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 px-2 py-0.5 text-[10px] font-medium leading-none text-[var(--text-secondary)] backdrop-blur-xs">
          {categoryLabel}
        </span>
      </div>

      {/* 悬停快速预览浮层 */}
      <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[var(--bg-canvas)]/28 opacity-0 backdrop-blur-[1.5px] transition-opacity duration-200 group-hover:opacity-100">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] shadow-md">
          <Eye className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>快速预览</span>
        </span>
      </div>
    </div>
  );
}

interface ExplorePreviewDrawerProps {
  item: PublicShowcaseItem;
  onClose: () => void;
  onNavigate?: (path: string) => void;
  onLikeChange: (slug: string, liked: boolean, likeCount: number) => void;
}

function ExplorePreviewDrawer({
  item,
  onClose,
  onNavigate,
  onLikeChange,
}: ExplorePreviewDrawerProps) {
  const theme = useThemeStore((s) => s.theme);
  const authenticated = useAuthStore((s) => s.authenticated);
  const authConfig = useAuthStore((s) => s.authConfig);
  const authModalOpen = useAuthStore((s) => s.authModalOpen);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<PublicShareDetail | null>(null);
  const [activeTab, setActiveTab] = useState<'preview' | 'code'>('preview');
  const [viewport, setViewport] = useState<PreviewViewport>('desktop');
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [mobileCodeTreeOpen, setMobileCodeTreeOpen] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  // 点赞与复刻状态
  const [liked, setLiked] = useState(Boolean(item.likedByMe));
  const [likeCount, setLikeCount] = useState(item.likeCount ?? 0);
  const [liking, setLiking] = useState(false);
  const [forking, setForking] = useState(false);

  // 沙箱编译与运行时状态
  const [srcdoc, setSrcdoc] = useState('');
  const [iframeKey, setIframeKey] = useState(0);
  const [compileNonce, setCompileNonce] = useState(0);
  const [sandboxStatus, setSandboxStatus] = useState<'compiling' | 'ready' | 'error'>('compiling');
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const tokenRef = useRef('');

  useEffect(() => {
    setLiked(Boolean(item.likedByMe));
    setLikeCount(item.likeCount ?? 0);
  }, [item.slug, item.likedByMe, item.likeCount]);

  // ESC 关闭抽屉（认证弹窗打开时不抢占 ESC）
  useEffect(() => {
    if (authModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authModalOpen, onClose]);

  // 拉取作品完整公开快照
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSrcdoc('');
    setSandboxError(null);
    setActiveTab('preview');

    // 缩略图已缓存的快照先直接渲染；仍会发起一次计浏览量的请求以记录真实浏览并校验版本
    const cached = peekExploreShareCache(item.slug);
    const applySelection = (res: PublicShareDetail) => {
      const fs = res.files ?? [];
      setSelectedFilePath(
        fs.some((f) => f.path === res.share.entryFile) ? res.share.entryFile : (fs[0]?.path ?? null),
      );
    };
    if (cached && !cached.locked) {
      setDetail(cached);
      setLoading(false);
      applySelection(cached);
    } else {
      setLoading(true);
      setDetail(null);
    }

    void api
      .getPublicShare(item.slug)
      .then((res) => {
        if (cancelled) return;
        putExploreShareCache(item.slug, res);
        const sameSnapshot =
          cached &&
          !cached.locked &&
          !res.locked &&
          cached.share.versionNumber === res.share.versionNumber &&
          cached.share.allowCodeView === res.share.allowCodeView;
        if (!sameSnapshot) {
          setDetail(res);
          applySelection(res);
        }
        if (typeof res.share.likeCount === 'number') {
          setLikeCount(res.share.likeCount);
        }
        if (typeof res.share.likedByMe === 'boolean') {
          setLiked(res.share.likedByMe);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (cached && !cached.locked) return;
        setError(err instanceof Error ? err.message : '加载作品预览失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [item.slug]);

  // 严格校验 event.source 与 renderToken 监听沙箱消息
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
        setSandboxError(data.payload?.message || '页面运行过程中发生异常');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // 编译离线隔离沙箱（显式关闭可视化检视脚本）
  useEffect(() => {
    if (!detail || detail.locked || !detail.files || detail.files.length === 0) return;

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

  const files = detail?.files ?? [];
  const allowCodeView = detail ? detail.share.allowCodeView : item.allowCodeView;
  const allowFork = detail ? detail.share.allowFork : item.allowFork;
  const needsLoginToFork = !authenticated && authConfig.requireLogin;

  const treeEntries = useMemo<FileTreeEntry[]>(
    () => files.map((f) => ({ path: f.path })),
    [files],
  );

  const activeFile = useMemo(() => {
    if (files.length === 0) return null;
    if (selectedFilePath) {
      const hit = files.find((f) => f.path === selectedFilePath);
      if (hit) return hit;
    }
    return files[0];
  }, [files, selectedFilePath]);

  const highlightedLines = useMemo(() => {
    if (!activeFile || activeTab !== 'code') return [];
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

  const handleToggleLike = async () => {
    if (liking) return;
    const prevLiked = liked;
    const prevCount = likeCount;
    const optimisticLiked = !prevLiked;
    const optimisticCount = Math.max(0, prevCount + (optimisticLiked ? 1 : -1));

    setLiking(true);
    setLiked(optimisticLiked);
    setLikeCount(optimisticCount);
    onLikeChange(item.slug, optimisticLiked, optimisticCount);

    try {
      const res = await api.toggleShareLike(item.slug);
      setLiked(res.liked);
      setLikeCount(res.likeCount);
      onLikeChange(item.slug, res.liked, res.likeCount);
    } catch (err) {
      setLiked(prevLiked);
      setLikeCount(prevCount);
      onLikeChange(item.slug, prevLiked, prevCount);
      toast.error('点赞操作失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLiking(false);
    }
  };

  const handleFork = async () => {
    if (!allowFork || forking) return;
    if (needsLoginToFork) {
      savePendingAction({ type: 'fork', slug: item.slug });
      openAuthModal('login', '登录后将自动复刻该作品到工作台');
      return;
    }

    setForking(true);
    try {
      const res = await api.forkPublicShare(item.slug);
      toast.success('复刻成功，正在进入你的工作台…');
      onClose();
      navigateFallback(`/?session=${encodeURIComponent(res.session.id)}`, onNavigate);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401 && err.code === 'AUTH_REQUIRED') {
        savePendingAction({ type: 'fork', slug: item.slug });
        openAuthModal('login', '登录后将自动复刻该作品到工作台');
        return;
      }
      toast.error('一键复刻失败', err instanceof Error ? err.message : undefined);
    } finally {
      setForking(false);
    }
  };

  const shareMeta = detail?.share ?? null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-[1.5px]"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`快速预览：${item.title}`}
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-5xl flex-col border-l border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
      >
        {/* 抽屉主顶栏 */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 sm:gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <h2 className="truncate text-[13.5px] sm:text-[14px] font-semibold text-[var(--text-primary)]">
              {shareMeta?.title ?? item.title}
            </h2>
            {shareMeta && (
              <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                v{shareMeta.versionNumber}
              </span>
            )}
            <StackBadge
              frontendStack={shareMeta?.frontendStack ?? item.frontendStack}
              backendStack={shareMeta?.backendStack ?? item.backendStack}
              compact
              className="hidden sm:inline-flex"
            />
            {item.authorName && (
              <span className="hidden md:inline truncate text-[11.5px] text-[var(--text-muted)]">
                by {item.authorName}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* 点赞按钮 */}
            <button
              type="button"
              disabled={liking}
              onClick={() => void handleToggleLike()}
              title={liked ? '取消点赞' : '点赞作品'}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-md border px-2 font-mono tabular-nums text-[11.5px] transition-colors cursor-pointer disabled:opacity-60',
                liked
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-500'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <Heart className={cn('h-3.5 w-3.5', liked && 'fill-rose-500 text-rose-500')} />
              <span>{likeCount}</span>
            </button>

            {/* 独立链接 */}
            <a
              href={`/s/${encodeURIComponent(item.slug)}`}
              target="_blank"
              rel="noopener noreferrer"
              title="在新标签页打开独立预览链接"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">独立页面</span>
            </a>

            {/* 主操作：一键复刻 / 登录并复刻 */}
            {allowFork ? (
              <button
                type="button"
                disabled={forking || Boolean(detail?.locked)}
                onClick={() => void handleFork()}
                className="inline-flex h-7 items-center gap-1 sm:gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-2 sm:px-2.5 text-[11.5px] sm:text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {forking ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitFork className="h-3.5 w-3.5" />
                )}
                <span className="sm:hidden">复刻</span>
                <span className="hidden sm:inline">{needsLoginToFork ? '登录并复刻' : '一键复刻'}</span>
              </button>
            ) : (
              <span className="hidden sm:inline-flex h-7 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 text-[11px] text-[var(--text-muted)]">
                仅支持预览
              </span>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭快速预览抽屉"
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 二级控制栏：预览/源码切换 + 视口切换 + 描述信息 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-4 py-2">
          <div className="flex items-center gap-2">
            {/* 预览 / 源码切换 */}
            <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('preview')}
                className={cn(
                  'inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                  activeTab === 'preview'
                    ? 'border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                    : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Eye className="h-3.5 w-3.5" />
                <span>实时预览</span>
              </button>
              {allowCodeView && (
                <button
                  type="button"
                  onClick={() => setActiveTab('code')}
                  className={cn(
                    'inline-flex h-6.5 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                    activeTab === 'code'
                      ? 'border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                      : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>查看源码{files.length > 0 ? ` (${files.length})` : ''}</span>
                </button>
              )}
            </div>

            {/* 桌面/平板/手机视口切换（移动端仅保留重新编译按钮，画布直接满屏展示） */}
            {activeTab === 'preview' && (
              <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                {VIEWPORT_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = viewport === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      title={`${opt.label}视口`}
                      onClick={() => setViewport(opt.id)}
                      className={cn(
                        'hidden sm:inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors cursor-pointer',
                        active
                          ? 'border border-[var(--border-default)] bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] shadow-xs'
                          : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span className="hidden lg:inline">{opt.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setCompileNonce((n) => n + 1)}
                  title="重新编译沙箱"
                  className="flex h-6.5 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <RotateCw className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          <div className="hidden md:flex min-w-0 max-w-md items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
            <span className="truncate">
              {shareMeta?.description || item.description || '离线隔离沙箱实时运行，无敏感权限访问'}
            </span>
          </div>
        </div>

        {/* 抽屉主体：沙箱预览舞台 或 只读源码 */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
              <span>正在加载作品快照…</span>
            </div>
          ) : error ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <AlertCircle className="h-6 w-6 text-[var(--status-danger)]" />
              <div className="text-[13px] text-[var(--text-secondary)]">{error}</div>
              <a
                href={`/s/${encodeURIComponent(item.slug)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>尝试在新标签页打开</span>
              </a>
            </div>
          ) : detail?.locked ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <Lock className="h-6 w-6 text-[var(--text-muted)]" />
              <div className="text-[13px] text-[var(--text-secondary)]">
                该作品已开启访问密码保护，请前往独立分享页输入密码解锁。
              </div>
              <a
                href={`/s/${encodeURIComponent(item.slug)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-3.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)]"
              >
                <span>前往独立页解锁</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : activeTab === 'preview' ? (
            <div className="relative flex flex-1 flex-col overflow-hidden stage-dot-grid">
              {sandboxStatus === 'compiling' && !sandboxError && (
                <div className="pointer-events-none absolute right-4 top-3 z-20 flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/92 px-2.5 py-1 text-[11px] text-[var(--text-secondary)] shadow-sm backdrop-blur-xs">
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-focus)]" />
                  <span>正在编译隔离沙箱…</span>
                </div>
              )}

              {sandboxError && (
                <div className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--bg-canvas)]/85 p-6 backdrop-blur-[2px]">
                  <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xl">
                    <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--status-danger-soft)] px-4 py-2.5">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--status-danger)]" />
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        沙箱渲染异常
                      </span>
                    </div>
                    <div className="space-y-3 p-4">
                      <div className="max-h-36 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11.5px] text-[var(--status-danger)] break-words">
                        {sandboxError}
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        {allowCodeView && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('code')}
                            className="inline-flex h-7.5 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            <Code2 className="h-3.5 w-3.5" />
                            <span>查看源码</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setCompileNonce((n) => n + 1)}
                          className="inline-flex h-7.5 items-center gap-1 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
                        >
                          <RotateCw className="h-3.5 w-3.5" />
                          <span>重试编译</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div
                className={cn(
                  'relative flex flex-1 items-center justify-center overflow-auto',
                  viewport === 'desktop' ? 'p-0' : 'p-0 sm:p-5',
                )}
              >
                {srcdoc ? (
                  <div
                    className={cn(
                      'relative overflow-hidden bg-white dark:bg-[#09090b] transition-all duration-200',
                      viewport === 'desktop' && 'h-full w-full',
                      viewport === 'tablet' &&
                        'h-full w-full sm:max-h-[960px] sm:w-[768px] sm:max-w-full sm:rounded-xl sm:border sm:border-[var(--border-default)] sm:shadow-2xl',
                      viewport === 'mobile' &&
                        'h-full w-full sm:h-[780px] sm:max-h-full sm:w-[390px] sm:max-w-full sm:rounded-[26px] sm:border-[4px] sm:border-[var(--border-strong)] sm:shadow-2xl',
                    )}
                  >
                    {/* 严格隔离沙箱：仅放行脚本/表单/弹窗，严禁 allow-same-origin 避免 Cookie/Storage 泄露 */}
                    <iframe
                      key={iframeKey}
                      ref={iframeRef}
                      title={shareMeta?.title || item.title}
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
              </div>
            </div>
          ) : (
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              {files.length > 1 && (
                <div className="hidden md:flex h-full shrink-0">
                  <FileTree
                    entries={treeEntries}
                    selectedPath={activeFile?.path ?? null}
                    onSelect={(p) => setSelectedFilePath(p)}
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
                    <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2.5 sm:px-3">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {files.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setMobileCodeTreeOpen(true)}
                            title="切换源码文件"
                            className="flex md:hidden h-6 shrink-0 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer"
                          >
                            <FolderTree className="h-3 w-3" />
                            <span className="font-mono tabular-nums">{files.length}</span>
                          </button>
                        )}
                        <span className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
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
                    <div className="flex-1 overflow-auto py-3 font-mono text-[12px] leading-[1.65]">
                      <table className="w-full border-collapse">
                        <tbody>
                          {highlightedLines.map((lineHtml, idx) => (
                            <tr key={idx} className="hover:bg-[var(--bg-subtle)]/40">
                              <td className="w-11 shrink-0 select-none pl-3 pr-3 text-right align-top tabular-nums text-[11px] text-[var(--text-muted)]">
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
                  </>
                ) : (
                  <div className="flex flex-1 items-center justify-center text-[12.5px] text-[var(--text-muted)]">
                    暂无可浏览的源码文件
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

export function ExplorePage({ onNavigate }: ExplorePageProps) {
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const logout = useAuthStore((s) => s.logout);

  const showAdminEntry = user?.role === 'admin' || isAdminSession;

  // 筛选与查询状态
  const [category, setCategory] = useState<'' | ExploreCategory>('');
  const [stack, setStack] = useState<'' | FrontendStack>('');
  const [sort, setSort] = useState<ExploreSort>('featured');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);

  // 数据状态
  const [items, setItems] = useState<PublicShowcaseItem[]>([]);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<PublicExploreResponse['categories']>(
    DEFAULT_CATEGORIES,
  );
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [likingSlugs, setLikingSlugs] = useState<Record<string, boolean>>({});
  const [previewItem, setPreviewItem] = useState<PublicShowcaseItem | null>(null);

  // 下拉菜单状态
  const [stackDropdownOpen, setStackDropdownOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const stackDropdownRef = useRef<HTMLDivElement | null>(null);
  const accountRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const debouncedQueryRef = useRef('');

  useEffect(() => {
    document.title = '作品广场 · SnapBuild';
  }, []);

  // 300ms 防抖搜索
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = searchInput.trim();
      if (debouncedQueryRef.current !== next) {
        debouncedQueryRef.current = next;
        setDebouncedQuery(next);
        setPage(1);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!stackDropdownOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (stackDropdownRef.current && !stackDropdownRef.current.contains(e.target as Node)) {
        setStackDropdownOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStackDropdownOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [stackDropdownOpen]);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [accountMenuOpen]);

  const fetchExplore = useCallback(
    async (targetPage: number, append: boolean) => {
      const seq = ++requestSeqRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const res = await api.getPublicExplore({
          ...(debouncedQuery ? { q: debouncedQuery } : {}),
          ...(category ? { category } : {}),
          ...(stack ? { stack } : {}),
          sort,
          page: targetPage,
          pageSize: PAGE_SIZE,
        });
        if (seq !== requestSeqRef.current) return;

        setTotal(res.total);
        if (res.categories && res.categories.length > 0) {
          setCategories(res.categories);
        }
        setItems((prev) => {
          if (!append) return res.items;
          const seen = new Set(prev.map((it) => it.slug));
          const merged = [...prev];
          for (const next of res.items) {
            if (!seen.has(next.slug)) {
              seen.add(next.slug);
              merged.push(next);
            }
          }
          return merged;
        });
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        const msg = err instanceof Error ? err.message : '加载作品广场数据失败';
        if (append) {
          toast.error('加载更多失败', msg);
        } else {
          setError(msg);
          setItems([]);
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [category, stack, sort, debouncedQuery],
  );

  useEffect(() => {
    void fetchExplore(page, page > 1);
  }, [fetchExplore, page]);

  const allCategoryCount = useMemo(
    () => categories.reduce((acc, c) => acc + c.count, 0),
    [categories],
  );

  const hasActiveFilter = Boolean(category || stack || debouncedQuery || searchInput.trim());
  const activeStackLabel =
    STACK_FILTER_OPTIONS.find((opt) => opt.id === stack)?.label ?? '全部技术栈';

  const handleResetFilters = () => {
    debouncedQueryRef.current = '';
    setCategory('');
    setStack('');
    setSort('featured');
    setSearchInput('');
    setDebouncedQuery('');
    setPage(1);
  };

  const handleGenerateFromKeyword = () => {
    const keyword = (debouncedQuery || searchInput).trim();
    if (keyword && typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem(PREFILL_PROMPT_STORAGE_KEY, keyword);
      } catch {
        // ignore storage errors in restricted browsing modes
      }
    }
    // 清理可能残留的当前会话上下文，确保回到首页 LandingWorkspace 展示已回填的输入框
    useWorkspaceStore.getState().goHome();
    navigateFallback('/', onNavigate);
  };

  const syncItemLike = useCallback((slug: string, liked: boolean, likeCount: number) => {
    setItems((prev) =>
      prev.map((it) => (it.slug === slug ? { ...it, likedByMe: liked, likeCount } : it)),
    );
    setPreviewItem((prev) =>
      prev && prev.slug === slug ? { ...prev, likedByMe: liked, likeCount } : prev,
    );
  }, []);

  const handleCardLike = async (e: React.MouseEvent, item: PublicShowcaseItem) => {
    e.stopPropagation();
    if (likingSlugs[item.slug]) return;

    const prevLiked = Boolean(item.likedByMe);
    const prevCount = item.likeCount ?? 0;
    const optimisticLiked = !prevLiked;
    const optimisticCount = Math.max(0, prevCount + (optimisticLiked ? 1 : -1));

    setLikingSlugs((prev) => ({ ...prev, [item.slug]: true }));
    syncItemLike(item.slug, optimisticLiked, optimisticCount);

    try {
      const res = await api.toggleShareLike(item.slug);
      syncItemLike(item.slug, res.liked, res.likeCount);
    } catch (err) {
      syncItemLike(item.slug, prevLiked, prevCount);
      toast.error('点赞失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLikingSlugs((prev) => {
        const next = { ...prev };
        delete next[item.slug];
        return next;
      });
    }
  };

  const handleNavClick = (e: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
      e.preventDefault();
      navigateFallback(path, onNavigate);
    }
  };

  const hasMore = items.length < total;
  const activeKeyword = (debouncedQuery || searchInput).trim();

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 顶部 h-12 简洁导航头 */}
      <header className="relative z-30 flex h-12 shrink-0 items-center justify-between gap-2 sm:gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 sm:px-4 select-none">
        {/* 左侧：品牌 + 两段切换 */}
        <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
          <a
            href="/"
            onClick={(e) => handleNavClick(e, '/')}
            className="flex shrink-0 items-center gap-1.5 sm:gap-2 rounded-md px-1 sm:px-1.5 py-1 hover:bg-[var(--bg-hover)] transition-colors"
          >
            <SnapBuildBrandMark className="h-5 w-5 rounded" />
            <span className="hidden sm:inline text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
              SnapBuild
            </span>
          </a>

          <nav
            aria-label="主导航"
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
          >
            <a
              href="/"
              onClick={(e) => handleNavClick(e, '/')}
              className="inline-flex h-6 items-center rounded-[4px] border border-transparent px-2 sm:px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
            >
              工作台
            </a>
            <span
              aria-current="page"
              className="inline-flex h-6 items-center rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 sm:px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] shadow-xs"
            >
              作品广场
            </span>
          </nav>
        </div>

        {/* 右侧：管理后台（管理员） + 主题切换 + 账号/登录 */}
        <div className="flex shrink-0 items-center gap-2">
          {showAdminEntry && (
            <a
              href="/admin"
              title="管理后台"
              aria-label="管理后台"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <Shield className="h-3.5 w-3.5" />
            </a>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          {authenticated && user ? (
            <div ref={accountRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setAccountMenuOpen((prev) => !prev)}
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                className={cn(
                  'flex h-7 max-w-[168px] items-center gap-1.5 rounded-full border pl-1 pr-2 text-[12px] transition-colors cursor-pointer',
                  accountMenuOpen
                    ? 'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]',
                )}
              >
                <UserAvatar
                  avatarUrl={user.avatarUrl}
                  displayName={user.displayName}
                  email={user.email}
                  seed={user.id}
                  size="xs"
                />
                <span className="hidden sm:inline max-w-[100px] truncate font-medium">
                  {user.displayName}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
              </button>

              {accountMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-50 mt-1.5 w-52 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 shadow-2xl"
                >
                  <div className="mb-1 rounded-lg bg-[var(--bg-canvas)]/75 px-2.5 py-2">
                    <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {user.displayName}
                    </div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                      {user.email || (user.username ? `@${user.username}` : '已登录账号')}
                    </div>
                  </div>

                  <a
                    href="/"
                    role="menuitem"
                    onClick={(e) => {
                      setAccountMenuOpen(false);
                      handleNavClick(e, '/');
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <Compass className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>返回工作台</span>
                  </a>

                  <a
                    href="/profile"
                    role="menuitem"
                    onClick={(e) => {
                      setAccountMenuOpen(false);
                      handleNavClick(e, '/profile');
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <User className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>个人中心</span>
                  </a>

                  <div className="my-1 h-px bg-[var(--border-subtle)]" />

                  <button
                    type="button"
                    role="menuitem"
                    disabled={loggingOut}
                    onClick={() => {
                      if (loggingOut) return;
                      setLoggingOut(true);
                      setAccountMenuOpen(false);
                      void logout().finally(() => setLoggingOut(false));
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {loggingOut ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <LogOut className="h-3.5 w-3.5" />
                    )}
                    <span>退出登录</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => openAuthModal('login')}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-2 sm:px-2.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="sm:hidden">登录</span>
              <span className="hidden sm:inline">登录 / 注册</span>
            </button>
          )}
        </div>
      </header>

      {/* 单层滚动主体 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* 精简头部介绍区 */}
        <section className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 pt-6 pb-4 sm:px-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
                作品广场
              </h1>
              <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                {allCategoryCount} 作品
              </span>
            </div>
            <p className="text-[12.5px] text-[var(--text-secondary)]">
              浏览社区创作者发布的可交互应用，点击卡片即可在隔离沙箱内实时预览、查阅源码或一键复刻到工作台。
            </p>
          </div>

          <a
            href="/"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                e.preventDefault();
                useWorkspaceStore.getState().goHome();
                navigateFallback('/', onNavigate);
              }
            }}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 self-start rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors sm:self-auto"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            <span>去工作台创作</span>
            <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          </a>
        </section>

        {/* 粘性单行筛选工具栏 */}
        <div className="sticky top-0 z-20 border-y border-[var(--border-subtle)] bg-[var(--bg-canvas)]/92 backdrop-blur-md">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-2.5 px-4 py-2.5 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
            {/* 左侧：分类胶囊（可横向滚动避免挤压换行） */}
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar pb-0.5 lg:pb-0">
              <button
                type="button"
                onClick={() => {
                  setCategory('');
                  setPage(1);
                }}
                className={cn(
                  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                  category === ''
                    ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                )}
              >
                <span>全部</span>
                <span
                  className={cn(
                    'font-mono tabular-nums text-[10.5px]',
                    category === '' ? 'opacity-80' : 'text-[var(--text-muted)]',
                  )}
                >
                  {allCategoryCount}
                </span>
              </button>

              {categories.map((cat) => {
                const active = category === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setCategory(cat.id);
                      setPage(1);
                    }}
                    className={cn(
                      'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <span>{cat.label}</span>
                    <span
                      className={cn(
                        'font-mono tabular-nums text-[10.5px]',
                        active ? 'opacity-80' : 'text-[var(--text-muted)]',
                      )}
                    >
                      {cat.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 右侧：技术栈下拉 + 搜索框 + 排序切换 */}
            <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-nowrap">
              {/* 技术栈下拉 */}
              <div ref={stackDropdownRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setStackDropdownOpen((prev) => !prev)}
                  aria-expanded={stackDropdownOpen}
                  aria-haspopup="listbox"
                  className={cn(
                    'inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                    stack
                      ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Layers className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>{activeStackLabel}</span>
                  <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
                </button>

                {stackDropdownOpen && (
                  <div
                    role="listbox"
                    className="absolute left-0 lg:left-auto lg:right-0 top-full z-40 mt-1.5 w-40 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 shadow-xl"
                  >
                    {STACK_FILTER_OPTIONS.map((opt) => {
                      const active = stack === opt.id;
                      return (
                        <button
                          key={opt.id || 'all'}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            setStack(opt.id);
                            setPage(1);
                            setStackDropdownOpen(false);
                          }}
                          className={cn(
                            'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer',
                            active
                              ? 'bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          <span>{opt.label}</span>
                          {active && <Check className="h-3.5 w-3.5 text-[var(--text-primary)]" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 300ms 防抖搜索框 */}
              <div className="relative min-w-[140px] flex-1 sm:w-48 sm:flex-none">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const next = searchInput.trim();
                      debouncedQueryRef.current = next;
                      setDebouncedQuery(next);
                      setPage(1);
                    }
                  }}
                  placeholder="搜索作品、标签…"
                  className="h-7.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none transition-colors"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      debouncedQueryRef.current = '';
                      setSearchInput('');
                      setDebouncedQuery('');
                      setPage(1);
                    }}
                    aria-label="清空搜索"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* 排序三段切换 */}
              <div className="inline-flex h-7.5 shrink-0 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                {SORT_OPTIONS.map((opt) => {
                  const active = sort === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSort(opt.id);
                        setPage(1);
                      }}
                      className={cn(
                        'inline-flex h-6 items-center rounded-md px-2 text-[11.5px] font-medium transition-colors cursor-pointer',
                        active
                          ? 'border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                          : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* 作品卡片网格主体 */}
        <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
          {loading && items.length === 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse"
                >
                  <div className="aspect-[16/10] w-full bg-[var(--bg-subtle)]" />
                  <div className="space-y-2.5 p-4">
                    <div className="h-4 w-2/3 rounded bg-[var(--bg-subtle)]" />
                    <div className="h-3 w-full rounded bg-[var(--bg-subtle)]" />
                    <div className="h-3 w-4/5 rounded bg-[var(--bg-subtle)]" />
                    <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                      <div className="h-3 w-20 rounded bg-[var(--bg-subtle)]" />
                      <div className="h-3 w-24 rounded bg-[var(--bg-subtle)]" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-16 text-center">
              <AlertCircle className="h-6 w-6 text-[var(--status-danger)]" />
              <div className="space-y-1">
                <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                  加载作品广场失败
                </h2>
                <p className="text-[12.5px] text-[var(--text-secondary)]">{error}</p>
              </div>
              <button
                type="button"
                onClick={() => void fetchExplore(1, false)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-3.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>重新加载</span>
              </button>
            </div>
          ) : items.length === 0 ? (
            /* 空筛态双向导流 */
            <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-16 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                <Compass className="h-5 w-5" />
              </div>
              <div className="max-w-md space-y-1.5">
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  {hasActiveFilter ? '没有找到符合条件的作品' : '广场暂未收录公开作品'}
                </h2>
                <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                  {activeKeyword
                    ? `未匹配到与「${activeKeyword}」相关的社区作品，你可以清空筛选继续逛逛，或直接用该关键词在工作台一键生成。`
                    : hasActiveFilter
                      ? '当前分类或技术栈下暂无公开作品，可以清空筛选查看更多灵感，或去工作台亲手创作一个。'
                      : '在工作台完成作品生成后，点击顶部「分享」并开启「投稿到作品广场」即可展示给社区成员。'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>清空筛选</span>
                  </button>
                )}
                {activeKeyword ? (
                  <button
                    type="button"
                    onClick={handleGenerateFromKeyword}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>用该关键词直接生成</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleGenerateFromKeyword}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>前往工作台生成新应用</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* 3 列响应式作品卡片网格 */}
              <div
                className={cn(
                  'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 transition-opacity',
                  loading && 'opacity-60',
                )}
              >
                {items.map((item) => {
                  const tags = item.exploreTags ?? [];
                  const liked = Boolean(item.likedByMe);
                  const likeCount = item.likeCount ?? 0;
                  const likeBusy = Boolean(likingSlugs[item.slug]);

                  return (
                    <article
                      key={item.slug}
                      onClick={() => setPreviewItem(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setPreviewItem(item);
                        }
                      }}
                      tabIndex={0}
                      role="button"
                      aria-label={`快速预览作品：${item.title}`}
                      className="group flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-left transition-all hover:border-[var(--border-strong)] hover:shadow-md focus-visible:border-[var(--accent-focus)] focus-visible:outline-none cursor-pointer"
                    >
                      <ExploreCardCover item={item} />

                      <div className="flex flex-1 flex-col justify-between p-4">
                        <div className="space-y-2">
                          <h2 className="truncate text-[14px] font-semibold text-[var(--text-primary)] leading-snug">
                            {item.title}
                          </h2>
                          <p className="line-clamp-2 min-h-[36px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
                            {item.description || '由 SnapBuild 生成的在线可交互作品，支持沙箱体验与一键复刻。'}
                          </p>

                          {/* 技术栈徽标 + 标签芯片 */}
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <StackBadge
                              frontendStack={item.frontendStack}
                              backendStack={item.backendStack}
                              compact
                            />
                            {tags.slice(0, 4).map((tag) => (
                              <span
                                key={tag}
                                className="inline-flex max-w-[110px] truncate rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] leading-none text-[var(--text-muted)]"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        </div>

                        {/* 底部元信息：作者名 + 浏览/复刻/点赞 */}
                        <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                          <span className="truncate text-[11.5px] text-[var(--text-muted)]">
                            {item.authorName || '社区创作者'}
                          </span>

                          <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1" title="浏览次数">
                              <Eye className="h-3 w-3" />
                              <span>{item.viewCount}</span>
                            </span>
                            <span className="inline-flex items-center gap-1" title="复刻次数">
                              <GitFork className="h-3 w-3" />
                              <span>{item.forkCount}</span>
                            </span>
                            <button
                              type="button"
                              disabled={likeBusy}
                              onClick={(e) => void handleCardLike(e, item)}
                              title={liked ? '取消点赞' : '点赞作品'}
                              aria-pressed={liked}
                              className={cn(
                                'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 transition-colors cursor-pointer disabled:opacity-60',
                                liked
                                  ? 'border-rose-500/35 bg-rose-500/10 text-rose-500'
                                  : 'border-transparent hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              <Heart
                                className={cn(
                                  'h-3 w-3',
                                  liked && 'fill-rose-500 text-rose-500',
                                )}
                              />
                              <span>{likeCount}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* 底部分页 / 加载更多 */}
              <div className="mt-7 flex flex-col items-center justify-center gap-2.5 pb-6">
                <div className="font-mono tabular-nums text-[11.5px] text-[var(--text-muted)]">
                  已展示 {items.length} / {total} 个公开作品
                </div>
                {hasMore && (
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => setPage((p) => p + 1)}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 text-[12.5px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{loadingMore ? '加载中…' : '加载更多作品'}</span>
                  </button>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {/* 页内隔离沙箱快速预览抽屉（挂载于覆盖层，不丢失底层筛选与滚动位置） */}
      {previewItem && (
        <ExplorePreviewDrawer
          item={previewItem}
          onClose={() => setPreviewItem(null)}
          onNavigate={onNavigate}
          onLikeChange={syncItemLike}
        />
      )}
    </div>
  );
}

export default ExplorePage;
