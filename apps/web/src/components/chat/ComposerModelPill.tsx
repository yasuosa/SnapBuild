import { ChevronDown, Cpu, KeyRound } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import {
  DRAFT_ROUTING_KEY,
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

export interface ComposerModelPillProps {
  /** 传具体 sessionId 或 '__draft__'；默认自动按当前会话解析 */
  routingKey?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * 统一挂载于对话输入框底部工具栏的模型状态与切换胶囊（首页与工作台共用）：
 * - 仅在「构建双阶段接力」开关实际开启、当前处于构建模式且思考/执行模型不同时显示 `A → B`；
 * - 关闭双阶段接力后按当前模式精准显示实际生效的单个模型（规划模式显示思考模型，构建/快速模式显示执行模型）；
 * - 桌面端与 H5 移动端均可直接点击打开模型与分工配置弹窗。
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
  const agentMode = useWorkspaceStore((s) => s.agentMode);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);

  const authenticated = useAuthStore((s) => s.authenticated);
  const quota = useAuthStore((s) => s.quota);

  const isByokActive = Boolean(authenticated && quota?.isByokActive);
  const routingKey = explicitKey ?? currentSessionId ?? DRAFT_ROUTING_KEY;
  const sessionOverride = sanitizeSessionRoutingOverride(sessionRoutingOverrides[routingKey]);
  const platformRouting = resolveEffectivePlatformRouting({
    providers,
    activeProviderId,
    modelRouting,
    sessionOverride,
  });

  const activeProvider =
    providers.find((p) => p.meta.id === activeProviderId) ?? providers.find((p) => p.isActive);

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

  const tooltip = (() => {
    if (isByokActive) {
      if (byokHasDistinctOverride && sessionOverride) {
        const tLabel =
          sessionOverride.thinkingModel || sessionOverride.thinkingProviderId || '当前个人默认';
        const eLabel =
          sessionOverride.executionModel || sessionOverride.executionProviderId || '当前个人默认';
        return `当前使用个人自带 Key（BYOK）\n思考/规划：${tLabel}\n执行/写码：${eLabel}\n构建双阶段接力：${effectiveDualEnabled ? '已开启' : '已关闭'}\n点击配置模型与本会话分工`;
      }
      return '当前使用个人自带 Key 模式（不扣站点额度）\n点击配置模型与本会话分工';
    }
    const thinkingDesc = `${platformRouting.thinking.providerName}${platformRouting.thinking.model ? ` (${platformRouting.thinking.model})` : ''}`;
    const executionDesc = `${platformRouting.execution.providerName}${platformRouting.execution.model ? ` (${platformRouting.execution.model})` : ''}`;
    if (showPlatformDual) {
      return `构建双阶段接力已开启\n思考/规划：${thinkingDesc}\n执行/写码：${executionDesc}${platformRouting.hasSessionOverride ? '\n（当前会话已自定义分工）' : ''}\n点击配置或调整模型分工`;
    }
    if (agentMode === 'plan') {
      return `规划模式生效模型：${thinkingDesc}${platformRouting.hasSessionOverride ? '\n（当前会话已自定义分工）' : ''}\n点击配置或调整模型分工`;
    }
    return `当前生效模型：${executionDesc}${platformRouting.isDualDistinct ? '\n（构建双阶段接力已关闭，当前直走执行模型）' : ''}${platformRouting.hasSessionOverride ? '\n（当前会话已自定义分工）' : ''}\n点击配置或调整模型分工`;
  })();

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setSettingsOpen(true)}
      title={tooltip}
      data-testid="composer-model-pill"
      className={cn(
        'inline-flex h-7 min-w-0 max-w-[175px] sm:max-w-[230px] items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50',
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
      {isByokActive ? (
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
      <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
    </button>
  );
}
