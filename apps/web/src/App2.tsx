import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { mapAuthErrorMessage } from './components/auth/authHelpers';
import { SnapBuildBrandMark } from './components/auth/OAuthIcons';
import { ToastContainer } from './components/common/ToastContainer';
import { api } from './lib/api';
import {
  consumePendingAction,
  peekPendingAction,
  useAuthStore,
} from './stores/useAuthStore';
import { useThemeStore } from './stores/useThemeStore';
import { toast } from './stores/useToastStore';

const NocturneWorkspaceApp = lazy(() => import('./components/layout/NocturneWorkspaceApp'));
const SharePreviewPage = lazy(() => import('./components/share/SharePreviewPage'));
const AdminConsolePage = lazy(() => import('./components/admin/AdminConsolePage'));
const ExplorePage = lazy(() => import('./components/explore/ExplorePage'));
const ProfileView = lazy(() =>
  import('./components/profile/ProfileView').then((m) => ({ default: m.ProfileView })),
);
const AuthGatePage = lazy(() =>
  import('./components/auth/AuthGatePage').then((m) => ({ default: m.AuthGatePage })),
);

const SHARE_PATH_REGEX = /^\/s\/([a-zA-Z0-9_-]{4,32})\/?$/;
const ADMIN_PATH_REGEX = /^\/admin(?:\/.*)?$/;
const PROFILE_PATH_REGEX = /^\/profile\/?$/;
const EXPLORE_PATH_REGEX = /^\/explore\/?$/;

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

function BrandBootSkeleton({ label = '正在验证登录状态…' }: { label?: string }) {
  return (
    <div className="flex h-dvh w-full flex-col items-center justify-center gap-3.5 bg-black text-white select-none">
      <div className="flex items-center gap-2.5">
        <SnapBuildBrandMark className="h-8 w-8 rounded-lg shadow-sm" />
        <span className="text-[16px] font-semibold tracking-tight">SnapBuild</span>
      </div>
      <div className="flex items-center gap-2 text-[12.5px] text-[#948e86]">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#d4b084]" />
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

  return (
    <>
      <Suspense fallback={<BrandBootSkeleton label="正在加载个人中心…" />}>
        {authenticated ? (
          <ProfileView mode="page" onBack={onNavigateHome} />
        ) : (
          <AuthGatePage mode="fullscreen" />
        )}
      </Suspense>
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
        <Suspense fallback={null}>
          <AuthGatePage
            mode="modal"
            initialTab={authModalTab}
            hint={authModalHint}
            onClose={closeAuthModal}
          />
        </Suspense>
      )}

      <ToastContainer />
    </>
  );
}

/**
 * SnapBuild v2 旗舰门户轻量路由分发器（墨境生灵 · 方案 A+）：
 * 各一级路由与重型工作台均按需懒加载；原始 App.tsx 保持原样未修改。
 */
export function App2() {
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
  return (
    <Suspense fallback={<BrandBootSkeleton />}>
      <NocturneWorkspaceApp onNavigate={navigate} />
    </Suspense>
  );
}

export default App2;
