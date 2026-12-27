import { lazy, Suspense, useCallback, useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '../../lib/api';
import {
  consumePendingAction,
  useAuthStore,
} from '../../stores/useAuthStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { mapAuthErrorMessage } from '../auth/authHelpers';
import { SnapBuildBrandMark } from '../auth/OAuthIcons';
import { ToastContainer } from '../common/ToastContainer';
import { NocturnePortal } from '../landing/NocturnePortal';

const ActiveWorkbenchShell = lazy(() => import('./ActiveWorkbenchShell'));
const PluginMarketplaceView = lazy(() =>
  import('../marketplace/PluginMarketplaceView').then((m) => ({
    default: m.PluginMarketplaceView,
  })),
);
const ProfileView = lazy(() =>
  import('../profile/ProfileView').then((m) => ({ default: m.ProfileView })),
);
const AuthGatePage = lazy(() =>
  import('../auth/AuthGatePage').then((m) => ({ default: m.AuthGatePage })),
);
const ModelSettingsModal = lazy(() =>
  import('../settings/ModelSettingsModal').then((m) => ({
    default: m.ModelSettingsModal,
  })),
);
const SkillManagerModal = lazy(() =>
  import('../skills/SkillManagerModal').then((m) => ({
    default: m.SkillManagerModal,
  })),
);
const RestoreConfirmModal = lazy(() =>
  import('../version/RestoreConfirmModal').then((m) => ({
    default: m.RestoreConfirmModal,
  })),
);
const RewindConfirmModal = lazy(() =>
  import('../version/RewindConfirmModal').then((m) => ({
    default: m.RewindConfirmModal,
  })),
);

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

function WorkbenchLoadingFallback() {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-[var(--bg-canvas)] text-[13px] text-[var(--text-secondary)] select-none">
      <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
      <span>正在载入工作台…</span>
    </div>
  );
}

export interface NocturneWorkspaceAppProps {
  onNavigate: (path: string) => void;
}

export function NocturneWorkspaceApp({ onNavigate }: NocturneWorkspaceAppProps) {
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
  const marketplaceOpen = useWorkspaceStore((s) => s.marketplaceOpen);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const skillsModalOpen = useWorkspaceStore((s) => s.skillsModalOpen);
  const restoreTargetVersionId = useWorkspaceStore((s) => s.restoreTargetVersionId);
  const rewindTarget = useWorkspaceStore((s) => s.rewindTarget);
  const setDraftFrontendStack = useWorkspaceStore((s) => s.setDraftFrontendStack);
  const setDraftBackendStack = useWorkspaceStore((s) => s.setDraftBackendStack);
  const setAgentMode = useWorkspaceStore((s) => s.setAgentMode);
  const setSelectedSkillSlugs = useWorkspaceStore((s) => s.setSelectedSkillSlugs);
  const createSessionAndGenerate = useWorkspaceStore((s) => s.createSessionAndGenerate);
  const sendPrompt = useWorkspaceStore((s) => s.sendPrompt);
  const refreshSessions = useWorkspaceStore((s) => s.refreshSessions);
  const selectSession = useWorkspaceStore((s) => s.selectSession);

  const lastBootstrappedIdentityRef = useRef<string | null>(null);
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

  const identityKey = authenticated
    ? `user:${user?.id ?? 'authed'}`
    : `guest:${authConfig.requireLogin ? 'gated' : 'open'}:${(guestTrialRemaining ?? 0) > 0 ? 'trial' : 'none'}:${isAdminSession ? 'admin' : 'anon'}`;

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
      {/* 门户首页态全画幅解耦；进入具体会话后按需懒加载双栏工作台 */}
      {currentSession ? (
        <Suspense fallback={<WorkbenchLoadingFallback />}>
          <ActiveWorkbenchShell onNavigate={onNavigate} />
        </Suspense>
      ) : (
        <main className="h-full w-full min-w-0 flex-1 overflow-hidden bg-black">
          <NocturnePortal onNavigate={onNavigate} />
        </main>
      )}

      {/* 全局覆盖视图与弹窗：按打开状态按需懒加载，首屏零冗余下载 */}
      {marketplaceOpen && (
        <Suspense fallback={null}>
          <PluginMarketplaceView />
        </Suspense>
      )}

      {profileOpen && authenticated && (
        <Suspense fallback={null}>
          <ProfileView mode="overlay" initialSection={profileSection} onBack={closeProfile} />
        </Suspense>
      )}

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

      {settingsOpen && (
        <Suspense fallback={null}>
          <ModelSettingsModal />
        </Suspense>
      )}

      {skillsModalOpen && (
        <Suspense fallback={null}>
          <SkillManagerModal />
        </Suspense>
      )}

      {restoreTargetVersionId && (
        <Suspense fallback={null}>
          <RestoreConfirmModal />
        </Suspense>
      )}

      {rewindTarget && (
        <Suspense fallback={null}>
          <RewindConfirmModal />
        </Suspense>
      )}

      <ToastContainer />
    </div>
  );
}

export default NocturneWorkspaceApp;
