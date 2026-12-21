import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Blocks,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Menu,
  Moon,
  ScrollText,
  Share2,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type { AdminAuthStatusResponse } from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import { AdminAuditPanel } from './AdminAuditPanel';
import {
  AdminExtensionsPanel,
  type AdminExtensionsSubTab,
} from './AdminExtensionsPanel';
import { AdminModelsPanel } from './AdminModelsPanel';
import { AdminOverviewPanel } from './AdminOverviewPanel';
import { AdminSettingsPanel } from './AdminSettingsPanel';
import { AdminSharesPanel } from './AdminSharesPanel';
import { AdminUsersPanel } from './AdminUsersPanel';

type AdminTab = 'overview' | 'shares' | 'users' | 'models' | 'extensions' | 'audit' | 'settings';

interface AdminNavItem {
  id: AdminTab;
  label: string;
  description: string;
  icon: typeof LayoutDashboard;
}

const NAV_GROUPS: Array<{
  title: string;
  items: AdminNavItem[];
}> = [
  {
    title: '运营与治理',
    items: [
      { id: 'overview', label: '运营概览', description: '全站指标、趋势与存储', icon: LayoutDashboard },
      { id: 'shares', label: '分享审核', description: '沙箱直览与上下架处置', icon: Share2 },
      { id: 'users', label: '用户管理', description: '账号检索、封禁处置与设备下线', icon: Users },
    ],
  },
  {
    title: 'AI 与能力配置',
    items: [
      { id: 'models', label: '模型与 API', description: '全站托管模型提供方与加密密钥', icon: Cpu },
      {
        id: 'extensions',
        label: '能力与扩展',
        description: 'Skill 技能库、MCP 连接器与插件市场健康',
        icon: Blocks,
      },
    ],
  },
  {
    title: '运维与审计',
    items: [
      { id: 'audit', label: '运行与审计', description: '任务轨迹回放与操作日志', icon: ScrollText },
      { id: 'settings', label: '站点与备份', description: '热生效策略与在线热备', icon: SlidersHorizontal },
    ],
  },
];

const ALL_NAV_ITEMS: AdminNavItem[] = NAV_GROUPS.flatMap((g) => g.items);

function parseExtensionsSubTab(search: string): AdminExtensionsSubTab {
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  if (tab === 'skills' || tab === 'mcp' || tab === 'plugins') {
    return tab;
  }
  return 'skills';
}

function parseAdminRoute(
  pathname: string,
  search: string,
): {
  tab: AdminTab;
  extensionsSubTab: AdminExtensionsSubTab;
  redirectedFromHealth: boolean;
} {
  const seg = pathname.replace(/^\/admin\/?/, '').split('/')[0] ?? '';
  if (seg === 'health') {
    return {
      tab: 'extensions',
      extensionsSubTab: 'plugins',
      redirectedFromHealth: true,
    };
  }
  if (seg === 'extensions') {
    return {
      tab: 'extensions',
      extensionsSubTab: parseExtensionsSubTab(search),
      redirectedFromHealth: false,
    };
  }
  if (
    seg === 'overview' ||
    seg === 'shares' ||
    seg === 'users' ||
    seg === 'models' ||
    seg === 'audit' ||
    seg === 'settings'
  ) {
    return {
      tab: seg,
      extensionsSubTab: 'skills',
      redirectedFromHealth: false,
    };
  }
  return {
    tab: 'overview',
    extensionsSubTab: 'skills',
    redirectedFromHealth: false,
  };
}

function SnapBuildAdminMark() {
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]">
      <Shield className="h-3.5 w-3.5" />
    </span>
  );
}

interface ChangePasswordModalProps {
  onClose: () => void;
  onUnauthorized: () => void;
}

function ChangePasswordModal({ onClose, onUnauthorized }: ChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose, submitting]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!currentPassword) {
      setError('请输入当前管理员密码');
      return;
    }
    if (newPassword.length < 8) {
      setError('新密码长度至少为 8 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    if (newPassword === currentPassword) {
      setError('新密码不能与当前密码相同');
      return;
    }

    setSubmitting(true);
    try {
      await api.changeAdminPassword(currentPassword, newPassword);
      toast.success('管理员密码已更新');
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        if (err.code === 'ADMIN_UNAUTHORIZED') {
          onUnauthorized();
          return;
        }
      }
      setError(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--text-primary)]" />
            <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              修改管理员密码
            </span>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-5">
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              当前密码
            </label>
            <input
              type={showPwd ? 'text' : 'password'}
              autoFocus
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="输入当前管理员密码…"
              className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              新密码（至少 8 位）
            </label>
            <input
              type={showPwd ? 'text' : 'password'}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="输入新密码…"
              className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              确认新密码
            </label>
            <input
              type={showPwd ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="再次输入新密码…"
              className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showPwd}
              onChange={(e) => setShowPwd(e.target.checked)}
              className="accent-[var(--accent-focus)]"
            />
            <span>显示明文密码</span>
          </label>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="h-8.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>确认修改</span>
          </button>
        </div>
      </form>
    </div>
  );
}

export function AdminConsolePage() {
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  const [authLoading, setAuthLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState<AdminAuthStatusResponse | null>(null);
  const [authFetchError, setAuthFetchError] = useState<string | null>(null);

  // 登录 / 首次初始化表单状态
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authFormError, setAuthFormError] = useState('');
  const [rateLimited, setRateLimited] = useState(false);

  // Admin Shell 状态
  const [initialRoute] = useState(() =>
    typeof window !== 'undefined'
      ? parseAdminRoute(window.location.pathname, window.location.search)
      : {
          tab: 'overview' as AdminTab,
          extensionsSubTab: 'skills' as AdminExtensionsSubTab,
          redirectedFromHealth: false,
        },
  );
  const [activeTab, setActiveTab] = useState<AdminTab>(initialRoute.tab);
  const [extensionsSubTab, setExtensionsSubTab] = useState<AdminExtensionsSubTab>(
    initialRoute.extensionsSubTab,
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [changePwdOpen, setChangePwdOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [reportedBadgeCount, setReportedBadgeCount] = useState(0);

  // 兼容旧版 /admin/health 地址：自动规范化为 /admin/extensions?tab=plugins
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (initialRoute.redirectedFromHealth) {
      window.history.replaceState(null, '', '/admin/extensions?tab=plugins');
    }
  }, [initialRoute.redirectedFromHealth]);

  useEffect(() => {
    if (!authStatus?.authenticated) {
      document.title = 'SnapBuild · 管理后台';
      return;
    }
    const nav = ALL_NAV_ITEMS.find((n) => n.id === activeTab);
    document.title = nav ? `SnapBuild · ${nav.label} · 管理后台` : 'SnapBuild · 管理后台';
  }, [activeTab, authStatus?.authenticated]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseAdminRoute(window.location.pathname, window.location.search);
      setActiveTab(parsed.tab);
      if (parsed.tab === 'extensions') {
        setExtensionsSubTab(parsed.extensionsSubTab);
      }
      if (parsed.redirectedFromHealth) {
        window.history.replaceState(null, '', '/admin/extensions?tab=plugins');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTab = useCallback(
    (tab: AdminTab, options?: { extensionsTab?: AdminExtensionsSubTab }) => {
      const nextSubTab = options?.extensionsTab ?? extensionsSubTab;
      setActiveTab(tab);
      if (tab === 'extensions' && options?.extensionsTab) {
        setExtensionsSubTab(options.extensionsTab);
      }
      setMobileNavOpen(false);
      if (typeof window !== 'undefined') {
        const targetUrl =
          tab === 'overview'
            ? '/admin'
            : tab === 'extensions'
              ? `/admin/extensions?tab=${nextSubTab}`
              : `/admin/${tab}`;
        const currentUrl = `${window.location.pathname}${window.location.search}`;
        if (currentUrl !== targetUrl) {
          window.history.pushState(null, '', targetUrl);
        }
      }
    },
    [extensionsSubTab],
  );

  const handleExtensionsSubTabChange = useCallback((nextSub: AdminExtensionsSubTab) => {
    setExtensionsSubTab(nextSub);
    if (typeof window !== 'undefined') {
      const targetUrl = `/admin/extensions?tab=${nextSub}`;
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (currentUrl !== targetUrl) {
        window.history.replaceState(null, '', targetUrl);
      }
    }
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    setAuthFetchError(null);
    try {
      const status = await api.getAdminAuthStatus();
      setAuthStatus(status);
    } catch (err) {
      setAuthFetchError(err instanceof Error ? err.message : '无法连接管理后台鉴权接口');
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const handleUnauthorized = useCallback(() => {
    toast.warning('管理员登录已失效', '请重新输入管理员密码');
    setPassword('');
    setConfirmPassword('');
    setAuthFormError('');
    setChangePwdOpen(false);
    setAuthStatus((prev) =>
      prev
        ? { ...prev, authenticated: false }
        : { authenticated: false, needsSetup: false, passwordSource: 'db' },
    );
  }, []);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthFormError('');
    setRateLimited(false);

    if (password.length < 8) {
      setAuthFormError('管理员密码长度至少为 8 位');
      return;
    }
    if (password !== confirmPassword) {
      setAuthFormError('两次输入的密码不一致，请重新核对');
      return;
    }

    setAuthSubmitting(true);
    try {
      const res = await api.setupAdminPassword(password);
      setPassword('');
      setConfirmPassword('');
      if (res && typeof res.authenticated === 'boolean') {
        setAuthStatus(res);
      } else {
        await refreshAuthStatus();
      }
      toast.success('管理员密码初始化完成，已进入管理后台');
    } catch (err) {
      setAuthFormError(err instanceof Error ? err.message : '初始化管理员密码失败');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthFormError('');
    setRateLimited(false);

    if (!password) {
      setAuthFormError('请输入管理员密码');
      return;
    }

    setAuthSubmitting(true);
    try {
      const res = await api.loginAdmin(password);
      setPassword('');
      if (res && typeof res.authenticated === 'boolean') {
        setAuthStatus(res);
      } else {
        await refreshAuthStatus();
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 429) {
          setRateLimited(true);
          setAuthFormError(err.message || '连续登录失败次数过多，已触发临时锁定，请稍后再试');
        } else {
          setAuthFormError(err.message || '管理员密码错误，请重试');
        }
      } else {
        setAuthFormError(err instanceof Error ? err.message : '登录请求失败');
      }
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await api.logoutAdmin();
      toast.info('已退出管理后台');
    } catch {
      // 忽略网络错误，本地直接退回登录页
    } finally {
      setLoggingOut(false);
      setPassword('');
      setAuthFormError('');
      setRateLimited(false);
      await refreshAuthStatus();
    }
  };

  // 加载鉴权态
  if (authLoading) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <SnapBuildAdminMark />
        <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
          <span>正在验证管理员会话…</span>
        </div>
      </div>
    );
  }

  // 服务不可达异常态
  if (authFetchError || !authStatus) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-[var(--bg-canvas)] p-4 sm:p-6 text-[var(--text-primary)]">
        <div className="w-full max-w-md rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 text-center shadow-xl space-y-4">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]">
            <AlertCircle className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h1 className="text-[15px] font-semibold">无法连接管理后台</h1>
            <p className="text-[12.5px] text-[var(--text-secondary)]">
              {authFetchError || '后台接口返回异常状态'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void refreshAuthStatus()}
              className="h-8.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
            >
              重新检查
            </button>
            <a
              href="/"
              className="inline-flex h-8.5 items-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3.5 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              返回工作台
            </a>
          </div>
        </div>
      </div>
    );
  }

  // 门禁 1：首次初始化管理员密码
  if (authStatus.needsSetup) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center bg-[var(--bg-canvas)] p-4 sm:p-6 text-[var(--text-primary)]">
        <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <SnapBuildAdminMark />
              <span className="text-[13.5px] font-semibold">SnapBuild Admin</span>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>

          <form onSubmit={(e) => void handleSetupSubmit(e)} className="space-y-4 p-6">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] text-[var(--accent-focus)]">
                <ShieldCheck className="h-4.5 w-4.5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                  首次初始化管理员密码
                </h1>
                <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  当前实例尚未设置后台口令，请创建一个高强度密码（至少 8 位），保存后将自动进入管理运维台。
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="admin-setup-pwd"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                设置管理员密码
              </label>
              <div className="relative">
                <input
                  id="admin-setup-pwd"
                  type={showPassword ? 'text' : 'password'}
                  autoFocus
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (authFormError) setAuthFormError('');
                  }}
                  placeholder="请输入至少 8 位管理员密码…"
                  className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-10 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="admin-setup-confirm"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                确认管理员密码
              </label>
              <input
                id="admin-setup-confirm"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (authFormError) setAuthFormError('');
                }}
                placeholder="请再次输入以确认…"
                className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
              />
            </div>

            {authFormError && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{authFormError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting || !password || !confirmPassword}
              className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>初始化并进入管理后台</span>
            </button>

            <div className="pt-1 text-center">
              <a
                href="/"
                className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft className="h-3 w-3" />
                <span>返回 SnapBuild 工作台</span>
              </a>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // 门禁 2：管理员登录
  if (!authStatus.authenticated) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center bg-[var(--bg-canvas)] p-4 sm:p-6 text-[var(--text-primary)]">
        <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <SnapBuildAdminMark />
              <span className="text-[13.5px] font-semibold">SnapBuild Admin</span>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>

          <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-4 p-6">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]">
                <Lock className="h-4 w-4" />
              </div>
              <div className="space-y-1">
                <h1 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                  管理员登录
                </h1>
                <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  请输入管理员密码以访问运营概览、分享审阅、插件健康与运维配置控制台。
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="admin-login-pwd"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                管理员密码
              </label>
              <div className="relative">
                <input
                  id="admin-login-pwd"
                  type={showPassword ? 'text' : 'password'}
                  autoFocus
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (authFormError) {
                      setAuthFormError('');
                      setRateLimited(false);
                    }
                  }}
                  placeholder="请输入管理员密码…"
                  className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-10 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {authFormError && (
              <div
                className={cn(
                  'flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px]',
                  rateLimited
                    ? 'border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                    : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
                )}
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{authFormError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting || !password}
              className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {authSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>登录管理后台</span>
            </button>

            <div className="pt-1 text-center">
              <a
                href="/"
                className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <ArrowLeft className="h-3 w-3" />
                <span>返回 SnapBuild 工作台</span>
              </a>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // 已认证：Admin Shell
  const currentNav = ALL_NAV_ITEMS.find((n) => n.id === activeTab) ?? ALL_NAV_ITEMS[0];
  const isEnvManaged = authStatus.passwordSource === 'env';

  const navRail = (
    <aside className="flex h-full w-[224px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] select-none">
      {/* 品牌头 */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
        <div className="flex items-center gap-2">
          <SnapBuildAdminMark />
          <div className="leading-tight">
            <div className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              SnapBuild
            </div>
            <div className="font-mono text-[10px] text-[var(--text-muted)]">Admin Console</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] lg:hidden cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 3 组 7 项分组功能模块导航 */}
      <nav className="flex-1 space-y-4 overflow-y-auto p-2.5">
        {NAV_GROUPS.map((group) => (
          <div key={group.title} className="space-y-1">
            <div className="px-2.5 pb-0.5 text-[10.5px] font-semibold tracking-wider text-[var(--text-muted)]">
              {group.title}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTab(item.id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                    active
                      ? 'border border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                      : 'border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      className={cn(
                        'h-4 w-4 shrink-0',
                        active ? 'text-[var(--accent-focus)]' : 'text-[var(--text-muted)]',
                      )}
                    />
                    <span className="truncate text-[12.5px] font-medium">{item.label}</span>
                  </span>

                  {item.id === 'shares' && reportedBadgeCount > 0 && (
                    <span className="shrink-0 rounded-full bg-[var(--status-danger)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-semibold leading-none text-white">
                      {reportedBadgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* 底部返回主工作台链接 */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] p-2.5">
        <a
          href="/"
          className="flex h-8.5 w-full items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>返回主工作台</span>
        </a>
      </div>
    </aside>
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 桌面端左侧 220px 固定导航 */}
      <div className="hidden lg:block h-full">{navRail}</div>

      {/* 移动端抽屉导航 */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          {navRail}
          <div
            className="flex-1 bg-black/50 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
          />
        </div>
      )}

      {/* 右侧主视图 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 顶部状态栏 */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 select-none">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="展开后台导航"
              className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] lg:hidden cursor-pointer"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
              {currentNav.label}
            </h1>
            <span className="hidden md:inline text-[12px] text-[var(--text-muted)]">
              · {currentNav.description}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* 密码来源徽标 */}
            <span
              title={
                isEnvManaged
                  ? '当前管理员密码由服务端环境变量 ADMIN_PASSWORD 托管'
                  : '当前管理员密码以安全哈希保存在本地数据库'
              }
              className="hidden sm:inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-secondary)]"
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  isEnvManaged ? 'bg-[var(--status-warning)]' : 'bg-[var(--status-success)]',
                )}
              />
              <span>{isEnvManaged ? '环境变量托管密码' : '本地密文口令'}</span>
            </span>

            {/* 修改密码按钮（环境变量托管时置灰说明） */}
            <button
              type="button"
              disabled={isEnvManaged}
              onClick={() => setChangePwdOpen(true)}
              title={
                isEnvManaged
                  ? '管理员密码由环境变量托管，不支持在线修改，请更新服务端环境变量后重启'
                  : '修改当前管理员登录密码'
              }
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span className="hidden sm:inline">修改密码</span>
            </button>

            {/* 主题切换 */}
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            {/* 退出登录 */}
            <button
              type="button"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {loggingOut ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">退出</span>
            </button>
          </div>
        </header>

        {/* 主内容滚动区域 */}
        <main className="flex-1 overflow-y-auto p-3.5 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))] sm:p-5 md:p-6">
          <div className="mx-auto w-full max-w-6xl">
            {activeTab === 'overview' && (
              <AdminOverviewPanel
                onUnauthorized={handleUnauthorized}
                onNavigateTab={(tab) => navigateTab(tab)}
                onReportedCountChange={setReportedBadgeCount}
              />
            )}
            {activeTab === 'shares' && <AdminSharesPanel onUnauthorized={handleUnauthorized} />}
            {activeTab === 'users' && <AdminUsersPanel onUnauthorized={handleUnauthorized} />}
            {activeTab === 'models' && (
              <AdminModelsPanel
                onUnauthorized={handleUnauthorized}
                onNavigateSettings={() => navigateTab('settings')}
                onNavigatePlugins={() => navigateTab('extensions', { extensionsTab: 'plugins' })}
              />
            )}
            {activeTab === 'extensions' && (
              <AdminExtensionsPanel
                subTab={extensionsSubTab}
                onSubTabChange={handleExtensionsSubTabChange}
                onUnauthorized={handleUnauthorized}
                onNavigateSettings={() => navigateTab('settings')}
                onNavigateModels={() => navigateTab('models')}
              />
            )}
            {activeTab === 'audit' && <AdminAuditPanel onUnauthorized={handleUnauthorized} />}
            {activeTab === 'settings' && (
              <AdminSettingsPanel onUnauthorized={handleUnauthorized} />
            )}
          </div>
        </main>
      </div>

      {/* 修改密码弹窗 */}
      {changePwdOpen && !isEnvManaged && (
        <ChangePasswordModal
          onClose={() => setChangePwdOpen(false)}
          onUnauthorized={handleUnauthorized}
        />
      )}
    </div>
  );
}

export default AdminConsolePage;
