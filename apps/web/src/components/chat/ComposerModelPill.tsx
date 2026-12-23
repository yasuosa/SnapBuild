import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Cpu,
  ExternalLink,
  Eye,
  KeyRound,
  Loader2,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { ProviderSettingsItem } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import {
  DRAFT_ROUTING_KEY,
  isProviderVisionCapable,
  resolveEffectivePlatformRouting,
  sanitizeSessionRoutingOverride,
  useWorkspaceStore,
} from '../../stores/useWorkspaceStore';

function shortenModelLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutVendor = trimmed.includes('/')
    ? trimmed.slice(trimmed.lastIndexOf('/') + 1)
    : trimmed;
  return withoutVendor.replace(/-\d{8}$/, '');
}

function getProviderModelTag(item: ProviderSettingsItem): string {
  return typeof item.config.model === 'string' && item.config.model.trim()
    ? shortenModelLabel(item.config.model)
    : '';
}

export interface ComposerModelPillProps {
  /** 传具体 sessionId 或 '__draft__'；默认自动按当前会话解析 */
  routingKey?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * 统一挂载于对话输入框底部工具栏的轻量级 C 端模型选择器（首页与工作台共用）：
 * - 点击展开紧凑浮层，仅展示已启用且已就绪的模型，支持一键切换当前会话模型；
 * - 个人自带 Key (BYOK) 与高级角色分工收拢为底部次级入口，避免首次点选即弹出复杂配置面板。
 */
export function ComposerModelPill({
  routingKey: explicitKey,
  disabled = false,
  className,
}: ComposerModelPillProps) {
  const currentSessionId = useWorkspaceStore((s) => s.currentSession?.id ?? null);
  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const modelRouting = useWorkspaceStore((s) => s.modelRouting);
  const sessionRoutingOverrides = useWorkspaceStore((s) => s.sessionRoutingOverrides);
  const setSessionRoutingOverride = useWorkspaceStore((s) => s.setSessionRoutingOverride);
  const clearSessionRoutingOverride = useWorkspaceStore((s) => s.clearSessionRoutingOverride);
  const agentMode = useWorkspaceStore((s) => s.agentMode);
  const allowUserByokFromStore = useWorkspaceStore((s) => s.allowUserByok);
  const canEditGlobal = useWorkspaceStore((s) => s.canEditGlobal);
  const openByokSettings = useWorkspaceStore((s) => s.openByokSettings);
  const openModelSettings = useWorkspaceStore((s) => s.openModelSettings);

  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const authConfig = useAuthStore((s) => s.authConfig);
  const quota = useAuthStore((s) => s.quota);
  const refreshQuota = useAuthStore((s) => s.refreshQuota);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const isAdmin = canEditGlobal || isAdminSession || user?.role === 'admin';
  const allowByok =
    allowUserByokFromStore !== false &&
    authConfig.allowUserByok !== false &&
    quota?.allowUserByok !== false;
  const isByokActive = Boolean(authenticated && quota?.isByokActive);

  const [open, setOpen] = useState(false);
  const [switchingByok, setSwitchingByok] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const routingKey = explicitKey ?? currentSessionId ?? DRAFT_ROUTING_KEY;
  const sessionOverride = sanitizeSessionRoutingOverride(sessionRoutingOverrides[routingKey]);

  const readyPlatformProviders = useMemo(
    () =>
      providers.filter(
        (p) => p.enabled !== false && (!p.meta.requiresApiKey || p.isConfigured),
      ),
    [providers],
  );

  const platformDefaultRouting = useMemo(
    () =>
      resolveEffectivePlatformRouting({
        providers,
        activeProviderId,
        modelRouting,
        sessionOverride: null,
      }),
    [providers, activeProviderId, modelRouting],
  );

  const platformRouting = useMemo(
    () =>
      resolveEffectivePlatformRouting({
        providers,
        activeProviderId,
        modelRouting,
        sessionOverride,
      }),
    [providers, activeProviderId, modelRouting, sessionOverride],
  );

  const platformDefaultIsDual = Boolean(
    platformDefaultRouting.isDualDistinct && platformDefaultRouting.dualAgentEnabled,
  );

  const activeProvider =
    readyPlatformProviders.find((p) => p.meta.id === activeProviderId) ??
    readyPlatformProviders.find((p) => p.isActive) ??
    readyPlatformProviders[0];

  const effectiveDualEnabled =
    sessionOverride?.enableDualAgent !== undefined
      ? sessionOverride.enableDualAgent
      : (modelRouting?.enableDualAgent ?? true);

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
  const showByokDual = byokHasDistinctOverride && effectiveDualEnabled && agentMode === 'agent';

  // 只有双阶段接力开关开启且当前处于构建模式时，才展示思考 → 执行接力箭头
  const showPlatformDual =
    !isByokActive &&
    platformRouting.isDualDistinct &&
    platformRouting.dualAgentEnabled &&
    agentMode === 'agent';

  const activeRoleTarget =
    agentMode === 'plan' ? platformRouting.thinking : platformRouting.execution;
  const providerReady = isByokActive
    ? true
    : showPlatformDual
      ? platformRouting.thinking.ready && platformRouting.execution.ready
      : activeRoleTarget.ready;

  const thinkingShort = shortenModelLabel(
    platformRouting.thinking.model || platformRouting.thinking.providerName,
  );
  const executionShort = shortenModelLabel(
    platformRouting.execution.model || platformRouting.execution.providerName,
  );
  const activeSingleShort = shortenModelLabel(
    activeRoleTarget.model ||
      activeRoleTarget.providerName ||
      activeProvider?.meta.name ||
      '未配置模型',
  );

  // 判断当前是否处于「平台默认单模型」或「单模型自定义选中」
  const isCustomMultiRoleOverride = Boolean(
    !isByokActive &&
      sessionOverride &&
      (sessionOverride.visionProviderId ||
        sessionOverride.thinkingModel ||
        sessionOverride.executionModel ||
        (sessionOverride.thinkingProviderId &&
          sessionOverride.executionProviderId &&
          sessionOverride.thinkingProviderId !== sessionOverride.executionProviderId) ||
        Boolean(sessionOverride.enableDualAgent && platformRouting.isDualDistinct)),
  );

  const selectedSingleProviderId: string | null = (() => {
    if (isByokActive || isCustomMultiRoleOverride) return null;
    if (!sessionOverride) {
      return platformDefaultIsDual ? null : (platformDefaultRouting.execution.providerId || null);
    }
    return sessionOverride.executionProviderId || sessionOverride.thinkingProviderId || null;
  })();

  const updatePopoverPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const popoverWidth = Math.min(304, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - popoverWidth - 8));
    const spaceAbove = rect.top;
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceAbove >= 260 || spaceAbove >= spaceBelow) {
      setPopoverPos({ left, bottom: window.innerHeight - rect.top + 6 });
    } else {
      setPopoverPos({ left, top: rect.bottom + 6 });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePopoverPosition();
  }, [open, updatePopoverPosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onViewportChange = () => updatePopoverPosition();
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, updatePopoverPosition]);

  const ensurePlatformMode = async (): Promise<boolean> => {
    if (!isByokActive) return true;
    setSwitchingByok(true);
    try {
      await api.toggleMyByok(false);
      await refreshQuota();
      return true;
    } catch (err) {
      toast.error(
        '切换回平台模型失败',
        err instanceof Error ? err.message : undefined,
      );
      return false;
    } finally {
      setSwitchingByok(false);
    }
  };

  const handleSelectPlatformDefault = async () => {
    if (switchingByok) return;
    const ok = await ensurePlatformMode();
    if (!ok) return;
    clearSessionRoutingOverride(routingKey);
    setOpen(false);
  };

  const handleSelectSinglePlatformProvider = async (item: ProviderSettingsItem) => {
    if (switchingByok) return;
    const ok = await ensurePlatformMode();
    if (!ok) return;

    const isDefaultSingle =
      !platformDefaultIsDual &&
      platformDefaultRouting.execution.providerId === item.meta.id &&
      platformDefaultRouting.thinking.providerId === item.meta.id &&
      !modelRouting?.execution.model &&
      !modelRouting?.thinking.model;

    if (isDefaultSingle) {
      clearSessionRoutingOverride(routingKey);
    } else {
      setSessionRoutingOverride(routingKey, {
        thinkingProviderId: item.meta.id,
        thinkingModel: null,
        executionProviderId: item.meta.id,
        executionModel: null,
        enableDualAgent: false,
      });
    }
    setOpen(false);
  };

  const handleOpenByok = () => {
    setOpen(false);
    if (!authenticated) {
      openAuthModal('login', '登录后可配置你的个人自带 Key (BYOK)');
      return;
    }
    openByokSettings();
  };

  const handleOpenAdvancedRouting = () => {
    setOpen(false);
    openModelSettings(undefined, 'routing');
  };

  const handleOpenAdminModels = () => {
    setOpen(false);
    if (typeof window !== 'undefined') {
      window.open('/admin/models', '_blank', 'noopener,noreferrer');
    }
  };

  const tooltip = isByokActive
    ? '当前使用个人自带 Key (BYOK)，点击切换模型'
    : showPlatformDual
      ? `自动协作：${thinkingShort} → ${executionShort}，点击切换模型`
      : `当前模型：${activeSingleShort}，点击切换模型`;

  const popoverNode =
    open && popoverPos && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="选择模型"
            style={{
              position: 'fixed',
              left: `${popoverPos.left}px`,
              ...(popoverPos.top !== undefined ? { top: `${popoverPos.top}px` } : {}),
              ...(popoverPos.bottom !== undefined ? { bottom: `${popoverPos.bottom}px` } : {}),
              width: `${Math.min(304, window.innerWidth - 16)}px`,
            }}
            className="z-[70] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xl"
          >
            {/* 极简头部 */}
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
              <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                选择模型
              </span>
              <span className="text-[10.5px] text-[var(--text-muted)]">
                {isByokActive ? '个人 Key 生效中' : '当前会话生效'}
              </span>
            </div>

            {/* 模型列表：只展示已启用且就绪的渠道 */}
            <div className="max-h-64 overflow-y-auto p-1.5 space-y-0.5">
              {platformDefaultIsDual && (
                <button
                  type="button"
                  disabled={switchingByok}
                  onClick={() => void handleSelectPlatformDefault()}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer disabled:opacity-50',
                    !isByokActive && !sessionOverride
                      ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : 'hover:bg-[var(--bg-hover)] text-[var(--text-primary)]',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                      <span className="truncate text-[12.5px] font-medium">自动协作</span>
                      <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
                        推荐
                      </span>
                    </div>
                    <div className="mt-0.5 truncate pl-5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      {shortenModelLabel(
                        platformDefaultRouting.thinking.model ||
                          platformDefaultRouting.thinking.providerName,
                      )}{' '}
                      →{' '}
                      {shortenModelLabel(
                        platformDefaultRouting.execution.model ||
                          platformDefaultRouting.execution.providerName,
                      )}
                    </div>
                  </div>
                  {!isByokActive && !sessionOverride && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  )}
                </button>
              )}

              {readyPlatformProviders.length > 0 ? (
                readyPlatformProviders.map((item) => {
                  const modelTag = getProviderModelTag(item);
                  const isDefaultItem =
                    !platformDefaultIsDual &&
                    item.meta.id === platformDefaultRouting.execution.providerId;
                  const isSelected = selectedSingleProviderId === item.meta.id;
                  const supportsVision = isProviderVisionCapable(item);

                  return (
                    <button
                      key={item.meta.id}
                      type="button"
                      disabled={switchingByok}
                      onClick={() => void handleSelectSinglePlatformProvider(item)}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer disabled:opacity-50',
                        isSelected
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'hover:bg-[var(--bg-hover)] text-[var(--text-primary)]',
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12.5px] font-medium">
                            {item.meta.name}
                          </span>
                          {isDefaultItem && (
                            <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                              默认
                            </span>
                          )}
                          {supportsVision && (
                            <span
                              title="支持图片理解"
                              className="inline-flex shrink-0 items-center text-indigo-500/80 dark:text-indigo-400/80"
                            >
                              <Eye className="h-3 w-3" />
                            </span>
                          )}
                        </div>
                        {modelTag && modelTag.toLowerCase() !== item.meta.name.trim().toLowerCase() && (
                          <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                            {modelTag}
                          </div>
                        )}
                      </div>
                      {isSelected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                      )}
                    </button>
                  );
                })
              ) : (
                <div className="px-2.5 py-3 text-center text-[11.5px] text-[var(--text-muted)]">
                  暂无已启用的平台模型
                </div>
              )}

              {isCustomMultiRoleOverride && (
                <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)]/60 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                  <span className="truncate">当前使用自定义高级分工</span>
                  <button
                    type="button"
                    onClick={() => void handleSelectPlatformDefault()}
                    className="shrink-0 font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
                  >
                    恢复默认
                  </button>
                </div>
              )}

              {isByokActive && (
                <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-[var(--status-success)]/30 bg-[var(--status-success-soft)]/70 px-2.5 py-1.5 text-[11px] text-[var(--status-success)]">
                  <span className="inline-flex items-center gap-1 truncate font-medium">
                    <KeyRound className="h-3 w-3 shrink-0" />
                    <span>个人自带 Key 使用中</span>
                  </span>
                  <button
                    type="button"
                    disabled={switchingByok}
                    onClick={handleOpenByok}
                    className="shrink-0 underline cursor-pointer"
                  >
                    管理
                  </button>
                </div>
              )}
            </div>

            {/* 底部极简次级入口 */}
            <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
              <div className="flex items-center gap-1">
                {allowByok && (
                  <button
                    type="button"
                    onClick={handleOpenByok}
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>个人 Key</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleOpenAdvancedRouting}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>高级分工</span>
                </button>
              </div>

              {isAdmin && (
                <button
                  type="button"
                  onClick={handleOpenAdminModels}
                  title="前往管理后台管理平台模型与启停状态"
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--accent-focus)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                >
                  <span>后台</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || switchingByok}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        title={tooltip}
        data-testid="composer-model-pill"
        className={cn(
          'inline-flex h-7 min-w-0 max-w-[175px] sm:max-w-[230px] items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50',
          open && 'border-[var(--border-default)] bg-[var(--bg-hover)] text-[var(--text-primary)]',
          className,
        )}
      >
        <span
          className={cn(
            'h-1.5 w-1.5 shrink-0 rounded-full',
            isByokActive || providerReady
              ? 'bg-[var(--status-success)]'
              : 'bg-[var(--status-warning)]',
          )}
        />
        {switchingByok ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent-focus)]" />
        ) : isByokActive ? (
          <KeyRound className="h-3 w-3 shrink-0 text-[var(--status-success)]" />
        ) : (
          <Cpu className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
        )}
        {isByokActive ? (
          <>
            <span className="truncate text-[var(--text-primary)]">
              {showByokDual ? '个人 Key · 双模型' : '个人 Key'}
            </span>
            <span className="hidden sm:inline shrink-0 rounded bg-[var(--status-success-soft)] px-1 py-0.5 font-mono text-[9.5px] font-medium leading-none text-[var(--status-success)]">
              BYOK
            </span>
          </>
        ) : showPlatformDual ? (
          <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
            {thinkingShort} → {executionShort}
          </span>
        ) : (
          <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
            {activeSingleShort}
          </span>
        )}
        <ChevronDown
          className={cn(
            'h-3 w-3 shrink-0 text-[var(--text-muted)] transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>
      {popoverNode}
    </>
  );
}
