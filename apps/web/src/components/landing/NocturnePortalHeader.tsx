import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Blocks,
  Check,
  CheckCircle2,
  ChevronDown,
  KeyRound,
  Loader2,
  LogOut,
  MessageSquare,
  PanelLeft,
  Pencil,
  Plus,
  Shield,
  ShieldAlert,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { SessionSummary } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { getTimeGroup, TIME_GROUP_LABELS, type TimeGroupKey } from '../../lib/time';
import { useAuthStore } from '../../stores/useAuthStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { UserAvatar } from '../auth/UserAvatar';

const GROUP_ORDER: TimeGroupKey[] = ['today', 'week', 'older'];

function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export interface NocturnePortalHeaderProps {
  /** 是否已经向下滚动（滚动后自动收拢为对标 COMPUTE / Optimus 的居中悬浮胶囊顶栏） */
  scrolled: boolean;
  /** 当页面滚入暖石白画廊区段时，悬浮顶栏自动翻转为浅色磨砂胶囊 */
  lightMode: boolean;
  drawerOpen: boolean;
  onOpenDrawer: () => void;
  onCloseDrawer: () => void;
  onScrollToSection: (sectionId: string) => void;
  onFocusComposer: () => void;
  onNavigate?: (path: string) => void;
}

export function NocturnePortalHeader({
  scrolled,
  lightMode,
  drawerOpen,
  onOpenDrawer,
  onCloseDrawer,
  onScrollToSection,
  onFocusComposer,
  onNavigate,
}: NocturnePortalHeaderProps) {
  const sessions = useWorkspaceStore((s) => s.sessions);
  const sessionsLoading = useWorkspaceStore((s) => s.sessionsLoading);
  const selectSession = useWorkspaceStore((s) => s.selectSession);
  const renameSession = useWorkspaceStore((s) => s.renameSession);
  const deleteSession = useWorkspaceStore((s) => s.deleteSession);
  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const installedPlugins = useWorkspaceStore((s) => s.installedPlugins);
  const openMarketplace = useWorkspaceStore((s) => s.openMarketplace);
  const openByokSettings = useWorkspaceStore((s) => s.openByokSettings);
  const allowUserByok = useWorkspaceStore((s) => s.allowUserByok);

  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const quota = useAuthStore((s) => s.quota);
  const refreshQuota = useAuthStore((s) => s.refreshQuota);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const openProfile = useAuthStore((s) => s.openProfile);
  const logout = useAuthStore((s) => s.logout);

  const showAdminEntry = user?.role === 'admin' || isAdminSession;
  const canConfigureByok =
    authenticated && allowUserByok !== false && quota?.allowUserByok !== false;

  const activeExtensionCount = useMemo(() => {
    const enabledMcp = mcpServers.filter((srv) => srv.enabled).length;
    const enabledPlugins = installedPlugins.filter((p) => p.enabled).length;
    return enabledMcp + enabledPlugins;
  }, [mcpServers, installedPlugins]);

  const groupedSessions = useMemo(() => {
    const groups: Record<TimeGroupKey, SessionSummary[]> = {
      today: [],
      week: [],
      older: [],
    };
    const now = Date.now();
    for (const item of sessions) {
      groups[getTimeGroup(item.updatedAt, now)].push(item);
    }
    return groups;
  }, [sessions]);

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const accountRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!accountMenuOpen) return;
    if (authenticated) {
      void refreshQuota();
    }
    const onOutside = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [accountMenuOpen, authenticated, refreshQuota]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseDrawer();
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [drawerOpen, onCloseDrawer]);

  const navigateToExplore = () => {
    onCloseDrawer();
    if (onNavigate) {
      onNavigate('/explore');
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', '/explore');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  const handleSelectSession = (sessionId: string) => {
    setConfirmDeleteId(null);
    onCloseDrawer();
    void selectSession(sessionId);
  };

  const submitRename = async (sessionId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (trimmed) {
      await renameSession(sessionId, trimmed);
    }
  };

  const isLightPill = scrolled && lightMode;

  return (
    <>
      {/* 固定悬浮壳层：首屏完全透明无框，下滑自动收敛为 COMPUTE / Optimus 居中玻璃胶囊 */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-40 px-4 sm:px-6 lg:px-10 select-none">
        <header
          className={cn(
            'pointer-events-auto mx-auto flex items-center justify-between gap-4 whitespace-nowrap transition-[max-width,height,margin-top,padding,background-color,border-color,box-shadow,border-radius] duration-300',
            scrolled
              ? isLightPill
                ? 'mt-3.5 h-13 max-w-[1060px] rounded-full border border-black/10 bg-white/86 px-5 text-[#0a0a0c] shadow-[0_12px_40px_rgba(0,0,0,0.08)] backdrop-blur-xl'
                : 'mt-3.5 h-13 max-w-[1060px] rounded-full border border-white/12 bg-[#0a0a0c]/82 px-5 text-white shadow-[0_16px_48px_rgba(0,0,0,0.65)] backdrop-blur-xl'
              : 'mt-0 h-20 max-w-[1440px] rounded-none border border-transparent bg-transparent px-2 sm:px-4 text-white',
          )}
        >
          {/* 左侧：纯粹几何字标 SNAPBUILD TM + 极轻历史抽屉微标 */}
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={() => onScrollToSection('act-hero')}
              className="flex items-baseline gap-1 cursor-pointer"
            >
              <span
                className={cn(
                  'text-[16px] font-normal tracking-[0.12em] uppercase',
                  isLightPill ? 'text-[#0a0a0c]' : 'text-white',
                )}
              >
                SNAPBUILD
              </span>
              <span
                className={cn(
                  'font-mono text-[9px] tracking-normal uppercase',
                  isLightPill ? 'text-black/45' : 'text-white/40',
                )}
              >
                TM
              </span>
            </button>

            <button
              type="button"
              onClick={onOpenDrawer}
              title="展开历史造物记录"
              aria-label="展开历史造物记录"
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-[12px] transition-colors cursor-pointer',
                isLightPill
                  ? 'text-black/50 hover:bg-black/5 hover:text-black'
                  : 'text-white/45 hover:bg-white/[0.07] hover:text-white',
              )}
            >
              <PanelLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">记录</span>
            </button>
          </div>

          {/* 中央极静导航 */}
          <nav aria-label="门户主导航" className="hidden md:flex items-center gap-7 text-[13px]">
            <button
              type="button"
              onClick={() => onScrollToSection('act-alchemy')}
              className={cn(
                'transition-colors cursor-pointer',
                isLightPill ? 'text-black/60 hover:text-black' : 'text-white/60 hover:text-white',
              )}
            >
              能力
            </button>
            <button
              type="button"
              onClick={() => onScrollToSection('act-gallery')}
              className={cn(
                'transition-colors cursor-pointer',
                isLightPill ? 'text-black/60 hover:text-black' : 'text-white/60 hover:text-white',
              )}
            >
              典藏画廊
            </button>
            <button
              type="button"
              onClick={() => onScrollToSection('act-matrix')}
              className={cn(
                'transition-colors cursor-pointer',
                isLightPill ? 'text-black/60 hover:text-black' : 'text-white/60 hover:text-white',
              )}
            >
              架构流程
            </button>
            <a
              href="/explore"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                  e.preventDefault();
                  navigateToExplore();
                }
              }}
              className={cn(
                'transition-colors',
                isLightPill ? 'text-black/60 hover:text-black' : 'text-white/60 hover:text-white',
              )}
            >
              作品广场
            </a>
            <button
              type="button"
              onClick={() => openMarketplace('all')}
              className={cn(
                'transition-colors cursor-pointer',
                isLightPill ? 'text-black/60 hover:text-black' : 'text-white/60 hover:text-white',
              )}
            >
              生态市场
            </button>
          </nav>

          {/* 右侧：克制登录/头像 + 纯粹单色胶囊 CTA */}
          <div className="flex items-center gap-3.5">
            {showAdminEntry && (
              <a
                href="/admin"
                title="管理后台"
                aria-label="管理后台"
                className={cn(
                  'hidden sm:flex h-7.5 w-7.5 items-center justify-center rounded-full transition-colors',
                  isLightPill
                    ? 'text-black/55 hover:bg-black/5 hover:text-black'
                    : 'text-white/55 hover:bg-white/10 hover:text-white',
                )}
              >
                <Shield className="h-3.5 w-3.5" />
              </a>
            )}

            {authenticated && user ? (
              <div ref={accountRef} className="relative">
                <button
                  type="button"
                  onClick={() => setAccountMenuOpen((prev) => !prev)}
                  aria-expanded={accountMenuOpen}
                  aria-haspopup="menu"
                  className={cn(
                    'flex h-8 items-center gap-1.5 rounded-full border pl-1 pr-2.5 text-[12px] transition-colors cursor-pointer',
                    isLightPill
                      ? 'border-black/12 bg-black/[0.03] text-[#0a0a0c] hover:border-black/30'
                      : 'border-white/15 bg-white/[0.06] text-white hover:border-white/30',
                  )}
                >
                  <UserAvatar
                    avatarUrl={user.avatarUrl}
                    displayName={user.displayName}
                    email={user.email}
                    seed={user.id}
                    size="xs"
                  />
                  <span className="hidden sm:inline max-w-[92px] truncate font-normal">
                    {user.displayName}
                  </span>
                  <ChevronDown className="h-3 w-3 opacity-60" />
                </button>

                {accountMenuOpen && (
                  <div
                    role="menu"
                    className="fixed inset-x-3 top-16 z-50 max-h-[calc(100dvh-80px)] overflow-y-auto rounded-2xl border border-white/14 bg-[#0b0b0d]/96 p-2 text-white shadow-2xl backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-68"
                  >
                    <div className="mb-1.5 rounded-xl bg-white/[0.04] px-3 py-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar
                          avatarUrl={user.avatarUrl}
                          displayName={user.displayName}
                          email={user.email}
                          seed={user.id}
                          size="md"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-medium text-white">
                            {user.displayName}
                          </div>
                          <div className="truncate text-[11px] text-white/45">
                            {user.email || (user.username ? `@${user.username}` : '第三方登录账号')}
                          </div>
                        </div>
                      </div>
                      {user.email && (
                        <div className="mt-2 flex items-center justify-between border-t border-white/[0.08] pt-2 text-[11px]">
                          <span className="text-white/45">邮箱状态</span>
                          {user.emailVerified ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" />
                              <span>已验证</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setAccountMenuOpen(false);
                                openProfile('profile');
                              }}
                              className="inline-flex items-center gap-1 text-amber-300 hover:underline cursor-pointer"
                            >
                              <ShieldAlert className="h-3 w-3" />
                              <span>未验证 · 去验证</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {quota && (
                      <div className="mb-1.5">
                        {quota.isByokActive ? (
                          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 space-y-1.5">
                            <div className="flex items-start gap-1.5 text-[11.5px] text-emerald-300">
                              <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>个人自带 Key 模式（不扣站点额度）</span>
                            </div>
                            {canConfigureByok && (
                              <div className="flex items-center justify-between text-[10.5px] text-emerald-200/80">
                                <span className="font-mono tabular-nums">
                                  今日调用 {quota.byokRuns} 次
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAccountMenuOpen(false);
                                    openByokSettings();
                                  }}
                                  className="text-emerald-300 hover:underline cursor-pointer"
                                >
                                  管理 Key
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          (() => {
                            const isUnlimited = quota.unlimited || quota.dailyRunLimit <= 0;
                            const hasTokenLimit = !quota.unlimited && quota.dailyTokenLimit > 0;
                            const ratio = hasTokenLimit
                              ? Math.min(100, Math.round((quota.usedTokens / quota.dailyTokenLimit) * 100))
                              : 0;
                            return (
                              <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 space-y-1.5">
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="text-white/60">今日配额</span>
                                  {canConfigureByok && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setAccountMenuOpen(false);
                                        openByokSettings();
                                      }}
                                      className="text-white/80 hover:underline cursor-pointer"
                                    >
                                      配置个人 Key
                                    </button>
                                  )}
                                </div>
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="text-white/45">生成次数</span>
                                  <span className="font-mono tabular-nums text-white/85">
                                    {isUnlimited
                                      ? `无限（已用 ${quota.usedRuns} 次）`
                                      : `已用 ${quota.usedRuns} / ${quota.dailyRunLimit} 次`}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-[10.5px]">
                                  <span className="text-white/45">今日 Token</span>
                                  <span className="font-mono tabular-nums text-white/65">
                                    {hasTokenLimit
                                      ? `${formatCompactTokens(quota.usedTokens)} / ${formatCompactTokens(quota.dailyTokenLimit)}`
                                      : `${formatCompactTokens(quota.usedTokens)} · 无上限`}
                                  </span>
                                </div>
                                {hasTokenLimit && (
                                  <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                                    <div
                                      style={{ width: `${ratio}%` }}
                                      className="h-full rounded-full bg-white/80"
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })()
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        openProfile('profile');
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] text-white/85 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <User className="h-3.5 w-3.5 text-white/45" />
                      <span>个人中心</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        openProfile('security');
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] text-white/85 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-white/45" />
                      <span>安全与设备</span>
                    </button>

                    {showAdminEntry && (
                      <a
                        href="/admin"
                        role="menuitem"
                        className="flex sm:hidden w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] text-white/85 hover:bg-white/[0.06]"
                      >
                        <Shield className="h-3.5 w-3.5 text-white/45" />
                        <span>管理后台</span>
                      </a>
                    )}

                    <div className="my-1 h-px bg-white/[0.08]" />

                    <button
                      type="button"
                      role="menuitem"
                      disabled={loggingOut}
                      onClick={() => {
                        if (loggingOut) return;
                        setLoggingOut(true);
                        setAccountMenuOpen(false);
                        void logout().finally(() => setLoggingOut(false));
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] text-white/60 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-50 cursor-pointer"
                    >
                      {loggingOut ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LogOut className="h-3.5 w-3.5" />
                      )}
                      <span>退出登录</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className={cn(
                  'text-[13px] transition-colors cursor-pointer',
                  isLightPill ? 'text-black/65 hover:text-black' : 'text-white/65 hover:text-white',
                )}
              >
                登录
              </button>
            )}

            <button
              type="button"
              onClick={onFocusComposer}
              className={cn(
                'inline-flex h-8.5 items-center rounded-full px-4 sm:px-5 text-[12.5px] font-medium transition-all cursor-pointer',
                isLightPill
                  ? 'bg-[#0a0a0c] text-white hover:bg-black/85'
                  : 'bg-white text-black hover:bg-white/90',
              )}
            >
              <span>开始造物</span>
            </button>
          </div>
        </header>
      </div>

      {/* 按需滑出「历史造物」抽屉 */}
      {drawerOpen && (
        <div
          onClick={onCloseDrawer}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs transition-opacity"
        />
      )}
      <aside
        aria-label="历史造物记录"
        className={cn(
          'fixed top-0 left-0 bottom-0 z-50 flex w-[min(310px,88vw)] flex-col border-r border-white/10 bg-[#08080a]/96 text-white backdrop-blur-2xl transition-transform duration-300 select-none',
          drawerOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-white/[0.08] px-5">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10.5px] tracking-[0.15em] text-white/45 uppercase">
              Archive
            </span>
            <span className="text-[13px] font-normal text-white">历史造物</span>
          </div>
          <button
            type="button"
            onClick={onCloseDrawer}
            aria-label="关闭历史抽屉"
            className="flex h-7 w-7 items-center justify-center rounded-full text-white/50 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-white/[0.06] p-4">
          <button
            type="button"
            onClick={() => {
              onCloseDrawer();
              onFocusComposer();
            }}
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-white text-[12.5px] font-medium text-black hover:bg-white/90 transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建一次造物</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
          {sessionsLoading && sessions.length === 0 ? (
            <div className="space-y-2 px-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-lg bg-white/[0.05]" />
              ))}
            </div>
          ) : sessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 px-4 py-14 text-center">
              <MessageSquare className="h-5 w-5 text-white/30" />
              <p className="text-[12px] leading-relaxed text-white/45">
                暂无历史造物记录，在执笔台输入想法即可启程。
              </p>
            </div>
          ) : (
            GROUP_ORDER.map((groupKey) => {
              const list = groupedSessions[groupKey];
              if (list.length === 0) return null;
              return (
                <div key={groupKey} className="space-y-1">
                  <div className="px-2.5 pb-1 font-mono text-[10px] tracking-[0.14em] text-white/35 uppercase">
                    {TIME_GROUP_LABELS[groupKey]}
                  </div>
                  {list.map((session) => {
                    const isRenaming = renamingId === session.id;
                    const isConfirmingDelete = confirmDeleteId === session.id;
                    return (
                      <div
                        key={session.id}
                        onClick={() => {
                          if (!isRenaming && !isConfirmingDelete) {
                            handleSelectSession(session.id);
                          }
                        }}
                        className="group relative rounded-xl border border-transparent px-3 py-2.5 hover:border-white/10 hover:bg-white/[0.04] transition-all cursor-pointer"
                      >
                        {isRenaming ? (
                          <div
                            className="flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void submitRename(session.id);
                                if (e.key === 'Escape') setRenamingId(null);
                              }}
                              className="h-6.5 min-w-0 flex-1 rounded border border-white/35 bg-black px-2 text-[12px] text-white outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => void submitRename(session.id)}
                              className="rounded p-1 text-emerald-400 hover:bg-white/10 cursor-pointer"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingId(null)}
                              className="rounded p-1 text-white/50 hover:bg-white/10 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : isConfirmingDelete ? (
                          <div
                            className="flex items-center justify-between gap-2 text-[11.5px]"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="text-rose-300">确认删除该记录？</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  void deleteSession(session.id);
                                }}
                                className="rounded bg-rose-500/85 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
                              >
                                删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded border border-white/15 px-2 py-0.5 text-[11px] text-white/75 cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-[13px] text-white/90">
                                {session.title}
                              </span>
                              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  title="重命名"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteId(null);
                                    setRenamingId(session.id);
                                    setRenameDraft(session.title);
                                  }}
                                  className="rounded p-1 text-white/45 hover:bg-white/10 hover:text-white cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="删除"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setRenamingId(null);
                                    setConfirmDeleteId(session.id);
                                  }}
                                  className="rounded p-1 text-white/45 hover:bg-rose-500/20 hover:text-rose-300 cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                            <div className="mt-1 flex items-center justify-between text-[11px] text-white/40">
                              <span className="font-mono uppercase">{session.frontendStack}</span>
                              {session.latestVersionNumber > 0 && (
                                <span className="font-mono text-white/65">
                                  v{session.latestVersionNumber}
                                </span>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="border-t border-white/[0.08] p-3">
          <button
            type="button"
            onClick={() => {
              onCloseDrawer();
              openMarketplace('all');
            }}
            className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-[12px] text-white/75 hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Blocks className="h-3.5 w-3.5 text-white/60" />
              <span>插件与能力市场</span>
            </span>
            {activeExtensionCount > 0 && (
              <span className="font-mono text-[10.5px] text-white/55">
                {activeExtensionCount} 已启用
              </span>
            )}
          </button>
        </div>
      </aside>
    </>
  );
}
