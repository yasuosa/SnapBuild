import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Laptop,
  Loader2,
  LogOut,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import type { AuthUser, UserSessionDeviceItem } from '@snapbuild/shared';
import { authApi } from '../../lib/authApi';
import { formatRelativeTime } from '../../lib/time';
import { useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import { formatDateTime } from '../auth/authHelpers';

interface ProfileSecuritySectionProps {
  user: AuthUser;
  onUserUpdated: (user: AuthUser) => void;
}

function getDeviceIcon(item: UserSessionDeviceItem) {
  const combined = `${item.deviceLabel} ${item.userAgent}`.toLowerCase();
  if (/iphone|android|mobile|ipad|ios/.test(combined)) {
    return Smartphone;
  }
  if (/mac|windows|linux|desktop|chrome|firefox|edge|safari/.test(combined)) {
    return Monitor;
  }
  return Laptop;
}

export function ProfileSecuritySection({ user, onUserUpdated }: ProfileSecuritySectionProps) {
  const handleAuthError = useAuthStore((s) => s.handleAuthError);

  // 修改/设置密码状态
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [pwdSubmitting, setPwdSubmitting] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);

  // 活跃登录设备状态
  const [sessions, setSessions] = useState<UserSessionDeviceItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const res = await authApi.listProfileSessions();
      const sorted = [...res.sessions].sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        return b.lastActiveAt - a.lastActiveAt;
      });
      setSessions(sorted);
    } catch (err) {
      if (handleAuthError(err)) return;
      setSessionsError(err instanceof Error ? err.message : '加载登录设备列表失败');
    } finally {
      setSessionsLoading(false);
    }
  }, [handleAuthError]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError(null);

    if (user.hasPassword && !currentPassword) {
      setPwdError('请输入当前密码');
      return;
    }
    if (newPassword.length < 8) {
      setPwdError('新密码长度至少为 8 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError('两次输入的新密码不一致');
      return;
    }
    if (user.hasPassword && newPassword === currentPassword) {
      setPwdError('新密码不能与当前密码相同');
      return;
    }

    setPwdSubmitting(true);
    try {
      const res = await authApi.changePassword({
        ...(user.hasPassword ? { currentPassword } : {}),
        newPassword,
      });
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success(
        user.hasPassword ? '登录密码已更新' : '本地密码设置成功',
        res.revokedOtherSessions > 0
          ? `已同步下线其他 ${res.revokedOtherSessions} 台登录设备`
          : undefined,
      );
      if (res.revokedOtherSessions > 0) {
        void loadSessions();
      }
    } catch (err) {
      if (handleAuthError(err)) return;
      setPwdError(err instanceof Error ? err.message : '更新密码失败');
    } finally {
      setPwdSubmitting(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    if (revokingId || revokingOthers) return;
    setRevokingId(sessionId);
    try {
      await authApi.revokeProfileSession(sessionId);
      setSessions((prev) => prev.filter((item) => item.id !== sessionId));
      toast.success('已下线该登录设备');
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error('下线设备失败', err instanceof Error ? err.message : '请稍后重试');
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeOthers = async () => {
    if (revokingOthers || revokingId) return;
    setRevokingOthers(true);
    try {
      const res = await authApi.revokeOtherProfileSessions();
      setSessions((prev) => prev.filter((item) => item.isCurrent));
      const count = res?.revokedCount;
      toast.success(
        '已退出其他全部设备',
        typeof count === 'number' && count > 0 ? `共下线 ${count} 台其他设备` : undefined,
      );
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error('批量退出失败', err instanceof Error ? err.message : '请稍后重试');
    } finally {
      setRevokingOthers(false);
    }
  };

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <div className="space-y-5">
      {/* 修改 / 首次设置本地密码卡片 */}
      <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
            {user.hasPassword ? '修改登录密码' : '设置本地登录密码'}
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            {user.hasPassword
              ? '定期更新高强度密码可提升账号安全性，修改后其他设备会自动下线。'
              : '为账号设置本地密码后也可通过邮箱密码登录。'}
          </p>
        </div>

        <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-4 p-5">
          {!user.hasPassword && (
            <div className="flex items-start gap-2.5 rounded-lg border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)]">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
              <span className="leading-relaxed">
                当前账号通过第三方 OAuth 创建，尚未设置本地密码。为账号设置本地密码后也可通过邮箱密码登录，并可安全解除第三方绑定。
              </span>
            </div>
          )}

          {user.hasPassword && (
            <div className="space-y-1.5">
              <label
                htmlFor="profile-current-password"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                当前密码
              </label>
              <input
                id="profile-current-password"
                type={showPwd ? 'text' : 'password'}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (pwdError) setPwdError(null);
                }}
                placeholder="请输入当前登录密码"
                className="h-9.5 w-full max-w-md rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
              />
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="profile-new-password"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                新密码（至少 8 位）
              </label>
              <div className="relative">
                <input
                  id="profile-new-password"
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (pwdError) setPwdError(null);
                  }}
                  placeholder="输入新密码"
                  className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((prev) => !prev)}
                  aria-label={showPwd ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showPwd ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="profile-confirm-password"
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                确认新密码
              </label>
              <input
                id="profile-confirm-password"
                type={showPwd ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (pwdError) setPwdError(null);
                }}
                placeholder="再次输入新密码"
                className="h-9.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:ring-2 focus:ring-[var(--accent-soft)] outline-none"
              />
            </div>
          </div>

          {pwdError && (
            <div className="flex items-start gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{pwdError}</span>
            </div>
          )}

          <div className="flex items-center justify-end border-t border-[var(--border-subtle)] pt-3.5">
            <button
              type="submit"
              disabled={pwdSubmitting}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {pwdSubmitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <KeyRound className="h-3.5 w-3.5" />
              )}
              <span>{user.hasPassword ? '更新密码' : '保存本地密码'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* 活跃登录设备列表 */}
      <section className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">活跃登录设备</h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
              管理当前账号在各浏览器与终端的登录会话，发现异常可立即下线。
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={sessionsLoading}
              onClick={() => void loadSessions()}
              title="刷新设备列表"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${sessionsLoading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">刷新</span>
            </button>

            <button
              type="button"
              disabled={otherSessionsCount === 0 || revokingOthers || Boolean(revokingId)}
              onClick={() => void handleRevokeOthers()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--status-danger)]/45 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {revokingOthers ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="h-3.5 w-3.5" />
              )}
              <span>退出其他全部设备</span>
            </button>
          </div>
        </div>

        <div className="divide-y divide-[var(--border-subtle)]">
          {sessionsLoading && sessions.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[12.5px] text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
              <span>正在读取活跃登录设备…</span>
            </div>
          ) : sessionsError ? (
            <div className="flex items-center justify-between gap-3 px-5 py-4 text-[12.5px] text-[var(--status-danger)]">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{sessionsError}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadSessions()}
                className="rounded-md border border-[var(--border-default)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                重试
              </button>
            </div>
          ) : sessions.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
              暂无活跃登录设备记录
            </div>
          ) : (
            sessions.map((item) => {
              const DeviceIcon = getDeviceIcon(item);
              const isRevoking = revokingId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
                      <DeviceIcon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {item.deviceLabel || '未知设备'}
                        </span>
                        {item.isCurrent && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                            <ShieldCheck className="h-3 w-3" />
                            <span>当前设备</span>
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-muted)]">
                        <span className="font-mono">IP：{item.ipPreview || '隐藏'}</span>
                        <span title={`最后活跃：${formatDateTime(item.lastActiveAt)}`}>
                          活跃于 {formatRelativeTime(item.lastActiveAt)}
                        </span>
                        <span title={`登录时间：${formatDateTime(item.createdAt)}`}>
                          登录于 {formatDateTime(item.createdAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {!item.isCurrent && (
                    <button
                      type="button"
                      disabled={isRevoking || revokingOthers}
                      onClick={() => void handleRevokeSession(item.id)}
                      className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12px] text-[var(--text-secondary)] hover:border-[var(--status-danger)]/45 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      {isRevoking ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LogOut className="h-3.5 w-3.5" />
                      )}
                      <span>下线</span>
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
