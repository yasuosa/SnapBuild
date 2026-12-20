import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  FolderKanban,
  Link2,
  Loader2,
  LogOut,
  Moon,
  RefreshCw,
  Shield,
  Sun,
  User,
} from 'lucide-react';
import type { AuthUser, OAuthAccountItem, ProfileDetailResponse } from '@snapbuild/shared';
import { authApi } from '../../lib/authApi';
import { cn } from '../../lib/cn';
import { useAuthStore, type ProfileSection } from '../../stores/useAuthStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import { formatDateTime, formatProviderName, mapAuthErrorMessage } from '../auth/authHelpers';
import { SnapBuildBrandMark } from '../auth/OAuthIcons';
import { UserAvatar } from '../auth/UserAvatar';
import { ProfileAssetsSection } from './ProfileAssetsSection';
import { ProfileBasicSection } from './ProfileBasicSection';
import { ProfileOAuthSection } from './ProfileOAuthSection';
import { ProfileSecuritySection } from './ProfileSecuritySection';

export interface ProfileViewProps {
  mode?: 'page' | 'overlay';
  initialSection?: ProfileSection;
  onBack: () => void;
}

const NAV_ITEMS: Array<{
  id: ProfileSection;
  label: string;
  description: string;
  icon: typeof User;
}> = [
  { id: 'profile', label: '个人资料', description: '头像、昵称与邮箱验证', icon: User },
  { id: 'security', label: '安全与登录设备', description: '密码管理与活跃会话', icon: Shield },
  { id: 'oauth', label: '第三方账号绑定', description: 'GitHub 与 Google 授权', icon: Link2 },
  {
    id: 'assets',
    label: '我的作品与资产认领',
    description: '作品统计与历史数据合并',
    icon: FolderKanban,
  },
];

export function ProfileView({
  mode = 'page',
  initialSection = 'profile',
  onBack,
}: ProfileViewProps) {
  const storeUser = useAuthStore((s) => s.user);
  const authConfig = useAuthStore((s) => s.authConfig);
  const setUser = useAuthStore((s) => s.setUser);
  const logout = useAuthStore((s) => s.logout);
  const handleAuthError = useAuthStore((s) => s.handleAuthError);

  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  const [activeSection, setActiveSection] = useState<ProfileSection>(initialSection);
  const [profile, setProfile] = useState<ProfileDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [oauthErrorBanner, setOAuthErrorBanner] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  // 解析 OAuth 绑定回调 query (?oauth_linked= / ?oauth_error= / 兼容 ?auth_error=)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const linked = url.searchParams.get('oauth_linked');
    const oauthError = url.searchParams.get('oauth_error') || url.searchParams.get('auth_error');
    if (!linked && !oauthError) return;

    if (linked) {
      const label =
        linked === 'github' || linked === 'google' ? formatProviderName(linked) : linked;
      toast.success(`已成功绑定 ${label} 账号`);
      setActiveSection('oauth');
      url.searchParams.delete('oauth_linked');
    }

    if (oauthError) {
      const friendly = mapAuthErrorMessage(oauthError) ?? '第三方账号绑定失败，请重试';
      setOAuthErrorBanner(friendly);
      toast.error('第三方账号绑定失败', friendly);
      setActiveSection('oauth');
      url.searchParams.delete('oauth_error');
      url.searchParams.delete('auth_error');
    }

    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const loadProfile = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const res = await authApi.getProfile();
        setProfile(res);
        setUser(res.user);
      } catch (err) {
        if (handleAuthError(err)) return;
        setLoadError(err instanceof Error ? err.message : '加载个人中心数据失败');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [handleAuthError, setUser],
  );

  useEffect(() => {
    void loadProfile(false);
  }, [loadProfile]);

  useEffect(() => {
    if (mode !== 'overlay') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, onBack]);

  useEffect(() => {
    if (mode !== 'page') return;
    const prevTitle = document.title;
    document.title = '个人中心 · SnapBuild';
    return () => {
      document.title = prevTitle;
    };
  }, [mode]);

  const handleUserUpdated = useCallback(
    (nextUser: AuthUser) => {
      setUser(nextUser);
      setProfile((prev) => (prev ? { ...prev, user: nextUser } : prev));
    },
    [setUser],
  );

  const handleOAuthAccountsUpdated = useCallback((nextAccounts: OAuthAccountItem[]) => {
    setProfile((prev) => (prev ? { ...prev, oauthAccounts: nextAccounts } : prev));
  }, []);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      setLoggingOut(false);
    }
  };

  const activeUser = profile?.user ?? storeUser;
  const pendingLegacyCount = profile
    ? profile.legacyAssets.sessionsCount +
      profile.legacyAssets.sharesCount +
      profile.legacyAssets.attachmentsCount
    : 0;
  const showLegacyBadge = Boolean(profile?.legacyAssets.canClaim && pendingLegacyCount > 0);

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]',
        mode === 'overlay' ? 'fixed inset-0 z-40 h-dvh w-full' : 'h-dvh w-full',
      )}
    >
      {/* 顶栏 */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 sm:px-5 select-none">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回工作台</span>
          </button>

          <span className="text-[var(--border-strong)]">/</span>

          <div className="flex min-w-0 items-center gap-2">
            <SnapBuildBrandMark className="h-5 w-5" />
            <span className="truncate text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              个人中心
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadProfile(true)}
            title="刷新账号数据"
            className="flex h-7.5 w-7.5 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            aria-label={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            className="flex h-7.5 w-7.5 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            disabled={loggingOut}
            onClick={() => void handleLogout()}
            className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:border-[var(--status-danger)]/45 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {loggingOut ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">退出登录</span>
          </button>
        </div>
      </header>

      {/* 主滚动画布 */}
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-3.5 py-5 pb-[max(2rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-6 lg:px-8">
          {/* 顶部身份摘要条 */}
          {activeUser && (
            <div className="mb-6 flex flex-col gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3.5 min-w-0">
                <UserAvatar
                  avatarUrl={activeUser.avatarUrl}
                  displayName={activeUser.displayName}
                  email={activeUser.email}
                  seed={activeUser.id}
                  size="lg"
                />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="truncate text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                      {activeUser.displayName}
                    </h1>
                    {activeUser.username && (
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        @{activeUser.username}
                      </span>
                    )}
                    {activeUser.role === 'admin' && (
                      <span className="rounded-full border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-focus)]">
                        管理员
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[12px] text-[var(--text-muted)]">
                    {activeUser.email || '未绑定邮箱'} · 注册于 {formatDateTime(activeUser.createdAt)}
                  </p>
                </div>
              </div>

              {showLegacyBadge && activeSection !== 'assets' && (
                <button
                  type="button"
                  onClick={() => setActiveSection('assets')}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] px-3 text-[12px] font-medium text-[var(--accent-focus)] hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <span>有 {pendingLegacyCount} 项本机历史作品可认领</span>
                </button>
              )}
            </div>
          )}

          {/* 双栏设置布局 */}
          <div className="flex flex-col gap-6 md:flex-row md:items-start">
            {/* 左侧导航栏（移动端横向滚动，桌面端固定 224px） */}
            <nav
              aria-label="个人中心分区"
              className="flex shrink-0 gap-1 overflow-x-auto no-scrollbar pb-1 md:w-56 md:flex-col md:overflow-visible md:pb-0"
            >
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveSection(item.id)}
                    className={cn(
                      'group flex shrink-0 items-center justify-between gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer md:w-full',
                      active
                        ? 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/70 hover:text-[var(--text-primary)]',
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={cn(
                          'h-4 w-4 shrink-0',
                          active
                            ? 'text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]',
                        )}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium">{item.label}</div>
                        <div className="hidden truncate text-[11px] text-[var(--text-muted)] md:block">
                          {item.description}
                        </div>
                      </div>
                    </div>

                    {item.id === 'assets' && showLegacyBadge && (
                      <span className="shrink-0 rounded-full bg-[var(--accent-focus)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white tabular-nums">
                        {pendingLegacyCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* 右侧内容区 */}
            <div className="min-w-0 flex-1">
              {loading && !profile ? (
                <div className="flex h-64 flex-col items-center justify-center gap-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-secondary)]">
                  <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-focus)]" />
                  <span>正在加载账号资料…</span>
                </div>
              ) : loadError && !profile ? (
                <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-6 py-12 text-center">
                  <AlertCircle className="h-6 w-6 text-[var(--status-danger)]" />
                  <div className="space-y-1">
                    <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      无法加载个人中心
                    </h2>
                    <p className="text-[12.5px] text-[var(--text-secondary)]">{loadError}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadProfile(false)}
                    className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>重新加载</span>
                  </button>
                </div>
              ) : profile ? (
                <>
                  {activeSection === 'profile' && (
                    <ProfileBasicSection
                      user={profile.user}
                      onUserUpdated={handleUserUpdated}
                    />
                  )}

                  {activeSection === 'security' && (
                    <ProfileSecuritySection
                      user={profile.user}
                      onUserUpdated={handleUserUpdated}
                    />
                  )}

                  {activeSection === 'oauth' && (
                    <ProfileOAuthSection
                      user={profile.user}
                      oauthAccounts={profile.oauthAccounts}
                      authConfig={authConfig}
                      oauthErrorBanner={oauthErrorBanner}
                      onDismissErrorBanner={() => setOAuthErrorBanner(null)}
                      onOAuthAccountsUpdated={handleOAuthAccountsUpdated}
                      onNavigateSecurity={() => setActiveSection('security')}
                    />
                  )}

                  {activeSection === 'assets' && (
                    <ProfileAssetsSection
                      stats={profile.stats}
                      legacyAssets={profile.legacyAssets}
                      onClaimedRefresh={() => loadProfile(true)}
                      onNavigateProfile={() => setActiveSection('profile')}
                    />
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

export default ProfileView;
