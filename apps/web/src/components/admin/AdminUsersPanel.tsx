import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  UserCheck,
  UserCog,
  X,
} from 'lucide-react';
import type { AdminUserItem, OAuthProviderId, UserRole, UserStatus } from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatRelativeTime } from '../../lib/time';
import { toast } from '../../stores/useToastStore';
import { formatDateTime, formatShortDateTime } from './adminFormat';

interface AdminUsersPanelProps {
  onUnauthorized: () => void;
}

const STATUS_TABS: Array<{ id: '' | UserStatus; label: string }> = [
  { id: '', label: '全部' },
  { id: 'active', label: '正常' },
  { id: 'banned', label: '已封禁' },
];

const ROLE_OPTIONS: Array<{ id: '' | UserRole; label: string }> = [
  { id: '', label: '全部角色' },
  { id: 'user', label: '普通用户' },
  { id: 'admin', label: '管理员' },
];

const PAGE_SIZE = 15;

const AVATAR_TONES = [
  'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/25',
  'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
  'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/25',
  'bg-violet-500/15 text-violet-600 dark:text-violet-400 border-violet-500/25',
  'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/25',
  'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border-cyan-500/25',
];

function isAdminUnauthorized(err: unknown): boolean {
  return (
    err instanceof ApiClientError &&
    (err.status === 401 || err.code === 'ADMIN_UNAUTHORIZED')
  );
}

function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function getUserInitial(user: AdminUserItem): string {
  const source = (user.displayName || user.username || user.email || '?').trim();
  return source ? source[0].toUpperCase() : '?';
}

function UserAvatar({ user }: { user: AdminUserItem }) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [user.avatarUrl]);

  if (user.avatarUrl && !imgFailed) {
    return (
      <img
        src={user.avatarUrl}
        alt={user.displayName}
        onError={() => setImgFailed(true)}
        className="h-8.5 w-8.5 shrink-0 rounded-full border border-[var(--border-subtle)] object-cover bg-[var(--bg-canvas)]"
      />
    );
  }

  return (
    <span
      className={cn(
        'flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full border text-[12.5px] font-semibold select-none',
        getAvatarTone(user.id),
      )}
    >
      {getUserInitial(user)}
    </span>
  );
}

function RoleBadge({ role }: { role: UserRole }) {
  if (role === 'admin') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium leading-none text-[var(--accent-focus)]">
        <ShieldCheck className="h-3 w-3" />
        <span>管理员</span>
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium leading-none text-[var(--text-secondary)]">
      普通用户
    </span>
  );
}

function UserStatusBadge({ user }: { user: AdminUserItem }) {
  if (user.status === 'banned') {
    const tooltipParts = ['账号已封禁'];
    if (user.banReason) tooltipParts.push(`原因：${user.banReason}`);
    if (user.bannedAt) tooltipParts.push(`封禁时间：${formatDateTime(user.bannedAt)}`);
    return (
      <div className="space-y-1">
        <span
          title={tooltipParts.join('\n')}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 py-0.5 text-[11px] font-medium leading-none text-[var(--status-danger)] cursor-help"
        >
          <Ban className="h-3 w-3" />
          <span>已封禁</span>
        </span>
        {user.banReason && (
          <div
            title={user.banReason}
            className="max-w-[150px] truncate text-[10.5px] text-[var(--status-danger)]/85"
          >
            {user.banReason}
          </div>
        )}
      </div>
    );
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[11px] font-medium leading-none text-[var(--status-success)]">
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" />
      <span>正常</span>
    </span>
  );
}

function OAuthProviderTag({ provider }: { provider: OAuthProviderId }) {
  const label = provider === 'github' ? 'GitHub' : 'Google';
  return (
    <span className="inline-flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[var(--text-secondary)]">
      {label}
    </span>
  );
}

export function AdminUsersPanel({ onUnauthorized }: AdminUsersPanelProps) {
  const [statusFilter, setStatusFilter] = useState<'' | UserStatus>('');
  const [roleFilter, setRoleFilter] = useState<'' | UserRole>('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<AdminUserItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  // 封禁弹窗状态
  const [banTarget, setBanTarget] = useState<AdminUserItem | null>(null);
  const [banReason, setBanReason] = useState('');

  // 角色切换二次确认弹窗状态
  const [roleTarget, setRoleTarget] = useState<{
    user: AdminUserItem;
    nextRole: UserRole;
  } | null>(null);

  // 仅当去空白后的查询词确实变化时才防抖更新并回退第 1 页，避免首屏重复请求
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
      setPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedQuery]);

  useEffect(() => {
    if (!banTarget && !roleTarget) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || mutatingId) return;
      if (roleTarget) {
        setRoleTarget(null);
      } else if (banTarget) {
        setBanTarget(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [banTarget, roleTarget, mutatingId]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listAdminUsers({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(roleFilter ? { role: roleFilter } : {}),
        ...(debouncedQuery ? { q: debouncedQuery } : {}),
        page,
        pageSize: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('加载用户列表失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, roleFilter, debouncedQuery, page, onUnauthorized]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleConfirmBan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!banTarget || mutatingId) return;
    const reason = banReason.trim();
    setMutatingId(banTarget.id);
    try {
      const res = await api.updateAdminUser(banTarget.id, {
        status: 'banned',
        banReason: reason || null,
      });
      setItems((prev) => prev.map((it) => (it.id === banTarget.id ? res.user : it)));
      setBanTarget(null);
      setBanReason('');
      toast.success(
        `已封禁用户 ${res.user.displayName}`,
        res.revokedSessions > 0
          ? `已立即强制下线 ${res.revokedSessions} 台在线设备`
          : '已阻断该账号登录与接口访问',
      );
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('封禁用户失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleUnbanUser = async (user: AdminUserItem) => {
    if (mutatingId) return;
    setMutatingId(user.id);
    try {
      const res = await api.updateAdminUser(user.id, {
        status: 'active',
        banReason: null,
      });
      setItems((prev) => prev.map((it) => (it.id === user.id ? res.user : it)));
      toast.success(`已解封用户 ${res.user.displayName}`);
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('解封用户失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleKickUser = async (user: AdminUserItem) => {
    if (mutatingId) return;
    setMutatingId(user.id);
    try {
      const res = await api.kickAdminUser(user.id);
      setItems((prev) =>
        prev.map((it) => (it.id === user.id ? { ...it, activeDevicesCount: 0 } : it)),
      );
      if (res.revokedSessions > 0) {
        toast.success(
          `已强制下线 ${user.displayName}`,
          `共吊销 ${res.revokedSessions} 台活跃设备的登录会话`,
        );
      } else {
        toast.info(`已执行会话清理（${user.displayName}）`, '该用户当前没有活跃登录设备');
      }
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('强制下线失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const handleConfirmRoleChange = async () => {
    if (!roleTarget || mutatingId) return;
    const { user, nextRole } = roleTarget;
    setMutatingId(user.id);
    try {
      const res = await api.updateAdminUser(user.id, { role: nextRole });
      setItems((prev) => prev.map((it) => (it.id === user.id ? res.user : it)));
      setRoleTarget(null);
      toast.success(
        `已将 ${res.user.displayName} 调整为${nextRole === 'admin' ? '管理员' : '普通用户'}`,
      );
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('切换用户角色失败', err instanceof Error ? err.message : undefined);
    } finally {
      setMutatingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      {/* 顶部标题与刷新 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">用户与账号管理</h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            共 <span className="font-mono tabular-nums">{total}</span> 位注册用户，支持封禁处置、强制下线全部设备与角色权限调整
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadUsers()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          <span>刷新</span>
        </button>
      </div>

      {/* 顶部筛选条：状态胶囊 + 角色下拉 + 防抖搜索框 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id || 'all'}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(1);
                  }}
                  className={cn(
                    'h-7 rounded-md border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <span className="hidden sm:inline-block h-4 w-px bg-[var(--border-subtle)]" />

          <select
            aria-label="按用户角色筛选"
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value as '' | UserRole);
              setPage(1);
            }}
            className="h-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] cursor-pointer"
          >
            {ROLE_OPTIONS.map((opt) => (
              <option key={opt.id || 'all-role'} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索邮箱、用户名或昵称…"
            className="h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
          />
          {searchInput && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setSearchInput('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 紧凑用户数据表格 */}
      <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[11px] font-medium text-[var(--text-muted)]">
                <th className="px-4 py-2.5">用户信息与登录方式</th>
                <th className="px-3 py-2.5">角色</th>
                <th className="px-3 py-2.5">状态</th>
                <th className="px-3 py-2.5">资产与在线设备</th>
                <th className="px-3 py-2.5">最近登录 / 注册</th>
                <th className="px-4 py-2.5 text-right">管理操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>正在加载注册用户…</span>
                    </span>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-[var(--text-muted)]">
                    当前筛选条件下暂无匹配用户
                  </td>
                </tr>
              ) : (
                items.map((user) => {
                  const busy = mutatingId === user.id;
                  const nextRole: UserRole = user.role === 'admin' ? 'user' : 'admin';
                  const canKick = user.activeDevicesCount > 0 || user.status === 'active';

                  return (
                    <tr
                      key={user.id}
                      className="hover:bg-[var(--bg-hover)]/45 transition-colors"
                    >
                      {/* 用户信息列 */}
                      <td className="max-w-[300px] px-4 py-3 align-top">
                        <div className="flex items-start gap-2.5">
                          <UserAvatar user={user} />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-[var(--text-primary)]">
                                {user.displayName}
                              </span>
                              {user.username && (
                                <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                  @{user.username}
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
                              <Mail className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                              <span className="truncate">
                                {user.email || '未绑定邮箱'}
                              </span>
                              {user.email &&
                                (user.emailVerified ? (
                                  <span
                                    title="邮箱已完成验证"
                                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--status-success)]"
                                  >
                                    <CheckCircle2 className="h-2.5 w-2.5" />
                                    <span>已验</span>
                                  </span>
                                ) : (
                                  <span
                                    title="邮箱尚未完成验证"
                                    className="inline-flex shrink-0 items-center rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--status-warning)]"
                                  >
                                    未验
                                  </span>
                                ))}
                            </div>

                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              {user.hasPassword && (
                                <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] leading-none text-[var(--text-secondary)]">
                                  <KeyRound className="h-2.5 w-2.5 text-[var(--text-muted)]" />
                                  <span>密码</span>
                                </span>
                              )}
                              {user.oauthProviders.map((provider) => (
                                <OAuthProviderTag key={provider} provider={provider} />
                              ))}
                              {!user.hasPassword && user.oauthProviders.length === 0 && (
                                <span className="text-[10px] text-[var(--text-muted)]">
                                  无登录凭据
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* 角色列 */}
                      <td className="px-3 py-3 align-top whitespace-nowrap">
                        <RoleBadge role={user.role} />
                      </td>

                      {/* 状态列 */}
                      <td className="px-3 py-3 align-top">
                        <UserStatusBadge user={user} />
                      </td>

                      {/* 资产与在线设备列 */}
                      <td className="px-3 py-3 align-top whitespace-nowrap">
                        <div className="space-y-1 font-mono tabular-nums text-[11.5px]">
                          <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <span>会话 {user.sessionsCount}</span>
                            <span className="text-[var(--border-strong)]">/</span>
                            <span>分享 {user.sharesCount}</span>
                          </div>
                          <div>
                            {user.activeDevicesCount > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[10.5px] font-medium leading-none text-[var(--status-success)]">
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" />
                                <span>在线 {user.activeDevicesCount} 台</span>
                              </span>
                            ) : (
                              <span className="text-[11px] text-[var(--text-muted)]">
                                在线 0 台
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* 最近登录与注册时间列 */}
                      <td className="px-3 py-3 align-top whitespace-nowrap text-[11.5px]">
                        <div
                          className="text-[var(--text-secondary)]"
                          title={
                            user.lastLoginAt
                              ? `最近登录：${formatDateTime(user.lastLoginAt)}`
                              : '尚未有过登录记录'
                          }
                        >
                          {user.lastLoginAt ? formatRelativeTime(user.lastLoginAt) : '从未登录'}
                        </div>
                        <div
                          className="mt-0.5 font-mono tabular-nums text-[11px] text-[var(--text-muted)]"
                          title={`注册时间：${formatDateTime(user.createdAt)}`}
                        >
                          注册 {formatShortDateTime(user.createdAt)}
                        </div>
                      </td>

                      {/* 操作列 */}
                      <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {user.status === 'active' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setBanTarget(user);
                                setBanReason(user.banReason ?? '');
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 text-[11.5px] font-medium text-[var(--status-danger)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                              <Ban className="h-3 w-3" />
                              <span>封禁</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleUnbanUser(user)}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-soft)] px-2 text-[11.5px] font-medium text-[var(--status-success)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                              {busy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <UserCheck className="h-3 w-3" />
                              )}
                              <span>解封</span>
                            </button>
                          )}

                          {canKick && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleKickUser(user)}
                              title="吊销该用户的全部登录会话设备"
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-2 text-[11.5px] font-medium text-[var(--status-warning)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                              {busy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <LogOut className="h-3 w-3" />
                              )}
                              <span>强制下线</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setRoleTarget({ user, nextRole })}
                            title={
                              nextRole === 'admin'
                                ? '将该用户提升为管理员角色'
                                : '将该管理员降为普通用户角色'
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                          >
                            <UserCog className="h-3 w-3 text-[var(--text-muted)]" />
                            <span>{nextRole === 'admin' ? '设为管理' : '降为普通'}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 分页控件 */}
        {total > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-2.5 text-[12px] text-[var(--text-secondary)]">
            <span className="font-mono tabular-nums">
              第 {page} / {totalPages} 页 · 共 {total} 位用户
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>上一页</span>
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              >
                <span>下一页</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 封禁原因确认弹窗 */}
      {banTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !mutatingId) setBanTarget(null);
          }}
        >
          <form
            onSubmit={(e) => void handleConfirmBan(e)}
            className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
              <div className="flex items-center gap-2 text-[var(--status-danger)]">
                <Ban className="h-4 w-4" />
                <span className="text-[13.5px] font-semibold">封禁用户账号</span>
              </div>
              <button
                type="button"
                disabled={Boolean(mutatingId)}
                onClick={() => setBanTarget(null)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 p-4">
              <div className="flex items-start gap-2.5 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--status-danger)]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  确认封禁用户 <strong>{banTarget.displayName}</strong>
                  {banTarget.email ? `（${banTarget.email}）` : ''}？封禁后将
                  <strong>立即吊销其全部在线登录设备并阻断工作台访问</strong>
                  {banTarget.activeDevicesCount > 0
                    ? `（当前在线 ${banTarget.activeDevicesCount} 台设备）`
                    : ''}
                  。
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="admin-ban-reason"
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  封禁原因（可选，将记录到审计日志与用户封禁提示）
                </label>
                <textarea
                  id="admin-ban-reason"
                  rows={3}
                  autoFocus
                  maxLength={300}
                  value={banReason}
                  onChange={(e) => setBanReason(e.target.value)}
                  placeholder="例如：恶意高频刷取模型调用 / 传播违规内容…"
                  className="w-full resize-none rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
              <button
                type="button"
                disabled={Boolean(mutatingId)}
                onClick={() => setBanTarget(null)}
                className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={Boolean(mutatingId)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--status-danger)] px-3.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {mutatingId === banTarget.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>确认封禁并下线</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 角色切换二次确认弹窗 */}
      {roleTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !mutatingId) setRoleTarget(null);
          }}
        >
          <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
              <div className="flex items-center gap-2 text-[var(--text-primary)]">
                <Shield className="h-4 w-4 text-[var(--accent-focus)]" />
                <span className="text-[13.5px] font-semibold">确认调整用户角色</span>
              </div>
              <button
                type="button"
                disabled={Boolean(mutatingId)}
                onClick={() => setRoleTarget(null)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2.5 p-4 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
              <p>
                确定要将用户{' '}
                <strong className="text-[var(--text-primary)]">
                  {roleTarget.user.displayName}
                </strong>
                {roleTarget.user.email ? `（${roleTarget.user.email}）` : ''} 的角色从{' '}
                <strong className="text-[var(--text-primary)]">
                  {roleTarget.user.role === 'admin' ? '管理员' : '普通用户'}
                </strong>{' '}
                切换为{' '}
                <strong className="text-[var(--accent-focus)]">
                  {roleTarget.nextRole === 'admin' ? '管理员' : '普通用户'}
                </strong>{' '}
                吗？
              </p>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                {roleTarget.nextRole === 'admin'
                  ? '该用户将获得管理员身份标识与对应的管理级权限，变更记录将写入运维审计日志。'
                  : '降级后该用户将仅保留普通用户权限，其已有的会话与分享资产不受影响。'}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
              <button
                type="button"
                disabled={Boolean(mutatingId)}
                onClick={() => setRoleTarget(null)}
                className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={Boolean(mutatingId)}
                onClick={() => void handleConfirmRoleChange()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-3.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
              >
                {mutatingId === roleTarget.user.id && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>确认切换角色</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
