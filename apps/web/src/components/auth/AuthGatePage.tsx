import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Ban,
  CheckCircle2,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Mail,
  Moon,
  Palette,
  RefreshCw,
  Shield,
  Sparkles,
  Sun,
  UserPlus,
  X,
} from 'lucide-react';
import type { AuthUser, ClaimedAssetsSummary, OAuthProviderId } from '@snapbuild/shared';
import { ApiClientError } from '../../lib/api';
import { authApi } from '../../lib/authApi';
import { cn } from '../../lib/cn';
import { peekPendingAction, useAuthStore, type AuthModalTab } from '../../stores/useAuthStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import {
  EMAIL_REGEX,
  USERNAME_REGEX,
  formatClaimedAssetsSummary,
  mapAuthErrorMessage,
  sanitizeRedirectPath,
} from './authHelpers';
import { DevCodePreviewBanner } from './DevCodePreviewBanner';
import { GitHubIcon, GoogleIcon, SnapBuildBrandMark } from './OAuthIcons';

type AuthView = 'login' | 'register' | 'verify_email' | 'forgot_password';

export interface AuthGatePageProps {
  mode?: 'fullscreen' | 'modal';
  initialTab?: AuthModalTab;
  hint?: string | null;
  onClose?: () => void;
  onAuthenticated?: (user: AuthUser) => void;
}

function readSafeRedirectFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return sanitizeRedirectPath(params.get('redirect'));
}

function getOAuthRedirectTarget(safeRedirect: string | null): string {
  // 存在待执行的延迟动作（如生成或复刻）时，OAuth 回调统一落回主工作台 `/` 自动消费执行
  if (peekPendingAction()) {
    return '/';
  }
  if (safeRedirect) return safeRedirect;
  if (typeof window !== 'undefined' && /^\/profile\/?$/.test(window.location.pathname)) {
    return '/profile';
  }
  return '/';
}

const INPUT_CLASS =
  'h-10.5 w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/80 focus:border-[var(--accent-focus)] focus:bg-[var(--bg-surface)] focus:ring-3 focus:ring-[var(--accent-soft)] outline-none transition-all';

export function AuthGatePage({
  mode = 'fullscreen',
  initialTab = 'login',
  hint = null,
  onClose,
  onAuthenticated,
}: AuthGatePageProps) {
  const authConfig = useAuthStore((s) => s.authConfig);
  const bannedNotice = useAuthStore((s) => s.bannedNotice);
  const setUser = useAuthStore((s) => s.setUser);
  const setBannedNotice = useAuthStore((s) => s.setBannedNotice);
  const fetchMe = useAuthStore((s) => s.fetchMe);

  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  const [view, setView] = useState<AuthView>(() =>
    initialTab === 'forgot' ? 'forgot_password' : initialTab,
  );
  const [urlErrorBanner, setUrlErrorBanner] = useState<string | null>(null);
  const [redirectPath] = useState<string | null>(() => readSafeRedirectFromUrl());

  // 登录表单状态
  const [loginAccount, setLoginAccount] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPwd, setShowLoginPwd] = useState(false);
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [unverifiedAccountHint, setUnverifiedAccountHint] = useState<string | null>(null);

  // 注册表单状态
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regDisplayName, setRegDisplayName] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [showRegPwd, setShowRegPwd] = useState(false);
  const [regSubmitting, setRegSubmitting] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  // 邮箱验证码校验状态
  const [verifyEmailAddr, setVerifyEmailAddr] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyDevCode, setVerifyDevCode] = useState<string | null>(null);
  const [verifyCooldown, setVerifyCooldown] = useState(0);
  const [verifySending, setVerifySending] = useState(false);
  const [verifySubmitting, setVerifySubmitting] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const verifyCodeInputRef = useRef<HTMLInputElement | null>(null);

  // 找回密码两步状态
  const [forgotStep, setForgotStep] = useState<1 | 2>(1);
  const [forgotEmail, setForgotEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [showResetPwd, setShowResetPwd] = useState(false);
  const [resetDevCode, setResetDevCode] = useState<string | null>(null);
  const [resetCooldown, setResetCooldown] = useState(0);
  const [forgotSending, setForgotSending] = useState(false);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [forgotError, setForgotError] = useState<string | null>(null);
  const resetCodeInputRef = useRef<HTMLInputElement | null>(null);

  const isBusy =
    loginSubmitting ||
    regSubmitting ||
    verifySending ||
    verifySubmitting ||
    forgotSending ||
    resetSubmitting;

  useEffect(() => {
    if (mode === 'modal') {
      setView(initialTab === 'forgot' ? 'forgot_password' : initialTab);
    }
  }, [initialTab, mode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const rawErr = url.searchParams.get('auth_error');
    if (!rawErr) return;

    const friendly = mapAuthErrorMessage(rawErr);
    if (friendly) {
      setUrlErrorBanner(friendly);
      toast.error('登录未完成', friendly);
    }
    url.searchParams.delete('auth_error');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    if (mode !== 'modal' || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, onClose, isBusy]);

  useEffect(() => {
    if (verifyCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setVerifyCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [verifyCooldown]);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResetCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resetCooldown]);

  const completeAuthNavigation = useCallback(
    (user: AuthUser, claimed?: ClaimedAssetsSummary | null, isNewAccount = false) => {
      setUser(user);
      void fetchMe();

      const claimText = formatClaimedAssetsSummary(claimed);
      if (isNewAccount) {
        if (claimText) {
          toast.success(`欢迎加入 SnapBuild，${user.displayName}`, claimText);
        } else {
          toast.success(
            `欢迎加入 SnapBuild，${user.displayName}`,
            '若本机存在历史未归属作品，可前往个人中心一键认领',
          );
        }
      } else if (claimText) {
        toast.success(`欢迎回来，${user.displayName}`, claimText);
      } else {
        toast.success(`欢迎回来，${user.displayName}`);
      }

      if (redirectPath && typeof window !== 'undefined') {
        const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        if (redirectPath !== currentFull && redirectPath !== window.location.pathname) {
          window.location.href = redirectPath;
          return;
        }
        const cleanUrl = new URL(window.location.href);
        if (cleanUrl.searchParams.has('redirect')) {
          cleanUrl.searchParams.delete('redirect');
          window.history.replaceState(
            null,
            '',
            `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`,
          );
        }
      }

      onAuthenticated?.(user);
      if (mode === 'modal') {
        onClose?.();
      }
    },
    [fetchMe, mode, onAuthenticated, onClose, redirectPath, setUser],
  );

  const requestVerificationCode = useCallback(
    async (targetEmail: string, silentIfEmpty = false) => {
      const normalized = targetEmail.trim().toLowerCase();
      if (!EMAIL_REGEX.test(normalized)) {
        if (!silentIfEmpty) {
          setVerifyError('请输入有效的邮箱地址以接收 6 位验证码');
        }
        return;
      }
      setVerifySending(true);
      setVerifyError(null);
      try {
        const res = await authApi.sendVerificationCode({ email: normalized });
        setVerifyEmailAddr(res.email || normalized);
        setVerifyCooldown(res.cooldownSeconds > 0 ? res.cooldownSeconds : 60);
        setVerifyDevCode(res.devPreviewCode ?? null);
        toast.info(
          '验证码已发送',
          res.devPreviewCode
            ? '当前处于本机预览模式，可直接点击下方一键填入'
            : res.message || `已向 ${res.email || normalized} 发送 6 位验证码`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '发送验证码失败，请稍后重试';
        setVerifyError(msg);
      } finally {
        setVerifySending(false);
      }
    },
    [],
  );

  const switchToVerifyFlow = useCallback(
    (emailOrAccount: string, autoSend = true) => {
      const trimmed = emailOrAccount.trim();
      const isEmail = EMAIL_REGEX.test(trimmed);
      setVerifyEmailAddr(isEmail ? trimmed.toLowerCase() : '');
      setVerifyCode('');
      setVerifyDevCode(null);
      setVerifyError(null);
      setView('verify_email');
      if (autoSend && isEmail) {
        void requestVerificationCode(trimmed, true);
      }
    },
    [requestVerificationCode],
  );

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setUnverifiedAccountHint(null);
    const account = loginAccount.trim();
    if (!account) {
      setLoginError('请输入邮箱或用户名');
      return;
    }
    if (!loginPassword) {
      setLoginError('请输入登录密码');
      return;
    }

    setLoginSubmitting(true);
    try {
      const res = await authApi.login({ account, password: loginPassword });
      completeAuthNavigation(res.user, res.claimedAssets, false);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 403 && err.code === 'EMAIL_NOT_VERIFIED') {
          setLoginError(err.message || '该邮箱尚未完成验证，请先验证邮箱后再登录');
          setUnverifiedAccountHint(account);
          return;
        }
        if (err.status === 403 && err.code === 'USER_BANNED') {
          const reason = err.message || '当前账号已被管理员停用，无法登录';
          setBannedNotice(reason);
          setLoginError(reason);
          return;
        }
        setLoginError(err.message);
      } else {
        setLoginError(err instanceof Error ? err.message : '登录失败，请稍后重试');
      }
    } finally {
      setLoginSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError(null);

    const email = regEmail.trim().toLowerCase();
    const displayName = regDisplayName.trim();
    const username = regUsername.trim().toLowerCase();

    if (!EMAIL_REGEX.test(email)) {
      setRegError('请输入有效的电子邮箱地址');
      return;
    }
    if (regPassword.length < 8) {
      setRegError('密码长度至少为 8 位');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setRegError('两次输入的密码不一致');
      return;
    }
    if (username && !USERNAME_REGEX.test(username)) {
      setRegError('用户名需为 3~32 位小写字母、数字、连字符 (-) 或下划线 (_)');
      return;
    }

    setRegSubmitting(true);
    try {
      const res = await authApi.register({
        email,
        password: regPassword,
        ...(displayName ? { displayName } : {}),
        ...(username ? { username } : {}),
      });

      if (res.requiresEmailVerification) {
        setVerifyEmailAddr(res.email || email);
        setVerifyCode('');
        setVerifyDevCode(res.devPreviewCode ?? null);
        setVerifyCooldown(res.cooldownSeconds && res.cooldownSeconds > 0 ? res.cooldownSeconds : 60);
        setVerifyError(null);
        setView('verify_email');
        toast.info(
          '注册成功，请验证邮箱',
          res.devPreviewCode
            ? '本机预览模式已生成 6 位验证码，可一键填入完成激活'
            : `6 位验证码已发送至 ${res.email || email}`,
        );
        return;
      }

      if (res.user) {
        completeAuthNavigation(res.user, res.claimedAssets, true);
      } else {
        setLoginAccount(email);
        setView('login');
        toast.success('注册成功，请登录');
      }
    } catch (err) {
      setRegError(err instanceof Error ? err.message : '注册失败，请稍后重试');
    } finally {
      setRegSubmitting(false);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyError(null);

    const email = verifyEmailAddr.trim().toLowerCase();
    const code = verifyCode.replace(/\D/g, '').slice(0, 6);
    if (!EMAIL_REGEX.test(email)) {
      setVerifyError('请输入待验证的完整邮箱地址');
      return;
    }
    if (code.length !== 6) {
      setVerifyError('请输入完整的 6 位数字验证码');
      return;
    }

    setVerifySubmitting(true);
    try {
      const res = await authApi.verifyEmail({ email, code });
      completeAuthNavigation(res.user, res.claimedAssets, true);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : '验证码校验失败，请检查后重试');
    } finally {
      setVerifySubmitting(false);
    }
  };

  const handleForgotSendCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setForgotError(null);
    const email = forgotEmail.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) {
      setForgotError('请输入有效的注册邮箱地址');
      return;
    }

    setForgotSending(true);
    try {
      const res = await authApi.forgotPassword({ email });
      setForgotEmail(email);
      setResetDevCode(res.devPreviewCode ?? null);
      setResetCooldown(res.cooldownSeconds > 0 ? res.cooldownSeconds : 60);
      setForgotStep(2);
      toast.info(
        '重置验证码已发送',
        res.devPreviewCode
          ? '本机预览模式已直接展示验证码，可一键填入'
          : res.message || `如 ${email} 已注册，验证码已发送至该邮箱`,
      );
    } catch (err) {
      setForgotError(err instanceof Error ? err.message : '发送重置码失败，请稍后重试');
    } finally {
      setForgotSending(false);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotError(null);

    const email = forgotEmail.trim().toLowerCase();
    const code = resetCode.replace(/\D/g, '').slice(0, 6);
    if (!EMAIL_REGEX.test(email)) {
      setForgotError('邮箱地址无效，请返回上一步重新输入');
      return;
    }
    if (code.length !== 6) {
      setForgotError('请输入 6 位重置验证码');
      return;
    }
    if (resetNewPassword.length < 8) {
      setForgotError('新密码长度至少为 8 位');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setForgotError('两次输入的新密码不一致');
      return;
    }

    setResetSubmitting(true);
    try {
      await authApi.resetPassword({
        email,
        code,
        newPassword: resetNewPassword,
      });
      toast.success('密码重设成功', '已重设密码并下线所有旧设备，请重新登录');
      setLoginAccount(email);
      setLoginPassword('');
      setLoginError(null);
      setResetCode('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setResetDevCode(null);
      setForgotStep(1);
      setView('login');
    } catch (err) {
      setForgotError(err instanceof Error ? err.message : '重设密码失败，请检查验证码后重试');
    } finally {
      setResetSubmitting(false);
    }
  };

  const oauthRedirectTarget = useMemo(() => getOAuthRedirectTarget(redirectPath), [redirectPath]);

  const handleOAuthClick = (provider: OAuthProviderId) => {
    const enabled =
      provider === 'github' ? authConfig.githubOAuthEnabled : authConfig.googleOAuthEnabled;
    if (!enabled) return;
    window.location.href = authApi.getOAuthStartUrl(provider, 'login', oauthRedirectTarget);
  };

  const resolvedHint = useMemo(() => {
    if (hint && hint.trim()) return hint.trim();
    if (mode !== 'modal') return null;
    const pending = peekPendingAction();
    if (pending?.type === 'generate') return '登录后将自动为你开始生成';
    if (pending?.type === 'fork') return '登录后将自动为你复刻该作品';
    return null;
  }, [hint, mode]);

  const enabledOAuthProviders = useMemo(() => {
    const list: Array<{ id: OAuthProviderId; label: string }> = [];
    if (authConfig.githubOAuthEnabled) list.push({ id: 'github', label: 'GitHub' });
    if (authConfig.googleOAuthEnabled) list.push({ id: 'google', label: 'Google' });
    return list;
  }, [authConfig.githubOAuthEnabled, authConfig.googleOAuthEnabled]);

  // 仅渲染已启用的第三方登录渠道，彻底避免在 C 端登录界面露出灰掉的不可用按钮与后台调试提示
  const renderOAuthSection = () => {
    if (enabledOAuthProviders.length === 0) return null;
    const isSingle = enabledOAuthProviders.length === 1;
    return (
      <div className="mt-5 space-y-3.5">
        <div className="relative flex items-center justify-center">
          <div className="h-px w-full bg-[var(--border-subtle)]" />
          <span
            className={cn(
              'absolute px-3 text-[11px] text-[var(--text-muted)]',
              mode === 'modal' ? 'bg-[var(--bg-surface)]' : 'bg-[var(--bg-canvas)]',
            )}
          >
            或使用第三方账号继续
          </span>
        </div>

        <div className={cn('grid gap-2.5', isSingle ? 'grid-cols-1' : 'grid-cols-2')}>
          {enabledOAuthProviders.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={isBusy}
              onClick={() => handleOAuthClick(item.id)}
              className="inline-flex h-10.5 items-center justify-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-primary)] shadow-2xs hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/60 disabled:opacity-50 transition-all cursor-pointer"
            >
              {item.id === 'github' ? (
                <GitHubIcon className="h-4 w-4 shrink-0" />
              ) : (
                <GoogleIcon className="h-4 w-4 shrink-0" />
              )}
              <span>{isSingle ? `使用 ${item.label} 账号继续` : item.label}</span>
            </button>
          ))}
        </div>
      </div>
    );
  };

  const viewTitle =
    view === 'login'
      ? '欢迎回到 SnapBuild'
      : view === 'register'
        ? '创建你的工作台账号'
        : view === 'verify_email'
          ? '验证电子邮箱'
          : '找回登录密码';

  const viewSubtitle =
    view === 'login'
      ? '输入邮箱或用户名，继续你的构建与版本快照'
      : view === 'register'
        ? '同步云端历史会话、多版本快照与公开作品分享'
        : view === 'verify_email'
          ? '输入发往你邮箱的 6 位数字验证码以激活账号'
          : forgotStep === 1
            ? '输入注册邮箱获取 6 位安全重置验证码'
            : '输入 6 位重置码并设置新的登录密码';

  const authFormContent = (
    <div className={cn(mode === 'modal' ? 'px-6 pt-7 pb-6 sm:px-7' : 'w-full')}>
      {/* 标题与品牌标识 */}
      <div className={cn('mb-6 space-y-2', mode === 'modal' && 'text-center')}>
        <div
          className={cn(
            'inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-default)] bg-[var(--bg-canvas)] shadow-xs',
            mode === 'fullscreen' && 'lg:hidden',
          )}
        >
          <SnapBuildBrandMark className="h-6.5 w-6.5 rounded-md" />
        </div>
        <div className="space-y-1">
          <h1 className="font-display text-[21px] sm:text-[23px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {viewTitle}
          </h1>
          <p className="text-[13px] leading-relaxed text-[var(--text-muted)]">{viewSubtitle}</p>
        </div>
      </div>

      {/* 登录 / 注册分段切换 */}
      {(view === 'login' || view === 'register') && (
        <div className="mb-5 grid grid-cols-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 p-1">
          <button
            type="button"
            onClick={() => {
              setView('login');
              setRegError(null);
            }}
            className={cn(
              'h-8.5 rounded-lg text-[13px] font-medium transition-all cursor-pointer',
              view === 'login'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
            )}
          >
            登录
          </button>
          <button
            type="button"
            onClick={() => {
              setView('register');
              setLoginError(null);
              setUnverifiedAccountHint(null);
            }}
            className={cn(
              'h-8.5 rounded-lg text-[13px] font-medium transition-all cursor-pointer',
              view === 'register'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
            )}
          >
            注册账号
          </button>
        </div>
      )}

      {/* 延迟动作登录引导条 */}
      {resolvedHint && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12.5px] font-medium text-[var(--accent-focus)]">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          <span className="leading-snug">{resolvedHint}</span>
        </div>
      )}

      {/* 全局封禁通知条 */}
      {bannedNotice && (
        <div className="mb-4 flex items-start justify-between gap-2.5 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
          <div className="flex items-start gap-2 min-w-0">
            <Ban className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-0.5 min-w-0">
              <div className="font-medium">账号已被停用</div>
              <p className="leading-relaxed opacity-90 break-words">{bannedNotice}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBannedNotice(null)}
            aria-label="关闭提示"
            className="rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* URL OAuth 错误提示条 */}
      {urlErrorBanner && (
        <div className="mb-4 flex items-start justify-between gap-2.5 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="leading-relaxed break-words">{urlErrorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setUrlErrorBanner(null)}
            aria-label="关闭错误提示"
            className="rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 视图 1：登录 */}
      {view === 'login' && (
        <>
          <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="auth-login-account"
                className="text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                邮箱或用户名
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  id="auth-login-account"
                  type="text"
                  autoFocus
                  autoComplete="username"
                  value={loginAccount}
                  onChange={(e) => {
                    setLoginAccount(e.target.value);
                    if (loginError) setLoginError(null);
                    if (unverifiedAccountHint) setUnverifiedAccountHint(null);
                  }}
                  placeholder="name@example.com 或用户名"
                  className={cn(INPUT_CLASS, 'pl-10 pr-3.5')}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="auth-login-password"
                  className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                >
                  密码
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setForgotError(null);
                    setForgotStep(1);
                    setResetDevCode(null);
                    if (EMAIL_REGEX.test(loginAccount.trim())) {
                      setForgotEmail(loginAccount.trim().toLowerCase());
                    }
                    setView('forgot_password');
                  }}
                  className="text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  忘记密码？
                </button>
              </div>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  id="auth-login-password"
                  type={showLoginPwd ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={loginPassword}
                  onChange={(e) => {
                    setLoginPassword(e.target.value);
                    if (loginError) setLoginError(null);
                  }}
                  placeholder="请输入登录密码"
                  className={cn(INPUT_CLASS, 'pl-10 pr-10')}
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPwd((prev) => !prev)}
                  aria-label={showLoginPwd ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showLoginPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {loginError && (
              <div className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] p-3 text-[12px] text-[var(--status-danger)] space-y-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="leading-relaxed">{loginError}</span>
                </div>
                {unverifiedAccountHint && (
                  <button
                    type="button"
                    onClick={() => switchToVerifyFlow(unverifiedAccountHint, true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  >
                    <Mail className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                    <span>立即前往验证该邮箱</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loginSubmitting}
              className="flex h-10.5 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--action-primary-bg)] text-[13.5px] font-medium text-[var(--action-primary-fg)] shadow-xs hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              {loginSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowRight className="h-4 w-4" />
              )}
              <span>{loginSubmitting ? '正在登录…' : '登录工作台'}</span>
            </button>
          </form>

          {renderOAuthSection()}

          <div className="mt-5 pt-4 border-t border-[var(--border-subtle)]/80 text-center text-[12.5px] text-[var(--text-muted)]">
            {authConfig.allowUserRegistration ? (
              <span>
                还没有账号？{' '}
                <button
                  type="button"
                  onClick={() => {
                    setLoginError(null);
                    setUnverifiedAccountHint(null);
                    setView('register');
                  }}
                  className="font-medium text-[var(--text-primary)] hover:underline underline-offset-4 cursor-pointer"
                >
                  免费注册
                </button>
              </span>
            ) : (
              <span>管理员已暂停新用户注册，请使用已有账号登录</span>
            )}
          </div>
        </>
      )}

      {/* 视图 2：注册 */}
      {view === 'register' && (
        <>
          {!authConfig.allowUserRegistration ? (
            <div className="space-y-4 py-5 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                <UserPlus className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  当前已暂停新用户注册
                </h2>
                <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                  站点管理员已暂时关闭自主注册，请联系管理员开通账号或使用已有账号登录。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setView('login')}
                className="inline-flex h-9.5 items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回登录</span>
              </button>
            </div>
          ) : (
            <>
              <form onSubmit={(e) => void handleRegisterSubmit(e)} className="space-y-3.5">
                <div className="space-y-1.5">
                  <label
                    htmlFor="auth-reg-email"
                    className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                  >
                    电子邮箱 <span className="text-[var(--status-danger)]">*</span>
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      id="auth-reg-email"
                      type="email"
                      autoFocus
                      autoComplete="email"
                      value={regEmail}
                      onChange={(e) => {
                        setRegEmail(e.target.value);
                        if (regError) setRegError(null);
                      }}
                      placeholder="name@example.com"
                      className={cn(INPUT_CLASS, 'pl-10 pr-3.5')}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="auth-reg-password"
                      className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                    >
                      登录密码 <span className="text-[var(--status-danger)]">*</span>
                    </label>
                    <div className="relative">
                      <input
                        id="auth-reg-password"
                        type={showRegPwd ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={regPassword}
                        onChange={(e) => {
                          setRegPassword(e.target.value);
                          if (regError) setRegError(null);
                        }}
                        placeholder="至少 8 位"
                        className={cn(INPUT_CLASS, 'pl-3.5 pr-9')}
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPwd((prev) => !prev)}
                        aria-label={showRegPwd ? '隐藏密码' : '显示密码'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showRegPwd ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="auth-reg-confirm"
                      className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                    >
                      确认密码 <span className="text-[var(--status-danger)]">*</span>
                    </label>
                    <input
                      id="auth-reg-confirm"
                      type={showRegPwd ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={regConfirmPassword}
                      onChange={(e) => {
                        setRegConfirmPassword(e.target.value);
                        if (regError) setRegError(null);
                      }}
                      placeholder="再次输入密码"
                      className={cn(INPUT_CLASS, 'px-3.5')}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="auth-reg-display-name"
                      className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                    >
                      昵称 <span className="text-[var(--text-muted)] font-normal">(可选)</span>
                    </label>
                    <input
                      id="auth-reg-display-name"
                      type="text"
                      maxLength={60}
                      value={regDisplayName}
                      onChange={(e) => setRegDisplayName(e.target.value)}
                      placeholder="展示名称"
                      className={cn(INPUT_CLASS, 'px-3.5')}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="auth-reg-username"
                      className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                    >
                      用户名 <span className="text-[var(--text-muted)] font-normal">(可选)</span>
                    </label>
                    <input
                      id="auth-reg-username"
                      type="text"
                      maxLength={32}
                      value={regUsername}
                      onChange={(e) => {
                        setRegUsername(e.target.value.toLowerCase());
                        if (regError) setRegError(null);
                      }}
                      placeholder="3~32 位小写字母/数字"
                      className={cn(INPUT_CLASS, 'px-3.5 font-mono text-[12.5px] placeholder:font-sans')}
                    />
                  </div>
                </div>

                {authConfig.requireEmailVerification && (
                  <p className="text-[11.5px] text-[var(--text-muted)]">
                    提交后将向该邮箱发送 6 位数字验证码以完成账号激活。
                  </p>
                )}

                {regError && (
                  <div className="flex items-start gap-2 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="leading-relaxed">{regError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={regSubmitting}
                  className="flex h-10.5 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--action-primary-bg)] text-[13.5px] font-medium text-[var(--action-primary-fg)] shadow-xs hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
                >
                  {regSubmitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <UserPlus className="h-4 w-4" />
                  )}
                  <span>{regSubmitting ? '正在创建账号…' : '创建账号'}</span>
                </button>
              </form>

              {renderOAuthSection()}
            </>
          )}
        </>
      )}

      {/* 视图 3：邮箱验证码校验 */}
      {view === 'verify_email' && (
        <form onSubmit={(e) => void handleVerifySubmit(e)} className="space-y-4">
          <button
            type="button"
            onClick={() => {
              setView('login');
              setVerifyError(null);
            }}
            className="inline-flex items-center gap-1 text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回登录</span>
          </button>

          <div className="space-y-1.5">
            <label
              htmlFor="auth-verify-email"
              className="text-[12.5px] font-medium text-[var(--text-secondary)]"
            >
              验证邮箱
            </label>
            <div className="flex gap-2">
              <input
                id="auth-verify-email"
                type="email"
                autoFocus={!verifyEmailAddr}
                value={verifyEmailAddr}
                onChange={(e) => {
                  setVerifyEmailAddr(e.target.value);
                  if (verifyError) setVerifyError(null);
                }}
                placeholder="请输入注册邮箱"
                className={cn(INPUT_CLASS, 'min-w-0 flex-1 px-3.5')}
              />
              <button
                type="button"
                disabled={verifySending || verifyCooldown > 0 || !EMAIL_REGEX.test(verifyEmailAddr.trim())}
                onClick={() => void requestVerificationCode(verifyEmailAddr)}
                className="inline-flex h-10.5 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
              >
                {verifySending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>{verifyCooldown > 0 ? `${verifyCooldown}s` : '发送验证码'}</span>
              </button>
            </div>
          </div>

          {verifyDevCode && (
            <DevCodePreviewBanner
              code={verifyDevCode}
              onFill={(code) => {
                setVerifyCode(code);
                setVerifyError(null);
                verifyCodeInputRef.current?.focus();
              }}
            />
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="auth-verify-code"
              className="text-[12.5px] font-medium text-[var(--text-secondary)]"
            >
              6 位数字验证码
            </label>
            <input
              ref={verifyCodeInputRef}
              id="auth-verify-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus={Boolean(verifyEmailAddr)}
              maxLength={6}
              value={verifyCode}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                setVerifyCode(digits);
                if (verifyError) setVerifyError(null);
              }}
              placeholder="000000"
              className="h-12 w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] px-4 text-center font-mono text-[20px] font-semibold tracking-[0.42em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/45 focus:border-[var(--accent-focus)] focus:bg-[var(--bg-surface)] focus:ring-3 focus:ring-[var(--accent-soft)] outline-none tabular-nums transition-all"
            />
          </div>

          {verifyError && (
            <div className="flex items-start gap-2 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="leading-relaxed">{verifyError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={verifySubmitting || verifyCode.length !== 6}
            className="flex h-10.5 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--action-primary-bg)] text-[13.5px] font-medium text-[var(--action-primary-fg)] shadow-xs hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
          >
            {verifySubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <CheckCircle2 className="h-4 w-4" />
            )}
            <span>{verifySubmitting ? '正在校验…' : '完成验证并进入工作台'}</span>
          </button>
        </form>
      )}

      {/* 视图 4：两步找回密码 */}
      {view === 'forgot_password' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                setForgotError(null);
                setForgotStep(1);
                setView('login');
              }}
              className="inline-flex items-center gap-1 text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回登录</span>
            </button>

            <div className="flex items-center gap-1.5 text-[11px] font-medium">
              <span
                className={cn(
                  'rounded-full px-2.5 py-0.5',
                  forgotStep === 1
                    ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                )}
              >
                1. 发码
              </span>
              <span className="text-[var(--text-muted)]">/</span>
              <span
                className={cn(
                  'rounded-full px-2.5 py-0.5',
                  forgotStep === 2
                    ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                )}
              >
                2. 重设
              </span>
            </div>
          </div>

          {forgotStep === 1 ? (
            <form onSubmit={(e) => void handleForgotSendCode(e)} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-forgot-email"
                  className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                >
                  注册邮箱
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    id="auth-forgot-email"
                    type="email"
                    autoFocus
                    autoComplete="email"
                    value={forgotEmail}
                    onChange={(e) => {
                      setForgotEmail(e.target.value);
                      if (forgotError) setForgotError(null);
                    }}
                    placeholder="输入账号绑定的电子邮箱"
                    className={cn(INPUT_CLASS, 'pl-10 pr-3.5')}
                  />
                </div>
              </div>

              {forgotError && (
                <div className="flex items-start gap-2 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="leading-relaxed">{forgotError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={forgotSending}
                className="flex h-10.5 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--action-primary-bg)] text-[13.5px] font-medium text-[var(--action-primary-fg)] shadow-xs hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
              >
                {forgotSending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ArrowRight className="h-4 w-4" />
                )}
                <span>{forgotSending ? '正在发送…' : '发送 6 位重置码'}</span>
              </button>
            </form>
          ) : (
            <form onSubmit={(e) => void handleResetPasswordSubmit(e)} className="space-y-3.5">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3.5 py-2.5 text-[12px]">
                <div className="min-w-0 truncate text-[var(--text-secondary)]">
                  邮箱：<span className="font-medium text-[var(--text-primary)]">{forgotEmail}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={forgotSending || resetCooldown > 0}
                    onClick={() => void handleForgotSendCode()}
                    className="text-[11.5px] font-medium text-[var(--accent-focus)] hover:underline disabled:opacity-50 disabled:no-underline cursor-pointer tabular-nums"
                  >
                    {resetCooldown > 0 ? `${resetCooldown}s 重发` : '重发'}
                  </button>
                  <span className="text-[var(--border-strong)]">|</span>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotStep(1);
                      setForgotError(null);
                    }}
                    className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    更换
                  </button>
                </div>
              </div>

              {resetDevCode && (
                <DevCodePreviewBanner
                  code={resetDevCode}
                  onFill={(code) => {
                    setResetCode(code);
                    setForgotError(null);
                    resetCodeInputRef.current?.focus();
                  }}
                />
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="auth-reset-code"
                  className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                >
                  6 位重置验证码
                </label>
                <input
                  ref={resetCodeInputRef}
                  id="auth-reset-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={6}
                  value={resetCode}
                  onChange={(e) => {
                    setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (forgotError) setForgotError(null);
                  }}
                  placeholder="000000"
                  className="h-11 w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-center font-mono text-[18px] font-semibold tracking-[0.38em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/45 focus:border-[var(--accent-focus)] focus:bg-[var(--bg-surface)] focus:ring-3 focus:ring-[var(--accent-soft)] outline-none tabular-nums transition-all"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="auth-reset-new-pwd"
                  className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                >
                  新密码（至少 8 位）
                </label>
                <div className="relative">
                  <input
                    id="auth-reset-new-pwd"
                    type={showResetPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={resetNewPassword}
                    onChange={(e) => {
                      setResetNewPassword(e.target.value);
                      if (forgotError) setForgotError(null);
                    }}
                    placeholder="输入新密码"
                    className={cn(INPUT_CLASS, 'pl-3.5 pr-10')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPwd((prev) => !prev)}
                    aria-label={showResetPwd ? '隐藏密码' : '显示密码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {showResetPwd ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="auth-reset-confirm-pwd"
                  className="text-[12.5px] font-medium text-[var(--text-secondary)]"
                >
                  确认新密码
                </label>
                <input
                  id="auth-reset-confirm-pwd"
                  type={showResetPwd ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={resetConfirmPassword}
                  onChange={(e) => {
                    setResetConfirmPassword(e.target.value);
                    if (forgotError) setForgotError(null);
                  }}
                  placeholder="再次输入新密码"
                  className={cn(INPUT_CLASS, 'px-3.5')}
                />
              </div>

              {forgotError && (
                <div className="flex items-start gap-2 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="leading-relaxed">{forgotError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={resetSubmitting}
                className="flex h-10.5 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--action-primary-bg)] text-[13.5px] font-medium text-[var(--action-primary-fg)] shadow-xs hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
              >
                {resetSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <KeyRound className="h-4 w-4" />
                )}
                <span>{resetSubmitting ? '正在重设密码…' : '确认重设密码'}</span>
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );

  // 模式 A：首页/广场弹出的磨砂聚光灯登录弹窗
  if (mode === 'modal') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !isBusy) {
            onClose?.();
          }
        }}
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 backdrop-blur-md"
      >
        <div className="relative w-full max-w-[432px] max-h-[92dvh] overflow-y-auto rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
          {/* 顶部柔和折射高光条 */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-[var(--accent-focus)]/55 to-transparent"
          />

          {onClose && (
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              aria-label="关闭登录弹窗"
              className="absolute right-3.5 top-3.5 z-10 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}

          {authFormContent}
        </div>
      </div>
    );
  }

  // 模式 B：全屏独立认证页（桌面端旗舰分屏展陈，移动端极简居中）
  return (
    <div className="grid h-dvh w-full grid-cols-1 lg:grid-cols-12 overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 左侧品牌展陈舞台（仅桌面宽屏显示） */}
      <aside className="relative hidden lg:col-span-6 xl:col-span-7 lg:flex flex-col justify-between overflow-hidden auth-showcase-bg p-10 xl:p-14 text-white select-none">
        {/* 顶部品牌标识 */}
        <div className="relative z-10 flex items-center justify-between">
          <a href="/" className="flex items-center gap-2.5 hover:opacity-90 transition-opacity">
            <SnapBuildBrandMark className="h-7 w-7 rounded-lg" />
            <span className="font-display text-[15px] font-semibold tracking-tight text-white">
              SnapBuild
            </span>
            <span className="rounded-full border border-white/15 bg-white/6 px-2 py-0.5 text-[10.5px] font-medium text-zinc-300">
              Studio
            </span>
          </a>
        </div>

        {/* 中央宣言 + 微缩双栏工作台实时效果展陈卡 */}
        <div className="relative z-10 my-auto max-w-[560px] space-y-7 py-6">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/6 px-3 py-1 text-[11.5px] text-zinc-300 backdrop-blur-sm">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span>AI 对话式应用与代码工作台</span>
            </div>
            <h2 className="font-display text-[34px] xl:text-[42px] font-semibold leading-[1.14] tracking-[-0.03em] text-balance text-white">
              把想法变成可运行产品，就在一次对话之间。
            </h2>
            <p className="max-w-[500px] text-[14px] leading-relaxed text-zinc-400 text-balance">
              在浏览器离线隔离沙箱中完成风格预选、多文件代码生成、画布设计直调与一键发布部署。
            </p>
          </div>

          {/* 精致微缩工作台预览框 */}
          <div className="overflow-hidden rounded-2xl border border-white/12 bg-[#111218]/90 shadow-2xl backdrop-blur-md">
            <div className="flex items-center justify-between border-b border-white/8 px-3.5 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                <span className="ml-2 font-mono text-[10.5px] text-zinc-500">
                  snapbuild / workspace
                </span>
              </div>
              <div className="flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span>v1 · 编译通过 · 0 违规</span>
              </div>
            </div>

            <div className="grid grid-cols-12">
              {/* 模拟左栏对话 */}
              <div className="col-span-5 space-y-2.5 border-r border-white/8 p-3.5">
                <div className="rounded-xl bg-white/7 px-3 py-2 text-[11px] leading-relaxed text-zinc-200">
                  帮我做一家精品咖啡烘焙旗舰店，带豆单筛选、冲煮参数与侧滑购物袋。
                </div>
                <div className="space-y-1.5 rounded-xl border border-white/8 bg-white/[0.03] p-2.5">
                  <div className="flex items-center gap-1.5 text-[10px] text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>并行生成 3 张摄影配图</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                    <CheckCircle2 className="h-3 w-3 text-blue-400" />
                    <span>写入 8 个模块与主题令牌</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                    <CheckCircle2 className="h-3 w-3 text-blue-400" />
                    <span>真机三视角视觉验收通过</span>
                  </div>
                </div>
              </div>

              {/* 模拟右栏暖调成品预览 */}
              <div className="col-span-7 p-3.5" style={{ backgroundColor: '#FAF6F0', color: '#1F1915' }}>
                <div className="flex items-center justify-between text-[8px] font-semibold tracking-[0.14em] uppercase opacity-60">
                  <span>SHANYU ROASTERY</span>
                  <span>豆单 · 冲煮 · 购物袋 (2)</span>
                </div>
                <div className="mt-3 space-y-2">
                  <div className="text-[14px] font-semibold leading-tight tracking-tight">
                    把高海拔产区风味带回日常餐桌
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div
                      className="h-14 rounded-lg p-2 flex flex-col justify-end"
                      style={{ background: 'linear-gradient(155deg, #E8D7C3 0%, #C28C63 100%)' }}
                    >
                      <span className="text-[8px] font-semibold text-[#231710]">耶加雪菲 · 沃卡</span>
                    </div>
                    <div
                      className="h-14 rounded-lg p-2 flex flex-col justify-end"
                      style={{ background: 'linear-gradient(155deg, #D9C2AA 0%, #965738 100%)' }}
                    >
                      <span className="text-[8px] font-semibold text-white">云南保山 · 蜜处理</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 底部三项核心特性 */}
        <div className="relative z-10 grid grid-cols-3 gap-4 border-t border-white/10 pt-6">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-100">
              <Layers className="h-3.5 w-3.5 text-blue-400" />
              <span>隔离沙箱预览</span>
            </div>
            <p className="text-[11px] text-zinc-500">React / Vue / 全栈毫秒级编译</p>
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-100">
              <Palette className="h-3.5 w-3.5 text-amber-400" />
              <span>风格预选与直调</span>
            </div>
            <p className="text-[11px] text-zinc-500">3 套 Demo 挑风格、画布直接调样式</p>
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-100">
              <History className="h-3.5 w-3.5 text-emerald-400" />
              <span>版本快照回溯</span>
            </div>
            <p className="text-[11px] text-zinc-500">任意节点撤回与一键导出部署</p>
          </div>
        </div>
      </aside>

      {/* 右侧纯净认证画布 */}
      <div className="relative col-span-12 lg:col-span-6 xl:col-span-5 flex flex-col overflow-y-auto bg-[var(--bg-canvas)]">
        {/* 顶栏精简工具 */}
        <header className="flex h-14 shrink-0 items-center justify-between px-5 sm:px-8 select-none">
          <a
            href="/"
            className="inline-flex items-center gap-2 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回首页</span>
          </a>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            aria-label={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </header>

        {/* 居中表单舞台 */}
        <main className="flex flex-1 flex-col items-center justify-center px-5 py-6 sm:px-10">
          <div className="w-full max-w-[396px] space-y-4">
            {redirectPath && (
              <div className="flex items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)] shadow-2xs">
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span className="truncate">
                  登录成功后将自动返回{' '}
                  <code className="font-mono text-[var(--text-primary)]">{redirectPath}</code>
                </span>
              </div>
            )}

            {authFormContent}
          </div>
        </main>

        {/* 低调底部信息 */}
        <footer className="flex items-center justify-between gap-3 px-6 py-4 text-[11.5px] text-[var(--text-muted)] sm:px-8">
          <span>安全账号隔离 · 离线沙箱实时预览</span>
          <a
            href="/admin"
            className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] transition-colors"
          >
            <Shield className="h-3 w-3" />
            <span>管理后台</span>
          </a>
        </footer>
      </div>
    </div>
  );
}

export default AuthGatePage;
