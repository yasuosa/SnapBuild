import type {
  AgentMode,
  ContextCompactionStatus,
  GenerationRun,
  GenerationStep,
  VisualInspectAnchor,
} from './agent.js';
import type {
  CustomTemplateItem,
  InstalledPluginItem,
  MarketplaceCatalogItem,
  MarketplaceRegistrySource,
} from './marketplace.js';
import type { McpServerItem } from './mcp.js';
import type { Message, Session, SessionSummary, Version, VersionFile } from './models.js';
import type {
  AudioTranscriptionCapabilities,
  ImageServiceConfigView,
  MediaServiceCapabilities,
  ModelRoleSlotConfig,
  ModelRoutingConfig,
  ProviderApiFormat,
  ProviderSettingsItem,
  ResolvedModelTargetSummary,
  SessionModelRoutingOverride,
  SpeechServiceConfigView,
  TestImageServiceConfigRequest,
  TestSpeechServiceConfigRequest,
  UpdateImageServiceConfigRequest,
  UpdateSpeechServiceConfigRequest,
} from './providers.js';
import type { SharedArtifact } from './shares.js';
import type { SkillItem } from './skills.js';
import type { BackendStack, FrontendStack, StackOption } from './stacks.js';

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

export interface HealthResponse {
  ok: boolean;
  db: 'sqlite';
  activeProviderId: string;
  loadedPlugins: string[];
  renderCriticBrowserAvailable?: boolean;
}

export interface StacksResponse {
  frontend: StackOption<FrontendStack>[];
  backend: StackOption<BackendStack>[];
}

export interface SessionListResponse {
  sessions: SessionSummary[];
}

export interface CreateSessionRequest {
  title?: string;
  frontendStack?: FrontendStack;
  backendStack?: BackendStack;
  providerId?: string;
  modelName?: string;
}

export interface CreateSessionResponse {
  session: Session;
}

export interface UpdateSessionRequest {
  title?: string;
  frontendStack?: FrontendStack;
  backendStack?: BackendStack;
  providerId?: string | null;
  modelName?: string | null;
}

export interface UpdateSessionResponse {
  session: Session;
}

export interface RecoverableWorkspaceSummary {
  hasRecoverableWorkspace: boolean;
  fileCount: number;
  changedFileCount: number;
  sampleFiles: string[];
  updatedAt: number | null;
}

export interface RecoverWorkspaceResponse {
  session: Session;
  version: Version;
  files: VersionFile[];
  recoveredRunId: string | null;
  recoverableWorkspace: RecoverableWorkspaceSummary;
}

export interface SessionDetailResponse {
  session: Session;
  messages: Message[];
  versions: Version[];
  activeVersionFiles: VersionFile[];
  runs?: GenerationRun[];
  contextStatus?: ContextCompactionStatus;
  recoverableWorkspace?: RecoverableWorkspaceSummary;
}

export interface GenerateRequest {
  prompt: string;
  baseVersionId?: string | null;
  providerId?: string;
  model?: string;
  frontendStack?: FrontendStack;
  backendStack?: BackendStack;
  mode?: AgentMode;
  skillSlugs?: string[];
  enabledMcpSlugs?: string[];
  attachmentIds?: string[];
  inspectAnchors?: VisualInspectAnchor[];
  mentionedFiles?: string[];
  approvedPlanText?: string;
  /** 为 true 时跳过新会话首版的 3 套视觉风格预选 Demo 卡片，直接进入正式构建 */
  skipStylePreview?: boolean;
  routingOverride?: SessionModelRoutingOverride;
  errorContext?: {
    message: string;
    stack?: string;
    consoleLogs?: string[];
    autoHeal?: boolean;
  };
}

export interface VersionDetailResponse {
  version: Version;
  files: VersionFile[];
}

export interface SaveManualVersionRequest {
  parentVersionId: string | null;
  files: Array<{ path: string; content: string }>;
  entryFile?: string;
  title?: string;
  summary?: string;
  verifyBuild?: boolean;
}

export interface SaveManualVersionResponse {
  session: Session;
  version: Version;
  files: VersionFile[];
  systemMessage?: Message;
  verifyWarnings?: string[];
}

export interface CompactSessionResponse {
  ok: true;
  sessionId: string;
  summary: string;
  compactedMessageCount: number;
  usagePercent: number;
}

export interface RestoreVersionResponse {
  session: Session;
  version: Version;
  files: VersionFile[];
  systemMessage: Message;
}

export type RewindSessionMode = 'before' | 'after';

export interface RewindSessionRequest {
  messageId: string;
  /** 'before'：撤回目标消息及其之后全部对话并回溯至其发送前版本（用户消息默认）；'after'：保留目标节点并清除其后全部对话与后续版本（助手/系统节点默认） */
  mode?: RewindSessionMode;
}

export interface RewindSessionResponse {
  session: Session;
  messages: Message[];
  versions: Version[];
  activeVersionFiles: VersionFile[];
  runs: GenerationRun[];
  contextStatus: ContextCompactionStatus;
  restoredPrompt: string | null;
  removedMessageCount: number;
  removedVersionCount: number;
}

export interface ProviderSettingsListResponse {
  providers: ProviderSettingsItem[];
  activeProviderId: string;
  canEditGlobal?: boolean;
  allowUserByok?: boolean;
  modelRouting?: ModelRoutingConfig;
  speechCapabilities?: AudioTranscriptionCapabilities;
  mediaCapabilities?: MediaServiceCapabilities;
}

export interface ModelRoutingResponse {
  routing: ModelRoutingConfig;
  resolved: {
    thinking: ResolvedModelTargetSummary | null;
    execution: ResolvedModelTargetSummary | null;
    vision: ResolvedModelTargetSummary | null;
    speech: ResolvedModelTargetSummary | null;
  };
  speechCapabilities: AudioTranscriptionCapabilities;
  canEditGlobal: boolean;
}

export interface UpdateModelRoutingRequest {
  enableDualAgent?: boolean;
  enableStuckConsult?: boolean;
  enableVisionBridge?: boolean;
  thinking?: ModelRoleSlotConfig;
  execution?: ModelRoleSlotConfig;
  vision?: ModelRoleSlotConfig;
  speech?: ModelRoleSlotConfig;
}

export interface SpeechServiceConfigResponse {
  config: SpeechServiceConfigView;
  capabilities: AudioTranscriptionCapabilities;
  canEditGlobal: boolean;
}

export interface ImageServiceConfigResponse {
  config: ImageServiceConfigView;
  capabilities: MediaServiceCapabilities;
  canEditGlobal: boolean;
}

export type {
  TestImageServiceConfigRequest,
  TestSpeechServiceConfigRequest,
  UpdateImageServiceConfigRequest,
  UpdateSpeechServiceConfigRequest,
};

export interface CreateCustomProviderRequest {
  id?: string;
  name: string;
  description?: string;
  apiFormat: ProviderApiFormat;
  config?: Record<string, string | number | boolean>;
  secrets?: Record<string, string>;
  enabled?: boolean;
  setActive?: boolean;
}

export interface UpdateProviderConfigRequest {
  name?: string;
  description?: string;
  apiFormat?: ProviderApiFormat;
  config?: Record<string, string | number | boolean>;
  secrets?: Record<string, string>;
  clearSecrets?: string[];
  enabled?: boolean;
  setActive?: boolean;
}

export interface UpdateProviderConfigResponse {
  provider: ProviderSettingsItem;
  activeProviderId: string;
}

export interface DeleteCustomProviderResponse {
  ok: true;
  deletedId: string;
  activeProviderId: string;
}

export interface TestCustomProviderRequest {
  apiFormat: ProviderApiFormat;
  config?: Record<string, string | number | boolean>;
  secrets?: Record<string, string>;
  clearSecrets?: string[];
}

export interface TestProviderResponse {
  ok: boolean;
  message: string;
  latencyMs: number;
}

export interface SessionRunsResponse {
  runs: GenerationRun[];
}

export interface RunStepsResponse {
  run: GenerationRun;
  steps: GenerationStep[];
}

export interface SkillListResponse {
  skills: SkillItem[];
  allowUserCustomSkills?: boolean;
  allowUserSkillScripts?: boolean;
}

export interface SkillDetailResponse {
  skill: SkillItem;
}

export interface SkillRescanResponse {
  skills: SkillItem[];
  syncedCount: number;
}

export interface ShareListResponse {
  shares: SharedArtifact[];
}

export interface ShareDetailResponse {
  share: SharedArtifact;
}

export interface ReportShareRequest {
  reason: string;
}

export interface McpServerListResponse {
  servers: McpServerItem[];
  allowUserCustomMcp?: boolean;
  allowStdioMcp?: boolean;
}

export interface McpServerDetailResponse {
  server: McpServerItem;
}

export interface MarketplaceCatalogResponse {
  items: MarketplaceCatalogItem[];
  registries: MarketplaceRegistrySource[];
}

export interface InstalledPluginListResponse {
  plugins: InstalledPluginItem[];
}

export interface InstalledPluginDetailResponse {
  plugin: InstalledPluginItem;
}

export interface RegistrySyncResponse {
  registry: MarketplaceRegistrySource;
  itemCount: number;
}

export interface CustomTemplateListResponse {
  templates: CustomTemplateItem[];
}

export type FullstackRuntimeProviderKind = 'docker' | 'local';
export type FullstackRuntimeStatus = 'stopped' | 'starting' | 'running' | 'error';

export interface RuntimeLogLine {
  ts: number;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

export interface RuntimeApiTrace {
  id: string;
  ts: number;
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

export interface RuntimeCapabilitiesResponse {
  enabled: boolean;
  dockerAvailable: boolean;
  nodeAvailable: boolean;
  pythonAvailable: boolean;
  goAvailable: boolean;
  preferredProvider: FullstackRuntimeProviderKind;
  activeInstances: number;
  maxInstances: number;
}

export interface RuntimeStatusResponse {
  enabled: boolean;
  sessionId: string;
  instanceId: string | null;
  versionId: string | null;
  backendStack: BackendStack | null;
  providerKind: FullstackRuntimeProviderKind | null;
  status: FullstackRuntimeStatus;
  proxyBasePath: string | null;
  startedAt: number | null;
  expiresAt: number | null;
  errorMessage: string | null;
  logs: RuntimeLogLine[];
  traces: RuntimeApiTrace[];
}

export interface StartRuntimeRequest {
  versionId?: string;
}

export interface ExportGitHubRepoRequest {
  token: string;
  repoName: string;
  description?: string;
  isPrivate?: boolean;
  commitMessage?: string;
}

export interface ExportGitHubRepoResponse {
  ok: true;
  repoUrl: string;
  fullName: string;
  commitSha: string;
  branch: string;
  filesCount: number;
}

export interface WorkspaceEnvEntry {
  key: string;
  value: string;
}

export interface WorkspaceEnvResponse {
  entries: WorkspaceEnvEntry[];
}

export interface WorkspaceSqliteDbInfo {
  relativePath: string;
  sizeBytes: number;
  tables: Array<{ name: string; rowCount: number }>;
}

export interface WorkspaceSqliteDatabasesResponse {
  databases: WorkspaceSqliteDbInfo[];
}

export interface WorkspaceSqliteTablePreview {
  relativePath: string;
  tableName: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  totalRows: number;
}


