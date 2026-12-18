import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Link2,
  Loader2,
  Lock,
  Unlink,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  OAuthAccountItem,
  OAuthProviderId,
  PublicAuthConfig,
} from '@snapbuild/shared';
import { authApi } from '../../lib/authApi';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import { formatDateTime, formatProviderName } from '../auth/authHelpers';
import { GitHubIcon, GoogleIcon } from '../auth/OAuthIcons';

interface ProfileOAuthSectionProps {
  user: AuthUser;
  oauthAccounts: OAuthAccountItem[];
  authConfig: PublicAuthConfig;
  oauthErrorBanner: string | null;
  onDismissErrorBanner: () => void;
  onOAuthAccountsUpdated: (accounts: OAuthAccountItem[]) => void;
  onNavigateSecurity: () => void;
}

const PROVIDERS: Array<{
  id: OAuthProviderId;
  name: string;
  description: string;
  icon: typeof GitHubIcon;
}> = [
  {
    id: 'github',
    name: 'GitHub',
    description: '使用 GitHub 开发者账号快捷登录 SnapBuild 工作台',
    icon: GitHubIcon,
  },
  {
    id: 'google',
    name: 'Google',
    description: '使用 Google 账号安全登录并同步你的工作区',
    icon: GoogleIcon,
  },
];

export function ProfileOAuthSection({
  user,
  oauthAccounts,
  authConfig,
  oauthErrorBanner,
  onDismissErrorBanner,
  onOAuthAccountsUpdated,
  onNavigateSecurity,
}: ProfileOAuthSectionProps) {
  const handleAuthError = useAuthStore((s) => s.handleAuthError);
  const [unlinkingProvider, setUnlinkingProvider] = useState<OAuthProviderId | null>(null);
  const [confirmUnlinkProvider, setConfirmUnlinkProvider] = useState<OAuthProviderId | null>(null);

  // 无本地密码且仅剩 1 个绑定时，禁止解绑防止账号锁死
  const isLastLoginMethod = !user.hasPassword && oauthAccounts.length <= 1;

  const handleLink = (provider: OAuthProviderId) => {
    window.location.href = authApi.getOAuthStartUrl(provider, 'link', '/profile');
  };

  const handleUnlink = async (provider: OAuthProviderId) => {
    if (isLastLoginMethod || unlinkingProvider) return;
    setUnlinkingProvider(provider);
    try {
      const res = await authApi.unlinkOAuthAccount(provider);
      onOAuthAccountsUpdated(res.oauthAccounts);
      setConfirmUnlinkProvider(null);
      toast.success(`已解除 ${formatProviderName(provider)} 账号绑定`);
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error(
        `解绑 ${formatProviderName(provider)} 失败`,
        err instanceof Error ? err.message : '请稍后重试',
      );
    } finally {
      setUnlinkingProvider(null);
    }
  };

  return (
    <div className="space-y-5">
      {oauthErrorBanner && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-4 py-3 text-[12.5px] text-[var(--status-danger)]">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="leading-relaxed">{oauthErrorBanner}</span>
          </div>
          <button
            type="button"
            onClick={onDismissErrorBanner}
            aria-label="关闭错误提示"
            className="rounded p-0.5 opacity-75 hover:opacity-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {isLastLoginMethod && oauthAccounts.length > 0 && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-4 py-3 text-[12px] text-[var(--text-primary)] sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" />
            <span className="leading-relaxed">
              当前账号尚未设置本地密码且仅绑定了 1 个第三方登录方式，解绑按钮已自动锁定以防无法登录。请先设置本地密码后再解绑。
            </span>
          </div>
          <button
            type="button"
            onClick={onNavigateSecurity}
            className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            去设置密码
          </button>
        </div>
      )}

      <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">第三方账号绑定</h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            绑定 GitHub 或 Google 后，可直接使用对应账号一键登录当前 SnapBuild 账户。
          </p>
        </div>

        <div className="divide-y divide-[var(--border-subtle)]">
          {PROVIDERS.map((provider) => {
            const Icon = provider.icon;
            const linked = oauthAccounts.find((a) => a.provider === provider.id) ?? null;
            const enabled =
              provider.id === 'github'
                ? authConfig.githubOAuthEnabled
                : authConfig.googleOAuthEnabled;
            const isUnlinking = unlinkingProvider === provider.id;
            const isConfirming = confirmUnlinkProvider === provider.id;

            return (
              <div
                key={provider.id}
                className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {provider.name}
                      </span>
                      {linked ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>已绑定</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                          未绑定
                        </span>
                      )}
                    </div>

                    {linked ? (
                      <div className="space-y-0.5 text-[12px] text-[var(--text-secondary)]">
                        <div className="truncate">
                          {linked.providerUsername ? (
                            <span className="font-mono text-[var(--text-primary)]">
                              @{linked.providerUsername}
                            </span>
                          ) : null}
                          {linked.providerUsername && linked.providerEmail ? ' · ' : ''}
                          {linked.providerEmail || (!linked.providerUsername ? '已授权关联' : '')}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          绑定于 {formatDateTime(linked.createdAt)}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-0.5">
                        <p className="text-[12px] text-[var(--text-secondary)]">
                          {provider.description}
                        </p>
                        {!enabled && (
                          <p className="text-[11px] text-[var(--text-muted)]">
                            管理员尚未在{' '}
                            <a
                              href="/admin"
                              className="font-medium text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
                            >
                              /admin
                            </a>{' '}
                            配置 {provider.name} OAuth 凭据
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {linked ? (
                    isConfirming ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isUnlinking}
                          onClick={() => setConfirmUnlinkProvider(null)}
                          className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={isUnlinking || isLastLoginMethod}
                          onClick={() => void handleUnlink(provider.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--status-danger)] px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          {isUnlinking && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>确认解绑</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={isLastLoginMethod || Boolean(unlinkingProvider)}
                        onClick={() => setConfirmUnlinkProvider(provider.id)}
                        title={
                          isLastLoginMethod
                            ? '请先在「安全与登录设备」中设置本地密码后再解绑'
                            : `解除 ${provider.name} 账号绑定`
                        }
                        className={cn(
                          'inline-flex h-8.5 items-center gap-1.5 rounded-lg border px-3 text-[12px] font-medium transition-colors',
                          isLastLoginMethod
                            ? 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)] opacity-60 cursor-not-allowed'
                            : 'border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--status-danger)]/45 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] cursor-pointer',
                        )}
                      >
                        <Unlink className="h-3.5 w-3.5" />
                        <span>解除绑定</span>
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      disabled={!enabled}
                      onClick={() => handleLink(provider.id)}
                      className={cn(
                        'inline-flex h-8.5 items-center gap-1.5 rounded-lg px-3.5 text-[12px] font-medium transition-colors',
                        enabled
                          ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)] opacity-60 cursor-not-allowed',
                      )}
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>立即绑定</span>
                      {enabled && <ExternalLink className="h-3 w-3 opacity-80" />}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
