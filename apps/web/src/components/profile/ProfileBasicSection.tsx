import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Loader2,
  Mail,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
} from 'lucide-react';
import type { AuthUser } from '@snapbuild/shared';
import { authApi } from '../../lib/authApi';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import { USERNAME_REGEX } from '../auth/authHelpers';
import { DevCodePreviewBanner } from '../auth/DevCodePreviewBanner';
import { UserAvatar } from '../auth/UserAvatar';

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_DISPLAY_NAME_LENGTH = 60;
const MAX_BIO_LENGTH = 300;

interface ProfileBasicSectionProps {
  user: AuthUser;
  onUserUpdated: (user: AuthUser) => void;
}

export function ProfileBasicSection({ user, onUserUpdated }: ProfileBasicSectionProps) {
  const handleAuthError = useAuthStore((s) => s.handleAuthError);

  // 头像上传与删除
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarDeleting, setAvatarDeleting] = useState(false);

  // 基础资料表单
  const [displayName, setDisplayName] = useState(user.displayName);
  const [username, setUsername] = useState(user.username ?? '');
  const [bio, setBio] = useState(user.bio ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  // 邮箱内联验证状态
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyDevCode, setVerifyDevCode] = useState<string | null>(null);
  const [verifyCooldown, setVerifyCooldown] = useState(0);
  const [verifySending, setVerifySending] = useState(false);
  const [verifySubmitting, setVerifySubmitting] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const verifyCodeRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDisplayName(user.displayName);
    setUsername(user.username ?? '');
    setBio(user.bio ?? '');
  }, [user.displayName, user.username, user.bio]);

  useEffect(() => {
    if (verifyCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setVerifyCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [verifyCooldown]);

  const trimmedName = displayName.trim();
  const normalizedUsername = username.trim().toLowerCase();
  const trimmedBio = bio.trim();

  const usernameInvalid =
    normalizedUsername.length > 0 && !USERNAME_REGEX.test(normalizedUsername);

  const hasChanges =
    trimmedName !== user.displayName ||
    (normalizedUsername || null) !== (user.username ?? null) ||
    trimmedBio !== (user.bio ?? '');

  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!ALLOWED_AVATAR_TYPES.has(file.type)) {
      toast.warning('不支持的图片格式', '请选择 PNG、JPEG、GIF 或 WebP 格式的图片');
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      toast.warning('图片体积过大', '头像文件大小不能超过 2 MB');
      return;
    }

    setAvatarUploading(true);
    try {
      const res = await authApi.uploadAvatar(file);
      onUserUpdated(res.user);
      toast.success('头像已更新');
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error('上传头像失败', err instanceof Error ? err.message : '请稍后重试');
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleDeleteAvatar = async () => {
    if (!user.avatarUrl || avatarDeleting) return;
    setAvatarDeleting(true);
    try {
      const res = await authApi.deleteAvatar();
      onUserUpdated(res.user);
      toast.success('已恢复默认头像');
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error('恢复默认头像失败', err instanceof Error ? err.message : '请稍后重试');
    } finally {
      setAvatarDeleting(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);

    if (!trimmedName) {
      setProfileError('昵称不能为空');
      return;
    }
    if (trimmedName.length > MAX_DISPLAY_NAME_LENGTH) {
      setProfileError(`昵称长度不能超过 ${MAX_DISPLAY_NAME_LENGTH} 个字符`);
      return;
    }
    if (usernameInvalid) {
      setProfileError('用户名需为 3~32 位小写字母或数字开头与结尾，中间支持连字符 (-) 或下划线 (_)');
      return;
    }
    if (trimmedBio.length > MAX_BIO_LENGTH) {
      setProfileError(`个人简介不能超过 ${MAX_BIO_LENGTH} 个字符`);
      return;
    }

    setSavingProfile(true);
    try {
      const res = await authApi.updateProfile({
        displayName: trimmedName,
        username: normalizedUsername ? normalizedUsername : null,
        bio: trimmedBio,
      });
      onUserUpdated(res.user);
      toast.success('个人资料已保存');
    } catch (err) {
      if (handleAuthError(err)) return;
      setProfileError(err instanceof Error ? err.message : '保存个人资料失败');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSendVerifyCode = async () => {
    if (!user.email || verifySending || verifyCooldown > 0) return;
    setVerifySending(true);
    setVerifyError(null);
    try {
      const res = await authApi.sendVerificationCode({ email: user.email });
      setVerifyOpen(true);
      setVerifyCooldown(res.cooldownSeconds > 0 ? res.cooldownSeconds : 60);
      setVerifyDevCode(res.devPreviewCode ?? null);
      toast.info(
        '验证码已发送',
        res.devPreviewCode
          ? '本机预览模式已直接展示验证码，可一键填入'
          : res.message || `已向 ${user.email} 发送 6 位验证码`,
      );
    } catch (err) {
      if (handleAuthError(err)) return;
      setVerifyError(err instanceof Error ? err.message : '发送验证码失败');
    } finally {
      setVerifySending(false);
    }
  };

  const handleVerifyEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user.email) return;
    setVerifyError(null);
    const digits = verifyCode.replace(/\D/g, '').slice(0, 6);
    if (digits.length !== 6) {
      setVerifyError('请输入完整的 6 位数字验证码');
      return;
    }
    setVerifySubmitting(true);
    try {
      const res = await authApi.verifyEmail({ email: user.email, code: digits });
      onUserUpdated(res.user);
      setVerifyOpen(false);
      setVerifyCode('');
      setVerifyDevCode(null);
      toast.success('邮箱验证成功');
    } catch (err) {
      if (handleAuthError(err)) return;
      setVerifyError(err instanceof Error ? err.message : '验证码无效或已过期');
    } finally {
      setVerifySubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* 头像卡片 */}
      <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="relative">
              <UserAvatar
                avatarUrl={user.avatarUrl}
                displayName={user.displayName}
                email={user.email}
                seed={user.id}
                size="xl"
              />
              {avatarUploading && (
                <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </div>
              )}
            </div>

            <div className="space-y-1">
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">账号头像</h2>
              <p className="text-[12px] text-[var(--text-secondary)]">
                支持 PNG、JPEG、GIF、WebP 格式，大小不超过 2 MB。
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                未上传自定义头像时将自动展示首字母渐变徽章。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={(e) => void handleAvatarFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={avatarUploading || avatarDeleting}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {avatarUploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Camera className="h-3.5 w-3.5" />
              )}
              <span>{user.avatarUrl ? '更换头像' : '上传头像'}</span>
            </button>

            {user.avatarUrl && (
              <button
                type="button"
                disabled={avatarUploading || avatarDeleting}
                onClick={() => void handleDeleteAvatar()}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 text-[12px] text-[var(--text-secondary)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {avatarDeleting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>恢复默认</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* 基础资料表单 */}
      <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">基础资料</h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            这些信息会展示在工作台顶栏与你的账号卡片中。
          </p>
        </div>

        <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4 p-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="profile-display-name"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                昵称 <span className="text-[var(--status-danger)]">*</span>
              </label>
              <input
                id="profile-display-name"
                type="text"
                maxLength={MAX_DISPLAY_NAME_LENGTH}
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  if (profileError) setProfileError(null);
                }}
                placeholder="输入你的展示昵称"
                className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="profile-username"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                用户名
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[12.5px] text-[var(--text-muted)]">
                  @
                </span>
                <input
                  id="profile-username"
                  type="text"
                  maxLength={32}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value.toLowerCase());
                    if (profileError) setProfileError(null);
                  }}
                  placeholder="your_handle"
                  className={cn(
                    'h-9.5 w-full rounded-lg border bg-[var(--bg-canvas)] pl-7 pr-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:ring-2 outline-none',
                    usernameInvalid
                      ? 'border-[var(--status-danger)] focus:border-[var(--status-danger)] focus:ring-[var(--status-danger-soft)]'
                      : 'border-[var(--border-default)] focus:border-[var(--accent-focus)] focus:ring-[var(--accent-soft)]',
                  )}
                />
              </div>
              <p
                className={cn(
                  'text-[11px]',
                  usernameInvalid ? 'text-[var(--status-danger)]' : 'text-[var(--text-muted)]',
                )}
              >
                3~32 位小写字母、数字、连字符 (-) 或下划线 (_)，可用于登录。
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="profile-bio"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                个人简介
              </label>
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {bio.length} / {MAX_BIO_LENGTH}
              </span>
            </div>
            <textarea
              id="profile-bio"
              rows={3}
              maxLength={MAX_BIO_LENGTH}
              value={bio}
              onChange={(e) => {
                setBio(e.target.value);
                if (profileError) setProfileError(null);
              }}
              placeholder="一句话介绍你的技术方向或常用项目类型…"
              className="w-full resize-none rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
            />
          </div>

          {profileError && (
            <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{profileError}</span>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3.5">
            <span className="text-[11.5px] text-[var(--text-muted)]">
              {hasChanges ? '有未保存的资料变更' : '所有资料已是最新状态'}
            </span>
            <button
              type="submit"
              disabled={!hasChanges || savingProfile || usernameInvalid || !trimmedName}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {savingProfile ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>保存资料</span>
            </button>
          </div>
        </form>
      </section>

      {/* 邮箱与验证状态卡片 */}
      <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">电子邮箱与验证</h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            已验证邮箱可用于登录、找回密码以及接收重要安全通知。
          </p>
        </div>

        <div className="space-y-3.5 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
                <Mail className="h-4 w-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                    {user.email || '未绑定电子邮箱'}
                  </span>
                  {user.email &&
                    (user.emailVerified ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-success)]">
                        <CheckCircle2 className="h-3 w-3" />
                        <span>已验证</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warning)]">
                        <ShieldAlert className="h-3 w-3" />
                        <span>待验证</span>
                      </span>
                    ))}
                </div>
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  {!user.email
                    ? '当前通过第三方账号登录且未提供邮箱。'
                    : user.emailVerified
                      ? '该邮箱已完成所有权验证，可正常用于找回密码。'
                      : '完成邮箱验证可保障账号安全并解锁找回密码与资产认领能力。'}
                </p>
              </div>
            </div>

            {user.email && !user.emailVerified && (
              <button
                type="button"
                disabled={verifySending || verifyCooldown > 0}
                onClick={() => void handleSendVerifyCode()}
                className="inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
              >
                {verifySending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>{verifyCooldown > 0 ? `重新发送 (${verifyCooldown}s)` : '发送验证码'}</span>
              </button>
            )}
          </div>

          {user.email && !user.emailVerified && (verifyOpen || verifyDevCode || verifyError) && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
              {verifyDevCode && (
                <DevCodePreviewBanner
                  code={verifyDevCode}
                  onFill={(code) => {
                    setVerifyCode(code);
                    setVerifyError(null);
                    verifyCodeRef.current?.focus();
                  }}
                />
              )}

              <form
                onSubmit={(e) => void handleVerifyEmailSubmit(e)}
                className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
              >
                <input
                  ref={verifyCodeRef}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={verifyCode}
                  onChange={(e) => {
                    setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (verifyError) setVerifyError(null);
                  }}
                  placeholder="输入 6 位数字验证码"
                  className="h-9.5 w-full sm:w-52 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-center font-mono text-[14px] font-semibold tracking-[0.3em] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[12px] placeholder:font-normal placeholder:tracking-normal placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none tabular-nums"
                />
                <button
                  type="submit"
                  disabled={verifySubmitting || verifyCode.length !== 6}
                  className="inline-flex h-9.5 items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {verifySubmitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  <span>验证邮箱</span>
                </button>
              </form>

              {verifyError && (
                <div className="flex items-start gap-2 text-[12px] text-[var(--status-danger)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{verifyError}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
