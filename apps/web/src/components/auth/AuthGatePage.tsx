import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Ban,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Moon,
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

  // 弹窗模式下同步外部 initialTab 变化
  useEffect(() => {
    if (mode === 'modal') {
      setView(initialTab === 'forgot' ? 'forgot_password' : initialTab);
    }
  }, [initialTab, mode]);

  // 启动时解析 URL query ?auth_error=... 并清理该参数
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

  // 弹窗模式下 ESC 关闭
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

  // 邮箱验证倒计时
  useEffect(() => {
    if (verifyCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setVerifyCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [verifyCooldown]);

  // 找回密码倒计时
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
        // 已处于目标页时仅清理 ?redirect= 避免残留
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

  // 发送邮箱验证码（支持注册后重发 & 未验证账号跳转发码）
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

  // 1. 登录提交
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

  // 2. 注册提交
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
        // 兜底：若无 user 也切回登录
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

  // 3. 校验邮箱验证码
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

  // 4. 找回密码 Step 1：发送重置码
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

  // 4. 找回密码 Step 2：提交新密码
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

  const anyOAuthDisabled = !authConfig.githubOAuthEnabled || !authConfig.googleOAuthEnabled;

  const renderOAuthSection = () => (
    <div className="mt-5 space-y-3">
      <div className="relative flex items-center justify-center">
        <div className="h-px w-full bg-[var(--border-subtle)]" />
        <span className="absolute bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-muted)]">
          或使用第三方账号继续
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          disabled={!authConfig.githubOAuthEnabled || isBusy}
          onClick={() => handleOAuthClick('github')}
          title={
            authConfig.githubOAuthEnabled
              ? '使用 GitHub 账号登录'
              : '管理员尚未在 /admin 配置 GitHub OAuth 凭据'
          }
          className={cn(
            'inline-flex h-9.5 items-center justify-center gap-2 rounded-lg border px-3 text-[12.5px] font-medium transition-colors',
            authConfig.githubOAuthEnabled
              ? 'border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] cursor-pointer'
              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-muted)] opacity-60 cursor-not-allowed',
          )}
        >
          <GitHubIcon className="h-4 w-4 shrink-0" />
          <span>GitHub</span>
        </button>

        <button
          type="button"
          disabled={!authConfig.googleOAuthEnabled || isBusy}
          onClick={() => handleOAuthClick('google')}
          title={
            authConfig.googleOAuthEnabled
              ? '使用 Google 账号登录'
              : '管理员尚未在 /admin 配置 Google OAuth 凭据'
          }
          className={cn(
            'inline-flex h-9.5 items-center justify-center gap-2 rounded-lg border px-3 text-[12.5px] font-medium transition-colors',
            authConfig.googleOAuthEnabled
              ? 'border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] cursor-pointer'
              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-muted)] opacity-60 cursor-not-allowed',
          )}
        >
          <GoogleIcon className="h-4 w-4 shrink-0" />
          <span>Google</span>
        </button>
      </div>

      {anyOAuthDisabled && (
        <p className="text-center text-[11px] text-[var(--text-muted)]">
          {!authConfig.githubOAuthEnabled && !authConfig.googleOAuthEnabled
            ? '管理员尚未在 '
            : '部分第三方渠道尚未在 '}
          <a
            href="/admin"
            className="font-medium text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
          >
            /admin
          </a>{' '}
          配置 OAuth 凭据
        </p>
      )}
    </div>
  );

  const authCard = (
    <div
      className={cn(
        'w-full max-w-[420px] overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl',
        mode === 'modal' && 'max-h-[92vh] overflow-y-auto',
      )}
    >
      {/* 卡片顶栏 */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <SnapBuildBrandMark className="h-7 w-7 rounded-lg" />
          <div className="min-w-0">
            <h1 className="text-[14.5px] font-semibold tracking-tight text-[var(--text-primary)]">
              {view === 'login' && '登录 SnapBuild'}
              {view === 'register' && '创建 SnapBuild 账号'}
              {view === 'verify_email' && '验证你的电子邮箱'}
              {view === 'forgot_password' && '找回登录密码'}
            </h1>
            <p className="truncate text-[11.5px] text-[var(--text-muted)]">
              {view === 'login' && '使用邮箱、用户名或第三方账号进入工作台'}
              {view === 'register' && '注册后同步管理你的会话、代码快照与分享'}
              {view === 'verify_email' && '输入 6 位验证码完成账号激活'}
              {view === 'forgot_password' &&
                (forgotStep === 1 ? '通过注册邮箱获取 6 位安全重置码' : '输入重置码并设置新密码')}
            </p>
          </div>
        </div>

        {mode === 'modal' && onClose && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="关闭登录弹窗"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="p-5 sm:p-6">
        {/* 登录/注册顶部模式切换（仅在 login / register 展示） */}
        {(view === 'login' || view === 'register') && (
          <div className="mb-5 grid grid-cols-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
            <button
              type="button"
              onClick={() => {
                setView('login');
                setRegError(null);
              }}
              className={cn(
                'h-8 rounded-md text-[12.5px] font-medium transition-colors cursor-pointer',
                view === 'login'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                  : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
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
                'h-8 rounded-md text-[12.5px] font-medium transition-colors cursor-pointer',
                view === 'register'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                  : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
              )}
            >
              注册账号
            </button>
          </div>
        )}

        {/* 延迟动作登录引导提示条 */}
        {resolvedHint && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] px-3 py-2 text-[12px] font-medium text-[var(--accent-focus)]">
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span className="leading-snug">{resolvedHint}</span>
          </div>
        )}

        {/* 全局封禁通知条 */}
        {bannedNotice && (
          <div className="mb-4 flex items-start justify-between gap-2.5 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2.5 text-[12px] text-[var(--status-danger)]">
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
          <div className="mb-4 flex items-start justify-between gap-2.5 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2.5 text-[12px] text-[var(--status-danger)]">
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
            <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-login-account"
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  邮箱或用户名
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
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
                    className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-9 pr-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none transition-shadow"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="auth-login-password"
                    className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                    className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    忘记密码？
                  </button>
                </div>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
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
                    className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-9 pr-10 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none transition-shadow"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPwd((prev) => !prev)}
                    aria-label={showLoginPwd ? '隐藏密码' : '显示密码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {showLoginPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {loginError && (
                <div className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] p-3 text-[12px] text-[var(--status-danger)] space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="leading-relaxed">{loginError}</span>
                  </div>
                  {unverifiedAccountHint && (
                    <button
                      type="button"
                      onClick={() => switchToVerifyFlow(unverifiedAccountHint, true)}
                      className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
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
                className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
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

            <div className="mt-5 border-t border-[var(--border-subtle)] pt-3.5 text-center text-[12px] text-[var(--text-muted)]">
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
                    className="font-medium text-[var(--text-primary)] hover:underline underline-offset-2 cursor-pointer"
                  >
                    立即注册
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
              <div className="space-y-4 py-4 text-center">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                  <UserPlus className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    当前已暂停新用户注册
                  </h2>
                  <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                    管理员已在站点安全策略中关闭自主注册。如需开通账号，请联系站点管理员或在{' '}
                    <a
                      href="/admin"
                      className="font-medium text-[var(--text-primary)] underline underline-offset-2"
                    >
                      /admin
                    </a>{' '}
                    重新启用注册开关。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setView('login')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-4 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>返回登录</span>
                </button>
              </div>
            ) : (
              <>
                <form onSubmit={(e) => void handleRegisterSubmit(e)} className="space-y-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="auth-reg-email"
                      className="text-[12px] font-medium text-[var(--text-secondary)]"
                    >
                      电子邮箱 <span className="text-[var(--status-danger)]">*</span>
                    </label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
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
                        className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-9 pr-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="auth-reg-password"
                        className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                          className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowRegPwd((prev) => !prev)}
                          aria-label={showRegPwd ? '隐藏密码' : '显示密码'}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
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
                        className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                        className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="auth-reg-display-name"
                        className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                        className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="auth-reg-username"
                        className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                        className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                      />
                    </div>
                  </div>

                  {authConfig.requireEmailVerification && (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      提交后将向该邮箱发送 6 位数字验证码以完成账号激活。
                    </p>
                  )}

                  {regError && (
                    <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="leading-relaxed">{regError}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={regSubmitting}
                    className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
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
              className="inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回登录</span>
            </button>

            <div className="space-y-1.5">
              <label
                htmlFor="auth-verify-email"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                  className="h-9.5 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                />
                <button
                  type="button"
                  disabled={verifySending || verifyCooldown > 0 || !EMAIL_REGEX.test(verifyEmailAddr.trim())}
                  onClick={() => void requestVerificationCode(verifyEmailAddr)}
                  className="inline-flex h-9.5 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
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
                className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                className="h-11 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-4 text-center font-mono text-[18px] font-semibold tracking-[0.4em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/50 focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none tabular-nums"
              />
            </div>

            {verifyError && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="leading-relaxed">{verifyError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={verifySubmitting || verifyCode.length !== 6}
              className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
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
                className="inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回登录</span>
              </button>

              <div className="flex items-center gap-1.5 text-[11px] font-medium">
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5',
                    forgotStep === 1
                      ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                  )}
                >
                  1. 发送重置码
                </span>
                <span className="text-[var(--text-muted)]">/</span>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5',
                    forgotStep === 2
                      ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                  )}
                >
                  2. 重设密码
                </span>
              </div>
            </div>

            {forgotStep === 1 ? (
              <form onSubmit={(e) => void handleForgotSendCode(e)} className="space-y-3.5">
                <div className="space-y-1.5">
                  <label
                    htmlFor="auth-forgot-email"
                    className="text-[12px] font-medium text-[var(--text-secondary)]"
                  >
                    注册邮箱
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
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
                      className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-9 pr-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                    />
                  </div>
                </div>

                {forgotError && (
                  <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="leading-relaxed">{forgotError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={forgotSending}
                  className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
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
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px]">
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
                      {resetCooldown > 0 ? `${resetCooldown}s 重发` : '重新发送'}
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
                    className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                    className="h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-center font-mono text-[16px] font-semibold tracking-[0.35em] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/50 focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none tabular-nums"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="auth-reset-new-pwd"
                    className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                      className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetPwd((prev) => !prev)}
                      aria-label={showResetPwd ? '隐藏密码' : '显示密码'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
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
                    className="text-[12px] font-medium text-[var(--text-secondary)]"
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
                    className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                  />
                </div>

                {forgotError && (
                  <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="leading-relaxed">{forgotError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={resetSubmitting}
                  className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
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
    </div>
  );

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
        className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      >
        {authCard}
      </div>
    );
  }

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 极简门禁顶栏 */}
      <header className="relative z-10 flex h-13 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 px-4 backdrop-blur-md sm:px-6 select-none">
        <a href="/" className="flex items-center gap-2 hover:opacity-90 transition-opacity">
          <SnapBuildBrandMark className="h-6 w-6" />
          <span className="text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
            SnapBuild
          </span>
          <span className="hidden sm:inline rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
            Workspace
          </span>
        </a>

        <div className="flex items-center gap-2">
          <a
            href="/admin"
            className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
          >
            <Shield className="h-3.5 w-3.5" />
            <span>管理后台</span>
          </a>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            aria-label={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            className="flex h-7.5 w-7.5 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      {/* 居中认证舞台 */}
      <main className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8 stage-dot-grid">
        <div className="relative z-10 flex w-full flex-col items-center">
          {redirectPath && (
            <div className="mb-3 flex w-full max-w-[420px] items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-3.5 py-2 text-[12px] text-[var(--text-secondary)] shadow-xs">
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span className="truncate">
                登录成功后将自动返回 <code className="font-mono text-[var(--text-primary)]">{redirectPath}</code>
              </span>
            </div>
          )}

          {authCard}

          <p className="mt-5 text-center text-[11.5px] text-[var(--text-muted)]">
            离线隔离沙箱实时预览 · 多版本快照与安全账号隔离
          </p>
        </div>
      </main>
    </div>
  );
}

export default AuthGatePage;
