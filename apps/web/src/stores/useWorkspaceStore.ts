import { create } from 'zustand';
import type {
  ActiveRunSnapshot,
  AgentMode,
  AgentPlanSummary,
  AgentTaskItem,
  AudioTranscriptionCapabilities,
  BackendStack,
  ContextCompactionStatus,
  ContinueRunRequest,
  CustomTemplateItem,
  FrontendStack,
  GenerateSSEEvent,
  GenerationRun,
  GenerationStep,
  InstalledPluginItem,
  McpServerItem,
  Message,
  MessageAttachment,
  ModelRoutingConfig,
  PendingQuestionSnapshot,
  ProviderSettingsItem,
  PublicSiteConfigResponse,
  QuestionAnswerItem,
  RecoverableWorkspaceSummary,
  RewindSessionMode,
  Session,
  SessionModelRoutingOverride,
  SessionSummary,
  SharedArtifact,
  SkillItem,
  SubmitApprovalRequest,
  Version,
  VersionFile,
  VisualInspectAnchor,
} from '@snapbuild/shared';
import {
  api,
  ApiClientError,
  streamContinueRun,
  streamGenerate,
  streamRunReconnect,
} from '../lib/api';
import {
  buildSkippedNotice,
  classifyAttachmentFile,
  getAttachmentFolderPrefix,
  MAX_DRAFT_IMAGES,
  MAX_DRAFT_TEXT_FILES,
  normalizeAttachmentPath,
  type SkippedAttachmentItem,
} from '../lib/attachmentFiles';
import type { FileDiffSummary } from '../lib/fileDiff';
import { isStyleSkillSlug } from '../lib/styleSkills';
import { getPreloadedSiteConfig } from '../lib/preloadedSiteConfig';
import type { SandboxVisualHealthReport } from '../components/preview/sandboxCompiler';
import { createRunStreamProcessor, type RunStreamMeta } from './runStreamProcessor';
import { isAuthBlockingError, savePendingAction, useAuthStore } from './useAuthStore';
import {
  useStreamStore,
  type LiveBuildOverlayMode,
  type LiveContinuationInfo,
  type LiveModelPhaseEvent,
  type StreamDataState,
  type StreamingFileState,
} from './useStreamStore';
import { toast } from './useToastStore';
import {
  buildQuestionAnswersPreview,
  collectEffectiveDraftPaths,
  confirmDiscardUnsavedDrafts,
  encodeSuggestionsCommentForClient,
  extractPlanFromMessageContent,
  extractPlansByMessage,
  extractRunOutcomes,
  extractSuggestionsFromMessageContent,
  findPathPrefixConflict,
  formatApprovalDecisionSummary,
  formatApprovedPlanText,
  formatPausedQuestionResumeMessage,
  getDefaultSidebarOpen,
  handleQuotaOrTrialError,
  hasUnsavedCodeDraftState,
  indexRunsByMessage,
  isServerRunId,
  MAX_CONSOLE_LOGS,
  MAX_INSPECT_ANCHORS,
  MAX_SELECTED_SKILLS,
  normalizeDraftPath,
  persistAgentMode,
  persistAutoHealedVersionIds,
  persistAutoHealEnabled,
  persistDismissedAnnouncement,
  persistSkipStylePreview,
  pickInitialFilePath,
  readDismissedAnnouncement,
  readInitialAgentMode,
  readInitialAutoHealedVersionIds,
  readInitialAutoHealEnabled,
  readInitialSkipStylePreview,
  readSessionIdFromUrl,
  sanitizeInspectAnchorsForApi,
  sanitizeMentionedFilesForApi,
  sortVersionsAsc,
  stripPlanCommentFromContent,
  syncSessionUrl,
  toSessionSummary,
  upsertSessionSummary,
  upsertVersion,
  type RunOutcomeInfo,
} from './workspaceHelpers';

export {
  encodeSuggestionsCommentForClient,
  extractPlanFromMessageContent,
  extractSuggestionsFromMessageContent,
  stripPlanCommentFromContent,
  type LiveBuildOverlayMode,
  type LiveContinuationInfo,
  type LiveModelPhaseEvent,
  type RunOutcomeInfo,
  type StreamingFileState,
};

export const DRAFT_ROUTING_KEY = '__draft__';
const SESSION_ROUTING_STORAGE_KEY = 'snapbuild_session_routing_overrides_v1';
const MAX_PERSISTED_ROUTING_OVERRIDES = 60;

export function sanitizeSessionRoutingOverride(
  input?: Partial<SessionModelRoutingOverride> | null,
): SessionModelRoutingOverride | null {
  if (!input || typeof input !== 'object') return null;
  const next: SessionModelRoutingOverride = {};
  if (typeof input.thinkingProviderId === 'string' && input.thinkingProviderId.trim()) {
    next.thinkingProviderId = input.thinkingProviderId.trim();
  }
  if (typeof input.thinkingModel === 'string' && input.thinkingModel.trim()) {
    next.thinkingModel = input.thinkingModel.trim();
  }
  if (typeof input.executionProviderId === 'string' && input.executionProviderId.trim()) {
    next.executionProviderId = input.executionProviderId.trim();
  }
  if (typeof input.executionModel === 'string' && input.executionModel.trim()) {
    next.executionModel = input.executionModel.trim();
  }
  if (typeof input.visionProviderId === 'string' && input.visionProviderId.trim()) {
    next.visionProviderId = input.visionProviderId.trim();
  }
  if (typeof input.visionModel === 'string' && input.visionModel.trim()) {
    next.visionModel = input.visionModel.trim();
  }
  if (typeof input.enableDualAgent === 'boolean') {
    next.enableDualAgent = input.enableDualAgent;
  }
  if (typeof input.enableVisionBridge === 'boolean') {
    next.enableVisionBridge = input.enableVisionBridge;
  }
  return Object.keys(next).length > 0 ? next : null;
}

function readInitialSessionRoutingOverrides(): Record<string, SessionModelRoutingOverride> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SESSION_ROUTING_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, SessionModelRoutingOverride> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const cleanKey = key.trim();
      if (!cleanKey) continue;
      const sanitized = sanitizeSessionRoutingOverride(
        value as Partial<SessionModelRoutingOverride>,
      );
      if (sanitized) {
        out[cleanKey] = sanitized;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function persistSessionRoutingOverrides(
  overrides: Record<string, SessionModelRoutingOverride>,
): Record<string, SessionModelRoutingOverride> {
  const entries = Object.entries(overrides);
  const draftEntry = entries.find(([k]) => k === DRAFT_ROUTING_KEY);
  const sessionEntries = entries
    .filter(([k]) => k !== DRAFT_ROUTING_KEY)
    .slice(-MAX_PERSISTED_ROUTING_OVERRIDES);
  const compact: Record<string, SessionModelRoutingOverride> = {};
  if (draftEntry) {
    compact[DRAFT_ROUTING_KEY] = draftEntry[1];
  }
  for (const [k, v] of sessionEntries) {
    compact[k] = v;
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SESSION_ROUTING_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // ignore storage quota errors
    }
  }
  return compact;
}

export interface EffectiveRoleTarget {
  providerId: string;
  providerName: string;
  model: string;
  ready: boolean;
  isOverridden: boolean;
  supportsVision: boolean;
}

export interface EffectiveRoutingDisplay {
  thinking: EffectiveRoleTarget;
  execution: EffectiveRoleTarget;
  vision: EffectiveRoleTarget | null;
  dualAgentEnabled: boolean;
  enableVisionBridge: boolean;
  isDualDistinct: boolean;
  hasSessionOverride: boolean;
}

export function isProviderVisionCapable(
  provider: ProviderSettingsItem | null | undefined,
): boolean {
  if (!provider) return true;
  if (typeof provider.supportsVision === 'boolean') {
    return provider.supportsVision;
  }
  if (typeof provider.config?.supportsVision === 'boolean') {
    return provider.config.supportsVision;
  }
  return true;
}

function getProviderDefaultModel(provider: ProviderSettingsItem | null | undefined): string {
  if (!provider) return '';
  return typeof provider.config.model === 'string' && provider.config.model.trim()
    ? provider.config.model.trim()
    : '';
}

export function resolveEffectivePlatformRouting(params: {
  providers: ProviderSettingsItem[];
  activeProviderId: string;
  modelRouting: ModelRoutingConfig | null;
  sessionOverride?: SessionModelRoutingOverride | null;
}): EffectiveRoutingDisplay {
  const { providers, activeProviderId, modelRouting } = params;
  const enabledProviders = providers.filter((p) => p.enabled !== false);
  const cleanOverride = sanitizeSessionRoutingOverride(params.sessionOverride);
  const fallbackProvider =
    enabledProviders.find((p) => p.meta.id === activeProviderId) ??
    enabledProviders.find((p) => p.isActive) ??
    enabledProviders.find((p) => !p.meta.requiresApiKey || p.isConfigured) ??
    enabledProviders[0] ??
    null;

  const resolveSlot = (
    overrideProviderId: string | null | undefined,
    overrideModel: string | null | undefined,
    platformSlot: ModelRoutingConfig['thinking'] | undefined,
  ): EffectiveRoleTarget => {
    const cleanOverProv = overrideProviderId?.trim() || '';
    const cleanOverModel = overrideModel?.trim() || '';
    const platformProvId = platformSlot?.providerId?.trim() || '';
    const platformModel = platformSlot?.model?.trim() || '';
    const overrideMatch = cleanOverProv
      ? enabledProviders.find((p) => p.meta.id === cleanOverProv)
      : undefined;
    const platformMatch = platformProvId
      ? enabledProviders.find((p) => p.meta.id === platformProvId)
      : undefined;
    const provider = overrideMatch ?? platformMatch ?? fallbackProvider;
    const targetId = provider?.meta.id ?? activeProviderId ?? '';
    const defaultModel = getProviderDefaultModel(provider);
    const model =
      cleanOverModel ||
      (overrideMatch ? defaultModel : platformMatch ? platformModel || defaultModel : defaultModel);

    return {
      providerId: provider?.meta.id ?? targetId,
      providerName: provider?.meta.name ?? targetId,
      model,
      ready: provider
        ? provider.enabled !== false && (!provider.meta.requiresApiKey || provider.isConfigured)
        : false,
      isOverridden: Boolean(overrideMatch || cleanOverModel),
      supportsVision: isProviderVisionCapable(provider),
    };
  };

  const resolveVisionSlot = (): EffectiveRoleTarget | null => {
    const cleanOverProv = cleanOverride?.visionProviderId?.trim() || '';
    const cleanOverModel = cleanOverride?.visionModel?.trim() || '';
    const platformProvId = modelRouting?.vision?.providerId?.trim() || '';
    const platformModel = modelRouting?.vision?.model?.trim() || '';
    const targetId = cleanOverProv || platformProvId;
    if (!targetId) return null;
    const provider = enabledProviders.find((p) => p.meta.id === targetId) ?? null;
    if (!provider) return null;
    const defaultModel = getProviderDefaultModel(provider);
    const model =
      cleanOverModel ||
      (cleanOverProv ? defaultModel : platformModel || defaultModel);

    return {
      providerId: provider.meta.id,
      providerName: provider.meta.name,
      model,
      ready: provider.enabled !== false && (!provider.meta.requiresApiKey || provider.isConfigured),
      isOverridden: Boolean(cleanOverProv || cleanOverModel),
      supportsVision: isProviderVisionCapable(provider),
    };
  };

  const thinking = resolveSlot(
    cleanOverride?.thinkingProviderId,
    cleanOverride?.thinkingModel,
    modelRouting?.thinking,
  );
  const execution = resolveSlot(
    cleanOverride?.executionProviderId,
    cleanOverride?.executionModel,
    modelRouting?.execution,
  );
  const vision = resolveVisionSlot();
  const dualAgentEnabled =
    cleanOverride?.enableDualAgent !== undefined
      ? cleanOverride.enableDualAgent
      : Boolean(modelRouting?.enableDualAgent);
  const enableVisionBridge =
    cleanOverride?.enableVisionBridge !== undefined
      ? cleanOverride.enableVisionBridge
      : Boolean(modelRouting?.enableVisionBridge ?? true);
  const isDualDistinct =
    thinking.providerId !== execution.providerId ||
    (Boolean(thinking.model) && Boolean(execution.model) && thinking.model !== execution.model);

  return {
    thinking,
    execution,
    vision,
    dualAgentEnabled,
    enableVisionBridge,
    isDualDistinct,
    hasSessionOverride: Boolean(cleanOverride),
  };
}

function formatPhaseSwitchStepSummary(
  data: Extract<GenerateSSEEvent, { event: 'model_phase_switched' }>['data'],
): string {
  const modelLabel = data.model || data.providerName || data.providerId || '默认模型';
  if (data.fallback) {
    if (data.fromPhase === 'vision' || data.phase === 'vision') {
      return data.reason
        ? `视觉解析已降级，交由 ${modelLabel} 继续处理（${data.reason}）`
        : `视觉解析暂不可用，已按图片名称交由 ${modelLabel} 继续处理`;
    }
    return data.reason
      ? `已自动降级为执行模型 ${modelLabel}（${data.reason}）`
      : `已自动降级为执行模型 ${modelLabel}`;
  }
  if (data.phase === 'vision') {
    return data.reason || `视觉解析 · ${modelLabel}`;
  }
  if (data.phase === 'thinking') {
    if (data.fromPhase === 'vision') {
      return data.reason || `视觉解析完成，交由 ${modelLabel} 进行架构思考`;
    }
    return data.reason || `架构思考阶段 · ${modelLabel}`;
  }
  if (data.phase === 'consult') {
    return data.reason || `卡壳架构会诊 · ${modelLabel}`;
  }
  if (data.fromPhase === 'vision') {
    return data.reason || `视觉解析完成，交由 ${modelLabel} 继续处理`;
  }
  if (data.fromPhase === 'thinking') {
    return data.reason || `思考完成，交由 ${modelLabel} 执行写码`;
  }
  if (data.fromPhase === 'consult') {
    return data.reason || `会诊完成，交由 ${modelLabel} 继续修复`;
  }
  return data.reason || `切换至执行模型 · ${modelLabel}`;
}

function createPhaseAwareStreamHandler(params: {
  processor: ReturnType<typeof createRunStreamProcessor>;
  runMeta: RunStreamMeta;
  set: (
    partial:
      | Partial<WorkspaceState>
      | ((state: WorkspaceState) => Partial<WorkspaceState>),
  ) => void;
  get: () => WorkspaceState;
}): (evt: GenerateSSEEvent) => void {
  const { processor, runMeta, set, get } = params;

  return (evt: GenerateSSEEvent) => {
    if (!processor.isStillActiveRun()) return;
    processor.handleEvent(evt);

    switch (evt.event) {
      case 'run_started': {
        useStreamStore.setState((stream) => ({
          liveRouting: evt.data.routing ?? stream.liveRouting,
          liveCurrentProviderId: evt.data.providerId || stream.liveCurrentProviderId,
          liveCurrentModel: evt.data.model || stream.liveCurrentModel,
        }));
        break;
      }
      case 'model_phase_switched': {
        const data = evt.data;
        if (data.runId) {
          runMeta.runId = data.runId;
          if (get().activeRunId !== data.runId) {
            set({ activeRunId: data.runId });
          }
        }
        useStreamStore.setState((stream) => {
          const now = Date.now();
          const durationMs =
            typeof data.durationMs === 'number' && Number.isFinite(data.durationMs)
              ? Math.max(0, data.durationMs)
              : 0;
          const prevPhase = stream.livePhaseEvents[stream.livePhaseEvents.length - 1];
          const isDuplicateTail = Boolean(
            prevPhase &&
              prevPhase.runId === (data.runId || stream.liveRunId || runMeta.runId) &&
              prevPhase.phase === data.phase &&
              prevPhase.fromPhase === data.fromPhase &&
              prevPhase.providerId === data.providerId &&
              prevPhase.model === data.model &&
              Boolean(prevPhase.fallback) === Boolean(data.fallback) &&
              (prevPhase.durationMs ?? 0) === durationMs &&
              prevPhase.reason === data.reason &&
              prevPhase.stepIndex === stream.liveStepIndex,
          );
          if (isDuplicateTail) {
            return {
              liveRunId: data.runId || stream.liveRunId,
              liveCurrentPhase: data.phase,
              liveCurrentProviderId: data.providerId || stream.liveCurrentProviderId,
              liveCurrentModel: data.model || stream.liveCurrentModel,
            };
          }

          const eventId = `live-phase-${stream.livePhaseEvents.length}-${data.phase}-${now}`;
          const phaseEvent: LiveModelPhaseEvent = {
            id: eventId,
            runId: data.runId || stream.liveRunId || runMeta.runId,
            phase: data.phase,
            providerId: data.providerId,
            providerName: data.providerName,
            model: data.model,
            ...(data.fromPhase ? { fromPhase: data.fromPhase } : {}),
            ...(data.reason ? { reason: data.reason } : {}),
            ...(data.fallback ? { fallback: true } : {}),
            ...(durationMs > 0 ? { durationMs } : {}),
            ...(data.usage !== undefined ? { usage: data.usage } : {}),
            stepIndex: stream.liveStepIndex,
            createdAt: now,
          };

          // 使用 kind='fallback' 确保 buildFinalizedRun 的 toolCallCount 不被阶段接力步骤虚增，
          // AgentTraceTimeline 统一按 toolName === 'model_phase_switch' 识别实时与持久化历史记录。
          const phaseStep: GenerationStep = {
            id: eventId,
            runId: phaseEvent.runId,
            stepIndex: stream.liveStepIndex,
            callId: null,
            kind: 'fallback',
            toolName: 'model_phase_switch',
            toolSource: 'builtin',
            argsPreview: {
              phase: data.phase,
              ...(data.fromPhase ? { fromPhase: data.fromPhase } : {}),
              providerId: data.providerId,
              providerName: data.providerName,
              model: data.model,
              ...(data.reason ? { reason: data.reason } : {}),
              ...(data.fallback ? { fallback: true } : {}),
              ...(data.usage ? { usage: data.usage } : {}),
            },
            resultSummary: formatPhaseSwitchStepSummary(data),
            isError: false,
            durationMs,
            createdAt: now,
          };

          return {
            liveRunId: data.runId || stream.liveRunId,
            liveCurrentPhase: data.phase,
            liveCurrentProviderId: data.providerId || stream.liveCurrentProviderId,
            liveCurrentModel: data.model || stream.liveCurrentModel,
            livePhaseEvents: [...stream.livePhaseEvents, phaseEvent],
            liveTraceSteps: [...stream.liveTraceSteps, phaseStep],
          };
        });
        break;
      }
      case 'step_start': {
        if (evt.data.phase || evt.data.providerId || evt.data.model) {
          useStreamStore.setState((stream) => ({
            liveCurrentPhase: evt.data.phase ?? stream.liveCurrentPhase,
            liveCurrentProviderId: evt.data.providerId ?? stream.liveCurrentProviderId,
            liveCurrentModel: evt.data.model ?? stream.liveCurrentModel,
          }));
        }
        break;
      }
    }
  };
}

function flushStreamReasoning(
  reasoningByMessage: Record<string, string>,
  messageId: string | null | undefined,
  streamSnap: StreamDataState,
): Record<string, string> {
  if (!messageId || !streamSnap.streamingReasoning) return reasoningByMessage;
  return {
    ...reasoningByMessage,
    [messageId]: streamSnap.streamingReasoning,
  };
}

function flushStreamTasks(
  completedTasksByRunId: Record<string, AgentTaskItem[]>,
  runId: string | null | undefined,
  streamSnap: StreamDataState,
): Record<string, AgentTaskItem[]> {
  if (!runId || streamSnap.liveTasks.length === 0) return completedTasksByRunId;
  return {
    ...completedTasksByRunId,
    [runId]: [...streamSnap.liveTasks],
  };
}

export type RightTab = 'preview' | 'code' | 'diff';
export type MobileWorkspacePane = 'chat' | 'workbench';
export type PreviewViewport = 'desktop' | 'tablet' | 'mobile';
export type PreviewStatus = 'idle' | 'compiling' | 'ready' | 'error';
export type SkillPinScope = 'turn' | 'session';
export type MarketplaceTab = 'all' | 'provider' | 'mcp' | 'skill' | 'tool' | 'template';
export type PendingApprovalState = Extract<
  GenerateSSEEvent,
  { event: 'approval_required' }
>['data'];

export interface SandboxConsoleEntry {
  id: string;
  level: 'log' | 'warn' | 'error';
  args: string[];
  timestamp: number;
}

export interface PreviewErrorState {
  phase: 'compile' | 'runtime';
  message: string;
  stack?: string;
  versionId: string | null;
}

export interface SendPromptOptions {
  baseVersionId?: string | null;
  ignoreDraftAttachments?: boolean;
  inspectAnchors?: VisualInspectAnchor[];
  mentionedFiles?: string[];
  approvedPlanText?: string;
  modeOverride?: AgentMode;
  skillSlugsOverride?: string[];
  routingOverride?: SessionModelRoutingOverride;
  confirmOverwriteDrafts?: boolean;
  errorContext?: {
    message: string;
    stack?: string;
    consoleLogs?: string[];
    autoHeal?: boolean;
  };
}

export interface WorkspaceState {
  // 会话列表与当前会话
  sessions: SessionSummary[];
  sessionsLoading: boolean;
  currentSession: Session | null;
  sessionLoading: boolean;
  messages: Message[];
  versions: Version[];
  activeVersionId: string | null;
  viewingVersionId: string | null;
  versionFilesCache: Record<string, VersionFile[]>;
  loadingVersionId: string | null;

  // 启动页语言栈草稿
  draftFrontendStack: FrontendStack;
  draftBackendStack: BackendStack;

  // 模型插件与多模型角色分工状态
  providers: ProviderSettingsItem[];
  activeProviderId: string;
  providersLoading: boolean;
  canEditGlobal: boolean;
  allowUserByok: boolean;
  modelRouting: ModelRoutingConfig | null;
  speechCapabilities: AudioTranscriptionCapabilities | null;
  sessionRoutingOverrides: Record<string, SessionModelRoutingOverride>;
  settingsOpen: boolean;
  settingsTargetProviderId: string | null;
  settingsInitialTab: 'byok' | 'global' | 'routing' | null;

  // M2.1: Agent 模式与 Skill 技能状态
  agentMode: AgentMode;
  skills: SkillItem[];
  skillsLoading: boolean;
  skillsModalOpen: boolean;
  selectedSkillSlugs: string[];
  skillPinScope: SkillPinScope;

  // M2.2 + v0.9.0: 人工审批、Agent 反问澄清、MCP 连接器与插件市场状态
  pendingApproval: PendingApprovalState | null;
  submittingApprovalId: string | null;
  pendingQuestion: PendingQuestionSnapshot | null;
  submittingQuestion: boolean;
  mcpServers: McpServerItem[];
  mcpLoading: boolean;
  selectedMcpSlugs: string[];
  mcpSelectionCustomized: boolean;
  marketplaceOpen: boolean;
  marketplaceInitialTab: MarketplaceTab;
  installedPlugins: InstalledPluginItem[];
  customTemplates: CustomTemplateItem[];

  // M2.1 + M4.1 + M4.3: Agent 工具轨迹与运行态（历史持久化与低频控制，高频流状态见 useStreamStore）
  runsByMessageId: Record<string, GenerationRun>;
  runOutcomeByRunId: Record<string, RunOutcomeInfo>;
  activeRunId: string | null;
  lastRunDurationMs: number | null;
  lastRunIsByok: boolean;
  recoverableWorkspace: RecoverableWorkspaceSummary | null;
  recoveringWorkspace: boolean;

  // M2.1: 当前会话分享状态
  sessionShares: SharedArtifact[];
  sessionSharesLoading: boolean;
  sharePopoverOpen: boolean;

  // M2.3: 多模态与文件夹附件草稿 + 站点运维配置状态
  draftAttachments: MessageAttachment[];
  uploadingAttachments: boolean;
  attachmentNotice: string | null;
  siteConfig: PublicSiteConfigResponse | null;
  dismissedAnnouncementText: string | null;

  // 工作台布局与交互状态
  sidebarOpen: boolean;
  rightTab: RightTab;
  mobilePane: MobileWorkspacePane;
  viewport: PreviewViewport;
  isFullscreenPreview: boolean;
  isResizingPane: boolean;
  selectedFilePath: string | null;
  restoreTargetVersionId: string | null;
  rewindTarget: { messageId: string; mode?: RewindSessionMode } | null;

  // 生成控制与持久化结果（高频流式 delta 已隔离至 useStreamStore）
  isGenerating: boolean;
  abortController: AbortController | null;
  reasoningByMessage: Record<string, string>;
  fileChangesByMessage: Record<string, FileDiffSummary[]>;

  // 沙箱预览状态
  previewStatus: PreviewStatus;
  previewError: PreviewErrorState | null;
  visualHealth: SandboxVisualHealthReport | null;
  sandboxRestartKey: number;

  // M4.2 + v0.16.0: 视觉点选、Figma 级设计直调、Theme Studio、沙箱控制台与首渲自愈
  inspectMode: boolean;
  designMode: boolean;
  themeStudioOpen: boolean;
  inspectAnchors: VisualInspectAnchor[];
  hoveredInspectAnchor: VisualInspectAnchor | null;
  focusComposerSignal: number;
  composerPrefill: { text: string; seq: number } | null;
  consoleLogs: SandboxConsoleEntry[];
  autoHealEnabled: boolean;
  skipStylePreview: boolean;
  autoHealedVersionIds: Record<string, boolean>;
  // 仅记录实时 SSE version_created 到达的 AI 版本客户端时间戳，避免客户端与服务端时钟偏移影响首渲自愈判断
  freshAiVersionAtById: Record<string, number>;

  // M4.2: 代码视图内存草稿（跨 Tab 持久）
  draftFiles: Record<string, string>;
  draftDeletedPaths: string[];

  // M4.2: Plan 规划模式、已归档任务清单与上下文压缩
  completedTasksByRunId: Record<string, AgentTaskItem[]>;
  planByMessageId: Record<string, AgentPlanSummary>;
  contextStatus: ContextCompactionStatus | null;
  compactingContext: boolean;

  // Actions
  bootstrap: () => Promise<void>;
  resetWorkspaceForAuthChange: () => void;
  abortLocalGenerationForAuth: () => void;
  refreshSessions: () => Promise<void>;
  refreshProviders: () => Promise<void>;
  refreshModelRouting: () => Promise<void>;
  refreshAudioCapabilities: () => Promise<void>;
  setSessionRoutingOverride: (
    sessionIdOrDraft: string,
    patch: Partial<SessionModelRoutingOverride>,
  ) => void;
  clearSessionRoutingOverride: (sessionIdOrDraft: string) => void;
  refreshSkills: () => Promise<void>;
  refreshMcpServers: () => Promise<void>;
  setMcpServers: (servers: McpServerItem[]) => void;
  toggleMcpSlug: (slug: string) => void;
  resetMcpSelection: () => void;
  refreshInstalledPlugins: () => Promise<void>;
  setInstalledPlugins: (plugins: InstalledPluginItem[]) => void;
  refreshCustomTemplates: () => Promise<void>;
  openMarketplace: (tab?: MarketplaceTab) => void;
  closeMarketplace: () => void;
  setMarketplaceOpen: (open: boolean, tab?: MarketplaceTab) => void;
  openModelSettings: (providerId?: string, tab?: 'byok' | 'global' | 'routing') => void;
  openByokSettings: () => void;
  respondToApproval: (
    decision: SubmitApprovalRequest['decision'],
    reason?: string,
  ) => Promise<void>;
  submitQuestionAnswer: (
    action: 'submit' | 'skip',
    answers?: QuestionAnswerItem[],
    freeformReply?: string,
  ) => Promise<void>;
  resumePausedQuestion: (
    runId: string,
    action: 'submit' | 'skip',
    answers?: QuestionAnswerItem[],
    userHint?: string,
  ) => Promise<void>;
  setSkills: (skills: SkillItem[]) => void;
  setAgentMode: (mode: AgentMode) => void;
  setSkillsModalOpen: (open: boolean) => void;
  toggleSkillSlug: (slug: string) => void;
  selectStyleSkill: (slug: string | null) => void;
  addSkillSlug: (slug: string) => boolean;
  removeSkillSlug: (slug: string) => void;
  setSelectedSkillSlugs: (slugs: string[]) => void;
  clearSelectedSkills: () => void;
  setSkillPinScope: (scope: SkillPinScope) => void;
  ensureRunSteps: (messageId: string, runId: string) => Promise<void>;
  reattachActiveRun: (sessionId: string, snapshot: ActiveRunSnapshot) => Promise<void>;
  recoverWorkspaceSnapshot: () => Promise<Version | null>;

  refreshCurrentSessionShares: (sessionId?: string) => Promise<void>;
  setSharePopoverOpen: (open: boolean) => void;
  upsertSessionShare: (share: SharedArtifact) => void;
  removeSessionShare: (shareId: string) => void;

  // M2.3: 附件草稿与全站公告动作
  refreshSiteConfig: () => Promise<void>;
  addDraftFiles: (
    files: File[],
    relativePaths?: string[],
    preSkipped?: SkippedAttachmentItem[],
  ) => Promise<void>;
  removeDraftAttachment: (id: string) => Promise<void>;
  removeDraftFolder: (folderPrefix: string) => Promise<void>;
  clearDraftNotice: () => void;
  dismissAnnouncement: () => void;

  setDraftFrontendStack: (stack: FrontendStack) => void;
  setDraftBackendStack: (stack: BackendStack) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setRightTab: (tab: RightTab) => void;
  setMobilePane: (pane: MobileWorkspacePane) => void;
  setViewport: (viewport: PreviewViewport) => void;
  setFullscreenPreview: (fullscreen: boolean) => void;
  setResizingPane: (resizing: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setSelectedFilePath: (path: string | null) => void;
  setPreviewStatus: (status: PreviewStatus) => void;
  setPreviewError: (error: PreviewErrorState | null) => void;
  setVisualHealth: (report: SandboxVisualHealthReport | null) => void;
  restartSandbox: () => void;
  openRestoreModal: (versionId: string) => void;
  closeRestoreModal: () => void;
  openRewindModal: (messageId: string, mode?: RewindSessionMode) => void;
  closeRewindModal: () => void;

  goHome: () => void;
  selectSession: (sessionId: string) => Promise<void>;
  createSessionAndGenerate: (params: {
    prompt: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    title?: string;
    ignoreDraftAttachments?: boolean;
    inspectAnchors?: VisualInspectAnchor[];
    mentionedFiles?: string[];
    approvedPlanText?: string;
    skillSlugsOverride?: string[];
  }) => Promise<void>;
  renameSession: (sessionId: string, title: string) => Promise<void>;
  updateCurrentSessionStack: (
    frontendStack: FrontendStack,
    backendStack: BackendStack,
  ) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<void>;

  selectViewingVersion: (versionId: string) => Promise<void>;
  returnToLatestVersion: () => Promise<void>;
  confirmRestoreVersion: (versionId: string) => Promise<void>;
  confirmRewindSession: () => Promise<void>;

  sendPrompt: (prompt: string, options?: SendPromptOptions) => Promise<void>;
  continueFromRun: (
    runId: string,
    userHint?: string,
    options?: {
      questionAction?: 'submit' | 'skip';
      questionAnswers?: QuestionAnswerItem[];
      optimisticUserText?: string;
    },
  ) => Promise<void>;
  pauseAndSaveContinuation: () => Promise<void>;
  stopGeneration: (silent?: boolean, options?: { cancelServer?: boolean }) => void;
  saveManualEdit: (
    files: Array<{ path: string; content: string }>,
    summary?: string,
  ) => Promise<boolean>;
  fixPreviewError: (overrideError?: {
    message: string;
    stack?: string;
    consoleLogs?: string[];
    autoHeal?: boolean;
  }) => Promise<void>;
  rollbackToPreviousVersion: () => Promise<void>;
  applyProviderUpdate: (provider: ProviderSettingsItem, activeProviderId: string) => void;

  // M4.2 Actions: 视觉点选、Console、自愈、内存草稿、单文件撤回、Plan 与上下文压缩
  setInspectMode: (enabled: boolean) => void;
  toggleInspectMode: () => void;
  setDesignMode: (enabled: boolean) => void;
  toggleDesignMode: () => void;
  setThemeStudioOpen: (open: boolean) => void;
  toggleThemeStudio: () => void;
  addInspectAnchor: (anchor: VisualInspectAnchor) => void;
  removeInspectAnchor: (id: string) => void;
  clearInspectAnchors: () => void;
  setHoveredInspectAnchor: (anchor: VisualInspectAnchor | null) => void;
  requestFocusComposer: () => void;

  appendConsoleLog: (entry: {
    id?: string;
    level: 'log' | 'warn' | 'error';
    args: string[];
    timestamp?: number;
  }) => void;
  clearConsoleLogs: () => void;
  setAutoHealEnabled: (enabled: boolean) => void;
  setSkipStylePreview: (skip: boolean) => void;
  markVersionAutoHealed: (versionId: string) => void;

  setDraftFile: (path: string, content: string) => void;
  createDraftFile: (path: string, initialContent?: string) => boolean;
  renameDraftFile: (oldPath: string, newPath: string) => boolean;
  deleteDraftFile: (path: string) => void;
  discardDraftFiles: () => void;
  commitDraftFiles: (verifyBuild?: boolean) => Promise<boolean>;

  revertSingleFileFromVersion: (
    path: string,
    baselineContent: string | undefined,
  ) => Promise<boolean>;

  compactCurrentSession: () => Promise<void>;
  executeApprovedPlan: (
    plan: AgentPlanSummary,
    options?: {
      sourceMessageId?: string;
      sourceActiveSkills?: string[];
    },
  ) => Promise<void>;
}

let sessionLoadSeq = 0;

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  sessions: [],
  sessionsLoading: false,
  currentSession: null,
  sessionLoading: false,
  messages: [],
  versions: [],
  activeVersionId: null,
  viewingVersionId: null,
  versionFilesCache: {},
  loadingVersionId: null,

  draftFrontendStack: 'react-ts',
  draftBackendStack: 'none',

  providers: [],
  activeProviderId: '',
  providersLoading: false,
  canEditGlobal: false,
  allowUserByok: true,
  modelRouting: null,
  speechCapabilities: null,
  sessionRoutingOverrides: readInitialSessionRoutingOverrides(),
  settingsOpen: false,
  settingsTargetProviderId: null,
  settingsInitialTab: null,

  agentMode: readInitialAgentMode(),
  skills: [],
  skillsLoading: false,
  skillsModalOpen: false,
  selectedSkillSlugs: [],
  skillPinScope: 'turn',

  pendingApproval: null,
  submittingApprovalId: null,
  pendingQuestion: null,
  submittingQuestion: false,
  mcpServers: [],
  mcpLoading: false,
  selectedMcpSlugs: [],
  mcpSelectionCustomized: false,
  marketplaceOpen: false,
  marketplaceInitialTab: 'all',
  installedPlugins: [],
  customTemplates: [],

  runsByMessageId: {},
  runOutcomeByRunId: {},
  activeRunId: null,
  lastRunDurationMs: null,
  lastRunIsByok: false,
  recoverableWorkspace: null,
  recoveringWorkspace: false,

  sessionShares: [],
  sessionSharesLoading: false,
  sharePopoverOpen: false,

  draftAttachments: [],
  uploadingAttachments: false,
  attachmentNotice: null,
  siteConfig: getPreloadedSiteConfig(),
  dismissedAnnouncementText: readDismissedAnnouncement(),

  sidebarOpen: getDefaultSidebarOpen(),
  rightTab: 'preview',
  mobilePane: 'chat',
  viewport: 'desktop',
  isFullscreenPreview: false,
  isResizingPane: false,
  selectedFilePath: null,
  restoreTargetVersionId: null,
  rewindTarget: null,

  isGenerating: false,
  abortController: null,
  reasoningByMessage: {},
  fileChangesByMessage: {},

  previewStatus: 'idle',
  previewError: null,
  visualHealth: null,
  sandboxRestartKey: 0,

  inspectMode: false,
  designMode: false,
  themeStudioOpen: false,
  inspectAnchors: [],
  hoveredInspectAnchor: null,
  focusComposerSignal: 0,
  composerPrefill: null,
  consoleLogs: [],
  autoHealEnabled: readInitialAutoHealEnabled(),
  skipStylePreview: readInitialSkipStylePreview(),
  autoHealedVersionIds: readInitialAutoHealedVersionIds(),
  freshAiVersionAtById: {},

  draftFiles: {},
  draftDeletedPaths: [],

  completedTasksByRunId: {},
  planByMessageId: {},
  contextStatus: null,
  compactingContext: false,

  bootstrap: async () => {
    const authState = useAuthStore.getState();
    const isGuestRestricted =
      !authState.authenticated &&
      authState.authConfig.requireLogin &&
      (authState.guestTrialRemaining ?? 0) <= 0 &&
      !authState.isAdminSession;

    if (isGuestRestricted) {
      // 开放门户受限游客态仅拉取公开站点配置，不预调用需登录的 providers/skills/templates/sessions 避免首屏 401 噪声
      set((state) => ({
        sessions: state.currentSession ? state.sessions : [],
        sessionsLoading: false,
        providersLoading: false,
        skillsLoading: false,
        mcpLoading: false,
        allowUserByok: authState.authConfig.allowUserByok ?? true,
        canEditGlobal: false,
      }));
      await get().refreshSiteConfig();
      return;
    }

    await Promise.all([
      get().refreshSessions(),
      get().refreshProviders(),
      get().refreshSkills(),
      get().refreshMcpServers(),
      get().refreshCustomTemplates(),
      get().refreshInstalledPlugins(),
      get().refreshSiteConfig(),
    ]);
    const urlSessionId = readSessionIdFromUrl();
    if (urlSessionId && get().sessions.some((s) => s.id === urlSessionId)) {
      await get().selectSession(urlSessionId);
    } else if (urlSessionId) {
      syncSessionUrl(null);
    }
  },

  resetWorkspaceForAuthChange: () => {
    sessionLoadSeq += 1;
    if (get().isGenerating) {
      get().stopGeneration(true, { cancelServer: true });
    }
    syncSessionUrl(null);
    set({
      sessions: [],
      sessionsLoading: false,
      currentSession: null,
      sessionLoading: false,
      messages: [],
      versions: [],
      activeVersionId: null,
      viewingVersionId: null,
      versionFilesCache: {},
      loadingVersionId: null,
      settingsOpen: false,
      settingsTargetProviderId: null,
      settingsInitialTab: null,
      skillsModalOpen: false,
      marketplaceOpen: false,
      runsByMessageId: {},
      runOutcomeByRunId: {},
      activeRunId: null,
      lastRunDurationMs: null,
      lastRunIsByok: false,
      recoverableWorkspace: null,
      recoveringWorkspace: false,
      pendingApproval: null,
      submittingApprovalId: null,
      pendingQuestion: null,
      submittingQuestion: false,
      sessionShares: [],
      sessionSharesLoading: false,
      sharePopoverOpen: false,
      draftAttachments: [],
      uploadingAttachments: false,
      attachmentNotice: null,
      selectedFilePath: null,
      restoreTargetVersionId: null,
      rewindTarget: null,
      isFullscreenPreview: false,
      previewStatus: 'idle',
      previewError: null,
      visualHealth: null,
      reasoningByMessage: {},
      fileChangesByMessage: {},
      inspectMode: false,
      inspectAnchors: [],
      hoveredInspectAnchor: null,
      consoleLogs: [],
      freshAiVersionAtById: {},
      draftFiles: {},
      draftDeletedPaths: [],
      completedTasksByRunId: {},
      planByMessageId: {},
      contextStatus: null,
      compactingContext: false,
    });
    useStreamStore.getState().resetStreamState();
  },

  abortLocalGenerationForAuth: () => {
    const { abortController } = get();
    const { streamingMessageId, streamingText, streamingReasoning } = useStreamStore.getState();
    if (abortController && !abortController.signal.aborted) {
      abortController.abort();
    }
    set((state) => {
      const nextReasoningByMessage =
        streamingMessageId && streamingReasoning
          ? { ...state.reasoningByMessage, [streamingMessageId]: streamingReasoning }
          : state.reasoningByMessage;
      return {
        isGenerating: false,
        abortController: null,
        activeRunId: null,
        pendingApproval: null,
        submittingApprovalId: null,
        pendingQuestion: null,
        submittingQuestion: false,
        reasoningByMessage: nextReasoningByMessage,
        messages: streamingMessageId
          ? state.messages
              .filter(
                (m) =>
                  !(
                    m.id === streamingMessageId &&
                    (m.id.startsWith('temp-assistant-') || m.id.startsWith('reattach-assistant-'))
                  ),
              )
              .map((m) =>
                m.id === streamingMessageId && m.status === 'streaming'
                  ? {
                      ...m,
                      ...(streamingText ? { content: streamingText } : {}),
                      status: 'aborted',
                    }
                  : m,
              )
          : state.messages,
      };
    });
    useStreamStore.getState().resetStreamState();
  },

  refreshSessions: async () => {
    set({ sessionsLoading: true });
    try {
      const res = await api.listSessions();
      const sorted = [...res.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
      set({ sessions: sorted });
    } catch (err) {
      // 游客浏览开放门户时若遇 401 静默清空，不弹出「登录失效」干扰
      if (
        !useAuthStore.getState().authenticated &&
        err instanceof ApiClientError &&
        err.status === 401
      ) {
        set({ sessions: [] });
        return;
      }
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '无法加载会话列表';
      toast.error('加载会话列表失败', msg);
    } finally {
      set({ sessionsLoading: false });
    }
  },

  refreshProviders: async () => {
    set({ providersLoading: true });
    try {
      const res = await api.listProviders();
      const authState = useAuthStore.getState();
      const fallbackCanEdit = authState.user?.role === 'admin' || authState.isAdminSession;
      set((state) => ({
        providers: res.providers,
        activeProviderId: res.activeProviderId,
        canEditGlobal:
          res.canEditGlobal !== undefined ? Boolean(res.canEditGlobal) : fallbackCanEdit,
        allowUserByok:
          res.allowUserByok !== undefined
            ? Boolean(res.allowUserByok)
            : (authState.authConfig.allowUserByok ?? true),
        ...(res.modelRouting !== undefined ? { modelRouting: res.modelRouting } : {}),
        ...(res.speechCapabilities !== undefined
          ? { speechCapabilities: res.speechCapabilities }
          : {}),
        // 保持未返回字段原值，随后按需回退拉取
        ...(res.modelRouting === undefined && state.modelRouting === null ? {} : {}),
      }));

      // 兼容回退：若 /api/settings/providers 未内联下发 modelRouting 或 speechCapabilities，则补拉一次
      if (res.modelRouting === undefined) {
        void get().refreshModelRouting();
      } else if (res.speechCapabilities === undefined) {
        void get().refreshAudioCapabilities();
      }
    } catch (err) {
      if (
        !useAuthStore.getState().authenticated &&
        err instanceof ApiClientError &&
        err.status === 401
      ) {
        return;
      }
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '无法加载模型插件配置';
      toast.error('加载模型配置失败', msg);
    } finally {
      set({ providersLoading: false });
    }
  },

  refreshModelRouting: async () => {
    try {
      const res = await api.getModelRouting();
      set({
        modelRouting: res.routing,
        speechCapabilities: res.speechCapabilities,
      });
    } catch {
      // 兼容后端未升级或游客只读场景：静默尝试单独拉取语音能力
      await get().refreshAudioCapabilities();
    }
  },

  refreshAudioCapabilities: async () => {
    try {
      const caps = await api.getAudioCapabilities();
      set({ speechCapabilities: caps });
    } catch {
      // 静默忽略非关键语音能力刷新失败
    }
  },

  setSessionRoutingOverride: (sessionIdOrDraft, patch) => {
    const key = sessionIdOrDraft.trim() || DRAFT_ROUTING_KEY;
    set((state) => {
      const prev = state.sessionRoutingOverrides[key] ?? {};
      const merged: Partial<SessionModelRoutingOverride> = { ...prev };

      if ('thinkingProviderId' in patch) {
        const val = patch.thinkingProviderId?.trim() || '';
        if (val) {
          merged.thinkingProviderId = val;
        } else {
          delete merged.thinkingProviderId;
          if (!('thinkingModel' in patch)) {
            delete merged.thinkingModel;
          }
        }
      }
      if ('thinkingModel' in patch) {
        const val = patch.thinkingModel?.trim() || '';
        if (val) {
          merged.thinkingModel = val;
        } else {
          delete merged.thinkingModel;
        }
      }
      if ('executionProviderId' in patch) {
        const val = patch.executionProviderId?.trim() || '';
        if (val) {
          merged.executionProviderId = val;
        } else {
          delete merged.executionProviderId;
          if (!('executionModel' in patch)) {
            delete merged.executionModel;
          }
        }
      }
      if ('executionModel' in patch) {
        const val = patch.executionModel?.trim() || '';
        if (val) {
          merged.executionModel = val;
        } else {
          delete merged.executionModel;
        }
      }
      if ('visionProviderId' in patch) {
        const val = patch.visionProviderId?.trim() || '';
        if (val) {
          merged.visionProviderId = val;
        } else {
          delete merged.visionProviderId;
          if (!('visionModel' in patch)) {
            delete merged.visionModel;
          }
        }
      }
      if ('visionModel' in patch) {
        const val = patch.visionModel?.trim() || '';
        if (val) {
          merged.visionModel = val;
        } else {
          delete merged.visionModel;
        }
      }
      if ('enableDualAgent' in patch) {
        if (typeof patch.enableDualAgent === 'boolean') {
          merged.enableDualAgent = patch.enableDualAgent;
        } else {
          delete merged.enableDualAgent;
        }
      }
      if ('enableVisionBridge' in patch) {
        if (typeof patch.enableVisionBridge === 'boolean') {
          merged.enableVisionBridge = patch.enableVisionBridge;
        } else {
          delete merged.enableVisionBridge;
        }
      }

      const cleaned = sanitizeSessionRoutingOverride(merged);
      const nextMap = { ...state.sessionRoutingOverrides };
      if (cleaned) {
        nextMap[key] = cleaned;
      } else {
        delete nextMap[key];
      }
      return {
        sessionRoutingOverrides: persistSessionRoutingOverrides(nextMap),
      };
    });
  },

  clearSessionRoutingOverride: (sessionIdOrDraft) => {
    const key = sessionIdOrDraft.trim() || DRAFT_ROUTING_KEY;
    set((state) => {
      if (!(key in state.sessionRoutingOverrides)) return {};
      const nextMap = { ...state.sessionRoutingOverrides };
      delete nextMap[key];
      return {
        sessionRoutingOverrides: persistSessionRoutingOverrides(nextMap),
      };
    });
  },

  refreshSkills: async () => {
    set({ skillsLoading: true });
    try {
      const res = await api.listSkills();
      const enabledSlugs = new Set(res.skills.filter((s) => s.enabled).map((s) => s.slug));
      set((state) => ({
        skills: res.skills,
        selectedSkillSlugs: state.selectedSkillSlugs.filter((slug) => enabledSlugs.has(slug)),
      }));
    } catch {
      // 技能库接口在降级或离线场景下静默容错，不阻断主工作台启动
    } finally {
      set({ skillsLoading: false });
    }
  },

  setSkills: (skills) => {
    const enabledSlugs = new Set(skills.filter((s) => s.enabled).map((s) => s.slug));
    set((state) => ({
      skills,
      selectedSkillSlugs: state.selectedSkillSlugs.filter((slug) => enabledSlugs.has(slug)),
    }));
  },

  refreshMcpServers: async () => {
    set({ mcpLoading: true });
    try {
      const res = await api.listMcpServers();
      const enabledSlugs = new Set(res.servers.filter((srv) => srv.enabled).map((srv) => srv.slug));
      set((state) => ({
        mcpServers: res.servers,
        selectedMcpSlugs: state.mcpSelectionCustomized
          ? state.selectedMcpSlugs.filter((slug) => enabledSlugs.has(slug))
          : state.selectedMcpSlugs,
      }));
    } catch {
      // MCP 接口离线或尚未初始化时静默容错，不阻断首屏启动
    } finally {
      set({ mcpLoading: false });
    }
  },

  setMcpServers: (servers) => {
    const enabledSlugs = new Set(servers.filter((srv) => srv.enabled).map((srv) => srv.slug));
    set((state) => ({
      mcpServers: servers,
      selectedMcpSlugs: state.mcpSelectionCustomized
        ? state.selectedMcpSlugs.filter((slug) => enabledSlugs.has(slug))
        : state.selectedMcpSlugs,
    }));
  },

  toggleMcpSlug: (slug) => {
    const { mcpServers, selectedMcpSlugs, mcpSelectionCustomized } = get();
    const enabledSlugs = mcpServers.filter((srv) => srv.enabled).map((srv) => srv.slug);
    const base = mcpSelectionCustomized ? selectedMcpSlugs : enabledSlugs;
    const next = base.includes(slug) ? base.filter((s) => s !== slug) : [...base, slug];
    const matchesAllEnabled =
      next.length === enabledSlugs.length && enabledSlugs.every((s) => next.includes(s));
    if (matchesAllEnabled) {
      set({ selectedMcpSlugs: [], mcpSelectionCustomized: false });
    } else {
      set({ selectedMcpSlugs: next, mcpSelectionCustomized: true });
    }
  },

  resetMcpSelection: () => {
    set({ selectedMcpSlugs: [], mcpSelectionCustomized: false });
  },

  refreshInstalledPlugins: async () => {
    try {
      const res = await api.listInstalledPlugins();
      set({ installedPlugins: res.plugins });
    } catch {
      // 静默容错，不阻断首屏
    }
  },

  setInstalledPlugins: (plugins) => set({ installedPlugins: plugins }),

  refreshCustomTemplates: async () => {
    try {
      const res = await api.listCustomTemplates();
      set({ customTemplates: res.templates });
    } catch {
      // 静默容错，不阻断首屏
    }
  },

  openMarketplace: (tab = 'all') =>
    set({
      marketplaceOpen: true,
      marketplaceInitialTab: tab,
    }),

  closeMarketplace: () => set({ marketplaceOpen: false }),

  setMarketplaceOpen: (open, tab) =>
    set((state) => ({
      marketplaceOpen: open,
      marketplaceInitialTab: tab ?? state.marketplaceInitialTab,
    })),

  openModelSettings: (providerId, tab) =>
    set({
      settingsOpen: true,
      settingsTargetProviderId: providerId ?? null,
      settingsInitialTab: tab ?? (providerId ? 'global' : null),
    }),

  openByokSettings: () =>
    set({
      settingsOpen: true,
      settingsTargetProviderId: null,
      settingsInitialTab: 'byok',
    }),

  respondToApproval: async (decision, reason) => {
    const target = get().pendingApproval;
    if (!target) return;
    if (get().submittingApprovalId === target.approvalId) return;

    const trimmedReason = reason?.trim();
    set({ submittingApprovalId: target.approvalId });
    try {
      await api.submitApproval(target.runId, target.approvalId, {
        decision,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      });
      const approvalCallKey = `approval:${target.approvalId}`;
      const decisionText = formatApprovalDecisionSummary(decision, trimmedReason);
      const isRejected = decision === 'reject';
      useStreamStore.setState((stream) => {
        const steps = stream.liveTraceSteps.map((step) => {
          if (
            step.kind === 'approval' &&
            (step.callId === approvalCallKey || step.id === `live-approval-${target.approvalId}`) &&
            !step.argsPreview?.decision
          ) {
            return {
              ...step,
              argsPreview: {
                ...step.argsPreview,
                decision,
                ...(trimmedReason ? { reason: trimmedReason } : {}),
              },
              resultSummary: decisionText,
              isError: isRejected,
              durationMs: Math.max(0, Date.now() - step.createdAt),
            };
          }
          return step;
        });
        const nextRunning = { ...stream.liveRunningCallIds };
        delete nextRunning[approvalCallKey];
        return {
          liveTraceSteps: steps,
          liveRunningCallIds: nextRunning,
        };
      });
      set((state) => {
        const stillSame = state.pendingApproval?.approvalId === target.approvalId;
        return {
          pendingApproval: stillSame ? null : state.pendingApproval,
          submittingApprovalId:
            state.submittingApprovalId === target.approvalId ? null : state.submittingApprovalId,
        };
      });
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const status = err instanceof ApiClientError ? err.status : 0;
      const msg = err instanceof Error ? err.message : '提交审批决策失败';
      toast.error('审批提交失败', msg);
      set((state) => ({
        submittingApprovalId:
          state.submittingApprovalId === target.approvalId ? null : state.submittingApprovalId,
        // 审批已过期或不存在时自动清理挂起卡片
        pendingApproval:
          (status === 404 || status === 409 || status === 410) &&
          state.pendingApproval?.approvalId === target.approvalId
            ? null
            : state.pendingApproval,
      }));
    }
  },

  submitQuestionAnswer: async (action, answers, freeformReply) => {
    const target = get().pendingQuestion;
    if (!target) return;
    if (get().submittingQuestion) return;

    const trimmedReply = freeformReply?.trim() || undefined;
    const sanitizedAnswers =
      action === 'submit' && answers && answers.length > 0 ? answers : undefined;

    set({ submittingQuestion: true });
    try {
      await api.submitQuestionAnswer(target.runId, target.questionId, {
        action,
        ...(sanitizedAnswers ? { answers: sanitizedAnswers } : {}),
        ...(trimmedReply ? { freeformReply: trimmedReply } : {}),
      });

      const questionCallKey = `question:${target.questionId}`;
      const preview = buildQuestionAnswersPreview(
        target.questions,
        action,
        sanitizedAnswers,
        trimmedReply,
      );
      const nextStatus = action === 'skip' ? 'skipped' : 'answered';

      useStreamStore.setState((stream) => {
        const steps = stream.liveTraceSteps.map((step) => {
          if (
            step.kind === 'question' &&
            (step.argsPreview?.questionId === target.questionId ||
              step.id === `live-question-${target.questionId}` ||
              step.callId === questionCallKey ||
              (target.callId && step.callId === target.callId)) &&
            (!step.argsPreview?.questionStatus || step.argsPreview.questionStatus === 'pending')
          ) {
            return {
              ...step,
              argsPreview: {
                ...step.argsPreview,
                questionId: target.questionId,
                questionStatus: nextStatus,
                status: nextStatus,
                ...(preview.formattedAnswers.length > 0
                  ? { answers: preview.formattedAnswers }
                  : {}),
                ...(trimmedReply ? { freeformReply: trimmedReply } : {}),
              },
              resultSummary: preview.summary,
              isError: false,
              durationMs: Math.max(0, Date.now() - step.createdAt),
            };
          }
          return step;
        });

        const nextRunning = { ...stream.liveRunningCallIds };
        delete nextRunning[questionCallKey];
        if (target.callId) {
          delete nextRunning[target.callId];
        }
        return {
          liveTraceSteps: steps,
          liveRunningCallIds: nextRunning,
        };
      });

      set((state) => {
        const stillSame = state.pendingQuestion?.questionId === target.questionId;
        return {
          pendingQuestion: stillSame ? null : state.pendingQuestion,
          submittingQuestion: false,
        };
      });
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) {
        set({ submittingQuestion: false });
        return;
      }
      const status = err instanceof ApiClientError ? err.status : 0;
      const msg = err instanceof Error ? err.message : '提交回答失败';
      toast.error('提交回答失败', msg);
      set((state) => ({
        submittingQuestion: false,
        // 提问已超时、已处理或不存在时自动清理挂起卡片
        pendingQuestion:
          (status === 404 || status === 409 || status === 410) &&
          state.pendingQuestion?.questionId === target.questionId
            ? null
            : state.pendingQuestion,
      }));
    }
  },

  resumePausedQuestion: async (runId, action, answers, userHint) => {
    const sourceRun = Object.values(get().runsByMessageId).find((r) => r.id === runId);
    const pausedQuestion =
      get().runOutcomeByRunId[runId]?.checkpointSummary?.pausedQuestion ??
      sourceRun?.checkpointSummary?.pausedQuestion ??
      null;
    const optimisticUserText = formatPausedQuestionResumeMessage(
      pausedQuestion?.questions,
      action,
      answers,
      userHint,
    );
    await get().continueFromRun(runId, userHint, {
      questionAction: action,
      ...(answers && answers.length > 0 ? { questionAnswers: answers } : {}),
      optimisticUserText,
    });
  },

  setAgentMode: (mode) => {
    persistAgentMode(mode);
    set({ agentMode: mode });
  },

  setSkillsModalOpen: (open) => set({ skillsModalOpen: open }),

  toggleSkillSlug: (slug) => {
    const { selectedSkillSlugs } = get();
    if (selectedSkillSlugs.includes(slug)) {
      set({ selectedSkillSlugs: selectedSkillSlugs.filter((s) => s !== slug) });
      return;
    }
    if (isStyleSkillSlug(slug)) {
      get().selectStyleSkill(slug);
      return;
    }
    if (selectedSkillSlugs.length >= MAX_SELECTED_SKILLS) {
      toast.warning(`单次最多挂载 ${MAX_SELECTED_SKILLS} 个 Skill`);
      return;
    }
    set({ selectedSkillSlugs: [...selectedSkillSlugs, slug] });
  },

  selectStyleSkill: (slug) => {
    const { selectedSkillSlugs } = get();
    const nonStyle = selectedSkillSlugs.filter((s) => !isStyleSkillSlug(s));
    if (!slug) {
      set({ selectedSkillSlugs: nonStyle });
      return;
    }
    if (nonStyle.length >= MAX_SELECTED_SKILLS) {
      toast.warning(
        `单次最多挂载 ${MAX_SELECTED_SKILLS} 个 Skill（含 1 个视觉风格），请先取消 1 个工程 Skill`,
      );
      return;
    }
    set({ selectedSkillSlugs: [slug, ...nonStyle] });
  },

  addSkillSlug: (slug) => {
    const { selectedSkillSlugs } = get();
    if (selectedSkillSlugs.includes(slug)) return true;
    if (isStyleSkillSlug(slug)) {
      const nonStyle = selectedSkillSlugs.filter((s) => !isStyleSkillSlug(s));
      if (nonStyle.length >= MAX_SELECTED_SKILLS) {
        toast.warning(
          `单次最多挂载 ${MAX_SELECTED_SKILLS} 个 Skill（含 1 个视觉风格），请先取消 1 个工程 Skill`,
        );
        return false;
      }
      set({ selectedSkillSlugs: [slug, ...nonStyle] });
      return true;
    }
    if (selectedSkillSlugs.length >= MAX_SELECTED_SKILLS) {
      toast.warning(`单次最多挂载 ${MAX_SELECTED_SKILLS} 个 Skill`);
      return false;
    }
    set({ selectedSkillSlugs: [...selectedSkillSlugs, slug] });
    return true;
  },

  removeSkillSlug: (slug) => {
    set((state) => ({
      selectedSkillSlugs: state.selectedSkillSlugs.filter((s) => s !== slug),
    }));
  },

  setSelectedSkillSlugs: (slugs) => {
    const out: string[] = [];
    const seen = new Set<string>();
    let hasStyle = false;
    for (const raw of slugs) {
      const clean = raw.trim();
      if (!clean || seen.has(clean)) continue;
      if (isStyleSkillSlug(clean)) {
        if (hasStyle) continue;
        hasStyle = true;
      }
      seen.add(clean);
      out.push(clean);
      if (out.length >= MAX_SELECTED_SKILLS) break;
    }
    set({ selectedSkillSlugs: out });
  },

  clearSelectedSkills: () => set({ selectedSkillSlugs: [] }),

  setSkillPinScope: (scope) => set({ skillPinScope: scope }),

  ensureRunSteps: async (messageId, runId) => {
    const existing = get().runsByMessageId[messageId];
    if (existing?.steps && existing.steps.length > 0) return;
    try {
      const res = await api.getRunSteps(runId);
      const extractedOutcomes = extractRunOutcomes([res.run]);
      set((state) => {
        const currentRun = state.runsByMessageId[messageId] ?? res.run;
        return {
          runsByMessageId: {
            ...state.runsByMessageId,
            [messageId]: {
              ...currentRun,
              ...res.run,
              steps: res.steps,
            },
          },
          ...(Object.keys(extractedOutcomes).length > 0
            ? {
                runOutcomeByRunId: {
                  ...extractedOutcomes,
                  ...state.runOutcomeByRunId,
                },
              }
            : {}),
        };
      });
    } catch {
      // 静默忽略单条轨迹回填失败
    }
  },

  refreshCurrentSessionShares: async (sessionId) => {
    const targetSessionId = sessionId ?? get().currentSession?.id;
    if (!targetSessionId) {
      set({ sessionShares: [] });
      return;
    }
    set({ sessionSharesLoading: true });
    try {
      const res = await api.listSessionShares(targetSessionId);
      if (get().currentSession?.id === targetSessionId) {
        set({ sessionShares: res.shares });
      }
    } catch {
      if (get().currentSession?.id === targetSessionId) {
        set({ sessionShares: [] });
      }
    } finally {
      if (get().currentSession?.id === targetSessionId) {
        set({ sessionSharesLoading: false });
      }
    }
  },

  setSharePopoverOpen: (open) => set({ sharePopoverOpen: open }),

  upsertSessionShare: (share) => {
    set((state) => {
      const exists = state.sessionShares.some((item) => item.id === share.id);
      const next = exists
        ? state.sessionShares.map((item) => (item.id === share.id ? share : item))
        : [share, ...state.sessionShares];
      return { sessionShares: next };
    });
  },

  removeSessionShare: (shareId) => {
    set((state) => ({
      sessionShares: state.sessionShares.filter((item) => item.id !== shareId),
    }));
  },

  refreshSiteConfig: async () => {
    try {
      const config = await api.getPublicSiteConfig();
      set({ siteConfig: config });
    } catch {
      // 站点配置在离线或升级过渡态下静默降级，不阻断工作台启动
    }
  },

  addDraftFiles: async (files, relativePaths, preSkipped = []) => {
    const existing = get().draftAttachments;
    let remainingImages = Math.max(
      0,
      MAX_DRAFT_IMAGES - existing.filter((a) => a.kind === 'image').length,
    );
    let remainingTexts = Math.max(
      0,
      MAX_DRAFT_TEXT_FILES - existing.filter((a) => a.kind === 'text').length,
    );

    const acceptedFiles: File[] = [];
    const acceptedPaths: string[] = [];
    const allSkipped: SkippedAttachmentItem[] = [...preSkipped];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const rel = normalizeAttachmentPath(relativePaths?.[i] ?? file.name, file.name);
      const verdict = classifyAttachmentFile(file, rel);
      if ('skipReason' in verdict) {
        allSkipped.push({ name: rel, reason: verdict.skipReason });
        continue;
      }

      if (verdict.kind === 'image') {
        if (remainingImages <= 0) {
          allSkipped.push({ name: rel, reason: `超出单次最多 ${MAX_DRAFT_IMAGES} 张图片上限` });
          continue;
        }
        remainingImages -= 1;
      } else {
        if (remainingTexts <= 0) {
          allSkipped.push({
            name: rel,
            reason: `超出单次最多 ${MAX_DRAFT_TEXT_FILES} 个文本文件上限`,
          });
          continue;
        }
        remainingTexts -= 1;
      }

      acceptedFiles.push(file);
      acceptedPaths.push(rel);
    }

    if (acceptedFiles.length === 0) {
      const notice = buildSkippedNotice(allSkipped);
      if (notice) {
        set({ attachmentNotice: notice });
        toast.warning('未能添加附件', notice);
      }
      return;
    }

    set({ uploadingAttachments: true });
    try {
      const res = await api.uploadAttachments(
        acceptedFiles,
        acceptedPaths,
        get().currentSession?.id,
      );
      const combinedSkipped = [...allSkipped, ...(res.skipped ?? [])];
      const notice = buildSkippedNotice(combinedSkipped);

      set((state) => {
        const seen = new Set(state.draftAttachments.map((a) => a.id));
        const merged = [...state.draftAttachments];
        for (const item of res.attachments) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return {
          draftAttachments: merged,
          attachmentNotice: notice,
        };
      });

      if (res.attachments.length === 0 && notice) {
        toast.warning('未能上传附件', notice);
      }
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '附件上传失败';
      toast.error('附件上传失败', msg);
      const notice = buildSkippedNotice(allSkipped);
      if (notice) {
        set({ attachmentNotice: notice });
      }
    } finally {
      set({ uploadingAttachments: false });
    }
  },

  removeDraftAttachment: async (id) => {
    set((state) => ({
      draftAttachments: state.draftAttachments.filter((item) => item.id !== id),
    }));
    try {
      await api.deleteAttachment(id);
    } catch {
      // 静默忽略已失效附件删除失败
    }
  },

  removeDraftFolder: async (folderPrefix) => {
    const targets = get().draftAttachments.filter(
      (item) =>
        item.kind === 'text' &&
        getAttachmentFolderPrefix(item.relativePath || item.name) === folderPrefix,
    );
    if (targets.length === 0) return;

    const removeSet = new Set(targets.map((item) => item.id));
    set((state) => ({
      draftAttachments: state.draftAttachments.filter((item) => !removeSet.has(item.id)),
    }));

    await Promise.allSettled(targets.map((item) => api.deleteAttachment(item.id)));
  },

  clearDraftNotice: () => set({ attachmentNotice: null }),

  dismissAnnouncement: () => {
    const text = get().siteConfig?.announcement.text ?? '';
    if (text) {
      persistDismissedAnnouncement(text);
    }
    set({ dismissedAnnouncementText: text || null });
  },

  setDraftFrontendStack: (stack) => set({ draftFrontendStack: stack }),
  setDraftBackendStack: (stack) => set({ draftBackendStack: stack }),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  setRightTab: (tab) => set({ rightTab: tab }),
  setMobilePane: (pane) => set({ mobilePane: pane }),
  setViewport: (viewport) => set({ viewport }),
  setFullscreenPreview: (fullscreen) => set({ isFullscreenPreview: fullscreen }),
  setResizingPane: (resizing) => set({ isResizingPane: resizing }),
  setSettingsOpen: (open) =>
    set((state) => ({
      settingsOpen: open,
      settingsTargetProviderId: open ? state.settingsTargetProviderId : null,
      settingsInitialTab: open ? state.settingsInitialTab : null,
    })),
  setSelectedFilePath: (path) => set({ selectedFilePath: path }),
  setPreviewStatus: (status) => set({ previewStatus: status }),
  setPreviewError: (error) => set({ previewError: error }),
  setVisualHealth: (report) => set({ visualHealth: report }),
  restartSandbox: () =>
    set((state) => ({
      previewError: null,
      visualHealth: null,
      sandboxRestartKey: state.sandboxRestartKey + 1,
    })),
  openRestoreModal: (versionId) => set({ restoreTargetVersionId: versionId }),
  closeRestoreModal: () => set({ restoreTargetVersionId: null }),
  openRewindModal: (messageId, mode) => set({ rewindTarget: { messageId, mode } }),
  closeRewindModal: () => set({ rewindTarget: null }),

  goHome: () => {
    sessionLoadSeq += 1;
    if (get().isGenerating) {
      // 切回首页时仅断开本地事件流订阅，不取消后台任务，再次点进该会话可自动续传
      get().stopGeneration(true);
    }
    syncSessionUrl(null);
    set({
      currentSession: null,
      sessionLoading: false,
      messages: [],
      versions: [],
      activeVersionId: null,
      viewingVersionId: null,
      selectedFilePath: null,
      previewError: null,
      previewStatus: 'idle',
      isFullscreenPreview: false,
      restoreTargetVersionId: null,
      rewindTarget: null,
      runsByMessageId: {},
      runOutcomeByRunId: {},
      activeRunId: null,
      recoverableWorkspace: null,
      pendingApproval: null,
      submittingApprovalId: null,
      pendingQuestion: null,
      submittingQuestion: false,
      sessionShares: [],
      sharePopoverOpen: false,
      draftAttachments: [],
      attachmentNotice: null,
      inspectMode: false,
      inspectAnchors: [],
      hoveredInspectAnchor: null,
      consoleLogs: [],
      visualHealth: null,
      freshAiVersionAtById: {},
      draftFiles: {},
      draftDeletedPaths: [],
      completedTasksByRunId: {},
      planByMessageId: {},
      contextStatus: null,
      compactingContext: false,
    });
    useStreamStore.getState().resetStreamState();
  },

  selectSession: async (sessionId: string) => {
    const seq = ++sessionLoadSeq;
    if (get().isGenerating) {
      get().stopGeneration(true);
    }

    useStreamStore.getState().resetStreamState();
    set({
      sessionLoading: true,
      previewError: null,
      visualHealth: null,
      isFullscreenPreview: false,
      restoreTargetVersionId: null,
      rewindTarget: null,
      sharePopoverOpen: false,
      sessionShares: [],
      draftAttachments: [],
      attachmentNotice: null,
      runOutcomeByRunId: {},
      completedTasksByRunId: {},
      planByMessageId: {},
      contextStatus: null,
      compactingContext: false,
      draftFiles: {},
      draftDeletedPaths: [],
      inspectMode: false,
      inspectAnchors: [],
      hoveredInspectAnchor: null,
      consoleLogs: [],
      freshAiVersionAtById: {},
      activeRunId: null,
      recoverableWorkspace: null,
      pendingApproval: null,
      submittingApprovalId: null,
      pendingQuestion: null,
      submittingQuestion: false,
    });

    try {
      const detail = await api.getSessionDetail(sessionId);
      if (seq !== sessionLoadSeq) return;

      const sortedVersions = sortVersionsAsc(detail.versions);
      const activeId = detail.session.activeVersionId;
      const activeVersion = sortedVersions.find((v) => v.id === activeId) ?? null;

      const nextCache = { ...get().versionFilesCache };
      if (activeId && detail.activeVersionFiles) {
        nextCache[activeId] = detail.activeVersionFiles;
      }

      const runsMap = indexRunsByMessage(detail.runs, detail.messages);
      const runOutcomesMap = extractRunOutcomes(detail.runs);
      const plansMap = extractPlansByMessage(detail.messages);

      syncSessionUrl(detail.session.id);
      set({
        currentSession: detail.session,
        messages: detail.messages,
        versions: sortedVersions,
        activeVersionId: activeId,
        viewingVersionId: activeId,
        versionFilesCache: nextCache,
        runsByMessageId: runsMap,
        runOutcomeByRunId: runOutcomesMap,
        planByMessageId: plansMap,
        contextStatus: detail.contextStatus ?? null,
        recoverableWorkspace: detail.recoverableWorkspace ?? null,
        selectedFilePath: pickInitialFilePath(
          detail.activeVersionFiles ?? [],
          activeVersion?.entryFile,
        ),
        rightTab: 'preview',
        mobilePane: 'chat',
        previewStatus: detail.activeVersionFiles.length > 0 ? 'compiling' : 'idle',
        sidebarOpen:
          typeof window !== 'undefined' && window.innerWidth < 1180 ? false : get().sidebarOpen,
      });

      // 静默拉取当前会话已发布分享记录，供顶栏「分享 / 已分享」按钮实时呈现
      void get().refreshCurrentSessionShares(detail.session.id);

      // 检查该会话是否存在正在后台运行的生成任务（例如页面刷新后），若有则无缝接回实时事件流
      void api
        .getSessionActiveRun(detail.session.id)
        .then((res) => {
          if (seq !== sessionLoadSeq) return;
          if (res.activeRun && res.activeRun.status === 'running') {
            void get().reattachActiveRun(detail.session.id, res.activeRun);
          }
        })
        .catch(() => {
          // 静默忽略未启用后台任务检测或网络瞬时异常
        });
    } catch (err) {
      if (seq !== sessionLoadSeq) return;
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '加载会话详情失败';
      toast.error('无法打开会话', msg);
    } finally {
      if (seq === sessionLoadSeq) {
        set({ sessionLoading: false });
      }
    }
  },

  recoverWorkspaceSnapshot: async () => {
    const { currentSession, isGenerating, recoveringWorkspace } = get();
    if (!currentSession || isGenerating || recoveringWorkspace) {
      return null;
    }
    set({ recoveringWorkspace: true });
    try {
      const res = await api.recoverWorkspace(currentSession.id);
      const nextCache = {
        ...get().versionFilesCache,
        [res.version.id]: res.files,
      };
      const nextVersions = sortVersionsAsc([
        ...get().versions.filter((v) => v.id !== res.version.id),
        res.version,
      ]);
      set((state) => ({
        currentSession: res.session,
        sessions: state.sessions.map((s) =>
          s.id === res.session.id
            ? {
                ...s,
                activeVersionId: res.session.activeVersionId,
                latestVersionNumber: res.session.latestVersionNumber,
                activeVersionNumber: res.version.versionNumber,
                updatedAt: res.session.updatedAt,
              }
            : s,
        ),
        versions: nextVersions,
        activeVersionId: res.version.id,
        viewingVersionId: res.version.id,
        versionFilesCache: nextCache,
        recoverableWorkspace: res.recoverableWorkspace,
        selectedFilePath: pickInitialFilePath(res.files, res.version.entryFile),
        rightTab: 'preview',
        previewStatus: 'compiling',
        previewError: null,
        sandboxRestartKey: state.sandboxRestartKey + 1,
      }));

      // 同步拉取最新 messages / runs（回填中断消息的 resultVersionId 与断点）
      try {
        const refreshed = await api.getSessionDetail(currentSession.id);
        if (get().currentSession?.id === currentSession.id) {
          set({
            messages: refreshed.messages,
            runsByMessageId: indexRunsByMessage(refreshed.runs, refreshed.messages),
            runOutcomeByRunId: extractRunOutcomes(refreshed.runs),
            recoverableWorkspace: refreshed.recoverableWorkspace ?? res.recoverableWorkspace,
          });
        }
      } catch {
        // 已拿到版本文件，静默忽略二次刷新异常
      }

      toast.success(
        `已从工作区恢复代码为 v${res.version.versionNumber}`,
        `共恢复 ${res.files.length} 个源码文件，可直接预览或继续修改`,
      );
      return res.version;
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return null;
      toast.error('从工作区恢复代码失败', err instanceof Error ? err.message : undefined);
      return null;
    } finally {
      set({ recoveringWorkspace: false });
    }
  },

  reattachActiveRun: async (sessionId: string, snapshot: ActiveRunSnapshot) => {
    if (get().currentSession?.id !== sessionId) return;
    if (get().isGenerating && get().activeRunId === snapshot.runId) return;

    const baseVersionId = get().activeVersionId;
    const baseFilesSnapshot: Record<string, string> = {};
    if (baseVersionId) {
      const cachedBase = get().versionFilesCache[baseVersionId] ?? [];
      for (const f of cachedBase) {
        baseFilesSnapshot[f.path] = f.content;
      }
    }

    const abortController = new AbortController();
    const startedAt = snapshot.startedAt || Date.now();
    const targetMsgId = snapshot.messageId || `reattach-assistant-${startedAt}`;
    const hadExistingMsg = get().messages.some((m) => m.id === targetMsgId);

    set((state) => {
      const hasExistingMsg = state.messages.some((m) => m.id === targetMsgId);
      const nextMessages: Message[] = hasExistingMsg
        ? state.messages.map((m) =>
            m.id === targetMsgId
              ? {
                  ...m,
                  // 从 afterSeq=0 完整重放缓冲事件前清空文本，避免重放增量重复叠加
                  content: '',
                  status: 'streaming',
                  runId: snapshot.runId,
                  errorMessage: null,
                }
              : m,
          )
        : [
            ...state.messages,
            {
              id: targetMsgId,
              sessionId,
              role: 'assistant',
              content: '',
              baseVersionId,
              resultVersionId: null,
              runId: snapshot.runId,
              status: 'streaming',
              errorMessage: null,
              tokenUsage: null,
              createdAt: startedAt,
            },
          ];

      useStreamStore.getState().initStreamSession({
        streamingMessageId: targetMsgId,
        streamingStartedAt: startedAt,
        streamingBaseFiles: baseFilesSnapshot,
        streamingBaseVersionId: baseVersionId,
        liveRunId: snapshot.runId,
        liveRunMode: snapshot.mode,
      });

      return {
        messages: nextMessages,
        isGenerating: true,
        abortController,
        activeRunId: snapshot.runId,
        pendingApproval: snapshot.pendingApproval ?? null,
        submittingApprovalId: null,
        pendingQuestion: snapshot.pendingQuestion ?? null,
        submittingQuestion: false,
      };
    });

    const runMeta: RunStreamMeta = {
      runId: snapshot.runId,
      mode: snapshot.mode,
      providerId: snapshot.providerId || get().activeProviderId || '',
      modelName: snapshot.model || '',
      activeSkills: [],
      stepCount: 0,
      toolCallCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      isByok: Boolean(snapshot.isByok),
      continuationCount: 0,
      durationMs: null,
      startedAt,
    };

    const processor = createRunStreamProcessor({
      sessionId,
      initialAssistantMsgId: targetMsgId,
      baseVersionId,
      abortController,
      runMeta,
      set,
      get,
      syncSessionTitleOnStart: false,
    });

    const onStreamEvent = createPhaseAwareStreamHandler({
      processor,
      runMeta,
      set,
      get,
    });

    try {
      await streamRunReconnect(snapshot.runId, 0, onStreamEvent, abortController.signal);

      if (!processor.hasReceivedTerminal() && processor.isStillActiveRun()) {
        // 续传流结束但未收到终态事件时，先回写已收流式文本与思考过程，再从数据库拉取最新状态兜底对齐
        const streamSnap = useStreamStore.getState();
        const finalMsgId = processor.getAssistantMsgId();
        set((state) => ({
          isGenerating: false,
          abortController: null,
          activeRunId: null,
          pendingApproval: null,
          submittingApprovalId: null,
          pendingQuestion: null,
          submittingQuestion: false,
          reasoningByMessage: flushStreamReasoning(state.reasoningByMessage, finalMsgId, streamSnap),
          completedTasksByRunId: flushStreamTasks(
            state.completedTasksByRunId,
            state.activeRunId ?? streamSnap.liveRunId ?? snapshot.runId,
            streamSnap,
          ),
          messages: state.messages.map((m) =>
            m.id === finalMsgId
              ? {
                  ...m,
                  ...(streamSnap.streamingText ? { content: streamSnap.streamingText } : {}),
                }
              : m,
          ),
        }));
        useStreamStore.getState().resetStreamState();
        const refreshed = await api.getSessionDetail(sessionId);
        if (get().currentSession?.id === sessionId) {
          const sortedVersions = sortVersionsAsc(refreshed.versions);
          const activeId = refreshed.session.activeVersionId;
          const nextCache = { ...get().versionFilesCache };
          if (activeId && refreshed.activeVersionFiles) {
            nextCache[activeId] = refreshed.activeVersionFiles;
          }
          set({
            currentSession: refreshed.session,
            messages: refreshed.messages,
            versions: sortedVersions,
            activeVersionId: activeId,
            viewingVersionId: activeId,
            versionFilesCache: nextCache,
            runsByMessageId: indexRunsByMessage(refreshed.runs, refreshed.messages),
            runOutcomeByRunId: extractRunOutcomes(refreshed.runs),
            planByMessageId: extractPlansByMessage(refreshed.messages),
            contextStatus: refreshed.contextStatus ?? null,
          });
        }
      }
    } catch (err) {
      const stillOwnsRun =
        get().currentSession?.id === sessionId && get().abortController === abortController;
      if (abortController.signal.aborted || !stillOwnsRun) return;
      if (isAuthBlockingError(err)) {
        // 先彻底收敛本地生成态并回写已有流式文本，再交由鉴权弹窗处理，避免游客态卡死
        const streamSnap = useStreamStore.getState();
        const finalMsgId = processor.getAssistantMsgId();
        set((state) => ({
          isGenerating: false,
          abortController: null,
          activeRunId: null,
          pendingApproval: null,
          submittingApprovalId: null,
          pendingQuestion: null,
          submittingQuestion: false,
          reasoningByMessage: hadExistingMsg
            ? flushStreamReasoning(state.reasoningByMessage, finalMsgId, streamSnap)
            : state.reasoningByMessage,
          messages: hadExistingMsg
            ? state.messages.map((m) =>
                m.id === finalMsgId && m.status === 'streaming'
                  ? {
                      ...m,
                      ...(streamSnap.streamingText ? { content: streamSnap.streamingText } : {}),
                      status: 'aborted',
                    }
                  : m,
              )
            : state.messages.filter((m) => m.id !== targetMsgId && m.id !== finalMsgId),
        }));
        useStreamStore.getState().resetStreamState();
        useAuthStore.getState().handleAuthError(err);
        return;
      }

      // 若后台任务已结束释放（404/410）或连接中断，先回写本地流式缓冲，再尝试静默重载会话同步最终落库结果
      const streamSnap = useStreamStore.getState();
      const finalMsgId = processor.getAssistantMsgId();
      set((state) => ({
        isGenerating: false,
        abortController: null,
        activeRunId: null,
        pendingApproval: null,
        submittingApprovalId: null,
        pendingQuestion: null,
        submittingQuestion: false,
        reasoningByMessage: flushStreamReasoning(state.reasoningByMessage, finalMsgId, streamSnap),
        completedTasksByRunId: flushStreamTasks(
          state.completedTasksByRunId,
          state.activeRunId ?? streamSnap.liveRunId ?? snapshot.runId,
          streamSnap,
        ),
        messages: state.messages.map((m) =>
          m.id === finalMsgId
            ? {
                ...m,
                ...(streamSnap.streamingText ? { content: streamSnap.streamingText } : {}),
              }
            : m,
        ),
      }));
      useStreamStore.getState().resetStreamState();
      void api
        .getSessionDetail(sessionId)
        .then((refreshed) => {
          if (get().currentSession?.id !== sessionId) return;
          const sortedVersions = sortVersionsAsc(refreshed.versions);
          const activeId = refreshed.session.activeVersionId;
          const nextCache = { ...get().versionFilesCache };
          if (activeId && refreshed.activeVersionFiles) {
            nextCache[activeId] = refreshed.activeVersionFiles;
          }
          set({
            currentSession: refreshed.session,
            messages: refreshed.messages,
            versions: sortedVersions,
            activeVersionId: activeId,
            viewingVersionId: activeId,
            versionFilesCache: nextCache,
            runsByMessageId: indexRunsByMessage(refreshed.runs, refreshed.messages),
            runOutcomeByRunId: extractRunOutcomes(refreshed.runs),
            planByMessageId: extractPlansByMessage(refreshed.messages),
            contextStatus: refreshed.contextStatus ?? null,
          });
        })
        .catch(() => {});
    }
  },

  createSessionAndGenerate: async ({
    prompt,
    frontendStack,
    backendStack,
    title,
    ignoreDraftAttachments,
    inspectAnchors,
    mentionedFiles,
    approvedPlanText,
    skillSlugsOverride,
  }) => {
    const trimmed = prompt.trim();
    const hasDraftAttachments = !ignoreDraftAttachments && get().draftAttachments.length > 0;
    if (!trimmed && !hasDraftAttachments) return;

    sessionLoadSeq += 1;
    if (get().isGenerating) {
      get().stopGeneration(true);
    }

    let derivedTitle = title;
    if (!derivedTitle && !trimmed && hasDraftAttachments) {
      const first = get().draftAttachments[0];
      const folder = first.kind === 'text' ? getAttachmentFolderPrefix(first.relativePath) : null;
      derivedTitle = folder
        ? `项目导入：${folder}`.slice(0, 32)
        : first.kind === 'image'
          ? `设计图还原：${first.name}`.slice(0, 32)
          : `附件构建：${first.name}`.slice(0, 32);
    }

    try {
      const res = await api.createSession({
        ...(derivedTitle ? { title: derivedTitle } : {}),
        frontendStack,
        backendStack,
      });

      const session = res.session;
      const draftRouting = sanitizeSessionRoutingOverride(
        get().sessionRoutingOverrides[DRAFT_ROUTING_KEY],
      );
      syncSessionUrl(session.id);
      useStreamStore.getState().resetStreamState();
      set((state) => ({
        currentSession: session,
        ...(draftRouting
          ? {
              sessionRoutingOverrides: persistSessionRoutingOverrides({
                ...state.sessionRoutingOverrides,
                [session.id]: { ...draftRouting },
              }),
            }
          : {}),
        sessions: upsertSessionSummary(state.sessions, toSessionSummary(session, null)),
        messages: [],
        versions: [],
        activeVersionId: session.activeVersionId,
        viewingVersionId: session.activeVersionId,
        selectedFilePath: null,
        rightTab: 'preview',
        mobilePane: 'chat',
        previewError: null,
        visualHealth: null,
        previewStatus: 'idle',
        draftFrontendStack: frontendStack,
        draftBackendStack: backendStack,
        runsByMessageId: {},
        runOutcomeByRunId: {},
        pendingApproval: null,
        submittingApprovalId: null,
        pendingQuestion: null,
        submittingQuestion: false,
        sessionShares: [],
        sharePopoverOpen: false,
        inspectMode: false,
        inspectAnchors: [],
        hoveredInspectAnchor: null,
        consoleLogs: [],
        freshAiVersionAtById: {},
        draftFiles: {},
        draftDeletedPaths: [],
        completedTasksByRunId: {},
        planByMessageId: {},
        contextStatus: null,
        compactingContext: false,
        sidebarOpen:
          typeof window !== 'undefined' && window.innerWidth < 1180 ? false : state.sidebarOpen,
      }));

      await get().sendPrompt(trimmed, {
        ignoreDraftAttachments,
        ...(draftRouting ? { routingOverride: draftRouting } : {}),
        ...(inspectAnchors ? { inspectAnchors } : {}),
        ...(mentionedFiles ? { mentionedFiles } : {}),
        ...(approvedPlanText ? { approvedPlanText } : {}),
        ...(skillSlugsOverride ? { skillSlugsOverride } : {}),
      });
    } catch (err) {
      if (isAuthBlockingError(err)) {
        if (
          get().isGenerating ||
          get().abortController ||
          useStreamStore.getState().streamingMessageId ||
          get().activeRunId
        ) {
          get().abortLocalGenerationForAuth();
        }
        // 非封禁类 401（含游客试跑耗尽 GUEST_TRIAL_EXCEEDED / AUTH_REQUIRED）暂存本次 prompt 便于登录后续跑
        if (err.code !== 'USER_BANNED' && trimmed) {
          const pinnedSkills = get().selectedSkillSlugs;
          savePendingAction({
            type: 'generate',
            prompt: trimmed,
            frontendStack,
            backendStack,
            mode: get().agentMode,
            ...(pinnedSkills.length > 0 ? { skillSlugs: [...pinnedSkills] } : {}),
            ...(derivedTitle ? { title: derivedTitle } : {}),
          });
        }
        useAuthStore.getState().handleAuthError(err);
        return;
      }
      const msg = err instanceof Error ? err.message : '创建会话失败';
      toast.error('无法创建新会话', msg);
    }
  },

  renameSession: async (sessionId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    try {
      const res = await api.updateSession(sessionId, { title: trimmed });
      set((state) => {
        const existingSummary = state.sessions.find((s) => s.id === sessionId);
        const activeVerNum = existingSummary?.activeVersionNumber ?? null;
        return {
          currentSession:
            state.currentSession?.id === sessionId ? res.session : state.currentSession,
          sessions: upsertSessionSummary(
            state.sessions,
            toSessionSummary(res.session, activeVerNum),
          ),
        };
      });
      toast.success('会话名称已更新');
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '重命名失败';
      toast.error('重命名会话失败', msg);
    }
  },

  updateCurrentSessionStack: async (frontendStack, backendStack) => {
    const current = get().currentSession;
    if (!current) return;
    try {
      const res = await api.updateSession(current.id, { frontendStack, backendStack });
      set((state) => {
        const existingSummary = state.sessions.find((s) => s.id === current.id);
        return {
          currentSession: res.session,
          sessions: upsertSessionSummary(
            state.sessions,
            toSessionSummary(res.session, existingSummary?.activeVersionNumber ?? null),
          ),
        };
      });
      toast.success('目标技术栈已更新，将在下一次生成生效');
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '切换技术栈失败';
      toast.error('更新技术栈失败', msg);
    }
  },

  deleteSession: async (sessionId: string) => {
    try {
      const isCurrent = get().currentSession?.id === sessionId;
      if (isCurrent && get().isGenerating) {
        get().stopGeneration(true, { cancelServer: true });
      }
      await api.deleteSession(sessionId);
      if (get().currentSession?.id === sessionId) {
        get().goHome();
      }
      set((state) => {
        const nextOverrides = { ...state.sessionRoutingOverrides };
        const hadOverride = sessionId in nextOverrides;
        if (hadOverride) {
          delete nextOverrides[sessionId];
        }
        return {
          sessions: state.sessions.filter((item) => item.id !== sessionId),
          ...(hadOverride
            ? { sessionRoutingOverrides: persistSessionRoutingOverrides(nextOverrides) }
            : {}),
        };
      });
      toast.success('会话已删除');
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '删除失败';
      toast.error('删除会话失败', msg);
    }
  },

  selectViewingVersion: async (versionId: string) => {
    const current = get().currentSession;
    if (!current) return;

    const targetVersion = get().versions.find((v) => v.id === versionId);
    const cached = get().versionFilesCache[versionId];

    const isSwitchingVersion = get().viewingVersionId !== versionId;

    set((state) => ({
      viewingVersionId: versionId,
      previewError: null,
      ...(isSwitchingVersion
        ? {
            draftFiles: {},
            draftDeletedPaths: [],
            consoleLogs: [],
            visualHealth: null,
            inspectAnchors: [],
            hoveredInspectAnchor: null,
          }
        : {}),
      selectedFilePath: cached
        ? pickInitialFilePath(cached, targetVersion?.entryFile, state.selectedFilePath)
        : state.selectedFilePath,
    }));

    if (cached) return;

    set({ loadingVersionId: versionId });
    try {
      const res = await api.getVersionDetail(current.id, versionId);
      set((state) => {
        const nextCache = { ...state.versionFilesCache, [versionId]: res.files };
        if (state.currentSession?.id !== current.id) {
          return { versionFilesCache: nextCache };
        }
        const isStillViewing = state.viewingVersionId === versionId;
        return {
          versionFilesCache: nextCache,
          versions: upsertVersion(state.versions, res.version),
          selectedFilePath: isStillViewing
            ? pickInitialFilePath(res.files, res.version.entryFile, state.selectedFilePath)
            : state.selectedFilePath,
        };
      });
    } catch (err) {
      if (get().currentSession?.id !== current.id) return;
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '获取历史版本代码失败';
      toast.error('加载版本失败', msg);
    } finally {
      set((state) => ({
        loadingVersionId: state.loadingVersionId === versionId ? null : state.loadingVersionId,
      }));
    }
  },

  returnToLatestVersion: async () => {
    const activeId = get().activeVersionId;
    if (!activeId) return;
    await get().selectViewingVersion(activeId);
  },

  confirmRestoreVersion: async (versionId: string) => {
    const current = get().currentSession;
    if (!current) return;

    const sourceVersion = get().versions.find((v) => v.id === versionId);
    try {
      const res = await api.restoreVersion(current.id, versionId);
      set((state) => {
        const nextCache = {
          ...state.versionFilesCache,
          [res.version.id]: res.files,
        };
        const nextSessions = upsertSessionSummary(
          state.sessions,
          toSessionSummary(res.session, res.version.versionNumber),
        );
        if (state.currentSession?.id !== current.id) {
          return { versionFilesCache: nextCache, sessions: nextSessions };
        }
        return {
          currentSession: res.session,
          versions: upsertVersion(state.versions, res.version),
          messages: [...state.messages, res.systemMessage],
          activeVersionId: res.version.id,
          viewingVersionId: res.version.id,
          versionFilesCache: nextCache,
          selectedFilePath: pickInitialFilePath(res.files, res.version.entryFile),
          sessions: nextSessions,
          restoreTargetVersionId: null,
          previewError: null,
          visualHealth: null,
          draftFiles: {},
          draftDeletedPaths: [],
          consoleLogs: [],
          inspectAnchors: [],
          hoveredInspectAnchor: null,
        };
      });

      const srcLabel = sourceVersion ? `v${sourceVersion.versionNumber}` : '历史版本';
      toast.success(`已恢复 ${srcLabel} 并创建新快照 v${res.version.versionNumber}`);
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '版本恢复失败';
      toast.error('恢复历史版本失败', msg);
    }
  },

  confirmRewindSession: async () => {
    const current = get().currentSession;
    const target = get().rewindTarget;
    if (!current || !target) return;
    if (get().isGenerating) {
      toast.warning('当前正在生成中', '请先停止生成后再执行撤回与回溯');
      return;
    }

    try {
      const res = await api.rewindSession(current.id, {
        messageId: target.messageId,
        mode: target.mode,
      });

      const sortedVersions = sortVersionsAsc(res.versions);
      const activeId = res.session.activeVersionId;
      const activeVersion = sortedVersions.find((v) => v.id === activeId) ?? null;
      const remainingVersionIds = new Set(sortedVersions.map((v) => v.id));
      const remainingMessageIds = new Set(res.messages.map((m) => m.id));
      const remainingRunIds = new Set(res.runs.map((r) => r.id));

      set((state) => {
        const nextCache: Record<string, VersionFile[]> = {};
        for (const [verId, files] of Object.entries(state.versionFilesCache)) {
          if (remainingVersionIds.has(verId)) {
            nextCache[verId] = files;
          }
        }
        if (activeId) {
          nextCache[activeId] = res.activeVersionFiles;
        }

        const nextReasoning: Record<string, string> = {};
        for (const [msgId, text] of Object.entries(state.reasoningByMessage)) {
          if (remainingMessageIds.has(msgId)) {
            nextReasoning[msgId] = text;
          }
        }
        const nextFileChanges: Record<string, FileDiffSummary[]> = {};
        for (const [msgId, changes] of Object.entries(state.fileChangesByMessage)) {
          if (remainingMessageIds.has(msgId)) {
            nextFileChanges[msgId] = changes;
          }
        }
        const nextCompletedTasks: Record<string, AgentTaskItem[]> = {};
        for (const [runId, tasks] of Object.entries(state.completedTasksByRunId)) {
          if (remainingRunIds.has(runId)) {
            nextCompletedTasks[runId] = tasks;
          }
        }

        const nextSessions = upsertSessionSummary(
          state.sessions,
          toSessionSummary(res.session, activeVersion?.versionNumber ?? null),
        );

        if (state.currentSession?.id !== current.id) {
          return { sessions: nextSessions, rewindTarget: null };
        }

        const runsMap = indexRunsByMessage(res.runs, res.messages);
        const runOutcomesMap = extractRunOutcomes(res.runs);
        const plansMap = extractPlansByMessage(res.messages);

        return {
          currentSession: res.session,
          messages: res.messages,
          versions: sortedVersions,
          activeVersionId: activeId,
          viewingVersionId: activeId,
          versionFilesCache: nextCache,
          runsByMessageId: runsMap,
          runOutcomeByRunId: runOutcomesMap,
          planByMessageId: plansMap,
          reasoningByMessage: nextReasoning,
          fileChangesByMessage: nextFileChanges,
          completedTasksByRunId: nextCompletedTasks,
          contextStatus: res.contextStatus,
          selectedFilePath:
            res.activeVersionFiles.length > 0
              ? pickInitialFilePath(res.activeVersionFiles, activeVersion?.entryFile)
              : null,
          sessions: nextSessions,
          restoreTargetVersionId: null,
          rewindTarget: null,
          previewStatus: res.activeVersionFiles.length > 0 ? 'compiling' : 'idle',
          previewError: null,
          visualHealth: null,
          draftFiles: {},
          draftDeletedPaths: [],
          consoleLogs: [],
          inspectMode: false,
          designMode: false,
          inspectAnchors: [],
          hoveredInspectAnchor: null,
          pendingApproval: null,
          submittingApprovalId: null,
          pendingQuestion: null,
          submittingQuestion: false,
          ...(res.restoredPrompt
            ? {
                composerPrefill: { text: res.restoredPrompt, seq: Date.now() },
                focusComposerSignal: state.focusComposerSignal + 1,
                mobilePane: 'chat' as const,
              }
            : {}),
        };
      });

      const versionDesc = activeVersion
        ? `代码已回溯至 v${activeVersion.versionNumber}`
        : '工作区已回到初始空状态';
      if (res.restoredPrompt) {
        toast.success(
          `已撤回 ${res.removedMessageCount} 条对话，${versionDesc}`,
          '原提问已回填至输入框，可直接修改后重新发送',
        );
      } else {
        toast.success(`已回溯至此节点（移除 ${res.removedMessageCount} 条后续对话），${versionDesc}`);
      }
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '撤回并回溯会话失败';
      toast.error('回溯会话失败', msg);
    }
  },

  sendPrompt: async (prompt: string, options?: SendPromptOptions) => {
    const trimmed = prompt.trim();
    const current = get().currentSession;
    const attachedDrafts = options?.ignoreDraftAttachments ? [] : [...get().draftAttachments];
    if ((!trimmed && attachedDrafts.length === 0) || !current || get().isGenerating) return;

    const isAutoHeal = Boolean(options?.errorContext?.autoHeal);
    const { draftFiles, draftDeletedPaths } = get();
    if (hasUnsavedCodeDraftState(draftFiles, draftDeletedPaths)) {
      if (isAutoHeal) {
        return;
      }
      if (!options?.confirmOverwriteDrafts) {
        const confirmed = confirmDiscardUnsavedDrafts(
          '代码视图中还有未保存的本地草稿，直接发起 AI 生成将基于已保存版本执行并可能覆盖未保存改动，确定继续吗？',
        );
        if (!confirmed) {
          toast.info('已保留本地草稿', '你可以先在代码视图点击「保存为新版本」后再继续生成');
          return;
        }
      }
    }

    const attachmentIds = attachedDrafts.map((a) => a.id);

    const baseVersionId =
      options?.baseVersionId !== undefined
        ? options.baseVersionId
        : (get().viewingVersionId ?? get().activeVersionId);

    const requestMode: AgentMode = options?.modeOverride ?? get().agentMode;
    const storeSelectedSkills = [...get().selectedSkillSlugs];
    const pinnedSkills =
      options?.skillSlugsOverride !== undefined
        ? Array.from(
            new Set(options.skillSlugsOverride.map((s) => s.trim()).filter(Boolean)),
          ).slice(0, MAX_SELECTED_SKILLS)
        : storeSelectedSkills;
    const shouldClearTurnSkills =
      get().skillPinScope === 'turn' && storeSelectedSkills.length > 0;
    const hasExplicitMcpFilter =
      get().mcpSelectionCustomized || get().selectedMcpSlugs.length > 0;
    const enabledMcpSlugs = hasExplicitMcpFilter ? [...get().selectedMcpSlugs] : undefined;

    const consumedStoreAnchors =
      options?.inspectAnchors === undefined && !options?.ignoreDraftAttachments
        ? [...get().inspectAnchors]
        : [];
    const rawAnchors =
      options?.inspectAnchors !== undefined ? options.inspectAnchors : consumedStoreAnchors;
    const sanitizedAnchors = sanitizeInspectAnchorsForApi(rawAnchors);
    const sanitizedMentionedFiles = sanitizeMentionedFilesForApi(options?.mentionedFiles);
    const sanitizedApprovedPlanText = options?.approvedPlanText?.trim()
      ? options.approvedPlanText.trim().slice(0, 4000)
      : undefined;

    const now = Date.now();
    const tempUserId = `temp-user-${now}`;
    const tempAssistantId = `temp-assistant-${now}`;
    const abortController = new AbortController();

    const optimisticUserMsg: Message = {
      id: tempUserId,
      sessionId: current.id,
      role: 'user',
      content: trimmed,
      baseVersionId,
      resultVersionId: null,
      status: 'completed',
      errorMessage: null,
      tokenUsage: null,
      ...(attachedDrafts.length > 0 ? { attachments: attachedDrafts } : {}),
      createdAt: now,
    };

    const optimisticAssistantMsg: Message = {
      id: tempAssistantId,
      sessionId: current.id,
      role: 'assistant',
      content: '',
      baseVersionId,
      resultVersionId: null,
      status: 'streaming',
      errorMessage: null,
      tokenUsage: null,
      createdAt: now + 1,
    };

    const baseFilesSnapshot: Record<string, string> = {};
    if (baseVersionId) {
      const cachedBase = get().versionFilesCache[baseVersionId] ?? [];
      for (const f of cachedBase) {
        baseFilesSnapshot[f.path] = f.content;
      }
    }

    useStreamStore.getState().initStreamSession({
      streamingMessageId: tempAssistantId,
      streamingStartedAt: now,
      streamingBaseFiles: baseFilesSnapshot,
      streamingBaseVersionId: baseVersionId,
      liveActiveSkills: pinnedSkills,
      liveRunMode: requestMode,
    });

    set((state) => ({
      messages: [...state.messages, optimisticUserMsg, optimisticAssistantMsg],
      isGenerating: true,
      abortController,
      activeRunId: null,
      recoverableWorkspace: null,
      pendingApproval: null,
      submittingApprovalId: null,
      pendingQuestion: null,
      submittingQuestion: false,
      selectedSkillSlugs: shouldClearTurnSkills ? [] : state.selectedSkillSlugs,
      ...(consumedStoreAnchors.length > 0
        ? { inspectAnchors: [], hoveredInspectAnchor: null, inspectMode: false }
        : {}),
      ...(options?.ignoreDraftAttachments
        ? {}
        : { draftAttachments: [], attachmentNotice: null }),
    }));

    const runMeta: RunStreamMeta = {
      runId: `run-local-${now}`,
      mode: requestMode as AgentMode,
      providerId: get().activeProviderId || '',
      modelName: '',
      activeSkills: [...pinnedSkills],
      stepCount: 0,
      toolCallCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      isByok: Boolean(useAuthStore.getState().quota?.isByokActive),
      continuationCount: 0,
      durationMs: null,
      startedAt: now,
    };

    const processor = createRunStreamProcessor({
      sessionId: current.id,
      initialAssistantMsgId: tempAssistantId,
      baseVersionId,
      abortController,
      runMeta,
      set,
      get,
      syncSessionTitleOnStart: true,
      ...(trimmed
        ? {
            pendingAuthGenerate: {
              prompt: trimmed,
              frontendStack: current.frontendStack,
              backendStack: current.backendStack,
              mode: requestMode,
              ...(pinnedSkills.length > 0 ? { skillSlugs: [...pinnedSkills] } : {}),
              sessionId: current.id,
              baseVersionId,
            },
          }
        : {}),
    });

    const onStreamEvent = createPhaseAwareStreamHandler({
      processor,
      runMeta,
      set,
      get,
    });
    const effectiveRoutingOverride = sanitizeSessionRoutingOverride(
      options?.routingOverride ?? get().sessionRoutingOverrides[current.id],
    );

    try {
      await streamGenerate(
        current.id,
        {
          prompt: trimmed,
          baseVersionId,
          providerId: get().activeProviderId || undefined,
          frontendStack: current.frontendStack,
          backendStack: current.backendStack,
          mode: requestMode,
          ...(pinnedSkills.length > 0 ? { skillSlugs: pinnedSkills } : {}),
          ...(enabledMcpSlugs !== undefined ? { enabledMcpSlugs } : {}),
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          ...(sanitizedAnchors ? { inspectAnchors: sanitizedAnchors } : {}),
          ...(sanitizedMentionedFiles ? { mentionedFiles: sanitizedMentionedFiles } : {}),
          ...(sanitizedApprovedPlanText ? { approvedPlanText: sanitizedApprovedPlanText } : {}),
          ...(get().skipStylePreview ? { skipStylePreview: true } : {}),
          ...(effectiveRoutingOverride ? { routingOverride: effectiveRoutingOverride } : {}),
          errorContext: options?.errorContext,
        },
        onStreamEvent,
        abortController.signal,
      );

      const finalMsgId = processor.getAssistantMsgId();
      const createdVerId = processor.getCreatedVersionId();

      // 若服务端流正常结束但未显式发 done/error，仅针对本次活跃运行兜底收敛状态
      if (!processor.hasReceivedTerminal() && processor.isStillActiveRun()) {
        const streamSnap = useStreamStore.getState();
        set((state) => {
          const finalizedRun = processor.buildFinalizedRun(
            state,
            'completed',
            createdVerId,
            null,
            null,
            undefined,
            streamSnap,
          );
          const resolvedRunId =
            finalizedRun?.id ?? state.activeRunId ?? streamSnap.liveRunId ?? runMeta.runId;
          return {
            isGenerating: false,
            abortController: null,
            completedTasksByRunId: flushStreamTasks(
              state.completedTasksByRunId,
              resolvedRunId,
              streamSnap,
            ),
            reasoningByMessage: flushStreamReasoning(
              state.reasoningByMessage,
              finalMsgId,
              streamSnap,
            ),
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            pendingQuestion: null,
            submittingQuestion: false,
            runsByMessageId: finalizedRun
              ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
              : state.runsByMessageId,
            messages: state.messages.map((m) =>
              m.id === finalMsgId
                ? {
                    ...m,
                    content: streamSnap.streamingText || m.content,
                    status: 'completed',
                    resultVersionId: createdVerId ?? m.resultVersionId,
                  }
                : m,
            ),
          };
        });
        useStreamStore.getState().resetStreamState();
        const authState = useAuthStore.getState();
        if (authState.authenticated) {
          void authState.refreshQuota();
        } else {
          void authState.fetchMe();
        }
      }

      // 静默同步最新会话元信息（例如后端自动生成的会话标题）
      void api
        .listSessions()
        .then((res) => {
          const sorted = [...res.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
          set((state) => {
            const updatedCurrent = sorted.find((s) => s.id === state.currentSession?.id);
            return {
              sessions: sorted,
              currentSession:
                state.currentSession && updatedCurrent
                  ? {
                      ...state.currentSession,
                      title: updatedCurrent.title,
                      updatedAt: updatedCurrent.updatedAt,
                    }
                  : state.currentSession,
            };
          });
        })
        .catch(() => {
          // 静默忽略非关键同步失败
        });
    } catch (err) {
      const stillOwnsRun =
        get().currentSession?.id === current.id && get().abortController === abortController;
      const finalMsgId = processor.getAssistantMsgId();
      const createdVerId = processor.getCreatedVersionId();

      if (abortController.signal.aborted) {
        if (stillOwnsRun) {
          const streamSnap = useStreamStore.getState();
          set((state) => {
            const finalizedRun = processor.buildFinalizedRun(
              state,
              'aborted',
              createdVerId,
              null,
              null,
              undefined,
              streamSnap,
            );
            const resolvedRunId =
              finalizedRun?.id ?? state.activeRunId ?? streamSnap.liveRunId ?? runMeta.runId;
            return {
              isGenerating: false,
              abortController: null,
              activeRunId: null,
              pendingApproval: null,
              submittingApprovalId: null,
              pendingQuestion: null,
              submittingQuestion: false,
              reasoningByMessage: flushStreamReasoning(
                state.reasoningByMessage,
                finalMsgId,
                streamSnap,
              ),
              completedTasksByRunId: flushStreamTasks(
                state.completedTasksByRunId,
                resolvedRunId,
                streamSnap,
              ),
              runsByMessageId: finalizedRun
                ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
                : state.runsByMessageId,
              messages: state.messages.map((m) =>
                m.id === finalMsgId
                  ? {
                      ...m,
                      content: streamSnap.streamingText || m.content,
                      status: 'aborted',
                    }
                  : m,
              ),
            };
          });
          useStreamStore.getState().resetStreamState();
        }
        return;
      }

      if (!stillOwnsRun) return;

      if (isAuthBlockingError(err)) {
        const receivedRunStarted = processor.hasReceivedRunStarted();
        const errMsg = err.message || '请先登录后继续创作';
        // 交由 handleAuthError 弹窗前，必须先采样并回写已收流式内容、再将生成态彻底收敛干净并恢复草稿附件
        const streamSnap = useStreamStore.getState();
        set((state) => {
          const shouldRestoreDrafts =
            !receivedRunStarted &&
            !options?.ignoreDraftAttachments &&
            attachedDrafts.length > 0;
          const nextDraftAttachments = shouldRestoreDrafts
            ? [
                ...attachedDrafts.filter(
                  (item) => !state.draftAttachments.some((cur) => cur.id === item.id),
                ),
                ...state.draftAttachments,
              ]
            : state.draftAttachments;
          const nextInspectAnchors =
            !receivedRunStarted && consumedStoreAnchors.length > 0 && state.inspectAnchors.length === 0
              ? consumedStoreAnchors
              : state.inspectAnchors;

          // 未落库的乐观消息直接移除；若服务端已进入 run_started 落库，则回写流式缓冲并收敛终态避免气泡永久停留在生成中
          const nextMessages = receivedRunStarted
            ? state.messages.map((m) =>
                m.id === finalMsgId
                  ? {
                      ...m,
                      content: streamSnap.streamingText || m.content,
                      status: 'error' as const,
                      errorMessage: errMsg,
                    }
                  : m,
              )
            : state.messages.filter(
                (m) => m.id !== tempUserId && m.id !== tempAssistantId && m.id !== finalMsgId,
              );

          return {
            isGenerating: false,
            abortController: null,
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            pendingQuestion: null,
            submittingQuestion: false,
            reasoningByMessage: receivedRunStarted
              ? flushStreamReasoning(state.reasoningByMessage, finalMsgId, streamSnap)
              : state.reasoningByMessage,
            completedTasksByRunId: receivedRunStarted
              ? flushStreamTasks(
                  state.completedTasksByRunId,
                  state.activeRunId ?? streamSnap.liveRunId ?? runMeta.runId,
                  streamSnap,
                )
              : state.completedTasksByRunId,
            draftAttachments: nextDraftAttachments,
            inspectAnchors: nextInspectAnchors,
            selectedSkillSlugs:
              !receivedRunStarted && shouldClearTurnSkills && state.selectedSkillSlugs.length === 0
                ? pinnedSkills
                : state.selectedSkillSlugs,
            messages: nextMessages,
          };
        });
        useStreamStore.getState().resetStreamState();

        // 非账号封禁的 401（含 GUEST_TRIAL_EXCEEDED / AUTH_REQUIRED）暂存本次 prompt 便于登录后续跑
        if (err.code !== 'USER_BANNED' && trimmed) {
          savePendingAction({
            type: 'generate',
            prompt: trimmed,
            frontendStack: current.frontendStack,
            backendStack: current.backendStack,
            mode: requestMode,
            ...(pinnedSkills.length > 0 ? { skillSlugs: [...pinnedSkills] } : {}),
            sessionId: current.id,
            baseVersionId,
          });
        }

        useAuthStore.getState().handleAuthError(err);
        return;
      }

      const errCode = err instanceof ApiClientError ? err.code : 'REQUEST_ERROR';
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : '连接生成接口失败';

      const streamSnapOnErr = useStreamStore.getState();
      set((state) => {
        const finalizedRun = processor.buildFinalizedRun(
          state,
          'error',
          createdVerId,
          errCode,
          msg,
          undefined,
          streamSnapOnErr,
        );
        const resolvedRunId =
          finalizedRun?.id ?? state.activeRunId ?? streamSnapOnErr.liveRunId ?? runMeta.runId;
        // 若前置请求失败且后端尚未进入 run_started 绑定附件，则自动恢复已上传草稿，避免 429 等报错丢失素材
        const shouldRestoreDrafts =
          !processor.hasReceivedRunStarted() &&
          !options?.ignoreDraftAttachments &&
          attachedDrafts.length > 0;
        const nextDraftAttachments = shouldRestoreDrafts
          ? [
              ...attachedDrafts.filter(
                (item) => !state.draftAttachments.some((cur) => cur.id === item.id),
              ),
              ...state.draftAttachments,
            ]
          : state.draftAttachments;
        const nextInspectAnchors =
          !processor.hasReceivedRunStarted() &&
          consumedStoreAnchors.length > 0 &&
          state.inspectAnchors.length === 0
            ? consumedStoreAnchors
            : state.inspectAnchors;
        return {
          isGenerating: false,
          abortController: null,
          activeRunId: null,
          pendingApproval: null,
          submittingApprovalId: null,
          pendingQuestion: null,
          submittingQuestion: false,
          reasoningByMessage: flushStreamReasoning(
            state.reasoningByMessage,
            finalMsgId,
            streamSnapOnErr,
          ),
          completedTasksByRunId: flushStreamTasks(
            state.completedTasksByRunId,
            resolvedRunId,
            streamSnapOnErr,
          ),
          draftAttachments: nextDraftAttachments,
          inspectAnchors: nextInspectAnchors,
          runsByMessageId: finalizedRun
            ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
            : state.runsByMessageId,
          messages: state.messages.map((m) =>
            m.id === finalMsgId
              ? {
                  ...m,
                  content: streamSnapOnErr.streamingText || m.content,
                  status: 'error',
                  errorMessage: msg,
                }
              : m,
          ),
        };
      });
      useStreamStore.getState().resetStreamState();

      if (
        !handleQuotaOrTrialError(errCode, msg, () => get().openByokSettings())
      ) {
        toast.error('生成请求失败', msg);
      }
    }
  },

  continueFromRun: async (runId: string, userHint?: string, options?) => {
    const current = get().currentSession;
    if (!current || get().isGenerating || !runId) return;

    const { draftFiles, draftDeletedPaths } = get();
    if (hasUnsavedCodeDraftState(draftFiles, draftDeletedPaths)) {
      const confirmed = confirmDiscardUnsavedDrafts(
        '代码视图中还有未保存的本地草稿，继续执行任务将基于已保存阶段版本执行并可能覆盖未保存改动，确定继续吗？',
      );
      if (!confirmed) {
        toast.info('已保留本地草稿', '你可以先在代码视图点击「保存为新版本」后再继续任务');
        return;
      }
    }

    const trimmedHint = userHint?.trim() || undefined;
    const optimisticUserText =
      options?.optimisticUserText?.trim() || trimmedHint || '继续完成剩余任务';

    const sourceRun = Object.values(get().runsByMessageId).find((r) => r.id === runId);
    const resumeMode: AgentMode = sourceRun?.mode === 'plan' ? 'plan' : 'agent';
    const baseVersionId =
      sourceRun?.resultVersionId ?? get().activeVersionId ?? get().viewingVersionId ?? null;

    const baseFilesSnapshot: Record<string, string> = {};
    if (baseVersionId) {
      const cachedBase = get().versionFilesCache[baseVersionId] ?? [];
      for (const f of cachedBase) {
        baseFilesSnapshot[f.path] = f.content;
      }
    }

    const now = Date.now();
    const tempUserId = `temp-user-${now}`;
    const tempAssistantId = `temp-assistant-${now}`;
    const abortController = new AbortController();

    const optimisticUserMsg: Message = {
      id: tempUserId,
      sessionId: current.id,
      role: 'user',
      content: optimisticUserText,
      baseVersionId,
      resultVersionId: null,
      status: 'completed',
      errorMessage: null,
      tokenUsage: null,
      createdAt: now,
    };

    const optimisticAssistantMsg: Message = {
      id: tempAssistantId,
      sessionId: current.id,
      role: 'assistant',
      content: '',
      baseVersionId,
      resultVersionId: null,
      status: 'streaming',
      errorMessage: null,
      tokenUsage: null,
      createdAt: now + 1,
    };

    useStreamStore.getState().initStreamSession({
      streamingMessageId: tempAssistantId,
      streamingStartedAt: now,
      streamingBaseFiles: baseFilesSnapshot,
      streamingBaseVersionId: baseVersionId,
      liveActiveSkills: sourceRun?.activeSkills ? [...sourceRun.activeSkills] : [],
      liveRunMode: resumeMode,
    });

    set((state) => ({
      messages: [...state.messages, optimisticUserMsg, optimisticAssistantMsg],
      isGenerating: true,
      abortController,
      activeRunId: null,
      recoverableWorkspace: null,
      pendingApproval: null,
      submittingApprovalId: null,
      pendingQuestion: null,
      submittingQuestion: false,
    }));

    const runMeta: RunStreamMeta = {
      runId: `run-local-${now}`,
      mode: resumeMode,
      providerId: get().activeProviderId || sourceRun?.providerId || '',
      modelName: sourceRun?.modelName || '',
      activeSkills: sourceRun?.activeSkills ? [...sourceRun.activeSkills] : [],
      stepCount: 0,
      toolCallCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      isByok: Boolean(useAuthStore.getState().quota?.isByokActive),
      continuationCount: 0,
      durationMs: null,
      startedAt: now,
    };

    const processor = createRunStreamProcessor({
      sessionId: current.id,
      initialAssistantMsgId: tempAssistantId,
      baseVersionId,
      abortController,
      runMeta,
      set,
      get,
      syncSessionTitleOnStart: false,
    });

    const continueBody: ContinueRunRequest = {
      ...(trimmedHint ? { userHint: trimmedHint } : {}),
      ...(options?.questionAction ? { questionAction: options.questionAction } : {}),
      ...(options?.questionAnswers && options.questionAnswers.length > 0
        ? { questionAnswers: options.questionAnswers }
        : {}),
    };

    const onStreamEvent = createPhaseAwareStreamHandler({
      processor,
      runMeta,
      set,
      get,
    });

    try {
      await streamContinueRun(
        current.id,
        runId,
        continueBody,
        onStreamEvent,
        abortController.signal,
      );

      const finalMsgId = processor.getAssistantMsgId();
      const createdVerId = processor.getCreatedVersionId();

      if (!processor.hasReceivedTerminal() && processor.isStillActiveRun()) {
        const streamSnap = useStreamStore.getState();
        set((state) => {
          const finalizedRun = processor.buildFinalizedRun(
            state,
            'completed',
            createdVerId,
            null,
            null,
            undefined,
            streamSnap,
          );
          const resolvedRunId =
            finalizedRun?.id ?? state.activeRunId ?? streamSnap.liveRunId ?? runMeta.runId;
          return {
            isGenerating: false,
            abortController: null,
            completedTasksByRunId: flushStreamTasks(
              state.completedTasksByRunId,
              resolvedRunId,
              streamSnap,
            ),
            reasoningByMessage: flushStreamReasoning(
              state.reasoningByMessage,
              finalMsgId,
              streamSnap,
            ),
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            pendingQuestion: null,
            submittingQuestion: false,
            runsByMessageId: finalizedRun
              ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
              : state.runsByMessageId,
            messages: state.messages.map((m) =>
              m.id === finalMsgId
                ? {
                    ...m,
                    content: streamSnap.streamingText || m.content,
                    status: 'completed',
                    resultVersionId: createdVerId ?? m.resultVersionId,
                  }
                : m,
            ),
          };
        });
        useStreamStore.getState().resetStreamState();
        const authState = useAuthStore.getState();
        if (authState.authenticated) {
          void authState.refreshQuota();
        } else {
          void authState.fetchMe();
        }
      }

      void api
        .listSessions()
        .then((res) => {
          const sorted = [...res.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
          set((state) => {
            const updatedCurrent = sorted.find((s) => s.id === state.currentSession?.id);
            return {
              sessions: sorted,
              currentSession:
                state.currentSession && updatedCurrent
                  ? {
                      ...state.currentSession,
                      title: updatedCurrent.title,
                      updatedAt: updatedCurrent.updatedAt,
                    }
                  : state.currentSession,
            };
          });
        })
        .catch(() => {});
    } catch (err) {
      const stillOwnsRun =
        get().currentSession?.id === current.id && get().abortController === abortController;
      const finalMsgId = processor.getAssistantMsgId();
      const createdVerId = processor.getCreatedVersionId();

      if (abortController.signal.aborted) {
        if (stillOwnsRun) {
          const streamSnap = useStreamStore.getState();
          set((state) => {
            const finalizedRun = processor.buildFinalizedRun(
              state,
              'aborted',
              createdVerId,
              null,
              null,
              undefined,
              streamSnap,
            );
            const resolvedRunId =
              finalizedRun?.id ?? state.activeRunId ?? streamSnap.liveRunId ?? runMeta.runId;
            return {
              isGenerating: false,
              abortController: null,
              activeRunId: null,
              pendingApproval: null,
              submittingApprovalId: null,
              pendingQuestion: null,
              submittingQuestion: false,
              reasoningByMessage: flushStreamReasoning(
                state.reasoningByMessage,
                finalMsgId,
                streamSnap,
              ),
              completedTasksByRunId: flushStreamTasks(
                state.completedTasksByRunId,
                resolvedRunId,
                streamSnap,
              ),
              runsByMessageId: finalizedRun
                ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
                : state.runsByMessageId,
              messages: state.messages.map((m) =>
                m.id === finalMsgId
                  ? {
                      ...m,
                      content: streamSnap.streamingText || m.content,
                      status: 'aborted',
                    }
                  : m,
              ),
            };
          });
          useStreamStore.getState().resetStreamState();
        }
        return;
      }

      if (!stillOwnsRun) return;

      if (isAuthBlockingError(err)) {
        const receivedRunStarted = processor.hasReceivedRunStarted();
        const errMsg = err.message || '请先登录后继续创作';
        const streamSnap = useStreamStore.getState();
        set((state) => {
          const nextMessages = receivedRunStarted
            ? state.messages.map((m) =>
                m.id === finalMsgId
                  ? {
                      ...m,
                      content: streamSnap.streamingText || m.content,
                      status: 'error' as const,
                      errorMessage: errMsg,
                    }
                  : m,
              )
            : state.messages.filter(
                (m) => m.id !== tempUserId && m.id !== tempAssistantId && m.id !== finalMsgId,
              );
          return {
            isGenerating: false,
            abortController: null,
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            pendingQuestion: null,
            submittingQuestion: false,
            reasoningByMessage: receivedRunStarted
              ? flushStreamReasoning(state.reasoningByMessage, finalMsgId, streamSnap)
              : state.reasoningByMessage,
            completedTasksByRunId: receivedRunStarted
              ? flushStreamTasks(
                  state.completedTasksByRunId,
                  state.activeRunId ?? streamSnap.liveRunId ?? runMeta.runId,
                  streamSnap,
                )
              : state.completedTasksByRunId,
            messages: nextMessages,
          };
        });
        useStreamStore.getState().resetStreamState();
        useAuthStore.getState().handleAuthError(err);
        return;
      }

      const errCode = err instanceof ApiClientError ? err.code : 'REQUEST_ERROR';
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : '连接续跑接口失败';

      const streamSnapOnErr = useStreamStore.getState();
      set((state) => {
        const finalizedRun = processor.buildFinalizedRun(
          state,
          'error',
          createdVerId,
          errCode,
          msg,
          undefined,
          streamSnapOnErr,
        );
        const resolvedRunId =
          finalizedRun?.id ?? state.activeRunId ?? streamSnapOnErr.liveRunId ?? runMeta.runId;
        return {
          isGenerating: false,
          abortController: null,
          activeRunId: null,
          pendingApproval: null,
          submittingApprovalId: null,
          pendingQuestion: null,
          submittingQuestion: false,
          reasoningByMessage: flushStreamReasoning(
            state.reasoningByMessage,
            finalMsgId,
            streamSnapOnErr,
          ),
          completedTasksByRunId: flushStreamTasks(
            state.completedTasksByRunId,
            resolvedRunId,
            streamSnapOnErr,
          ),
          runsByMessageId: finalizedRun
            ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
            : state.runsByMessageId,
          messages: state.messages.map((m) =>
            m.id === finalMsgId
              ? {
                  ...m,
                  content: streamSnapOnErr.streamingText || m.content,
                  status: 'error',
                  errorMessage: msg,
                }
              : m,
          ),
        };
      });
      useStreamStore.getState().resetStreamState();

      if (!handleQuotaOrTrialError(errCode, msg, () => get().openByokSettings())) {
        toast.error('继续执行失败', msg);
      }
    }
  },

  pauseAndSaveContinuation: async () => {
    const { isGenerating, activeRunId, abortController } = get();
    if (!isGenerating) return;
    const serverRunId = activeRunId || useStreamStore.getState().liveRunId;
    if (!isServerRunId(serverRunId)) {
      get().stopGeneration(false, { cancelServer: true });
      return;
    }

    toast.info('正在暂停并保存阶段进度', '已通知服务端落盘当前阶段快照与断点…');
    try {
      await api.cancelRun(serverRunId);
    } catch {
      get().stopGeneration(false, { cancelServer: false });
      return;
    }

    // 保留客户端 SSE 连接等待服务端发送 version_created 与 done(stopReason=aborted)；超时 5 秒则兜底本地中止
    const trackedController = abortController;
    window.setTimeout(() => {
      if (get().isGenerating && get().abortController === trackedController) {
        get().stopGeneration(true, { cancelServer: false });
      }
    }, 5000);
  },

  stopGeneration: (silent = false, options?: { cancelServer?: boolean }) => {
    const { abortController, currentSession, activeRunId, activeProviderId } = get();
    const streamSnap = useStreamStore.getState();
    const {
      streamingMessageId,
      liveTraceSteps,
      liveRunMode,
      liveRunId,
      liveActiveSkills,
      liveStepIndex,
      streamingStartedAt,
      streamingBaseVersionId,
    } = streamSnap;

    const shouldCancelServer = options?.cancelServer ?? !silent;
    const serverRunId = activeRunId || liveRunId;
    if (shouldCancelServer) {
      if (isServerRunId(serverRunId)) {
        // 显式通知服务端取消后台生成任务，避免断流后模型仍在后台消耗额度
        void api.cancelRun(serverRunId).catch(() => {});
      } else if (currentSession?.id) {
        // 尚未收到 run_started(runId) 前走会话级取消兜底，防止首包前中止漏停后台任务
        void api.cancelSessionActiveRun(currentSession.id).catch(() => {});
      }
    }

    if (abortController) {
      abortController.abort();
    }

    set((state) => {
      let nextRuns = state.runsByMessageId;
      let abortedRunId: string | null = null;
      if (
        streamingMessageId &&
        currentSession &&
        (liveTraceSteps.length > 0 || liveRunMode === 'agent' || liveRunMode === 'plan')
      ) {
        const now = Date.now();
        const started = streamingStartedAt ?? now;
        abortedRunId = serverRunId || `run-aborted-${now}`;
        const abortedRun: GenerationRun = {
          id: abortedRunId,
          sessionId: currentSession.id,
          messageId: streamingMessageId,
          baseVersionId: streamingBaseVersionId,
          resultVersionId: null,
          mode: liveRunMode,
          providerId: activeProviderId || '',
          modelName: '',
          activeSkills: liveActiveSkills,
          status: 'aborted',
          stepCount: Math.max(liveStepIndex, liveTraceSteps.length > 0 ? 1 : 0),
          toolCallCount: liveTraceSteps.filter((s) => s.kind === 'tool_call').length,
          inputTokens: 0,
          outputTokens: 0,
          durationMs: Math.max(0, now - started),
          errorCode: null,
          errorMessage: null,
          createdAt: started,
          finishedAt: now,
          steps: liveTraceSteps.map((s) => ({ ...s, durationMs: Math.max(0, s.durationMs) })),
        };
        nextRuns = { ...state.runsByMessageId, [streamingMessageId]: abortedRun };
      }

      const resolvedRunId = abortedRunId ?? serverRunId;
      return {
        isGenerating: false,
        abortController: null,
        activeRunId: null,
        pendingApproval: null,
        submittingApprovalId: null,
        pendingQuestion: null,
        submittingQuestion: false,
        reasoningByMessage: flushStreamReasoning(
          state.reasoningByMessage,
          streamingMessageId,
          streamSnap,
        ),
        completedTasksByRunId: flushStreamTasks(
          state.completedTasksByRunId,
          resolvedRunId,
          streamSnap,
        ),
        runsByMessageId: nextRuns,
        messages: streamingMessageId
          ? state.messages.map((m) =>
              m.id === streamingMessageId && m.status === 'streaming'
                ? {
                    ...m,
                    ...(streamSnap.streamingText ? { content: streamSnap.streamingText } : {}),
                    status: 'aborted',
                  }
                : m,
            )
          : state.messages,
      };
    });
    useStreamStore.getState().resetStreamState();
    if (!silent) {
      toast.info('已停止当前生成');
    }
  },

  saveManualEdit: async (files, summary) => {
    const { currentSession, viewingVersionId, versions } = get();
    if (!currentSession) return false;
    const baseVersion = versions.find((v) => v.id === viewingVersionId) ?? null;

    try {
      const res = await api.saveManualVersion(currentSession.id, {
        parentVersionId: viewingVersionId,
        files,
        entryFile: baseVersion?.entryFile,
        title: summary ? summary.slice(0, 32) : '手动代码编辑',
        summary: summary || '在代码视图手动修改并保存',
      });

      set((state) => {
        const nextCache = {
          ...state.versionFilesCache,
          [res.version.id]: res.files,
        };
        const nextSessions = upsertSessionSummary(
          state.sessions,
          toSessionSummary(res.session, res.version.versionNumber),
        );
        if (state.currentSession?.id !== currentSession.id) {
          return { versionFilesCache: nextCache, sessions: nextSessions };
        }
        const nextMessages =
          res.systemMessage && !state.messages.some((m) => m.id === res.systemMessage!.id)
            ? [...state.messages, res.systemMessage]
            : state.messages;
        return {
          currentSession: res.session,
          versions: upsertVersion(state.versions, res.version),
          messages: nextMessages,
          activeVersionId: res.version.id,
          viewingVersionId: res.version.id,
          versionFilesCache: nextCache,
          draftFiles: {},
          draftDeletedPaths: [],
          selectedFilePath: pickInitialFilePath(
            res.files,
            res.version.entryFile,
            state.selectedFilePath,
          ),
          sessions: nextSessions,
          previewError: null,
        };
      });

      toast.success(`已保存为新版本 v${res.version.versionNumber}`);
      return true;
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return false;
      const msg = err instanceof Error ? err.message : '保存手动版本失败';
      toast.error('保存代码失败', msg);
      return false;
    }
  },

  fixPreviewError: async (overrideError) => {
    const {
      previewError,
      isGenerating,
      viewingVersionId,
      activeVersionId,
      consoleLogs,
      agentMode,
      draftFiles,
      draftDeletedPaths,
    } = get();
    if (isGenerating) return;
    if (!overrideError && !previewError) return;

    const hasUnsavedDrafts = hasUnsavedCodeDraftState(draftFiles, draftDeletedPaths);
    if (hasUnsavedDrafts) {
      if (overrideError?.autoHeal) {
        // 首渲自愈不在存在未保存本地草稿时自动介入，防止覆盖用户手改代码
        return;
      }
      const confirmed = confirmDiscardUnsavedDrafts(
        '当前代码视图存在未保存的手改草稿，AI 修复将基于已保存版本执行并在生成新版本后覆盖这些未保存改动（建议先保存草稿再修复）。确定仍要继续吗？',
      );
      if (!confirmed) {
        toast.info('已保留本地草稿', '请先点击「保存为新版本」，再交由 AI 针对最新改动修复');
        return;
      }
    }

    const targetVersionId = previewError?.versionId ?? viewingVersionId ?? activeVersionId ?? null;
    if (overrideError?.autoHeal && targetVersionId) {
      get().markVersionAutoHealed(targetVersionId);
    }

    const rawMsg = overrideError?.message || previewError?.message || '未知预览异常';
    const safeMsg = rawMsg.slice(0, 3800);
    const rawStack = overrideError ? overrideError.stack : previewError?.stack;
    const safeStack = rawStack ? rawStack.slice(0, 7800) : undefined;

    const rawConsoleLogs =
      overrideError?.consoleLogs && overrideError.consoleLogs.length > 0
        ? overrideError.consoleLogs
        : consoleLogs
            .filter((l) => l.level === 'error' || l.level === 'warn')
            .slice(-12)
            .map((l) => `[${l.level.toUpperCase()}] ${l.args.join(' ')}`);
    const safeConsoleLogs = rawConsoleLogs
      .map((line) => line.trim().slice(0, 390))
      .filter(Boolean)
      .slice(-20);

    const phaseLabel = previewError?.phase === 'compile' ? '编译' : '运行时';
    const prompt = overrideError?.autoHeal
      ? `检测到新版本首渲发生运行时异常，请自动诊断并修复报错，保持原有页面功能与风格不变。\n报错摘要：${safeMsg}`
      : overrideError
        ? `请修复当前预览的控制台与运行时报错，保持原有页面功能与风格不变。\n报错摘要：${safeMsg}`
        : `请修复当前预览的${phaseLabel}报错，保持原有页面功能与风格不变。\n报错摘要：${safeMsg}`;

    // 规划模式下触发修复报错时强制按构建模式执行，确保真正改码落库
    const modeOverride: AgentMode | undefined = agentMode === 'plan' ? 'agent' : undefined;
    set({ mobilePane: 'chat' });

    await get().sendPrompt(prompt, {
      baseVersionId: targetVersionId ?? undefined,
      ignoreDraftAttachments: true,
      ...(hasUnsavedDrafts ? { confirmOverwriteDrafts: true } : {}),
      ...(modeOverride ? { modeOverride } : {}),
      errorContext: {
        message: safeMsg,
        ...(safeStack ? { stack: safeStack } : {}),
        ...(safeConsoleLogs.length > 0 ? { consoleLogs: safeConsoleLogs } : {}),
        ...(overrideError?.autoHeal ? { autoHeal: true } : {}),
      },
    });
  },

  rollbackToPreviousVersion: async () => {
    const { versions, viewingVersionId } = get();
    if (!viewingVersionId || versions.length < 2) return;
    const current = versions.find((v) => v.id === viewingVersionId);
    if (!current) return;
    const previous = [...versions]
      .filter((v) => v.versionNumber < current.versionNumber)
      .sort((a, b) => b.versionNumber - a.versionNumber)[0];
    if (!previous) return;
    await get().selectViewingVersion(previous.id);
    toast.info(`已切换预览至上一版本 v${previous.versionNumber}`);
  },

  applyProviderUpdate: (provider, activeProviderId) => {
    set((state) => ({
      activeProviderId,
      providers: state.providers.map((item) =>
        item.meta.id === provider.meta.id
          ? { ...provider, isActive: provider.meta.id === activeProviderId }
          : { ...item, isActive: item.meta.id === activeProviderId },
      ),
    }));
  },

  // M4.2 + v0.16.0: 视觉点选与设计直调（互斥切换）
  setInspectMode: (enabled) =>
    set((state) => ({
      inspectMode: enabled,
      designMode: enabled ? false : state.designMode,
      themeStudioOpen: enabled ? false : state.themeStudioOpen,
      hoveredInspectAnchor: enabled ? state.hoveredInspectAnchor : null,
    })),

  toggleInspectMode: () =>
    set((state) => {
      const next = !state.inspectMode;
      return {
        inspectMode: next,
        designMode: next ? false : state.designMode,
        themeStudioOpen: next ? false : state.themeStudioOpen,
        hoveredInspectAnchor: next ? state.hoveredInspectAnchor : null,
      };
    }),

  setDesignMode: (enabled) =>
    set((state) => ({
      designMode: enabled,
      inspectMode: enabled ? false : state.inspectMode,
      themeStudioOpen: enabled ? false : state.themeStudioOpen,
      hoveredInspectAnchor: null,
    })),

  toggleDesignMode: () =>
    set((state) => {
      const next = !state.designMode;
      return {
        designMode: next,
        inspectMode: next ? false : state.inspectMode,
        themeStudioOpen: next ? false : state.themeStudioOpen,
        hoveredInspectAnchor: null,
      };
    }),

  setThemeStudioOpen: (open) =>
    set((state) => ({
      themeStudioOpen: open,
      inspectMode: open ? false : state.inspectMode,
      designMode: open ? false : state.designMode,
      hoveredInspectAnchor: null,
    })),

  toggleThemeStudio: () =>
    set((state) => {
      const next = !state.themeStudioOpen;
      return {
        themeStudioOpen: next,
        inspectMode: next ? false : state.inspectMode,
        designMode: next ? false : state.designMode,
        hoveredInspectAnchor: null,
      };
    }),

  addInspectAnchor: (anchor) => {
    const cleanId = (anchor.id || `anchor-${Date.now()}`).trim().slice(0, 64);
    const normalized: VisualInspectAnchor = {
      ...anchor,
      id: cleanId,
      tagName: (anchor.tagName || 'div').trim().slice(0, 32),
    };
    const existing = get().inspectAnchors;
    const dupIdx = existing.findIndex(
      (item) =>
        item.id === normalized.id ||
        (Boolean(normalized.sourceLoc) && item.sourceLoc === normalized.sourceLoc) ||
        (!normalized.sourceLoc &&
          Boolean(normalized.selectorHint) &&
          item.selectorHint === normalized.selectorHint &&
          item.tagName === normalized.tagName),
    );
    if (dupIdx !== -1) {
      const next = [...existing];
      next[dupIdx] = normalized;
      set({ inspectAnchors: next });
      return;
    }
    if (existing.length >= MAX_INSPECT_ANCHORS) {
      toast.warning(`单次最多定位 ${MAX_INSPECT_ANCHORS} 个页面元素，请先移除已有锚点`);
      return;
    }
    set({ inspectAnchors: [...existing, normalized] });
  },

  removeInspectAnchor: (id) =>
    set((state) => ({
      inspectAnchors: state.inspectAnchors.filter((item) => item.id !== id),
      hoveredInspectAnchor:
        state.hoveredInspectAnchor?.id === id ? null : state.hoveredInspectAnchor,
    })),

  clearInspectAnchors: () => set({ inspectAnchors: [], hoveredInspectAnchor: null }),

  setHoveredInspectAnchor: (anchor) => set({ hoveredInspectAnchor: anchor }),

  requestFocusComposer: () =>
    set((state) => ({
      mobilePane: 'chat',
      focusComposerSignal: state.focusComposerSignal + 1,
    })),

  // M4.2: 沙箱 Console 与首渲自愈
  appendConsoleLog: (entry) => {
    const item: SandboxConsoleEntry = {
      id: entry.id || `log-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      level: entry.level,
      args: Array.isArray(entry.args) ? entry.args.map((a) => String(a)) : [String(entry.args)],
      timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : Date.now(),
    };
    set((state) => {
      const next = [...state.consoleLogs, item];
      return {
        consoleLogs: next.length > MAX_CONSOLE_LOGS ? next.slice(-MAX_CONSOLE_LOGS) : next,
      };
    });
  },

  clearConsoleLogs: () => set({ consoleLogs: [] }),

  setAutoHealEnabled: (enabled) => {
    persistAutoHealEnabled(enabled);
    set({ autoHealEnabled: enabled });
  },

  setSkipStylePreview: (skip) => {
    persistSkipStylePreview(skip);
    set({ skipStylePreview: skip });
  },

  markVersionAutoHealed: (versionId) => {
    if (!versionId) return;
    set((state) => {
      const merged: Record<string, boolean> = { ...state.autoHealedVersionIds };
      // 若已存在则先删后插，确保该条目位于最近 100 条末尾
      delete merged[versionId];
      merged[versionId] = true;
      return {
        autoHealedVersionIds: persistAutoHealedVersionIds(merged),
      };
    });
  },

  // M4.2: 跨 Tab 持久内存草稿与文件增删改名
  setDraftFile: (path, content) => {
    const cleanPath = normalizeDraftPath(path);
    if (!cleanPath) return;
    const { viewingVersionId, versionFilesCache } = get();
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const baseFile = baseFiles.find((f) => f.path === cleanPath);

    set((state) => {
      const nextDrafts = { ...state.draftFiles };
      const nextDeleted = state.draftDeletedPaths.filter((p) => p !== cleanPath);
      if (baseFile && baseFile.content === content) {
        delete nextDrafts[cleanPath];
      } else {
        nextDrafts[cleanPath] = content;
      }
      return {
        draftFiles: nextDrafts,
        draftDeletedPaths: nextDeleted,
      };
    });
  },

  createDraftFile: (path, initialContent = '') => {
    const cleanPath = normalizeDraftPath(path);
    if (!cleanPath) {
      toast.error('文件路径不合法', '请使用相对路径（如 src/components/Card.tsx），不可包含 ..');
      return false;
    }

    const { viewingVersionId, versionFilesCache, draftFiles, draftDeletedPaths } = get();
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const effectivePaths = collectEffectiveDraftPaths(baseFiles, draftFiles, draftDeletedPaths);

    if (effectivePaths.has(cleanPath)) {
      toast.warning(`文件 ${cleanPath} 已存在`);
      set({ selectedFilePath: cleanPath });
      return false;
    }

    const conflict = findPathPrefixConflict(cleanPath, effectivePaths);
    if (conflict) {
      toast.warning(
        '文件路径冲突，无法创建',
        conflict.relation === 'is_ancestor_of'
          ? `「${cleanPath}」与已有目录冲突（包含 ${conflict.conflictPath}），请更换文件名或路径`
          : `父路径「${conflict.conflictPath}」已是文件而非目录，请更换路径`,
      );
      return false;
    }

    set((state) => ({
      draftFiles: {
        ...state.draftFiles,
        [cleanPath]: initialContent,
      },
      draftDeletedPaths: state.draftDeletedPaths.filter((p) => p !== cleanPath),
      selectedFilePath: cleanPath,
    }));
    return true;
  },

  renameDraftFile: (oldPath, newPath) => {
    const cleanOld = normalizeDraftPath(oldPath);
    const cleanNew = normalizeDraftPath(newPath);
    if (!cleanOld || !cleanNew) {
      toast.error('文件路径不合法', '请使用相对路径，不可包含 ..');
      return false;
    }
    if (cleanOld === cleanNew) return true;

    const { viewingVersionId, versionFilesCache, draftFiles, draftDeletedPaths } = get();
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const baseMap = new Map(baseFiles.map((f) => [f.path, f.content]));
    const effectivePaths = collectEffectiveDraftPaths(baseFiles, draftFiles, draftDeletedPaths);

    if (!effectivePaths.has(cleanOld)) return false;

    if (effectivePaths.has(cleanNew)) {
      toast.warning(`目标路径 ${cleanNew} 已存在`);
      return false;
    }

    const conflict = findPathPrefixConflict(cleanNew, effectivePaths);
    if (conflict) {
      toast.warning(
        '目标路径冲突，无法重命名',
        conflict.relation === 'is_ancestor_of'
          ? `「${cleanNew}」与已有目录冲突（包含 ${conflict.conflictPath}），请更换路径`
          : `父路径「${conflict.conflictPath}」已是文件而非目录，请更换路径`,
      );
      return false;
    }

    const currentContent = cleanOld in draftFiles ? draftFiles[cleanOld] : baseMap.get(cleanOld);
    if (currentContent === undefined) return false;

    set((state) => {
      const nextDrafts = { ...state.draftFiles };
      delete nextDrafts[cleanOld];

      let nextDeleted = state.draftDeletedPaths.filter((p) => p !== cleanNew);
      if (baseMap.has(cleanOld) && !nextDeleted.includes(cleanOld)) {
        nextDeleted = [...nextDeleted, cleanOld];
      }

      if (baseMap.get(cleanNew) === currentContent) {
        delete nextDrafts[cleanNew];
      } else {
        nextDrafts[cleanNew] = currentContent;
      }

      return {
        draftFiles: nextDrafts,
        draftDeletedPaths: nextDeleted,
        selectedFilePath:
          state.selectedFilePath === cleanOld ? cleanNew : state.selectedFilePath,
      };
    });
    return true;
  },

  deleteDraftFile: (path) => {
    const cleanPath = normalizeDraftPath(path);
    if (!cleanPath) return;

    const { viewingVersionId, versionFilesCache, draftFiles, draftDeletedPaths } = get();
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const baseMap = new Map(baseFiles.map((f) => [f.path, f.content]));
    const deletedSet = new Set(draftDeletedPaths);

    const effectivePaths = new Set<string>();
    for (const f of baseFiles) {
      if (!deletedSet.has(f.path)) effectivePaths.add(f.path);
    }
    for (const p of Object.keys(draftFiles)) {
      effectivePaths.add(p);
    }

    if (!effectivePaths.has(cleanPath)) return;
    if (effectivePaths.size <= 1) {
      toast.warning('项目至少需要保留一个源码文件');
      return;
    }

    effectivePaths.delete(cleanPath);
    const fallbackPath = Array.from(effectivePaths)[0] ?? null;

    set((state) => {
      const nextDrafts = { ...state.draftFiles };
      delete nextDrafts[cleanPath];
      const nextDeleted =
        baseMap.has(cleanPath) && !state.draftDeletedPaths.includes(cleanPath)
          ? [...state.draftDeletedPaths, cleanPath]
          : state.draftDeletedPaths;
      return {
        draftFiles: nextDrafts,
        draftDeletedPaths: nextDeleted,
        selectedFilePath:
          state.selectedFilePath === cleanPath ? fallbackPath : state.selectedFilePath,
      };
    });
  },

  discardDraftFiles: () => {
    const { viewingVersionId, versionFilesCache, versions, selectedFilePath } = get();
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const viewingVersion = versions.find((v) => v.id === viewingVersionId) ?? null;
    set({
      draftFiles: {},
      draftDeletedPaths: [],
      selectedFilePath: pickInitialFilePath(
        baseFiles,
        viewingVersion?.entryFile,
        selectedFilePath,
      ),
    });
  },

  commitDraftFiles: async (verifyBuild = true) => {
    const {
      currentSession,
      viewingVersionId,
      versions,
      versionFilesCache,
      draftFiles,
      draftDeletedPaths,
      isGenerating,
    } = get();
    if (!currentSession || !viewingVersionId || isGenerating) return false;

    const baseVersion = versions.find((v) => v.id === viewingVersionId) ?? null;
    const baseFiles = versionFilesCache[viewingVersionId] ?? [];
    const baseMap = new Map(baseFiles.map((f) => [f.path, f.content]));

    const mergedMap = new Map<string, string>(baseMap);
    for (const delPath of draftDeletedPaths) {
      mergedMap.delete(delPath);
    }
    for (const [p, content] of Object.entries(draftFiles)) {
      mergedMap.set(p, content);
    }

    if (mergedMap.size === 0) {
      toast.error('无法保存空项目', '请至少保留一个源码文件');
      return false;
    }

    const changedPaths: string[] = [];
    for (const [p, content] of Object.entries(draftFiles)) {
      if (!baseMap.has(p) || baseMap.get(p) !== content) {
        changedPaths.push(p);
      }
    }
    for (const p of draftDeletedPaths) {
      if (baseMap.has(p) && !mergedMap.has(p)) {
        changedPaths.push(p);
      }
    }

    const filesPayload = Array.from(mergedMap.entries()).map(([path, content]) => ({
      path,
      content,
    }));
    const entryFile =
      baseVersion?.entryFile && mergedMap.has(baseVersion.entryFile)
        ? baseVersion.entryFile
        : undefined;
    const summaryText =
      changedPaths.length > 0
        ? `手动编辑 ${changedPaths.slice(0, 2).join(', ')}${changedPaths.length > 2 ? ` 等 ${changedPaths.length} 个文件` : ''}`
        : '手动保存代码快照';

    try {
      const res = await api.saveManualVersion(currentSession.id, {
        parentVersionId: viewingVersionId,
        files: filesPayload,
        ...(entryFile ? { entryFile } : {}),
        title: summaryText.slice(0, 60),
        summary: summaryText.slice(0, 280),
        verifyBuild,
      });

      set((state) => {
        const nextCache = {
          ...state.versionFilesCache,
          [res.version.id]: res.files,
        };
        const nextSessions = upsertSessionSummary(
          state.sessions,
          toSessionSummary(res.session, res.version.versionNumber),
        );
        if (state.currentSession?.id !== currentSession.id) {
          return { versionFilesCache: nextCache, sessions: nextSessions };
        }
        const nextMessages =
          res.systemMessage && !state.messages.some((m) => m.id === res.systemMessage!.id)
            ? [...state.messages, res.systemMessage]
            : state.messages;
        return {
          currentSession: res.session,
          versions: upsertVersion(state.versions, res.version),
          messages: nextMessages,
          activeVersionId: res.version.id,
          viewingVersionId: res.version.id,
          versionFilesCache: nextCache,
          draftFiles: {},
          draftDeletedPaths: [],
          selectedFilePath: pickInitialFilePath(
            res.files,
            res.version.entryFile,
            state.selectedFilePath,
          ),
          sessions: nextSessions,
          previewError: null,
        };
      });

      const warningHint =
        res.verifyWarnings && res.verifyWarnings.length > 0
          ? `存在提示：${res.verifyWarnings[0]}`
          : undefined;
      toast.success(`已保存为新版本 v${res.version.versionNumber}`, warningHint);
      return true;
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return false;
      const msg = err instanceof Error ? err.message : '保存手动版本失败';
      if (err instanceof ApiClientError && err.code === 'MANUAL_BUILD_ERROR') {
        toast.error('编译预检未通过，草稿已保留', msg);
      } else {
        toast.error('保存代码失败，草稿已保留', msg);
      }
      return false;
    }
  },

  // M4.2: Diff 单文件撤回
  revertSingleFileFromVersion: async (path, baselineContent) => {
    const {
      currentSession,
      viewingVersionId,
      versions,
      versionFilesCache,
      isGenerating,
      draftFiles,
      draftDeletedPaths,
    } = get();
    if (!currentSession) {
      toast.warning('当前没有活动会话，无法撤回单文件');
      return false;
    }
    if (isGenerating) {
      toast.warning('正在生成中，暂不可撤回单文件修改');
      return false;
    }
    if (!viewingVersionId || viewingVersionId !== currentSession.activeVersionId) {
      toast.warning('仅支持在最新版本执行单文件撤回', '请先切回最新版本后再撤回单文件修改');
      return false;
    }

    const baseVersion = versions.find((v) => v.id === viewingVersionId) ?? null;
    const currentFiles = versionFilesCache[viewingVersionId] ?? [];
    const fileMap = new Map(currentFiles.map((f) => [f.path, f.content]));

    if (fileMap.size === 0) {
      toast.warning('当前版本文件尚未加载完成');
      return false;
    }

    if (baselineContent === undefined) {
      if (fileMap.has(path) && fileMap.size <= 1) {
        toast.warning('无法撤回删除项目唯一文件');
        return false;
      }
      fileMap.delete(path);
      if (fileMap.size === 0) {
        toast.warning('无法撤回删除项目唯一文件');
        return false;
      }
    } else {
      fileMap.set(path, baselineContent);
    }

    if (hasUnsavedCodeDraftState(draftFiles, draftDeletedPaths)) {
      const confirmed = confirmDiscardUnsavedDrafts(
        '代码视图中还有未保存的本地草稿，撤回单文件将基于已保存版本创建新快照并清空未保存草稿，确定继续吗？',
      );
      if (!confirmed) {
        toast.info('已保留本地草稿', '请先保存或放弃代码视图草稿后再执行单文件撤回');
        return false;
      }
    }

    const filesPayload = Array.from(fileMap.entries()).map(([p, content]) => ({
      path: p,
      content,
    }));
    const entryFile =
      baseVersion?.entryFile && fileMap.has(baseVersion.entryFile)
        ? baseVersion.entryFile
        : undefined;
    const fileName = path.split('/').pop() || path;
    const actionLabel = baselineContent === undefined ? '移除新增文件' : '撤回单文件修改';

    try {
      const res = await api.saveManualVersion(currentSession.id, {
        parentVersionId: viewingVersionId,
        files: filesPayload,
        ...(entryFile ? { entryFile } : {}),
        title: `撤回 ${fileName}`.slice(0, 80),
        summary: `${actionLabel}：${path}`.slice(0, 280),
        verifyBuild: false,
      });

      set((state) => {
        const nextCache = {
          ...state.versionFilesCache,
          [res.version.id]: res.files,
        };
        const nextSessions = upsertSessionSummary(
          state.sessions,
          toSessionSummary(res.session, res.version.versionNumber),
        );
        if (state.currentSession?.id !== currentSession.id) {
          return { versionFilesCache: nextCache, sessions: nextSessions };
        }
        const nextMessages =
          res.systemMessage && !state.messages.some((m) => m.id === res.systemMessage!.id)
            ? [...state.messages, res.systemMessage]
            : state.messages;
        return {
          currentSession: res.session,
          versions: upsertVersion(state.versions, res.version),
          messages: nextMessages,
          activeVersionId: res.version.id,
          viewingVersionId: res.version.id,
          versionFilesCache: nextCache,
          draftFiles: {},
          draftDeletedPaths: [],
          selectedFilePath: pickInitialFilePath(
            res.files,
            res.version.entryFile,
            fileMap.has(path) ? path : state.selectedFilePath,
          ),
          sessions: nextSessions,
          previewError: null,
        };
      });

      toast.success(`已撤回 ${path} 并创建新快照 v${res.version.versionNumber}`);
      return true;
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return false;
      const msg = err instanceof Error ? err.message : '单文件撤回失败';
      toast.error('撤回文件失败', msg);
      return false;
    }
  },

  // M4.2: 手动压缩上下文与按计划执行构建
  compactCurrentSession: async () => {
    const { currentSession, isGenerating, compactingContext } = get();
    if (!currentSession || isGenerating || compactingContext) return;
    const targetSessionId = currentSession.id;

    set({ compactingContext: true });
    try {
      const res = await api.compactSession(targetSessionId);
      if (get().currentSession?.id !== targetSessionId) return;

      set((state) => {
        const prev = state.contextStatus;
        const budget = prev?.contextBudgetTokens ?? 100_000;
        return {
          contextStatus: {
            hasSummary: Boolean(res.summary.trim()),
            summaryText: res.summary.trim() ? res.summary : null,
            compactedMessageCount: res.compactedMessageCount,
            estimatedTokens: Math.round((budget * res.usagePercent) / 100),
            contextBudgetTokens: budget,
            usagePercent: res.usagePercent,
            updatedAt: Date.now(),
          },
        };
      });

      toast.success(
        '已完成上下文压缩',
        `已归档早期 ${res.compactedMessageCount} 条记录，当前上下文占比 ${res.usagePercent}%`,
      );

      // 静默拉取最新会话详情，补齐落库的 [CONTEXT_COMPACTED] 系统胶囊与精确估算值
      void api
        .getSessionDetail(targetSessionId)
        .then((detail) => {
          if (get().currentSession?.id !== targetSessionId || get().isGenerating) return;
          set((state) => ({
            messages: detail.messages,
            contextStatus: detail.contextStatus ?? state.contextStatus,
            planByMessageId: {
              ...extractPlansByMessage(detail.messages),
              ...state.planByMessageId,
            },
          }));
        })
        .catch(() => {});
    } catch (err) {
      if (useAuthStore.getState().handleAuthError(err)) return;
      const msg = err instanceof Error ? err.message : '上下文压缩失败';
      toast.error('压缩上下文失败', msg);
    } finally {
      set({ compactingContext: false });
    }
  },

  executeApprovedPlan: async (plan, options) => {
    const {
      currentSession,
      isGenerating,
      draftFiles,
      draftDeletedPaths,
      selectedSkillSlugs,
      skills,
      runsByMessageId,
      messages,
    } = get();
    if (!currentSession || isGenerating) return;
    const hasUnsavedDrafts = hasUnsavedCodeDraftState(draftFiles, draftDeletedPaths);
    if (hasUnsavedDrafts) {
      const confirmed = confirmDiscardUnsavedDrafts(
        '代码视图中还有未保存的本地草稿，执行计划生成新版本将基于已保存版本执行并覆盖这些未保存改动，确定继续吗？',
      );
      if (!confirmed) {
        toast.info('已保留本地草稿', '你可以先在代码视图点击「保存为新版本」，再执行该计划');
        return;
      }
    }

    // Plan -> Build 风格与技能连续性：Plan 轮结束后 turn-scoped selectedSkillSlugs 已清空，
    // 这里从 Plan 声明的 styleSkills 与源 Plan Run 的 activeSkills 自动承接（用户手动新选风格优先）。
    let runActiveSkills: string[] = [];
    if (options?.sourceActiveSkills && options.sourceActiveSkills.length > 0) {
      runActiveSkills = [...options.sourceActiveSkills];
    } else if (options?.sourceMessageId && runsByMessageId[options.sourceMessageId]?.activeSkills) {
      runActiveSkills = [...runsByMessageId[options.sourceMessageId].activeSkills];
    } else {
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        const run = runsByMessageId[msg.id];
        if (run?.mode === 'plan' && run.activeSkills.length > 0) {
          runActiveSkills = [...run.activeSkills];
          break;
        }
      }
    }

    const enabledSlugSet =
      skills.length > 0
        ? new Set(skills.filter((s) => s.enabled).map((s) => s.slug))
        : null;
    const isUsableSkill = (slug: string): boolean => {
      const clean = slug.trim();
      if (!clean) return false;
      return enabledSlugSet ? enabledSlugSet.has(clean) : true;
    };

    const currentStyle = selectedSkillSlugs.find((s) => isStyleSkillSlug(s) && isUsableSkill(s));
    const currentEngineering = selectedSkillSlugs.filter(
      (s) => !isStyleSkillSlug(s) && isUsableSkill(s),
    );
    const planDeclaredStyles = (plan.styleSkills ?? []).filter(isUsableSkill);
    const carriedStyle =
      currentStyle ??
      planDeclaredStyles.find(isStyleSkillSlug) ??
      runActiveSkills.find((s) => isStyleSkillSlug(s) && isUsableSkill(s));

    const mergedSkills: string[] = [];
    if (carriedStyle) {
      mergedSkills.push(carriedStyle);
    }
    for (const slug of [...currentEngineering, ...runActiveSkills]) {
      if (mergedSkills.length >= MAX_SELECTED_SKILLS) break;
      if (isStyleSkillSlug(slug)) continue;
      if (!isUsableSkill(slug) || mergedSkills.includes(slug)) continue;
      mergedSkills.push(slug);
    }

    const approvedPlanText = formatApprovedPlanText(plan);
    get().setAgentMode('agent');
    await get().sendPrompt(
      `请严格按照已确认的计划「${plan.title}」开始执行代码实现与构建验证。`,
      {
        modeOverride: 'agent',
        approvedPlanText,
        ignoreDraftAttachments: true,
        ...(mergedSkills.length > 0 ? { skillSlugsOverride: mergedSkills } : {}),
        ...(hasUnsavedDrafts ? { confirmOverwriteDrafts: true } : {}),
      },
    );
  },
}));
