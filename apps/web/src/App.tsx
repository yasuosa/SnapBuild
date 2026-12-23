import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Eye, Loader2, MessageSquare } from 'lucide-react';
import { AuthGatePage } from './components/auth/AuthGatePage';
import { mapAuthErrorMessage } from './components/auth/authHelpers';
import { SnapBuildBrandMark } from './components/auth/OAuthIcons';
import { ChatPanel } from './components/chat/ChatPanel';
import { ToastContainer } from './components/common/ToastContainer';
import { LandingWorkspace } from './components/landing/LandingWorkspace';
import { ArtifactWorkbench } from './components/layout/ArtifactWorkbench';
import { SessionSidebar } from './components/layout/SessionSidebar';
import { SiteAnnouncementBar } from './components/layout/SiteAnnouncementBar';
import { SplitPaneResizer } from './components/layout/SplitPaneResizer';
import { TopHeader } from './components/layout/TopHeader';
import { PluginMarketplaceView } from './components/marketplace/PluginMarketplaceView';
import { ProfileView } from './components/profile/ProfileView';
import { ModelSettingsModal } from './components/settings/ModelSettingsModal';
import { SkillManagerModal } from './components/skills/SkillManagerModal';
import { RestoreConfirmModal } from './components/version/RestoreConfirmModal';
import { RewindConfirmModal } from './components/version/RewindConfirmModal';
import { api } from './lib/api';
import { cn } from './lib/cn';
import {
  consumePendingAction,
  peekPendingAction,
  useAuthStore,
} from './stores/useAuthStore';
import { useThemeStore } from './stores/useThemeStore';
import { toast } from './stores/useToastStore';
import { useWorkspaceStore } from './stores/useWorkspaceStore';

const SharePreviewPage = lazy(() => import('./components/share/SharePreviewPage'));
const AdminConsolePage = lazy(() => import('./components/admin/AdminConsolePage'));
const ExplorePage = lazy(() => import('./components/explore/ExplorePage'));

const SHARE_PATH_REGEX = /^\/s\/([a-zA-Z0-9_-]{4,32})\/?$/;
const ADMIN_PATH_REGEX = /^\/admin(?:\/.*)?$/;
const PROFILE_PATH_REGEX = /^\/profile\/?$/;
const EXPLORE_PATH_REGEX = /^\/explore\/?$/;
const MIN_CHAT_WIDTH = 320;
const MAX_CHAT_WIDTH = 540;

function matchPublicShareSlug(pathname: string): string | null {
  const match = SHARE_PATH_REGEX.exec(pathname);
  return match?.[1] ?? null;
}

function matchAdminRoute(pathname: string): boolean {
  return ADMIN_PATH_REGEX.test(pathname);
}

function matchProfileRoute(pathname: string): boolean {
  return PROFILE_PATH_REGEX.test(pathname);
}

function matchExploreRoute(pathname: string): boolean {
  return EXPLORE_PATH_REGEX.test(pathname);
}

function computeDefaultChatWidth(): number {
  if (typeof window === 'undefined') return 400;
  const available = window.innerWidth >= 1180 ? window.innerWidth - 260 : window.innerWidth;
  return Math.min(MAX_CHAT_WIDTH, Math.max(MIN_CHAT_WIDTH, Math.round(available * 0.36)));
}

function BrandBootSkeleton({ label = '正在验证登录状态…' }: { label?: string }) {
  return (
    <div className="flex h-dvh w-full flex-col items-center justify-center gap-3.5 bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none">
      <div className="flex items-center gap-2.5">
        <SnapBuildBrandMark className="h-8 w-8 rounded-lg shadow-sm" />
        <span className="text-[16px] font-semibold tracking-tight">SnapBuild</span>
      </div>
      <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
        <span>{label}</span>
      </div>
    </div>
  );
}

function SharePreviewShell({
  slug,
  onNavigate,
}: {
  slug: string;
  onNavigate: (path: string) => void;
}) {
  const initTheme = useThemeStore((s) => s.initTheme);

  useEffect(() => {
    initTheme();
  }, [initTheme]);

  return (
    <>
      <Suspense
        fallback={
          <div className="flex h-dvh w-full items-center justify-center gap-2 bg-[var(--bg-canvas)] text-[13px] text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
            <span>正在加载公开作品预览…</span>
          </div>
        }
      >
        <SharePreviewPage slug={slug} onNavigate={onNavigate} />
      </Suspense>
      <ToastContainer />
    </>
  );
}

function AdminConsoleShell() {
  const initTheme = useThemeStore((s) => s.initTheme);

  useEffect(() => {
    initTheme();
  }, [initTheme]);

  return (
    <>
      <Suspense
        fallback={
          <div className="flex h-dvh w-full items-center justify-center gap-2 bg-[var(--bg-canvas)] text-[13px] text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
            <span>正在加载管理后台…</span>
          </div>
        }
      >
        <AdminConsolePage />
      </Suspense>
      <ToastContainer />
    </>
  );
}

function ProfileRouteShell({ onNavigateHome }: { onNavigateHome: () => void }) {
  const initTheme = useThemeStore((s) => s.initTheme);
  const initialized = useAuthStore((s) => s.initialized);
  const authenticated = useAuthStore((s) => s.authenticated);
  const fetchMe = useAuthStore((s) => s.fetchMe);

  useEffect(() => {
    initTheme();
    void fetchMe();
  }, [initTheme, fetchMe]);

  if (!initialized) {
    return (
      <>
        <BrandBootSkeleton label="正在加载个人中心…" />
        <ToastContainer />
      </>
    );
  }

  if (!authenticated) {
    return (
      <>
        <AuthGatePage mode="fullscreen" />
        <ToastContainer />
      </>
    );
  }

  return (
    <>
      <ProfileView mode="page" onBack={onNavigateHome} />
      <ToastContainer />
    </>
  );
}

function ExploreRouteShell({ onNavigate }: { onNavigate: (path: string) => void }) {
  const initTheme = useThemeStore((s) => s.initTheme);
  const initialized = useAuthStore((s) => s.initialized);
  const authenticated = useAuthStore((s) => s.authenticated);
  const fetchMe = useAuthStore((s) => s.fetchMe);
  const authModalOpen = useAuthStore((s) => s.authModalOpen);
  const authModalTab = useAuthStore((s) => s.authModalTab);
  const authModalHint = useAuthStore((s) => s.authModalHint);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const closeAuthModal = useAuthStore((s) => s.closeAuthModal);

  const consumingPendingRef = useRef(false);

  useEffect(() => {
    initTheme();
    void fetchMe();
  }, [initTheme, fetchMe]);

  // 消费 /explore URL 上的 OAuth 错误或登录引导参数
  useEffect(() => {
    if (!initialized || authenticated || typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    let mutated = false;

    const authErr = url.searchParams.get('auth_error');
    if (authErr) {
      const friendly = mapAuthErrorMessage(authErr) ?? '登录授权未完成，请重试';
      toast.error('第三方登录失败', friendly);
      url.searchParams.delete('auth_error');
      mutated = true;
    }

    const authIntent = url.searchParams.get('auth');
    if (authIntent === 'login' || authIntent === 'register') {
      openAuthModal(authIntent);
      url.searchParams.delete('auth');
      mutated = true;
    }

    if (mutated) {
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [initialized, authenticated, openAuthModal]);

  // 登录或 OAuth 回调完成后自动消费 pendingAction：复刻作品并导航回工作台进入对应会话
  useEffect(() => {
    if (!initialized || !authenticated || consumingPendingRef.current) return;
    const pending = peekPendingAction();
    if (!pending) return;

    if (pending.type === 'generate') {
      onNavigate('/');
      return;
    }

    if (pending.type === 'fork') {
      consumingPendingRef.current = true;
      consumePendingAction();
      toast.info('已登录，正在为你复刻作品…');
      void api
        .forkPublicShare(pending.slug)
        .then((res) => {
          toast.success('复刻成功，已进入你的工作台');
          onNavigate(`/?session=${encodeURIComponent(res.session.id)}`);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : '自动复刻作品失败';
          toast.error('复刻作品失败', msg);
        })
        .finally(() => {
          consumingPendingRef.current = false;
        });
    }
  }, [initialized, authenticated, onNavigate]);

  return (
    <>
      <Suspense
        fallback={
          <div className="flex h-dvh w-full items-center justify-center gap-2 bg-[var(--bg-canvas)] text-[13px] text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
            <span>正在加载作品广场…</span>
          </div>
        }
      >
        <ExplorePage onNavigate={onNavigate} />
      </Suspense>

      {!authenticated && authModalOpen && (
        <AuthGatePage
          mode="modal"
          initialTab={authModalTab}
          hint={authModalHint}
          onClose={closeAuthModal}
        />
      )}

      <ToastContainer />
    </>
  );
}

function MobileWorkbenchTabBar() {
  const mobilePane = useWorkspaceStore((s) => s.mobilePane);
  const setMobilePane = useWorkspaceStore((s) => s.setMobilePane);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const versions = useWorkspaceStore((s) => s.versions);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const draftFilesCount = useWorkspaceStore(
    (s) => Object.keys(s.draftFiles).length + s.draftDeletedPaths.length,
  );

  const currentVersion =
    versions.find((v) => v.id === (viewingVersionId ?? activeVersionId)) ??
    versions[versions.length - 1] ??
    null;

  return (
    <nav
      aria-label="移动端工作区视图切换"
      className="flex shrink-0 items-center border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom,0px))] backdrop-blur md:hidden select-none"
    >
      <div className="grid w-full grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => setMobilePane('chat')}
          aria-pressed={mobilePane === 'chat'}
          className={cn(
            'relative flex h-9 items-center justify-center gap-1.5 rounded-lg border text-[12.5px] font-medium transition-colors cursor-pointer',
            mobilePane === 'chat'
              ? 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
              : 'border-transparent text-[var(--text-muted)] active:bg-[var(--bg-hover)]',
          )}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>对话</span>
          {isGenerating && mobilePane !== 'chat' && (
            <span
              aria-label="生成中"
              className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-focus)]"
            />
          )}
        </button>

        <button
          type="button"
          onClick={() => setMobilePane('workbench')}
          aria-pressed={mobilePane === 'workbench'}
          className={cn(
            'relative flex h-9 items-center justify-center gap-1.5 rounded-lg border text-[12.5px] font-medium transition-colors cursor-pointer',
            mobilePane === 'workbench'
              ? 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
              : 'border-transparent text-[var(--text-muted)] active:bg-[var(--bg-hover)]',
          )}
        >
          {isGenerating ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
          ) : (
            <Eye className="h-3.5 w-3.5" />
          )}
          <span>{isGenerating ? '实时预览' : '预览与代码'}</span>
          {currentVersion && !isGenerating && (
            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-secondary)]">
              v{currentVersion.versionNumber}
            </span>
          )}
          {draftFilesCount > 0 && (
            <span
              title="存在未保存本地草稿"
              className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]"
            />
          )}
        </button>
      </div>
    </nav>
  );
}

function WorkspaceApp({ onNavigate }: { onNavigate: (path: string) => void }) {
  const initTheme = useThemeStore((s) => s.initTheme);
  const initialized = useAuthStore((s) => s.initialized);
  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const authConfig = useAuthStore((s) => s.authConfig);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const guestTrialRemaining = useAuthStore((s) => s.guestTrialRemaining);
  const fetchMe = useAuthStore((s) => s.fetchMe);
  const authModalOpen = useAuthStore((s) => s.authModalOpen);
  const authModalTab = useAuthStore((s) => s.authModalTab);
  const authModalHint = useAuthStore((s) => s.authModalHint);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const closeAuthModal = useAuthStore((s) => s.closeAuthModal);
  const profileOpen = useAuthStore((s) => s.profileOpen);
  const profileSection = useAuthStore((s) => s.profileSection);
  const closeProfile = useAuthStore((s) => s.closeProfile);

  const bootstrap = useWorkspaceStore((s) => s.bootstrap);
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const mobilePane = useWorkspaceStore((s) => s.mobilePane);
  const setResizingPane = useWorkspaceStore((s) => s.setResizingPane);
  const setDraftFrontendStack = useWorkspaceStore((s) => s.setDraftFrontendStack);
  const setDraftBackendStack = useWorkspaceStore((s) => s.setDraftBackendStack);
  const setAgentMode = useWorkspaceStore((s) => s.setAgentMode);
  const setSelectedSkillSlugs = useWorkspaceStore((s) => s.setSelectedSkillSlugs);
  const createSessionAndGenerate = useWorkspaceStore((s) => s.createSessionAndGenerate);
  const sendPrompt = useWorkspaceStore((s) => s.sendPrompt);
  const refreshSessions = useWorkspaceStore((s) => s.refreshSessions);
  const selectSession = useWorkspaceStore((s) => s.selectSession);

  const [chatWidth, setChatWidth] = useState<number>(() => computeDefaultChatWidth());
  const lastBootstrappedIdentityRef = useRef<string | null>(null);
  const consumingPendingRef = useRef(false);

  useEffect(() => {
    initTheme();
    void fetchMe();
  }, [initTheme, fetchMe]);

  // 开放门户下不再全屏挂载 AuthGatePage，统一在此消费 OAuth 回调 ?auth_error= 与 ?auth=login 引导参数
  useEffect(() => {
    if (!initialized || authenticated || typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    let mutated = false;

    const authErr = url.searchParams.get('auth_error');
    if (authErr) {
      const friendly = mapAuthErrorMessage(authErr) ?? '登录授权未完成，请重试';
      toast.error('第三方登录失败', friendly);
      url.searchParams.delete('auth_error');
      mutated = true;
    }

    const authIntent = url.searchParams.get('auth');
    if (authIntent === 'login' || authIntent === 'register') {
      openAuthModal(authIntent);
      url.searchParams.delete('auth');
      mutated = true;
    }

    if (mutated) {
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [initialized, authenticated, openAuthModal]);

  const identityKey = authenticated
    ? `user:${user?.id ?? 'authed'}`
    : `guest:${authConfig.requireLogin ? 'gated' : 'open'}:${(guestTrialRemaining ?? 0) > 0 ? 'trial' : 'none'}:${isAdminSession ? 'admin' : 'anon'}`;

  // 登录成功（弹窗账密、注册验码或 OAuth 回调回到 `/`）后自动消费 sessionStorage 中的待执行动作
  const runPendingActionAfterAuth = useCallback(async () => {
    if (consumingPendingRef.current) return;
    const pending = consumePendingAction();
    if (!pending) return;

    consumingPendingRef.current = true;
    try {
      if (pending.type === 'generate') {
        setDraftFrontendStack(pending.frontendStack);
        setDraftBackendStack(pending.backendStack);
        if (pending.mode) {
          setAgentMode(pending.mode);
        }
        if (pending.skillSlugs && pending.skillSlugs.length > 0) {
          setSelectedSkillSlugs(pending.skillSlugs);
        }
        toast.info('已登录，正在自动为你开始生成…');
        const canContinueInSession =
          Boolean(pending.sessionId) &&
          useWorkspaceStore.getState().sessions.some((s) => s.id === pending.sessionId);
        if (canContinueInSession && pending.sessionId) {
          if (useWorkspaceStore.getState().currentSession?.id !== pending.sessionId) {
            await selectSession(pending.sessionId);
          }
          await sendPrompt(pending.prompt, {
            ...(pending.baseVersionId !== undefined
              ? { baseVersionId: pending.baseVersionId }
              : {}),
          });
        } else {
          await createSessionAndGenerate({
            prompt: pending.prompt,
            frontendStack: pending.frontendStack,
            backendStack: pending.backendStack,
            ...(pending.title ? { title: pending.title } : {}),
            ...(pending.sessionId ? { ignoreDraftAttachments: true } : {}),
          });
        }
      } else if (pending.type === 'fork') {
        toast.info('已登录，正在为你复刻作品…');
        const res = await api.forkPublicShare(pending.slug);
        await refreshSessions();
        await selectSession(res.session.id);
        toast.success('复刻成功，已进入你的工作台');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '自动执行操作失败';
      toast.error(pending.type === 'fork' ? '复刻作品失败' : '启动生成失败', msg);
    } finally {
      consumingPendingRef.current = false;
    }
  }, [
    createSessionAndGenerate,
    refreshSessions,
    selectSession,
    sendPrompt,
    setAgentMode,
    setDraftBackendStack,
    setDraftFrontendStack,
    setSelectedSkillSlugs,
  ]);

  // 完成鉴权初始化后拉取工作台数据，登录成功后顺势自动消费延迟动作
  useEffect(() => {
    if (!initialized) {
      lastBootstrappedIdentityRef.current = null;
      return;
    }
    if (lastBootstrappedIdentityRef.current === identityKey) {
      return;
    }
    lastBootstrappedIdentityRef.current = identityKey;
    void bootstrap().then(() => {
      if (useAuthStore.getState().authenticated) {
        void runPendingActionAfterAuth();
      }
    });
  }, [initialized, identityKey, bootstrap, runPendingActionAfterAuth]);

  if (!initialized) {
    return (
      <>
        <BrandBootSkeleton />
        <ToastContainer />
      </>
    );
  }

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <TopHeader onNavigate={onNavigate} />
      <SiteAnnouncementBar />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <SessionSidebar onNavigate={onNavigate} />

        <main className="flex min-w-0 flex-1 overflow-hidden">
          {currentSession ? (
            <div className="flex h-full w-full min-w-0 flex-col overflow-hidden">
              <div className="flex min-h-0 flex-1 min-w-0 flex-col md:flex-row overflow-hidden">
                {/* 对话工作区：单实例挂载，移动端与画布通过底栏互斥全屏切换且保活输入草稿，桌面端保持可拖拽左栏 */}
                <div
                  style={{ '--chat-width': `${chatWidth}px` } as CSSProperties}
                  className={cn(
                    'h-full min-h-0 flex-col overflow-hidden md:flex md:flex-none md:w-[var(--chat-width)]',
                    mobilePane === 'chat' ? 'flex w-full flex-1' : 'hidden',
                  )}
                >
                  <ChatPanel />
                </div>

                {/* 桌面端可拖拽双栏分隔条 */}
                <div className="hidden md:flex h-full">
                  <SplitPaneResizer
                    currentWidth={chatWidth}
                    minWidth={MIN_CHAT_WIDTH}
                    maxWidth={MAX_CHAT_WIDTH}
                    defaultWidth={computeDefaultChatWidth()}
                    onWidthChange={setChatWidth}
                    onResizingChange={setResizingPane}
                  />
                </div>

                {/* 沙箱预览与源码查看工作区：移动端隐藏时保持挂载，切换 Tab 不重载离线沙箱 iframe */}
                <div
                  className={cn(
                    'h-full min-h-0 min-w-0 flex-1 overflow-hidden md:flex',
                    mobilePane === 'workbench' ? 'flex' : 'hidden',
                  )}
                >
                  <ArtifactWorkbench />
                </div>
              </div>

              {/* 移动端底部对话 / 预览画布切换栏 */}
              <MobileWorkbenchTabBar />
            </div>
          ) : (
            <LandingWorkspace onNavigate={onNavigate} />
          )}
        </main>
      </div>

      {/* 统一插件与能力市场覆盖视图（底层工作台保活不卸载） */}
      <PluginMarketplaceView />

      {/* 个人中心覆盖视图（支持工作台顶栏直达，保活底层会话上下文） */}
      {profileOpen && authenticated && (
        <ProfileView mode="overlay" initialSection={profileSection} onBack={closeProfile} />
      )}

      {/* 延迟登录 / 主动点击「登录 / 注册」弹出的认证弹窗（支持关闭返回开放门户首页） */}
      {!authenticated && authModalOpen && (
        <AuthGatePage
          mode="modal"
          initialTab={authModalTab}
          hint={authModalHint}
          onClose={closeAuthModal}
        />
      )}

      {/* 全局弹窗与轻提示 */}
      <ModelSettingsModal />
      <SkillManagerModal />
      <RestoreConfirmModal />
      <RewindConfirmModal />
      <ToastContainer />
    </div>
  );
}

export function App() {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/',
  );

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((target: string) => {
    if (typeof window === 'undefined') return;
    const url = new URL(target, window.location.origin);
    const nextFull = `${url.pathname}${url.search}${url.hash}`;
    const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextFull !== currentFull) {
      window.history.pushState(null, '', nextFull);
    }
    setPathname(url.pathname);
  }, []);

  const navigateHome = useCallback(() => {
    navigate('/');
  }, [navigate]);

  // 严格五路隔离：1) 公开分享预览 /s/:slug  2) 管理后台 /admin*  3) 个人中心 /profile  4) 作品广场 /explore  5) 主工作台 /
  const shareSlug = matchPublicShareSlug(pathname);
  if (shareSlug) {
    return <SharePreviewShell slug={shareSlug} onNavigate={navigate} />;
  }
  if (matchAdminRoute(pathname)) {
    return <AdminConsoleShell />;
  }
  if (matchProfileRoute(pathname)) {
    return <ProfileRouteShell onNavigateHome={navigateHome} />;
  }
  if (matchExploreRoute(pathname)) {
    return <ExploreRouteShell onNavigate={navigate} />;
  }
  return <WorkspaceApp onNavigate={navigate} />;
}

export default App;
