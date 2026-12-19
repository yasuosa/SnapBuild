import { create } from 'zustand';
import type {
  ActiveRunSnapshot,
  AgentMode,
  ApprovalDecision,
  BackendStack,
  CustomTemplateItem,
  FrontendStack,
  GenerateSSEEvent,
  GenerationRun,
  GenerationRunStatus,
  GenerationStep,
  InstalledPluginItem,
  McpServerItem,
  Message,
  MessageAttachment,
  ProviderSettingsItem,
  PublicSiteConfigResponse,
  Session,
  SessionSummary,
  SharedArtifact,
  SkillItem,
  SubmitApprovalRequest,
  TokenUsage,
  Version,
  VersionFile,
} from '@snapbuild/shared';
import { api, ApiClientError, streamGenerate, streamRunReconnect } from '../lib/api';
import {
  buildSkippedNotice,
  classifyAttachmentFile,
  getAttachmentFolderPrefix,
  MAX_DRAFT_IMAGES,
  MAX_DRAFT_TEXT_FILES,
  normalizeAttachmentPath,
  type SkippedAttachmentItem,
} from '../lib/attachmentFiles';
import { computeLineStats, type FileDiffSummary } from '../lib/fileDiff';
import { isAuthBlockingError, savePendingAction, useAuthStore } from './useAuthStore';
import { toast } from './useToastStore';

export type RightTab = 'preview' | 'code' | 'diff';
export type PreviewViewport = 'desktop' | 'tablet' | 'mobile';
export type PreviewStatus = 'idle' | 'compiling' | 'ready' | 'error';
export type LiveBuildOverlayMode = 'auto' | 'live' | 'preview';
export type SkillPinScope = 'turn' | 'session';
export type MarketplaceTab = 'all' | 'provider' | 'mcp' | 'skill' | 'tool' | 'template';
export type PendingApprovalState = Extract<
  GenerateSSEEvent,
  { event: 'approval_required' }
>['data'];

const AGENT_MODE_STORAGE_KEY = 'snapbuild-agent-mode';
const DISMISSED_ANNOUNCEMENT_KEY = 'snapbuild-dismissed-announcement';
const MAX_SELECTED_SKILLS = 3;
// 与后端 Agent 降级与协议兜底步骤名对齐，确保实时流与刷新回放渲染一致
const FALLBACK_TOOL_NAMES = new Set(['fallback', 'fallback_fast', 'protocol_extract']);

function readDismissedAnnouncement(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(DISMISSED_ANNOUNCEMENT_KEY);
  } catch {
    return null;
  }
}

function persistDismissedAnnouncement(text: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(DISMISSED_ANNOUNCEMENT_KEY, text);
  } catch {
    // ignore storage error
  }
}

function readInitialAgentMode(): AgentMode {
  if (typeof window === 'undefined') return 'agent';
  try {
    const saved = window.localStorage.getItem(AGENT_MODE_STORAGE_KEY);
    if (saved === 'agent' || saved === 'fast') return saved;
  } catch {
    // ignore storage error
  }
  return 'agent';
}

function persistAgentMode(mode: AgentMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AGENT_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage error
  }
}

export interface StreamingFileState {
  path: string;
  action: 'upsert' | 'delete';
  content: string;
  lineCount: number;
  completed: boolean;
}

export interface PreviewErrorState {
  phase: 'compile' | 'runtime';
  message: string;
  stack?: string;
  versionId: string | null;
}

interface SendPromptOptions {
  baseVersionId?: string | null;
  ignoreDraftAttachments?: boolean;
  errorContext?: {
    message: string;
    stack?: string;
  };
}

interface WorkspaceState {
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

  // 模型插件状态
  providers: ProviderSettingsItem[];
  activeProviderId: string;
  providersLoading: boolean;
  canEditGlobal: boolean;
  allowUserByok: boolean;
  settingsOpen: boolean;
  settingsTargetProviderId: string | null;
  settingsInitialTab: 'byok' | 'global' | null;

  // M2.1: Agent 模式与 Skill 技能状态
  agentMode: AgentMode;
  skills: SkillItem[];
  skillsLoading: boolean;
  skillsModalOpen: boolean;
  selectedSkillSlugs: string[];
  skillPinScope: SkillPinScope;

  // M2.2: 人工审批、MCP 连接器与插件市场状态
  pendingApproval: PendingApprovalState | null;
  submittingApprovalId: string | null;
  mcpServers: McpServerItem[];
  mcpLoading: boolean;
  selectedMcpSlugs: string[];
  mcpSelectionCustomized: boolean;
  marketplaceOpen: boolean;
  marketplaceInitialTab: MarketplaceTab;
  installedPlugins: InstalledPluginItem[];
  customTemplates: CustomTemplateItem[];

  // M2.1 + M4.1: Agent 工具轨迹与运行态（历史持久化 + 实时流 + 续传/取消）
  runsByMessageId: Record<string, GenerationRun>;
  liveTraceSteps: GenerationStep[];
  liveRunningCallIds: Record<string, boolean>;
  liveStepIndex: number;
  liveMaxSteps: number;
  liveActiveSkills: string[];
  liveRunId: string | null;
  activeRunId: string | null;
  liveRunMode: AgentMode;
  lastRunDurationMs: number | null;
  lastRunIsByok: boolean;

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
  viewport: PreviewViewport;
  isFullscreenPreview: boolean;
  isResizingPane: boolean;
  selectedFilePath: string | null;
  restoreTargetVersionId: string | null;

  // 流式生成状态
  isGenerating: boolean;
  abortController: AbortController | null;
  streamingMessageId: string | null;
  streamingStartedAt: number | null;
  streamingReasoning: string;
  reasoningByMessage: Record<string, string>;
  fileChangesByMessage: Record<string, FileDiffSummary[]>;
  streamingBaseFiles: Record<string, string>;
  liveBuildOverlayMode: LiveBuildOverlayMode;
  streamingText: string;
  streamingFiles: Record<string, StreamingFileState>;
  streamingFileOrder: string[];
  streamingActiveFilePath: string | null;
  streamingBaseVersionId: string | null;

  // 沙箱预览状态
  previewStatus: PreviewStatus;
  previewError: PreviewErrorState | null;
  sandboxRestartKey: number;

  // Actions
  bootstrap: () => Promise<void>;
  resetWorkspaceForAuthChange: () => void;
  abortLocalGenerationForAuth: () => void;
  refreshSessions: () => Promise<void>;
  refreshProviders: () => Promise<void>;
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
  openModelSettings: (providerId?: string, tab?: 'byok' | 'global') => void;
  openByokSettings: () => void;
  respondToApproval: (
    decision: SubmitApprovalRequest['decision'],
    reason?: string,
  ) => Promise<void>;
  setSkills: (skills: SkillItem[]) => void;
  setAgentMode: (mode: AgentMode) => void;
  setSkillsModalOpen: (open: boolean) => void;
  toggleSkillSlug: (slug: string) => void;
  addSkillSlug: (slug: string) => boolean;
  removeSkillSlug: (slug: string) => void;
  setSelectedSkillSlugs: (slugs: string[]) => void;
  clearSelectedSkills: () => void;
  setSkillPinScope: (scope: SkillPinScope) => void;
  ensureRunSteps: (messageId: string, runId: string) => Promise<void>;
  reattachActiveRun: (sessionId: string, snapshot: ActiveRunSnapshot) => Promise<void>;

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
  setViewport: (viewport: PreviewViewport) => void;
  setFullscreenPreview: (fullscreen: boolean) => void;
  setResizingPane: (resizing: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setSelectedFilePath: (path: string | null) => void;
  setPreviewStatus: (status: PreviewStatus) => void;
  setPreviewError: (error: PreviewErrorState | null) => void;
  setLiveBuildOverlayMode: (mode: LiveBuildOverlayMode) => void;
  restartSandbox: () => void;
  openRestoreModal: (versionId: string) => void;
  closeRestoreModal: () => void;

  goHome: () => void;
  selectSession: (sessionId: string) => Promise<void>;
  createSessionAndGenerate: (params: {
    prompt: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    title?: string;
    ignoreDraftAttachments?: boolean;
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

  sendPrompt: (prompt: string, options?: SendPromptOptions) => Promise<void>;
  stopGeneration: (silent?: boolean, options?: { cancelServer?: boolean }) => void;
  saveManualEdit: (
    files: Array<{ path: string; content: string }>,
    summary?: string,
  ) => Promise<boolean>;
  fixPreviewError: () => Promise<void>;
  rollbackToPreviousVersion: () => Promise<void>;
  applyProviderUpdate: (provider: ProviderSettingsItem, activeProviderId: string) => void;
}

function countLines(content: string): number {
  if (!content) return 0;
  return content.split('\n').length;
}

function sortVersionsAsc(list: Version[]): Version[] {
  return [...list].sort((a, b) => a.versionNumber - b.versionNumber);
}

function upsertVersion(list: Version[], next: Version): Version[] {
  const exists = list.some((v) => v.id === next.id);
  const merged = exists ? list.map((v) => (v.id === next.id ? next : v)) : [...list, next];
  return sortVersionsAsc(merged);
}

function toSessionSummary(session: Session, activeVersionNumber: number | null): SessionSummary {
  return {
    ...session,
    activeVersionNumber,
  };
}

function upsertSessionSummary(list: SessionSummary[], summary: SessionSummary): SessionSummary[] {
  const filtered = list.filter((item) => item.id !== summary.id);
  return [summary, ...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
}

function pickInitialFilePath(
  files: VersionFile[],
  entryFile?: string | null,
  preferredPath?: string | null,
): string | null {
  if (files.length === 0) return null;
  if (preferredPath && files.some((f) => f.path === preferredPath)) {
    return preferredPath;
  }
  if (entryFile && files.some((f) => f.path === entryFile)) {
    return entryFile;
  }
  return files[0].path;
}

function getDefaultSidebarOpen(): boolean {
  if (typeof window === 'undefined') return true;
  return window.innerWidth >= 1180;
}

function readSessionIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('session');
}

function syncSessionUrl(sessionId: string | null): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (sessionId) {
    url.searchParams.set('session', sessionId);
  } else {
    url.searchParams.delete('session');
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

function indexRunsByMessage(
  runs: GenerationRun[] | undefined,
  messages: Message[],
): Record<string, GenerationRun> {
  const map: Record<string, GenerationRun> = {};
  if (!runs || runs.length === 0) return map;

  const byRunId = new Map<string, GenerationRun>();
  for (const run of runs) {
    byRunId.set(run.id, run);
    if (run.messageId) {
      map[run.messageId] = run;
    }
  }
  for (const msg of messages) {
    if (msg.runId && !map[msg.id]) {
      const matched = byRunId.get(msg.runId);
      if (matched) {
        map[msg.id] = matched;
      }
    }
  }
  return map;
}

function extractSkillSlugFromArgs(argsPreview: Record<string, unknown> | undefined): string | null {
  if (!argsPreview) return null;
  const raw = argsPreview.slug ?? argsPreview.skill ?? argsPreview.skillSlug ?? argsPreview.name;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function formatVerifySummary(data: {
  ok: boolean;
  errorCount: number;
  errors?: string[];
  warnings?: string[];
}): string {
  const lines: string[] = [];
  if (data.ok) {
    lines.push('构建预检通过');
  } else {
    lines.push(`检测到 ${data.errorCount || data.errors?.length || 1} 处构建错误`);
  }
  if (data.errors && data.errors.length > 0) {
    for (const err of data.errors) {
      lines.push(`• ${err}`);
    }
  }
  if (data.warnings && data.warnings.length > 0) {
    for (const warn of data.warnings) {
      lines.push(`⚠ ${warn}`);
    }
  }
  return lines.join('\n');
}

function formatApprovalDecisionSummary(decision: ApprovalDecision, reason?: string): string {
  const base =
    decision === 'approve_once'
      ? '已允许本次执行'
      : decision === 'approve_session'
        ? '已授权本会话始终允许'
        : decision === 'reject'
          ? '用户已拒绝执行'
          : decision === 'timeout'
            ? '等待确认超时，已自动跳过'
            : '生成已中止，审批取消';
  return reason?.trim() ? `${base}：${reason.trim()}` : base;
}

const QUOTA_EXCEEDED_CODES = new Set([
  'DAILY_RUN_QUOTA_EXCEEDED',
  'DAILY_TOKEN_QUOTA_EXCEEDED',
]);

function isServerRunId(runId: string | null | undefined): runId is string {
  return Boolean(runId && !runId.startsWith('run-local-') && !runId.startsWith('run-aborted-'));
}

function handleQuotaOrTrialError(
  code: string | undefined,
  message: string,
  openByok: () => void,
): boolean {
  if (!code) return false;
  if (QUOTA_EXCEEDED_CODES.has(code)) {
    const authState = useAuthStore.getState();
    const allowByok =
      useWorkspaceStore.getState().allowUserByok !== false &&
      authState.quota?.allowUserByok !== false;
    const title =
      code === 'DAILY_TOKEN_QUOTA_EXCEEDED'
        ? '今日站点 Token 额度已用完'
        : '今日站点生成次数已用完';
    const desc =
      authState.authenticated && allowByok
        ? '你可以配置个人 API Key (BYOK) 继续不限次生成，明日零点站点额度将自动重置。'
        : message || '今日站点托管额度已达上限，请明日再试。';
    toast.warning(
      title,
      desc,
      authState.authenticated && allowByok
        ? {
            label: '配置个人 Key',
            onClick: openByok,
          }
        : undefined,
    );
    void authState.refreshQuota();
    return true;
  }
  if (code === 'GUEST_TRIAL_EXCEEDED' || code === 'GUEST_QUOTA_EXCEEDED') {
    const authState = useAuthStore.getState();
    toast.warning('游客免费试玩次数已用完', '登录账号即可解锁每日免费生成额度与云端历史记录');
    authState.openAuthModal('login', '游客试玩次数已用完，登录后即可继续生成');
    void authState.fetchMe();
    return true;
  }
  return false;
}

interface RunStreamMeta {
  runId: string;
  mode: AgentMode;
  providerId: string;
  modelName: string;
  activeSkills: string[];
  stepCount: number;
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  isByok: boolean;
  durationMs: number | null;
  startedAt: number;
}

type WorkspaceSetFn = (
  partial:
    | Partial<WorkspaceState>
    | ((state: WorkspaceState) => Partial<WorkspaceState>),
) => void;
type WorkspaceGetFn = () => WorkspaceState;

function createRunStreamProcessor(params: {
  sessionId: string;
  initialAssistantMsgId: string;
  baseVersionId: string | null;
  abortController: AbortController;
  runMeta: RunStreamMeta;
  set: WorkspaceSetFn;
  get: WorkspaceGetFn;
  syncSessionTitleOnStart?: boolean;
  pendingAuthGenerate?: {
    prompt: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    mode: AgentMode;
    skillSlugs?: string[];
    sessionId: string;
    baseVersionId: string | null;
  };
}) {
  const {
    sessionId,
    baseVersionId,
    abortController,
    runMeta,
    set,
    get,
    syncSessionTitleOnStart = true,
    pendingAuthGenerate,
  } = params;

  let assistantMsgId = params.initialAssistantMsgId;
  let createdVersionId: string | null = null;
  let receivedTerminalEvent = false;
  let receivedRunStarted = false;

  const isStillActiveRun = () =>
    !abortController.signal.aborted &&
    get().currentSession?.id === sessionId &&
    get().abortController === abortController;

  const buildFinalizedRun = (
    state: WorkspaceState,
    status: GenerationRunStatus,
    finalVersionId: string | null,
    errorCode: string | null = null,
    errorMessage: string | null = null,
  ): GenerationRun | null => {
    const steps = state.liveTraceSteps.map((step) => ({
      ...step,
      durationMs: Math.max(0, step.durationMs),
    }));
    const hasMetrics =
      runMeta.inputTokens > 0 ||
      runMeta.outputTokens > 0 ||
      runMeta.cachedInputTokens > 0 ||
      runMeta.isByok ||
      (runMeta.durationMs !== null && runMeta.durationMs > 0);
    if (
      steps.length === 0 &&
      runMeta.mode !== 'agent' &&
      runMeta.activeSkills.length === 0 &&
      !hasMetrics
    ) {
      return null;
    }
    const finishedAt = Date.now();
    const resolvedDuration =
      runMeta.durationMs !== null && runMeta.durationMs > 0
        ? runMeta.durationMs
        : Math.max(0, finishedAt - runMeta.startedAt);
    return {
      id: state.activeRunId || state.liveRunId || runMeta.runId,
      sessionId,
      messageId: assistantMsgId,
      baseVersionId,
      resultVersionId: finalVersionId,
      mode: state.liveRunMode || runMeta.mode,
      providerId: runMeta.providerId,
      modelName: runMeta.modelName,
      activeSkills:
        state.liveActiveSkills.length > 0 ? state.liveActiveSkills : runMeta.activeSkills,
      status,
      stepCount: Math.max(runMeta.stepCount, state.liveStepIndex, steps.length > 0 ? 1 : 0),
      toolCallCount: Math.max(
        runMeta.toolCallCount,
        steps.filter((s) => s.kind === 'tool_call').length,
      ),
      inputTokens: runMeta.inputTokens,
      outputTokens: runMeta.outputTokens,
      ...(runMeta.cachedInputTokens > 0 ? { cachedInputTokens: runMeta.cachedInputTokens } : {}),
      ...(runMeta.isByok ? { isByok: true } : {}),
      durationMs: resolvedDuration,
      errorCode,
      errorMessage,
      createdAt: runMeta.startedAt,
      finishedAt,
      steps,
    };
  };

  const handleEvent = (evt: GenerateSSEEvent) => {
    if (!isStillActiveRun()) return;
    switch (evt.event) {
      case 'run_started': {
        receivedRunStarted = true;
        const nextId = evt.data.messageId || assistantMsgId;
        if (evt.data.runId) runMeta.runId = evt.data.runId;
        if (evt.data.mode) runMeta.mode = evt.data.mode;
        if (evt.data.providerId) runMeta.providerId = evt.data.providerId;
        if (evt.data.model) runMeta.modelName = evt.data.model;
        if (evt.data.activeSkills) runMeta.activeSkills = [...evt.data.activeSkills];
        if (evt.data.isByok !== undefined) runMeta.isByok = Boolean(evt.data.isByok);

        set((state) => {
          const nextReasoningMap = { ...state.reasoningByMessage };
          if (nextId !== assistantMsgId && nextReasoningMap[assistantMsgId]) {
            nextReasoningMap[nextId] = nextReasoningMap[assistantMsgId];
            delete nextReasoningMap[assistantMsgId];
          }
          const nextRunsMap = { ...state.runsByMessageId };
          if (nextId !== assistantMsgId && nextRunsMap[assistantMsgId]) {
            nextRunsMap[nextId] = { ...nextRunsMap[assistantMsgId], messageId: nextId };
            delete nextRunsMap[assistantMsgId];
          }
          const resolvedRunId = evt.data.runId ?? state.activeRunId ?? state.liveRunId;
          return {
            streamingMessageId: nextId,
            reasoningByMessage: nextReasoningMap,
            runsByMessageId: nextRunsMap,
            liveRunId: resolvedRunId,
            activeRunId: resolvedRunId,
            liveRunMode: evt.data.mode ?? state.liveRunMode,
            liveActiveSkills: evt.data.activeSkills ?? state.liveActiveSkills,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId
                ? { ...m, id: nextId, runId: evt.data.runId ?? m.runId }
                : m,
            ),
          };
        });
        assistantMsgId = nextId;

        if (syncSessionTitleOnStart) {
          // 后端在 run_started 前已完成首轮自动命名，静默同步侧栏与顶栏标题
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
        }
        break;
      }
      case 'step_start': {
        const { runId, stepIndex, maxSteps } = evt.data;
        if (runId) runMeta.runId = runId;
        runMeta.stepCount = Math.max(runMeta.stepCount, stepIndex);
        set((state) => ({
          liveRunId: runId || state.liveRunId,
          activeRunId: runId || state.activeRunId,
          liveStepIndex: stepIndex,
          liveMaxSteps: maxSteps,
        }));
        break;
      }
      case 'tool_call': {
        const { runId, stepIndex, callId, toolName, toolSource, argsPreview } = evt.data;
        if (runId) runMeta.runId = runId;
        const kind: GenerationStep['kind'] =
          toolName === 'verify_build'
            ? 'verify'
            : FALLBACK_TOOL_NAMES.has(toolName)
              ? 'fallback'
              : 'tool_call';

        let isNewCall = true;
        set((state) => {
          const existingIdx = callId
            ? state.liveTraceSteps.findIndex((s) => s.callId === callId)
            : -1;

          const nextRunning = callId
            ? { ...state.liveRunningCallIds, [callId]: true }
            : state.liveRunningCallIds;

          if (existingIdx !== -1) {
            isNewCall = false;
            const prev = state.liveTraceSteps[existingIdx];
            const steps = [...state.liveTraceSteps];
            steps[existingIdx] = {
              ...prev,
              kind,
              toolName,
              toolSource,
              argsPreview: argsPreview ?? prev.argsPreview,
            };
            return {
              liveRunId: runId || state.liveRunId,
              activeRunId: runId || state.activeRunId,
              liveTraceSteps: steps,
              liveRunningCallIds: nextRunning,
            };
          }

          const newStep: GenerationStep = {
            id: `live-step-${callId || `${stepIndex}-${state.liveTraceSteps.length}`}`,
            runId: runId || state.liveRunId || runMeta.runId,
            stepIndex,
            callId: callId || null,
            kind,
            toolName,
            toolSource,
            argsPreview: argsPreview ?? {},
            resultSummary: '',
            isError: false,
            durationMs: 0,
            createdAt: Date.now(),
          };
          return {
            liveRunId: runId || state.liveRunId,
            activeRunId: runId || state.activeRunId,
            liveTraceSteps: [...state.liveTraceSteps, newStep],
            liveRunningCallIds: nextRunning,
          };
        });
        if (isNewCall) {
          runMeta.toolCallCount += 1;
        }
        break;
      }
      case 'tool_result': {
        const { runId, stepIndex, callId, toolName, ok, summary, durationMs } = evt.data;
        set((state) => {
          const steps = [...state.liveTraceSteps];
          let matchedIdx = -1;
          if (callId) {
            for (let i = steps.length - 1; i >= 0; i--) {
              if (steps[i].callId === callId) {
                matchedIdx = i;
                break;
              }
            }
          }

          let loadedSkillSlug: string | null = null;

          if (matchedIdx !== -1) {
            const target = steps[matchedIdx];
            const preserveVerifySummary =
              target.kind === 'verify' && Boolean(target.resultSummary);
            steps[matchedIdx] = {
              ...target,
              isError: !ok,
              durationMs: Math.max(0, durationMs),
              resultSummary: preserveVerifySummary ? target.resultSummary : summary,
            };
            if (toolName === 'load_skill' && ok) {
              loadedSkillSlug = extractSkillSlugFromArgs(target.argsPreview);
            }
          } else {
            const kind: GenerationStep['kind'] =
              toolName === 'verify_build'
                ? 'verify'
                : FALLBACK_TOOL_NAMES.has(toolName)
                  ? 'fallback'
                  : 'tool_call';
            steps.push({
              id: `live-result-${callId || `${stepIndex}-${steps.length}`}`,
              runId: runId || state.liveRunId || runMeta.runId,
              stepIndex,
              callId: callId || null,
              kind,
              toolName,
              toolSource: 'builtin',
              argsPreview: {},
              resultSummary: summary,
              isError: !ok,
              durationMs: Math.max(0, durationMs),
              createdAt: Date.now(),
            });
          }

          const nextRunning = { ...state.liveRunningCallIds };
          if (callId) {
            delete nextRunning[callId];
          }

          let nextActiveSkills = state.liveActiveSkills;
          if (loadedSkillSlug && !nextActiveSkills.includes(loadedSkillSlug)) {
            nextActiveSkills = [...nextActiveSkills, loadedSkillSlug];
            if (!runMeta.activeSkills.includes(loadedSkillSlug)) {
              runMeta.activeSkills.push(loadedSkillSlug);
            }
          }

          return {
            liveTraceSteps: steps,
            liveRunningCallIds: nextRunning,
            liveActiveSkills: nextActiveSkills,
          };
        });
        break;
      }
      case 'approval_required': {
        const approval = evt.data;
        if (approval.runId) runMeta.runId = approval.runId;
        const approvalCallKey = `approval:${approval.approvalId}`;
        set((state) => {
          const newStep: GenerationStep = {
            id: `live-approval-${approval.approvalId}`,
            runId: approval.runId || state.liveRunId || runMeta.runId,
            stepIndex: approval.stepIndex,
            callId: approvalCallKey,
            kind: 'approval',
            toolName: approval.toolName,
            toolSource: approval.toolSource,
            argsPreview: {
              approvalId: approval.approvalId,
              title: approval.title,
              summary: approval.summary,
              riskLevel: approval.riskLevel,
              ...(approval.argsPreview ?? {}),
            },
            resultSummary: `等待确认：${approval.title || approval.summary || approval.toolName}`,
            isError: false,
            durationMs: 0,
            createdAt: Date.now(),
          };
          return {
            liveRunId: approval.runId || state.liveRunId,
            activeRunId: approval.runId || state.activeRunId,
            pendingApproval: approval,
            submittingApprovalId: null,
            liveTraceSteps: [...state.liveTraceSteps, newStep],
            liveRunningCallIds: {
              ...state.liveRunningCallIds,
              [approvalCallKey]: true,
            },
          };
        });
        break;
      }
      case 'approval_resolved': {
        const { approvalId, decision, reason } = evt.data;
        const approvalCallKey = `approval:${approvalId}`;
        const decisionText = formatApprovalDecisionSummary(decision, reason);
        const isRejected =
          decision === 'reject' || decision === 'timeout' || decision === 'aborted';
        set((state) => {
          const steps = [...state.liveTraceSteps];
          let matchedIdx = -1;
          for (let i = steps.length - 1; i >= 0; i--) {
            const s = steps[i];
            if (
              s.kind === 'approval' &&
              (s.callId === approvalCallKey ||
                s.id === `live-approval-${approvalId}` ||
                s.argsPreview?.approvalId === approvalId)
            ) {
              matchedIdx = i;
              break;
            }
          }
          if (matchedIdx !== -1) {
            const target = steps[matchedIdx];
            steps[matchedIdx] = {
              ...target,
              argsPreview: {
                ...target.argsPreview,
                decision,
                ...(reason ? { reason } : {}),
              },
              resultSummary: decisionText,
              isError: isRejected,
              durationMs:
                target.durationMs > 0
                  ? target.durationMs
                  : Math.max(0, Date.now() - target.createdAt),
            };
          }
          const nextRunning = { ...state.liveRunningCallIds };
          delete nextRunning[approvalCallKey];
          return {
            pendingApproval:
              state.pendingApproval?.approvalId === approvalId ? null : state.pendingApproval,
            submittingApprovalId:
              state.submittingApprovalId === approvalId ? null : state.submittingApprovalId,
            liveTraceSteps: steps,
            liveRunningCallIds: nextRunning,
          };
        });
        break;
      }
      case 'verify_result': {
        const { runId, stepIndex, ok, errorCount, errors, warnings } = evt.data;
        const summary = formatVerifySummary({ ok, errorCount, errors, warnings });
        const verifyPayload: Record<string, unknown> = {
          ok,
          errorCount,
          ...(errors && errors.length > 0 ? { errors } : {}),
          ...(warnings && warnings.length > 0 ? { warnings } : {}),
        };

        set((state) => {
          const steps = [...state.liveTraceSteps];
          // 优先匹配同一 stepIndex 内尚未补充详情的 verify_build 节点，避免重复展示两条校验行
          let matchedIdx = -1;
          for (let i = steps.length - 1; i >= 0; i--) {
            const s = steps[i];
            if (
              s.kind === 'verify' &&
              s.stepIndex === stepIndex &&
              !('errorCount' in s.argsPreview)
            ) {
              matchedIdx = i;
              break;
            }
          }

          if (matchedIdx !== -1) {
            const existing = steps[matchedIdx];
            steps[matchedIdx] = {
              ...existing,
              kind: 'verify',
              argsPreview: { ...existing.argsPreview, ...verifyPayload },
              resultSummary: summary,
              isError: !ok,
            };
          } else {
            steps.push({
              id: `live-verify-${stepIndex}-${steps.length}`,
              runId: runId || state.liveRunId || runMeta.runId,
              stepIndex,
              callId: null,
              kind: 'verify',
              toolName: 'verify_build',
              toolSource: 'builtin',
              argsPreview: verifyPayload,
              resultSummary: summary,
              isError: !ok,
              durationMs: 0,
              createdAt: Date.now(),
            });
          }

          return { liveTraceSteps: steps };
        });
        break;
      }
      case 'step_end': {
        const usage = evt.data.usage;
        if (usage?.inputTokens) runMeta.inputTokens += usage.inputTokens;
        if (usage?.outputTokens) runMeta.outputTokens += usage.outputTokens;
        if (usage?.cachedInputTokens) runMeta.cachedInputTokens += usage.cachedInputTokens;
        break;
      }
      case 'reasoning_delta': {
        const delta = evt.data.delta;
        set((state) => {
          const nextReasoning = state.streamingReasoning + delta;
          return {
            streamingReasoning: nextReasoning,
            reasoningByMessage: {
              ...state.reasoningByMessage,
              [assistantMsgId]: nextReasoning,
            },
          };
        });
        break;
      }
      case 'text_delta': {
        const delta = evt.data.delta;
        set((state) => {
          const nextText = state.streamingText + delta;
          return {
            streamingText: nextText,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, content: nextText } : m,
            ),
          };
        });
        break;
      }
      case 'file_start': {
        const { path, action } = evt.data;
        set((state) => {
          const exists = state.streamingFileOrder.includes(path);
          return {
            streamingActiveFilePath: path,
            streamingFileOrder: exists
              ? state.streamingFileOrder
              : [...state.streamingFileOrder, path],
            streamingFiles: {
              ...state.streamingFiles,
              [path]: {
                path,
                action,
                content: '',
                lineCount: 0,
                completed: false,
              },
            },
            selectedFilePath: state.rightTab === 'code' ? path : state.selectedFilePath,
          };
        });
        break;
      }
      case 'file_delta': {
        const { path, delta } = evt.data;
        set((state) => {
          const prev = state.streamingFiles[path] ?? {
            path,
            action: 'upsert' as const,
            content: '',
            lineCount: 0,
            completed: false,
          };
          const nextContent = prev.content + delta;
          return {
            streamingFiles: {
              ...state.streamingFiles,
              [path]: {
                ...prev,
                content: nextContent,
                lineCount: countLines(nextContent),
              },
            },
          };
        });
        break;
      }
      case 'file_end': {
        const { path } = evt.data;
        set((state) => {
          const prev = state.streamingFiles[path];
          if (!prev) return {};
          return {
            streamingFiles: {
              ...state.streamingFiles,
              [path]: {
                ...prev,
                completed: true,
              },
            },
          };
        });
        break;
      }
      case 'version_created': {
        const { version, files } = evt.data;
        createdVersionId = version.id;
        set((state) => {
          const updatedSession: Session | null = state.currentSession
            ? {
                ...state.currentSession,
                activeVersionId: version.id,
                latestVersionNumber: Math.max(
                  state.currentSession.latestVersionNumber,
                  version.versionNumber,
                ),
                updatedAt: version.createdAt,
              }
            : null;

          // 计算本轮最终文件变更摘要（对比基准快照），兼容快速流式与 Agent 工具写改两种模式
          const baseMap = state.streamingBaseFiles;
          const newMap = new Map(files.map((f) => [f.path, f.content]));
          const hasStreamedFiles = state.streamingFileOrder.length > 0;
          const orderedPaths = hasStreamedFiles
            ? state.streamingFileOrder
            : Array.from(new Set([...files.map((f) => f.path), ...Object.keys(baseMap)]));
          const changeSummaries: FileDiffSummary[] = [];
          for (const p of orderedPaths) {
            const streamEntry = state.streamingFiles[p];
            const oldContent = baseMap[p];
            const newContent = newMap.get(p);
            if (streamEntry?.action === 'delete' || newContent === undefined) {
              if (oldContent === undefined) continue;
              const stats = computeLineStats(oldContent, '', 'delete');
              changeSummaries.push({
                path: p,
                action: 'delete',
                added: 0,
                removed: stats.removed,
                isNew: false,
                completed: true,
              });
            } else {
              if (!hasStreamedFiles && oldContent !== undefined && oldContent === newContent) {
                continue;
              }
              const stats = computeLineStats(oldContent, newContent, 'upsert');
              changeSummaries.push({
                path: p,
                action: 'upsert',
                added: stats.added,
                removed: stats.removed,
                isNew: stats.isNew,
                completed: true,
              });
            }
          }

          return {
            currentSession: updatedSession,
            versions: upsertVersion(state.versions, version),
            activeVersionId: version.id,
            viewingVersionId: version.id,
            versionFilesCache: {
              ...state.versionFilesCache,
              [version.id]: files,
            },
            fileChangesByMessage: {
              ...state.fileChangesByMessage,
              [assistantMsgId]: changeSummaries,
            },
            selectedFilePath: pickInitialFilePath(files, version.entryFile),
            previewError: null,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, resultVersionId: version.id } : m,
            ),
            sessions: updatedSession
              ? upsertSessionSummary(
                  state.sessions,
                  toSessionSummary(updatedSession, version.versionNumber),
                )
              : state.sessions,
          };
        });
        break;
      }
      case 'done': {
        receivedTerminalEvent = true;
        if (evt.data.runId) runMeta.runId = evt.data.runId;
        if (evt.data.usage?.inputTokens) {
          runMeta.inputTokens = Math.max(runMeta.inputTokens, evt.data.usage.inputTokens);
        }
        if (evt.data.usage?.outputTokens) {
          runMeta.outputTokens = Math.max(runMeta.outputTokens, evt.data.usage.outputTokens);
        }
        if (evt.data.usage?.cachedInputTokens) {
          runMeta.cachedInputTokens = Math.max(
            runMeta.cachedInputTokens,
            evt.data.usage.cachedInputTokens,
          );
        }
        if (evt.data.durationMs !== undefined && Number.isFinite(evt.data.durationMs)) {
          runMeta.durationMs = Math.max(0, evt.data.durationMs);
        }
        if (evt.data.isByok !== undefined) {
          runMeta.isByok = Boolean(evt.data.isByok);
        }

        const mergedUsage: TokenUsage | null =
          evt.data.usage || runMeta.inputTokens > 0 || runMeta.outputTokens > 0
            ? {
                ...(evt.data.usage ?? {}),
                ...(runMeta.inputTokens > 0 ? { inputTokens: runMeta.inputTokens } : {}),
                ...(runMeta.outputTokens > 0 ? { outputTokens: runMeta.outputTokens } : {}),
                ...(runMeta.cachedInputTokens > 0
                  ? { cachedInputTokens: runMeta.cachedInputTokens }
                  : {}),
              }
            : null;

        const finalVersionId = evt.data.versionId ?? createdVersionId;
        const resolvedDurationMs =
          runMeta.durationMs !== null && runMeta.durationMs > 0
            ? runMeta.durationMs
            : Math.max(0, Date.now() - runMeta.startedAt);
        const resolvedIsByok = Boolean(runMeta.isByok);

        set((state) => {
          const finalizedRun = buildFinalizedRun(state, 'completed', finalVersionId);
          return {
            isGenerating: false,
            abortController: null,
            streamingMessageId: null,
            streamingActiveFilePath: null,
            liveTraceSteps: [],
            liveRunningCallIds: {},
            liveStepIndex: 0,
            liveMaxSteps: 0,
            liveActiveSkills: [],
            liveRunId: null,
            activeRunId: null,
            lastRunDurationMs: resolvedDurationMs,
            lastRunIsByok: resolvedIsByok,
            pendingApproval: null,
            submittingApprovalId: null,
            runsByMessageId: finalizedRun
              ? { ...state.runsByMessageId, [assistantMsgId]: finalizedRun }
              : state.runsByMessageId,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    status: 'completed',
                    resultVersionId: finalVersionId ?? m.resultVersionId,
                    runId: evt.data.runId ?? finalizedRun?.id ?? m.runId,
                    tokenUsage: mergedUsage,
                  }
                : m,
            ),
          };
        });

        // 生成结束后同步刷新登录用户额度或游客剩余试玩次数
        const authState = useAuthStore.getState();
        if (authState.authenticated) {
          void authState.refreshQuota();
        } else {
          void authState.fetchMe();
        }
        break;
      }
      case 'error': {
        receivedTerminalEvent = true;
        const errMsg = evt.data.message || '模型生成过程中发生错误';
        set((state) => {
          const finalizedRun = buildFinalizedRun(
            state,
            'error',
            createdVersionId,
            evt.data.code,
            errMsg,
          );
          return {
            isGenerating: false,
            abortController: null,
            streamingMessageId: null,
            streamingActiveFilePath: null,
            liveTraceSteps: [],
            liveRunningCallIds: {},
            liveStepIndex: 0,
            liveMaxSteps: 0,
            liveActiveSkills: [],
            liveRunId: null,
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            runsByMessageId: finalizedRun
              ? { ...state.runsByMessageId, [assistantMsgId]: finalizedRun }
              : state.runsByMessageId,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, status: 'error', errorMessage: errMsg } : m,
            ),
          };
        });
        if (
          evt.data.code === 'AUTH_REQUIRED' ||
          evt.data.code === 'GUEST_TRIAL_EXCEEDED' ||
          evt.data.code === 'GUEST_QUOTA_EXCEEDED' ||
          evt.data.code === 'USER_BANNED'
        ) {
          if (evt.data.code !== 'USER_BANNED' && pendingAuthGenerate?.prompt) {
            savePendingAction({
              type: 'generate',
              ...pendingAuthGenerate,
            });
          }
          useAuthStore
            .getState()
            .handleAuthError(
              new ApiClientError(
                errMsg,
                evt.data.code === 'USER_BANNED' ? 403 : 401,
                evt.data.code,
              ),
            );
        } else if (!handleQuotaOrTrialError(evt.data.code, errMsg, () => get().openByokSettings())) {
          toast.error('生成失败', errMsg);
        }
        break;
      }
    }
  };

  return {
    handleEvent,
    buildFinalizedRun,
    isStillActiveRun,
    getAssistantMsgId: () => assistantMsgId,
    getCreatedVersionId: () => createdVersionId,
    hasReceivedTerminal: () => receivedTerminalEvent,
    hasReceivedRunStarted: () => receivedRunStarted,
  };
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
  activeProviderId: 'demo',
  providersLoading: false,
  canEditGlobal: false,
  allowUserByok: true,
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
  mcpServers: [],
  mcpLoading: false,
  selectedMcpSlugs: [],
  mcpSelectionCustomized: false,
  marketplaceOpen: false,
  marketplaceInitialTab: 'all',
  installedPlugins: [],
  customTemplates: [],

  runsByMessageId: {},
  liveTraceSteps: [],
  liveRunningCallIds: {},
  liveStepIndex: 0,
  liveMaxSteps: 0,
  liveActiveSkills: [],
  liveRunId: null,
  activeRunId: null,
  liveRunMode: readInitialAgentMode(),
  lastRunDurationMs: null,
  lastRunIsByok: false,

  sessionShares: [],
  sessionSharesLoading: false,
  sharePopoverOpen: false,

  draftAttachments: [],
  uploadingAttachments: false,
  attachmentNotice: null,
  siteConfig: null,
  dismissedAnnouncementText: readDismissedAnnouncement(),

  sidebarOpen: getDefaultSidebarOpen(),
  rightTab: 'preview',
  viewport: 'desktop',
  isFullscreenPreview: false,
  isResizingPane: false,
  selectedFilePath: null,
  restoreTargetVersionId: null,

  isGenerating: false,
  abortController: null,
  streamingMessageId: null,
  streamingStartedAt: null,
  streamingReasoning: '',
  reasoningByMessage: {},
  fileChangesByMessage: {},
  streamingBaseFiles: {},
  liveBuildOverlayMode: 'auto',
  streamingText: '',
  streamingFiles: {},
  streamingFileOrder: [],
  streamingActiveFilePath: null,
  streamingBaseVersionId: null,

  previewStatus: 'idle',
  previewError: null,
  sandboxRestartKey: 0,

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
      liveTraceSteps: [],
      liveRunningCallIds: {},
      liveStepIndex: 0,
      liveMaxSteps: 0,
      liveActiveSkills: [],
      liveRunId: null,
      activeRunId: null,
      lastRunDurationMs: null,
      lastRunIsByok: false,
      pendingApproval: null,
      submittingApprovalId: null,
      sessionShares: [],
      sessionSharesLoading: false,
      sharePopoverOpen: false,
      draftAttachments: [],
      uploadingAttachments: false,
      attachmentNotice: null,
      selectedFilePath: null,
      restoreTargetVersionId: null,
      isFullscreenPreview: false,
      previewStatus: 'idle',
      previewError: null,
      streamingMessageId: null,
      streamingStartedAt: null,
      streamingReasoning: '',
      reasoningByMessage: {},
      fileChangesByMessage: {},
      streamingBaseFiles: {},
      streamingText: '',
      streamingFiles: {},
      streamingFileOrder: [],
      streamingActiveFilePath: null,
      streamingBaseVersionId: null,
    });
  },

  abortLocalGenerationForAuth: () => {
    const { abortController, streamingMessageId } = get();
    if (abortController && !abortController.signal.aborted) {
      abortController.abort();
    }
    set((state) => ({
      isGenerating: false,
      abortController: null,
      streamingMessageId: null,
      streamingStartedAt: null,
      streamingReasoning: '',
      streamingText: '',
      streamingFiles: {},
      streamingFileOrder: [],
      streamingActiveFilePath: null,
      streamingBaseVersionId: null,
      liveTraceSteps: [],
      liveRunningCallIds: {},
      liveStepIndex: 0,
      liveMaxSteps: 0,
      liveActiveSkills: [],
      liveRunId: null,
      activeRunId: null,
      pendingApproval: null,
      submittingApprovalId: null,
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
                ? { ...m, status: 'aborted' }
                : m,
            )
        : state.messages,
    }));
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
      set({
        providers: res.providers,
        activeProviderId: res.activeProviderId,
        canEditGlobal:
          res.canEditGlobal !== undefined ? Boolean(res.canEditGlobal) : fallbackCanEdit,
        allowUserByok:
          res.allowUserByok !== undefined
            ? Boolean(res.allowUserByok)
            : (authState.authConfig.allowUserByok ?? true),
      });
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
      set((state) => {
        const stillSame = state.pendingApproval?.approvalId === target.approvalId;
        const approvalCallKey = `approval:${target.approvalId}`;
        const decisionText = formatApprovalDecisionSummary(decision, trimmedReason);
        const isRejected = decision === 'reject';
        const steps = state.liveTraceSteps.map((step) => {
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
        const nextRunning = { ...state.liveRunningCallIds };
        delete nextRunning[approvalCallKey];
        return {
          pendingApproval: stillSame ? null : state.pendingApproval,
          submittingApprovalId:
            state.submittingApprovalId === target.approvalId ? null : state.submittingApprovalId,
          liveTraceSteps: steps,
          liveRunningCallIds: nextRunning,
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
    if (selectedSkillSlugs.length >= MAX_SELECTED_SKILLS) {
      toast.warning(`单次最多挂载 ${MAX_SELECTED_SKILLS} 个 Skill`);
      return;
    }
    set({ selectedSkillSlugs: [...selectedSkillSlugs, slug] });
  },

  addSkillSlug: (slug) => {
    const { selectedSkillSlugs } = get();
    if (selectedSkillSlugs.includes(slug)) return true;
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
    const unique = Array.from(new Set(slugs.filter((s) => s.trim().length > 0))).slice(
      0,
      MAX_SELECTED_SKILLS,
    );
    set({ selectedSkillSlugs: unique });
  },

  clearSelectedSkills: () => set({ selectedSkillSlugs: [] }),

  setSkillPinScope: (scope) => set({ skillPinScope: scope }),

  ensureRunSteps: async (messageId, runId) => {
    const existing = get().runsByMessageId[messageId];
    if (existing?.steps && existing.steps.length > 0) return;
    try {
      const res = await api.getRunSteps(runId);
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
  setLiveBuildOverlayMode: (mode) => set({ liveBuildOverlayMode: mode }),
  restartSandbox: () =>
    set((state) => ({
      previewError: null,
      sandboxRestartKey: state.sandboxRestartKey + 1,
    })),
  openRestoreModal: (versionId) => set({ restoreTargetVersionId: versionId }),
  closeRestoreModal: () => set({ restoreTargetVersionId: null }),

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
      runsByMessageId: {},
      liveTraceSteps: [],
      liveRunningCallIds: {},
      liveStepIndex: 0,
      liveMaxSteps: 0,
      liveActiveSkills: [],
      liveRunId: null,
      activeRunId: null,
      pendingApproval: null,
      submittingApprovalId: null,
      sessionShares: [],
      sharePopoverOpen: false,
      draftAttachments: [],
      attachmentNotice: null,
    });
  },

  selectSession: async (sessionId: string) => {
    const seq = ++sessionLoadSeq;
    if (get().isGenerating) {
      get().stopGeneration(true);
    }

    set({
      sessionLoading: true,
      previewError: null,
      isFullscreenPreview: false,
      restoreTargetVersionId: null,
      sharePopoverOpen: false,
      sessionShares: [],
      draftAttachments: [],
      attachmentNotice: null,
      liveTraceSteps: [],
      liveRunningCallIds: {},
      liveStepIndex: 0,
      liveMaxSteps: 0,
      liveActiveSkills: [],
      liveRunId: null,
      activeRunId: null,
      pendingApproval: null,
      submittingApprovalId: null,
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

      syncSessionUrl(detail.session.id);
      set({
        currentSession: detail.session,
        messages: detail.messages,
        versions: sortedVersions,
        activeVersionId: activeId,
        viewingVersionId: activeId,
        versionFilesCache: nextCache,
        runsByMessageId: runsMap,
        selectedFilePath: pickInitialFilePath(
          detail.activeVersionFiles ?? [],
          activeVersion?.entryFile,
        ),
        rightTab: 'preview',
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

      return {
        messages: nextMessages,
        isGenerating: true,
        abortController,
        streamingMessageId: targetMsgId,
        streamingStartedAt: startedAt,
        streamingReasoning: '',
        streamingBaseFiles: baseFilesSnapshot,
        liveBuildOverlayMode: 'auto',
        streamingText: '',
        streamingFiles: {},
        streamingFileOrder: [],
        streamingActiveFilePath: null,
        streamingBaseVersionId: baseVersionId,
        liveTraceSteps: [],
        liveRunningCallIds: {},
        liveStepIndex: 0,
        liveMaxSteps: 0,
        liveActiveSkills: [],
        liveRunId: snapshot.runId,
        activeRunId: snapshot.runId,
        liveRunMode: snapshot.mode,
        pendingApproval: null,
        submittingApprovalId: null,
      };
    });

    const runMeta: RunStreamMeta = {
      runId: snapshot.runId,
      mode: snapshot.mode,
      providerId: snapshot.providerId || get().activeProviderId || 'demo',
      modelName: snapshot.model || '',
      activeSkills: [],
      stepCount: 0,
      toolCallCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      isByok: Boolean(snapshot.isByok),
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

    try {
      await streamRunReconnect(snapshot.runId, 0, processor.handleEvent, abortController.signal);

      if (!processor.hasReceivedTerminal() && processor.isStillActiveRun()) {
        // 续传流结束但未收到终态事件时，从数据库拉取最新状态兜底对齐
        set({
          isGenerating: false,
          abortController: null,
          streamingMessageId: null,
          streamingActiveFilePath: null,
          liveTraceSteps: [],
          liveRunningCallIds: {},
          liveStepIndex: 0,
          liveMaxSteps: 0,
          liveActiveSkills: [],
          liveRunId: null,
          activeRunId: null,
          pendingApproval: null,
          submittingApprovalId: null,
        });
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
          });
        }
      }
    } catch (err) {
      const stillOwnsRun =
        get().currentSession?.id === sessionId && get().abortController === abortController;
      if (abortController.signal.aborted || !stillOwnsRun) return;
      if (isAuthBlockingError(err)) {
        // 先彻底收敛本地生成态并清理未落库重连占位消息，再交由鉴权弹窗处理，避免游客态卡死
        set((state) => ({
          isGenerating: false,
          abortController: null,
          streamingMessageId: null,
          streamingStartedAt: null,
          streamingActiveFilePath: null,
          liveTraceSteps: [],
          liveRunningCallIds: {},
          liveStepIndex: 0,
          liveMaxSteps: 0,
          liveActiveSkills: [],
          liveRunId: null,
          activeRunId: null,
          pendingApproval: null,
          submittingApprovalId: null,
          messages: hadExistingMsg
            ? state.messages.map((m) =>
                m.id === targetMsgId && m.status === 'streaming'
                  ? { ...m, status: 'aborted' }
                  : m,
              )
            : state.messages.filter((m) => m.id !== targetMsgId),
        }));
        useAuthStore.getState().handleAuthError(err);
        return;
      }

      // 若后台任务已结束释放（404/410）或连接中断，尝试静默重载会话同步最终落库结果
      set({
        isGenerating: false,
        abortController: null,
        streamingMessageId: null,
        streamingActiveFilePath: null,
        liveTraceSteps: [],
        liveRunningCallIds: {},
        liveStepIndex: 0,
        liveMaxSteps: 0,
        liveActiveSkills: [],
        liveRunId: null,
        activeRunId: null,
        pendingApproval: null,
        submittingApprovalId: null,
      });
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
      syncSessionUrl(session.id);
      set((state) => ({
        currentSession: session,
        sessions: upsertSessionSummary(state.sessions, toSessionSummary(session, null)),
        messages: [],
        versions: [],
        activeVersionId: session.activeVersionId,
        viewingVersionId: session.activeVersionId,
        selectedFilePath: null,
        rightTab: 'preview',
        previewError: null,
        previewStatus: 'idle',
        draftFrontendStack: frontendStack,
        draftBackendStack: backendStack,
        runsByMessageId: {},
        pendingApproval: null,
        submittingApprovalId: null,
        sessionShares: [],
        sharePopoverOpen: false,
        sidebarOpen:
          typeof window !== 'undefined' && window.innerWidth < 1180 ? false : state.sidebarOpen,
      }));

      await get().sendPrompt(trimmed, { ignoreDraftAttachments });
    } catch (err) {
      if (isAuthBlockingError(err)) {
        if (
          get().isGenerating ||
          get().abortController ||
          get().streamingMessageId ||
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
      set((state) => ({
        sessions: state.sessions.filter((item) => item.id !== sessionId),
      }));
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

    set((state) => ({
      viewingVersionId: versionId,
      previewError: null,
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

  sendPrompt: async (prompt: string, options?: SendPromptOptions) => {
    const trimmed = prompt.trim();
    const current = get().currentSession;
    const attachedDrafts = options?.ignoreDraftAttachments ? [] : [...get().draftAttachments];
    if ((!trimmed && attachedDrafts.length === 0) || !current || get().isGenerating) return;

    const attachmentIds = attachedDrafts.map((a) => a.id);

    const baseVersionId =
      options?.baseVersionId !== undefined
        ? options.baseVersionId
        : (get().viewingVersionId ?? get().activeVersionId);

    const requestMode = get().agentMode;
    const pinnedSkills = [...get().selectedSkillSlugs];
    const shouldClearTurnSkills = get().skillPinScope === 'turn' && pinnedSkills.length > 0;
    const hasExplicitMcpFilter =
      get().mcpSelectionCustomized || get().selectedMcpSlugs.length > 0;
    const enabledMcpSlugs = hasExplicitMcpFilter ? [...get().selectedMcpSlugs] : undefined;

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

    set((state) => ({
      messages: [...state.messages, optimisticUserMsg, optimisticAssistantMsg],
      isGenerating: true,
      abortController,
      streamingMessageId: tempAssistantId,
      streamingStartedAt: now,
      streamingReasoning: '',
      streamingBaseFiles: baseFilesSnapshot,
      liveBuildOverlayMode: 'auto',
      streamingText: '',
      streamingFiles: {},
      streamingFileOrder: [],
      streamingActiveFilePath: null,
      streamingBaseVersionId: baseVersionId,
      liveTraceSteps: [],
      liveRunningCallIds: {},
      liveStepIndex: 0,
      liveMaxSteps: 0,
      liveActiveSkills: pinnedSkills,
      liveRunId: null,
      activeRunId: null,
      liveRunMode: requestMode,
      pendingApproval: null,
      submittingApprovalId: null,
      selectedSkillSlugs: shouldClearTurnSkills ? [] : state.selectedSkillSlugs,
      ...(options?.ignoreDraftAttachments
        ? {}
        : { draftAttachments: [], attachmentNotice: null }),
    }));

    const runMeta: RunStreamMeta = {
      runId: `run-local-${now}`,
      mode: requestMode as AgentMode,
      providerId: get().activeProviderId || 'demo',
      modelName: '',
      activeSkills: [...pinnedSkills],
      stepCount: 0,
      toolCallCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      isByok: Boolean(useAuthStore.getState().quota?.isByokActive),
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
          errorContext: options?.errorContext,
        },
        processor.handleEvent,
        abortController.signal,
      );

      const finalMsgId = processor.getAssistantMsgId();
      const createdVerId = processor.getCreatedVersionId();

      // 若服务端流正常结束但未显式发 done/error，仅针对本次活跃运行兜底收敛状态
      if (!processor.hasReceivedTerminal() && processor.isStillActiveRun()) {
        set((state) => {
          const finalizedRun = processor.buildFinalizedRun(state, 'completed', createdVerId);
          return {
            isGenerating: false,
            abortController: null,
            streamingMessageId: null,
            streamingActiveFilePath: null,
            liveTraceSteps: [],
            liveRunningCallIds: {},
            liveStepIndex: 0,
            liveMaxSteps: 0,
            liveActiveSkills: [],
            liveRunId: null,
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            runsByMessageId: finalizedRun
              ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
              : state.runsByMessageId,
            messages: state.messages.map((m) =>
              m.id === finalMsgId
                ? {
                    ...m,
                    status: 'completed',
                    resultVersionId: createdVerId ?? m.resultVersionId,
                  }
                : m,
            ),
          };
        });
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
          set((state) => {
            const finalizedRun = processor.buildFinalizedRun(state, 'aborted', createdVerId);
            return {
              isGenerating: false,
              abortController: null,
              streamingMessageId: null,
              streamingActiveFilePath: null,
              liveTraceSteps: [],
              liveRunningCallIds: {},
              liveStepIndex: 0,
              liveMaxSteps: 0,
              liveActiveSkills: [],
              liveRunId: null,
              activeRunId: null,
              pendingApproval: null,
              submittingApprovalId: null,
              runsByMessageId: finalizedRun
                ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
                : state.runsByMessageId,
              messages: state.messages.map((m) =>
                m.id === finalMsgId ? { ...m, status: 'aborted' } : m,
              ),
            };
          });
        }
        return;
      }

      if (!stillOwnsRun) return;

      if (isAuthBlockingError(err)) {
        const receivedRunStarted = processor.hasReceivedRunStarted();
        const errMsg = err.message || '请先登录后继续创作';
        // 交由 handleAuthError 弹窗前，必须先将生成态彻底收敛干净并恢复草稿附件，避免关闭弹窗后输入框卡死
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

          // 未落库的乐观消息直接移除；若服务端已进入 run_started 落库，则收敛终态避免气泡永久停留在生成中
          const nextMessages = receivedRunStarted
            ? state.messages.map((m) =>
                m.id === finalMsgId
                  ? { ...m, status: 'error' as const, errorMessage: errMsg }
                  : m,
              )
            : state.messages.filter(
                (m) => m.id !== tempUserId && m.id !== tempAssistantId && m.id !== finalMsgId,
              );

          return {
            isGenerating: false,
            abortController: null,
            streamingMessageId: null,
            streamingStartedAt: null,
            streamingReasoning: '',
            streamingText: '',
            streamingFiles: {},
            streamingFileOrder: [],
            streamingActiveFilePath: null,
            streamingBaseVersionId: null,
            liveTraceSteps: [],
            liveRunningCallIds: {},
            liveStepIndex: 0,
            liveMaxSteps: 0,
            liveActiveSkills: [],
            liveRunId: null,
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            draftAttachments: nextDraftAttachments,
            selectedSkillSlugs:
              !receivedRunStarted && shouldClearTurnSkills && state.selectedSkillSlugs.length === 0
                ? pinnedSkills
                : state.selectedSkillSlugs,
            messages: nextMessages,
          };
        });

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

      set((state) => {
        const finalizedRun = processor.buildFinalizedRun(
          state,
          'error',
          createdVerId,
          errCode,
          msg,
        );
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
        return {
          isGenerating: false,
          abortController: null,
          streamingMessageId: null,
          streamingActiveFilePath: null,
          liveTraceSteps: [],
          liveRunningCallIds: {},
          liveStepIndex: 0,
          liveMaxSteps: 0,
          liveActiveSkills: [],
          liveRunId: null,
          activeRunId: null,
          pendingApproval: null,
          submittingApprovalId: null,
          draftAttachments: nextDraftAttachments,
          runsByMessageId: finalizedRun
            ? { ...state.runsByMessageId, [finalMsgId]: finalizedRun }
            : state.runsByMessageId,
          messages: state.messages.map((m) =>
            m.id === finalMsgId ? { ...m, status: 'error', errorMessage: msg } : m,
          ),
        };
      });

      if (
        !handleQuotaOrTrialError(errCode, msg, () => get().openByokSettings())
      ) {
        toast.error('生成请求失败', msg);
      }
    }
  },

  stopGeneration: (silent = false, options?: { cancelServer?: boolean }) => {
    const {
      abortController,
      streamingMessageId,
      currentSession,
      liveTraceSteps,
      liveRunMode,
      liveRunId,
      activeRunId,
      liveActiveSkills,
      liveStepIndex,
      streamingStartedAt,
      streamingBaseVersionId,
      activeProviderId,
    } = get();

    const shouldCancelServer = options?.cancelServer ?? !silent;
    const serverRunId = activeRunId || liveRunId;
    if (shouldCancelServer && isServerRunId(serverRunId)) {
      // 显式通知服务端取消后台生成任务，避免断流后模型仍在后台消耗额度
      void api.cancelRun(serverRunId).catch(() => {});
    }

    if (abortController) {
      abortController.abort();
    }

    set((state) => {
      let nextRuns = state.runsByMessageId;
      if (
        streamingMessageId &&
        currentSession &&
        (liveTraceSteps.length > 0 || liveRunMode === 'agent')
      ) {
        const now = Date.now();
        const started = streamingStartedAt ?? now;
        const abortedRun: GenerationRun = {
          id: serverRunId || `run-aborted-${now}`,
          sessionId: currentSession.id,
          messageId: streamingMessageId,
          baseVersionId: streamingBaseVersionId,
          resultVersionId: null,
          mode: liveRunMode,
          providerId: activeProviderId || 'demo',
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

      return {
        isGenerating: false,
        abortController: null,
        streamingMessageId: null,
        streamingActiveFilePath: null,
        liveTraceSteps: [],
        liveRunningCallIds: {},
        liveStepIndex: 0,
        liveMaxSteps: 0,
        liveActiveSkills: [],
        liveRunId: null,
        activeRunId: null,
        pendingApproval: null,
        submittingApprovalId: null,
        runsByMessageId: nextRuns,
        messages: streamingMessageId
          ? state.messages.map((m) =>
              m.id === streamingMessageId && m.status === 'streaming'
                ? { ...m, status: 'aborted' }
                : m,
            )
          : state.messages,
      };
    });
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
        return {
          currentSession: res.session,
          versions: upsertVersion(state.versions, res.version),
          activeVersionId: res.version.id,
          viewingVersionId: res.version.id,
          versionFilesCache: nextCache,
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

  fixPreviewError: async () => {
    const { previewError, isGenerating } = get();
    if (!previewError || isGenerating) return;

    const phaseLabel = previewError.phase === 'compile' ? '编译' : '运行时';
    const safeMsg = (previewError.message || '未知预览异常').slice(0, 3800);
    const safeStack = previewError.stack ? previewError.stack.slice(0, 7800) : undefined;
    const prompt = `请修复当前预览的${phaseLabel}报错，保持原有页面功能与风格不变。\n报错摘要：${safeMsg}`;

    await get().sendPrompt(prompt, {
      baseVersionId: previewError.versionId ?? undefined,
      ignoreDraftAttachments: true,
      errorContext: {
        message: safeMsg,
        ...(safeStack ? { stack: safeStack } : {}),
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
}));
