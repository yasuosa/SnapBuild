import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Cpu,
  KeyRound,
  Layers,
  Loader2,
  LogIn,
  LogOut,
  Moon,
  PanelLeft,
  Pencil,
  Plus,
  Share2,
  Shield,
  ShieldAlert,
  Sun,
  User,
} from 'lucide-react';
import {
  BACKEND_STACKS,
  FRONTEND_STACKS,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { useThemeStore } from '../../stores/useThemeStore';
import {
  DRAFT_ROUTING_KEY,
  resolveEffectivePlatformRouting,
  sanitizeSessionRoutingOverride,
  useWorkspaceStore,
} from '../../stores/useWorkspaceStore';
import { UserAvatar } from '../auth/UserAvatar';
import { StackBadge } from '../common/StackBadge';
import { SharePopover } from '../share/SharePopover';
import { VersionDropdown } from '../version/VersionDropdown';

function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

function shortenModelLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutVendor = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : trimmed;
  return withoutVendor.replace(/-\d{8}$/, '');
}

export interface TopHeaderProps {
  onNavigate?: (path: string) => void;
}

export function TopHeader({ onNavigate }: TopHeaderProps = {}) {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const sessionShares = useWorkspaceStore((s) => s.sessionShares);
  const sharePopoverOpen = useWorkspaceStore((s) => s.sharePopoverOpen);
  const setSharePopoverOpen = useWorkspaceStore((s) => s.setSharePopoverOpen);
  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const modelRouting = useWorkspaceStore((s) => s.modelRouting);
  const sessionRoutingOverrides = useWorkspaceStore((s) => s.sessionRoutingOverrides);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const goHome = useWorkspaceStore((s) => s.goHome);
  const renameSession = useWorkspaceStore((s) => s.renameSession);
  const updateCurrentSessionStack = useWorkspaceStore((s) => s.updateCurrentSessionStack);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const openByokSettings = useWorkspaceStore((s) => s.openByokSettings);
  const allowUserByok = useWorkspaceStore((s) => s.allowUserByok);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);

  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);

  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const quota = useAuthStore((s) => s.quota);
  const refreshQuota = useAuthStore((s) => s.refreshQuota);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const openProfile = useAuthStore((s) => s.openProfile);
  const logout = useAuthStore((s) => s.logout);

  const showAdminEntry = user?.role === 'admin' || isAdminSession;
  const isByokActive = Boolean(authenticated && quota?.isByokActive);
  const canConfigureByok =
    authenticated && allowUserByok !== false && quota?.allowUserByok !== false;

  // 就地重命名状态
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  // 技术栈切换浮层状态
  const [stackPopoverOpen, setStackPopoverOpen] = useState(false);
  const [feDraft, setFeDraft] = useState<FrontendStack>('react-ts');
  const [beDraft, setBeDraft] = useState<BackendStack>('none');
  const stackRef = useRef<HTMLDivElement | null>(null);
  const shareRef = useRef<HTMLDivElement | null>(null);

  // 账号下拉菜单状态
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const accountRef = useRef<HTMLDivElement | null>(null);

  const latestShare = sessionShares
    .filter((s) => s.status !== 'deleted')
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const hasActiveShare = latestShare?.status === 'active';
  const hasPausedShare =
    latestShare?.status === 'reported' || latestShare?.status === 'disabled';
  const canShare = Boolean(currentSession && versions.length > 0);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  useEffect(() => {
    if (!stackPopoverOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (stackRef.current && !stackRef.current.contains(e.target as Node)) {
        setStackPopoverOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStackPopoverOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [stackPopoverOpen]);

  useEffect(() => {
    if (!sharePopoverOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (shareRef.current && !shareRef.current.contains(e.target as Node)) {
        setSharePopoverOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSharePopoverOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [sharePopoverOpen, setSharePopoverOpen]);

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

  const activeProvider =
    providers.find((p) => p.meta.id === activeProviderId) ?? providers.find((p) => p.isActive);

  const routingKey = currentSession?.id ?? DRAFT_ROUTING_KEY;
  const sessionOverride = sanitizeSessionRoutingOverride(sessionRoutingOverrides[routingKey]);
  const platformRouting = resolveEffectivePlatformRouting({
    providers,
    activeProviderId,
    modelRouting,
    sessionOverride,
  });

  const providerReady = isByokActive
    ? true
    : platformRouting.execution.ready && platformRouting.thinking.ready;

  const byokHasDistinctOverride = Boolean(
    isByokActive &&
      sessionOverride &&
      ((sessionOverride.thinkingProviderId &&
        sessionOverride.executionProviderId &&
        sessionOverride.thinkingProviderId !== sessionOverride.executionProviderId) ||
        (sessionOverride.thinkingModel &&
          sessionOverride.executionModel &&
          sessionOverride.thinkingModel !== sessionOverride.executionModel) ||
        Boolean(sessionOverride.thinkingProviderId && !sessionOverride.executionProviderId) ||
        Boolean(sessionOverride.thinkingModel && !sessionOverride.executionModel)),
  );

  const isDualDistinct = !isByokActive && platformRouting.isDualDistinct;
  const thinkingShortLabel = shortenModelLabel(
    platformRouting.thinking.model || platformRouting.thinking.providerName,
  );
  const executionShortLabel = shortenModelLabel(
    platformRouting.execution.model || platformRouting.execution.providerName,
  );
  const singleProviderLabel =
    platformRouting.execution.providerName || activeProvider?.meta.name || '内置演示';
  const singleModelLabel = platformRouting.execution.model || null;

  const modelPillTooltip = (() => {
    if (isByokActive) {
      if (byokHasDistinctOverride && sessionOverride) {
        const tLabel =
          sessionOverride.thinkingModel || sessionOverride.thinkingProviderId || '当前个人默认';
        const eLabel =
          sessionOverride.executionModel || sessionOverride.executionProviderId || '当前个人默认';
        return `当前使用个人自带 Key（BYOK · 思考/执行分工）\n思考/规划：${tLabel}\n执行/写码：${eLabel}\n点击管理个人 Key 与本会话模型分工`;
      }
      return '当前使用个人自带 Key 模式（不扣站点额度）\n点击管理个人 Key 与本会话模型分工';
    }
    const thinkingDesc = `${platformRouting.thinking.providerName}${platformRouting.thinking.model ? ` (${platformRouting.thinking.model})` : ''}`;
    const executionDesc = `${platformRouting.execution.providerName}${platformRouting.execution.model ? ` (${platformRouting.execution.model})` : ''}`;
    if (isDualDistinct) {
      return `思考/规划：${thinkingDesc}\n执行/写码：${executionDesc}\n构建双阶段接力：${platformRouting.dualAgentEnabled ? '已开启' : '未开启'}${platformRouting.hasSessionOverride ? '\n（当前会话已自定义模型分工）' : ''}\n点击配置或调整模型分工`;
    }
    return `当前生效模型：${executionDesc}${platformRouting.hasSessionOverride ? '\n（当前会话已自定义覆盖）' : ''}\n点击配置或调整模型与角色分工`;
  })();

  const startEditTitle = () => {
    if (!currentSession) return;
    setTitleDraft(currentSession.title);
    setEditingTitle(true);
  };

  const commitTitle = () => {
    if (!currentSession) return;
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (trimmed && trimmed !== currentSession.title) {
      void renameSession(currentSession.id, trimmed);
    }
  };

  const openStackPopover = () => {
    if (!currentSession) return;
    setFeDraft(currentSession.frontendStack);
    setBeDraft(currentSession.backendStack);
    setStackPopoverOpen((prev) => !prev);
  };

  const applyStackChange = async () => {
    if (!currentSession) return;
    setStackPopoverOpen(false);
    if (feDraft !== currentSession.frontendStack || beDraft !== currentSession.backendStack) {
      await updateCurrentSessionStack(feDraft, beDraft);
    }
  };

  const navigateToExplore = () => {
    if (onNavigate) {
      onNavigate('/explore');
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', '/explore');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  return (
    <header className="relative z-[38] flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 sm:gap-3 sm:px-3 select-none">
      {/* 左侧：侧栏开关、品牌标识、会话标题与技术栈切换 */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={toggleSidebar}
          title={sidebarOpen ? '收起会话侧栏' : '展开会话侧栏'}
          className={cn(
            'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer',
            sidebarOpen && 'bg-[var(--bg-subtle)] text-[var(--text-primary)]',
          )}
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={goHome}
          className="flex shrink-0 items-center gap-1.5 rounded-md px-1 py-1 sm:gap-2 sm:px-1.5 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          <span className="flex h-5 w-5 items-center justify-center rounded bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3 4.5L8 2L13 4.5V11.5L8 14L3 11.5V4.5Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path d="M8 2V14" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </span>
          <span
            className={cn(
              'text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]',
              currentSession ? 'hidden sm:inline' : 'hidden min-[400px]:inline',
            )}
          >
            SnapBuild
          </span>
        </button>

        <nav
          aria-label="主导航"
          className={cn(
            'h-7 shrink-0 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5',
            currentSession ? 'hidden md:inline-flex' : 'inline-flex',
          )}
        >
          <button
            type="button"
            onClick={goHome}
            aria-current="page"
            className="inline-flex h-6 items-center rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] shadow-xs cursor-pointer"
          >
            工作台
          </button>
          <a
            href="/explore"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                e.preventDefault();
                navigateToExplore();
              }
            }}
            className="inline-flex h-6 items-center rounded-[4px] border border-transparent px-2 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          >
            作品广场
          </a>
        </nav>

        {currentSession && (
          <>
            <span className="hidden sm:inline text-[var(--border-strong)]">/</span>

            {/* 就地重命名会话标题 */}
            {editingTitle ? (
              <input
                ref={titleInputRef}
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitTitle}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitTitle();
                  if (e.key === 'Escape') setEditingTitle(false);
                }}
                className="h-7 w-28 sm:w-48 max-w-[240px] rounded-md border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-2 text-[13px] font-medium text-[var(--text-primary)] outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={startEditTitle}
                title="点击重命名会话"
                className="group flex min-w-0 max-w-[110px] sm:max-w-[220px] items-center gap-1 rounded-md px-1.5 py-1 sm:gap-1.5 sm:px-2 text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <span className="truncate text-[12.5px] sm:text-[13px] font-medium text-[var(--text-primary)]">
                  {currentSession.title}
                </span>
                <Pencil className="hidden sm:block h-3 w-3 shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
              </button>
            )}

            {/* 当前会话目标前后端栈徽标（点击可切换） */}
            <div ref={stackRef} className="relative hidden shrink-0 sm:block">
              <button
                type="button"
                disabled={isGenerating}
                onClick={openStackPopover}
                title="切换当前会话目标前后端技术栈"
                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 text-[11px] font-mono text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Layers className="h-3 w-3 text-[var(--text-muted)]" />
                <StackBadge
                  frontendStack={currentSession.frontendStack}
                  backendStack={currentSession.backendStack}
                  compact
                  className="border-0 bg-transparent p-0 text-[11px]"
                />
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              </button>

              {stackPopoverOpen && (
                <div className="fixed inset-x-3 top-14 z-50 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 shadow-2xl space-y-3 sm:absolute sm:inset-x-auto sm:left-0 sm:top-full sm:mt-1.5 sm:w-80">
                  <div>
                    <div className="mb-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                      前端技术栈
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {FRONTEND_STACKS.map((item) => {
                        const active = feDraft === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setFeDraft(item.id)}
                            className={cn(
                              'flex items-center justify-between rounded-md border px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer',
                              active
                                ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]'
                                : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                            )}
                          >
                            <span>{item.shortLabel}</span>
                            {active && <Check className="h-3.5 w-3.5" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                      后端代码栈
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {BACKEND_STACKS.map((item) => {
                        const active = beDraft === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setBeDraft(item.id)}
                            className={cn(
                              'flex items-center justify-between rounded-md border px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer',
                              active
                                ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]'
                                : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                            )}
                          >
                            <span>{item.shortLabel}</span>
                            {active && <Check className="h-3.5 w-3.5" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5">
                    <span className="text-[11px] text-[var(--text-muted)]">
                      将在下一次生成时应用
                    </span>
                    <button
                      type="button"
                      onClick={() => void applyStackChange()}
                      className="rounded-md bg-[var(--action-primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
                    >
                      应用配置
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={goHome}
              title="新建会话"
              className="hidden md:inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] px-2 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建</span>
            </button>
          </>
        )}
      </div>

      {/* 中央：顶栏版本控制条 */}
      <div className="flex shrink-0 items-center justify-center">
        {currentSession && <VersionDropdown />}
      </div>

      {/* 右侧：分享按钮 + 模型状态胶囊 + 主题切换 */}
      <div className="flex flex-1 items-center justify-end gap-1.5 sm:gap-2">
        {canShare && (
          <div ref={shareRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setSharePopoverOpen(!sharePopoverOpen)}
              title={
                hasActiveShare
                  ? '查看与管理公开分享链接'
                  : hasPausedShare
                    ? '当前分享已暂停公开，点击管理或恢复'
                    : '发布当前作品公开预览链接'
              }
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 sm:px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                hasActiveShare || hasPausedShare || sharePopoverOpen
                  ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]',
              )}
            >
              {hasActiveShare && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-success)]" />
              )}
              {hasPausedShare && (
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    latestShare?.status === 'reported'
                      ? 'bg-[var(--status-danger)]'
                      : 'bg-[var(--status-warning)]',
                  )}
                />
              )}
              <Share2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span className="hidden sm:inline">
                {hasActiveShare ? '已分享' : hasPausedShare ? '已暂停' : '分享'}
              </span>
            </button>

            <SharePopover />
          </div>
        )}

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="flex h-7 max-w-[220px] xl:max-w-[280px] items-center gap-1.5 sm:gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 sm:px-2.5 text-[12px] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          title={modelPillTooltip}
        >
          <span
            className={cn(
              'h-1.5 w-1.5 shrink-0 rounded-full',
              isByokActive || providerReady
                ? 'bg-[var(--status-success)]'
                : 'bg-[var(--status-warning)]',
            )}
          />
          {isByokActive ? (
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
          ) : (
            <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          {isByokActive ? (
            <>
              <span className="hidden sm:inline truncate font-medium">
                {byokHasDistinctOverride ? '个人 Key · 双模型' : '个人 Key'}
              </span>
              <span className="hidden sm:inline shrink-0 rounded bg-[var(--status-success-soft)] px-1 py-0.5 font-mono text-[9.5px] font-medium leading-none text-[var(--status-success)]">
                BYOK
              </span>
            </>
          ) : isDualDistinct ? (
            <>
              <span className="hidden sm:inline xl:hidden truncate font-medium">
                思考/执行双模型
              </span>
              <span className="hidden xl:inline truncate font-medium">
                {thinkingShortLabel} → {executionShortLabel}
              </span>
            </>
          ) : (
            <>
              <span className="hidden sm:inline truncate font-medium">
                {singleProviderLabel}
              </span>
              {singleModelLabel && (
                <span className="hidden xl:inline truncate font-mono text-[11px] text-[var(--text-muted)]">
                  · {singleModelLabel}
                </span>
              )}
            </>
          )}
        </button>

        {showAdminEntry && (
          <a
            href="/admin"
            title="管理后台"
            aria-label="管理后台"
            className="hidden sm:flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
          >
            <Shield className="h-3.5 w-3.5" />
          </a>
        )}

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
          className={cn(
            'h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer',
            currentSession ? 'hidden sm:flex' : 'flex',
          )}
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>

        {/* 账号菜单 / 游客登录入口 */}
        {authenticated && user ? (
          <div ref={accountRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setAccountMenuOpen((prev) => !prev)}
              aria-expanded={accountMenuOpen}
              aria-haspopup="menu"
              title={`${user.displayName}${user.email ? ` (${user.email})` : ''}`}
              className={cn(
                'flex h-7 max-w-[168px] items-center gap-1.5 rounded-full border pl-1 pr-2 text-[12px] transition-colors cursor-pointer',
                accountMenuOpen
                  ? 'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <UserAvatar
                avatarUrl={user.avatarUrl}
                displayName={user.displayName}
                email={user.email}
                seed={user.id}
                size="xs"
              />
              <span className="hidden sm:inline max-w-[100px] truncate font-medium">
                {user.displayName}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            </button>

            {accountMenuOpen && (
              <div
                role="menu"
                className="fixed inset-x-3 top-14 z-50 max-h-[calc(100dvh-72px)] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-1.5 sm:w-64"
              >
                <div className="rounded-lg bg-[var(--bg-canvas)]/75 px-2.5 py-2 mb-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <UserAvatar
                      avatarUrl={user.avatarUrl}
                      displayName={user.displayName}
                      email={user.email}
                      seed={user.id}
                      size="md"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {user.displayName}
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {user.email || (user.username ? `@${user.username}` : '第三方登录账号')}
                      </div>
                    </div>
                  </div>
                  {user.email && (
                    <div className="mt-2 flex items-center justify-between border-t border-[var(--border-subtle)] pt-1.5 text-[11px]">
                      <span className="text-[var(--text-muted)]">邮箱状态</span>
                      {user.emailVerified ? (
                        <span className="inline-flex items-center gap-1 font-medium text-[var(--status-success)]">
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
                          className="inline-flex items-center gap-1 font-medium text-[var(--status-warning)] hover:underline cursor-pointer"
                        >
                          <ShieldAlert className="h-3 w-3" />
                          <span>未验证 · 去验证</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* 今日配额 / BYOK 状态块 */}
                {quota && (
                  <div className="mb-1.5">
                    {quota.isByokActive ? (
                      <div className="rounded-lg border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2.5 py-2 space-y-1.5">
                        <div className="flex items-start gap-1.5 text-[11.5px] font-medium text-[var(--status-success)] leading-snug">
                          <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>个人自带 Key 模式（不扣站点额度）</span>
                        </div>
                        {canConfigureByok && (
                          <div className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
                            <span className="font-mono tabular-nums">
                              今日个人调用 {quota.byokRuns} 次
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setAccountMenuOpen(false);
                                openByokSettings();
                              }}
                              className="font-medium text-[var(--status-success)] hover:underline cursor-pointer"
                            >
                              管理个人 Key
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      (() => {
                        const isUnlimitedRuns = quota.unlimited || quota.dailyRunLimit <= 0;
                        const remainingRuns = isUnlimitedRuns
                          ? null
                          : (quota.remainingRuns ??
                            Math.max(0, quota.dailyRunLimit - quota.usedRuns));
                        const runExhausted = remainingRuns !== null && remainingRuns <= 0;
                        const runLow =
                          !runExhausted &&
                          remainingRuns !== null &&
                          quota.dailyRunLimit > 0 &&
                          remainingRuns / quota.dailyRunLimit < 0.15;

                        const hasTokenLimit = !quota.unlimited && quota.dailyTokenLimit > 0;
                        const tokenRatio = hasTokenLimit
                          ? Math.min(100, Math.round((quota.usedTokens / quota.dailyTokenLimit) * 100))
                          : 0;
                        const tokenBarClass =
                          tokenRatio >= 95
                            ? 'bg-[var(--status-danger)]'
                            : tokenRatio >= 85
                              ? 'bg-[var(--status-warning)]'
                              : 'bg-[var(--accent-focus)]';

                        return (
                          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2.5 py-2 space-y-1.5">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-medium text-[var(--text-secondary)]">
                                今日配额
                              </span>
                              {canConfigureByok && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAccountMenuOpen(false);
                                    openByokSettings();
                                  }}
                                  className="font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
                                >
                                  配置个人 Key
                                </button>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="text-[var(--text-muted)]">生成次数</span>
                              <span
                                className={cn(
                                  'font-mono tabular-nums font-medium',
                                  runExhausted
                                    ? 'text-[var(--status-danger)]'
                                    : runLow
                                      ? 'text-[var(--status-warning)]'
                                      : 'text-[var(--text-primary)]',
                                )}
                              >
                                {isUnlimitedRuns
                                  ? `无限（已用 ${quota.usedRuns} 次）`
                                  : `已用 ${quota.usedRuns} / ${quota.dailyRunLimit} 次`}
                              </span>
                            </div>

                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2 text-[10.5px]">
                                <span className="text-[var(--text-muted)]">今日 Token</span>
                                <span
                                  title={
                                    quota.cachedTokens > 0
                                      ? `含缓存命中 ${quota.cachedTokens.toLocaleString()} tok`
                                      : undefined
                                  }
                                  className="font-mono tabular-nums text-[var(--text-secondary)]"
                                >
                                  {hasTokenLimit
                                    ? `${formatCompactTokens(quota.usedTokens)} / ${formatCompactTokens(quota.dailyTokenLimit)}`
                                    : `${formatCompactTokens(quota.usedTokens)} · 无上限`}
                                </span>
                              </div>
                              {hasTokenLimit && (
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                  <div
                                    style={{ width: `${tokenRatio}%` }}
                                    className={cn(
                                      'h-full rounded-full transition-all duration-300',
                                      tokenBarClass,
                                    )}
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })()
                    )}
                  </div>
                )}

                <a
                  href="/profile"
                  role="menuitem"
                  onClick={(e) => {
                    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                      e.preventDefault();
                      setAccountMenuOpen(false);
                      openProfile('profile');
                    }
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <User className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>个人中心</span>
                </a>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    openProfile('security');
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>安全与设备</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    toggleTheme();
                    setAccountMenuOpen(false);
                  }}
                  className="flex sm:hidden w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  {theme === 'dark' ? (
                    <Sun className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  ) : (
                    <Moon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  )}
                  <span>{theme === 'dark' ? '切换亮色主题' : '切换深色主题'}</span>
                </button>

                {showAdminEntry && (
                  <a
                    href="/admin"
                    role="menuitem"
                    className="flex sm:hidden w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <Shield className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>管理后台</span>
                  </a>
                )}

                <div className="my-1 h-px bg-[var(--border-subtle)]" />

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
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 transition-colors cursor-pointer"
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
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-2 sm:px-2.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
          >
            <LogIn className="h-3.5 w-3.5" />
            <span className="sm:hidden">登录</span>
            <span className="hidden sm:inline">登录 / 注册</span>
          </button>
        )}
      </div>
    </header>
  );
}
