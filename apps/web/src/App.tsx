import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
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
import { useAuthStore } from './stores/useAuthStore';
import { useThemeStore } from './stores/useThemeStore';
import { toast } from './stores/useToastStore';
import { useWorkspaceStore } from './stores/useWorkspaceStore';

const SharePreviewPage = lazy(() => import('./components/share/SharePreviewPage'));
const AdminConsolePage = lazy(() => import('./components/admin/AdminConsolePage'));

const SHARE_PATH_REGEX = /^\/s\/([a-zA-Z0-9_-]{4,32})\/?$/;
const ADMIN_PATH_REGEX = /^\/admin(?:\/.*)?$/;
const PROFILE_PATH_REGEX = /^\/profile\/?$/;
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

function computeDefaultChatWidth(): number {
  if (typeof window === 'undefined') return 400;
  const available = window.innerWidth >= 1180 ? window.innerWidth - 260 : window.innerWidth;
  return Math.min(MAX_CHAT_WIDTH, Math.max(MIN_CHAT_WIDTH, Math.round(available * 0.36)));
}

function BrandBootSkeleton({ label = '正在验证登录状态…' }: { label?: string }) {
  return (
    <div className="flex h-screen w-screen flex-col items-center justify-center gap-3.5 bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none">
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

function SharePreviewShell({ slug }: { slug: string }) {
  const initTheme = useThemeStore((s) => s.initTheme);

  useEffect(() => {
    initTheme();
  }, [initTheme]);

  return (
    <>
      <Suspense
        fallback={
          <div className="flex h-screen w-screen items-center justify-center gap-2 bg-[var(--bg-canvas)] text-[13px] text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
            <span>正在加载公开作品预览…</span>
          </div>
        }
      >
        <SharePreviewPage slug={slug} />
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
          <div className="flex h-screen w-screen items-center justify-center gap-2 bg-[var(--bg-canvas)] text-[13px] text-[var(--text-secondary)]">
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

function WorkspaceApp() {
  const initTheme = useThemeStore((s) => s.initTheme);
  const initialized = useAuthStore((s) => s.initialized);
  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const authConfig = useAuthStore((s) => s.authConfig);
  const fetchMe = useAuthStore((s) => s.fetchMe);
  const authModalOpen = useAuthStore((s) => s.authModalOpen);
  const authModalTab = useAuthStore((s) => s.authModalTab);
  const closeAuthModal = useAuthStore((s) => s.closeAuthModal);
  const profileOpen = useAuthStore((s) => s.profileOpen);
  const profileSection = useAuthStore((s) => s.profileSection);
  const closeProfile = useAuthStore((s) => s.closeProfile);

  const bootstrap = useWorkspaceStore((s) => s.bootstrap);
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const setResizingPane = useWorkspaceStore((s) => s.setResizingPane);

  const [chatWidth, setChatWidth] = useState<number>(() => computeDefaultChatWidth());
  const lastBootstrappedIdentityRef = useRef<string | null>(null);

  useEffect(() => {
    initTheme();
    void fetchMe();
  }, [initTheme, fetchMe]);

  // 游客模式（requireLogin=false）下未挂载全屏 AuthGatePage 时，消费 OAuth 回调 ?auth_error= 避免报错被静默吞掉
  useEffect(() => {
    if (!initialized || authenticated || authConfig.requireLogin || typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    const authErr = url.searchParams.get('auth_error');
    if (!authErr) return;
    const friendly = mapAuthErrorMessage(authErr) ?? '登录授权未完成，请重试';
    toast.error('第三方登录失败', friendly);
    url.searchParams.delete('auth_error');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, [initialized, authenticated, authConfig.requireLogin]);

  const canEnterWorkspace = initialized && (authenticated || !authConfig.requireLogin);
  const identityKey = authenticated ? `user:${user?.id ?? 'authed'}` : 'guest';

  // 严格仅在完成鉴权检查且允许进入工作台时拉取业务数据，登录或切换账号后自动重新 bootstrap
  useEffect(() => {
    if (!canEnterWorkspace) {
      lastBootstrappedIdentityRef.current = null;
      return;
    }
    if (lastBootstrappedIdentityRef.current === identityKey) {
      return;
    }
    lastBootstrappedIdentityRef.current = identityKey;
    void bootstrap();
  }, [canEnterWorkspace, identityKey, bootstrap]);

  if (!initialized) {
    return (
      <>
        <BrandBootSkeleton />
        <ToastContainer />
      </>
    );
  }

  if (authConfig.requireLogin && !authenticated) {
    return (
      <>
        <AuthGatePage mode="fullscreen" />
        <ToastContainer />
      </>
    );
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <TopHeader />
      <SiteAnnouncementBar />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <SessionSidebar />

        <main className="flex min-w-0 flex-1 overflow-hidden">
          {currentSession ? (
            <div className="flex h-full w-full min-w-0 flex-col md:flex-row overflow-hidden">
              {/* 左侧对话工作区 */}
              <div
                style={{ width: `${chatWidth}px` }}
                className="hidden md:flex h-full shrink-0 flex-col overflow-hidden"
              >
                <ChatPanel />
              </div>

              {/* 移动端堆叠对话区（防止小于 md 宽度溢出） */}
              <div className="flex h-[45%] w-full shrink-0 flex-col overflow-hidden border-b border-[var(--border-subtle)] md:hidden">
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

              {/* 右侧沙箱预览与源码查看工作区 */}
              <ArtifactWorkbench />
            </div>
          ) : (
            <LandingWorkspace />
          )}
        </main>
      </div>

      {/* 统一插件与能力市场覆盖视图（底层工作台保活不卸载） */}
      <PluginMarketplaceView />

      {/* 个人中心覆盖视图（支持工作台顶栏直达，保活底层会话上下文） */}
      {profileOpen && authenticated && (
        <ProfileView mode="overlay" initialSection={profileSection} onBack={closeProfile} />
      )}

      {/* 游客模式下主动点击「登录 / 注册」弹出的认证弹窗 */}
      {!authConfig.requireLogin && !authenticated && authModalOpen && (
        <AuthGatePage mode="modal" initialTab={authModalTab} onClose={closeAuthModal} />
      )}

      {/* 全局弹窗与轻提示 */}
      <ModelSettingsModal />
      <SkillManagerModal />
      <RestoreConfirmModal />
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

  const navigateHome = useCallback(() => {
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      window.history.pushState(null, '', '/');
      setPathname('/');
    }
  }, []);

  // 严格四路隔离：1) 公开分享预览 /s/:slug  2) 管理后台 /admin*  3) 个人中心 /profile  4) 主工作台 /
  const shareSlug = matchPublicShareSlug(pathname);
  if (shareSlug) {
    return <SharePreviewShell slug={shareSlug} />;
  }
  if (matchAdminRoute(pathname)) {
    return <AdminConsoleShell />;
  }
  if (matchProfileRoute(pathname)) {
    return <ProfileRouteShell onNavigateHome={navigateHome} />;
  }
  return <WorkspaceApp />;
}

export default App;
