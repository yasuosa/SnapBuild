import type {
  AgentMode,
  AgentStopReason,
  GenerationRunStatus,
  QuestionTimeoutAction,
} from './agent.js';
import type { MailDeliveryMode, OAuthProviderId, UserRole, UserStatus } from './auth.js';
import type { PluginKind, PluginSourceType } from './marketplace.js';
import type { McpServerStatus, McpTransportType } from './mcp.js';
import type {
  ExploreCategory,
  ExploreReviewStatus,
  PublicShareFile,
  ShareStatus,
} from './shares.js';
import type { BackendStack, FrontendStack } from './stacks.js';

export type AnnouncementType = 'info' | 'warning';

export interface SiteAnnouncementConfig {
  enabled: boolean;
  text: string;
  type: AnnouncementType;
}

export interface SiteOpsConfig {
  announcement: SiteAnnouncementConfig;
  allowPublicShares: boolean;
  allowStdioMcp: boolean;
  maxAgentSteps: number;
  maxAutoContinuations: number;
  maxTotalAgentSteps: number;
  maxAgentDurationSec: number;
  generateRateLimitPerMin: number;
  requireLogin: boolean;
  allowUserRegistration: boolean;
  requireEmailVerification: boolean;
  defaultDailyRunLimit: number;
  defaultDailyTokenLimit: number;
  allowUserByok: boolean;
  allowGuestTrialRuns: number;
  autoBackupEnabled: boolean;
  autoBackupIntervalHours: number;
  autoBackupRetentionCount: number;
  questionTimeoutSec: number;
  questionTimeoutAction: QuestionTimeoutAction;
  allowUserCustomSkills: boolean;
  allowUserCustomMcp: boolean;
  allowUserSkillScripts: boolean;
  enableSandboxCjkFonts: boolean;
  enableRenderCritic: boolean;
  enableRenderCriticVision: boolean;
  enableFullstackRuntime: boolean;
  enableNewPortal: boolean;
  enableChristmasEffects: boolean;
}

export interface PublicSiteConfigResponse {
  announcement: SiteAnnouncementConfig;
  allowPublicShares: boolean;
  requireLogin: boolean;
  allowUserRegistration: boolean;
  requireEmailVerification: boolean;
  allowUserByok: boolean;
  allowGuestTrialRuns: number;
  allowUserCustomSkills?: boolean;
  allowUserCustomMcp?: boolean;
  allowUserSkillScripts?: boolean;
  enableSandboxCjkFonts?: boolean;
  enableRenderCritic?: boolean;
  enableFullstackRuntime?: boolean;
  enableNewPortal?: boolean;
  enableChristmasEffects?: boolean;
}

export interface AdminAuthStatusResponse {
  authenticated: boolean;
  needsSetup: boolean;
  passwordSource: 'env' | 'db' | 'unset';
  expiresAt?: number | null;
}

export interface AdminDailyTrendPoint {
  date: string;
  runs: number;
  shares: number;
  shareViews: number;
}

export interface AdminOverviewResponse {
  totals: {
    sessions: number;
    versions: number;
    runs: number;
    runsToday: number;
    runSuccessRate: number;
    activeShares: number;
    reportedShares: number;
    totalShareViews: number;
    totalShareForks: number;
    enabledSkills: number;
    enabledMcpServers: number;
    installedPlugins: number;
    attachmentsCount: number;
    totalUsers: number;
    activeUsers: number;
    bannedUsers: number;
    tokensToday?: number;
    cachedTokensToday?: number;
  };
  storage: {
    dbBytes: number;
    attachmentsBytes: number;
    backupsBytes: number;
    backupCount: number;
    avatarsBytes: number;
  };
  trend7d: AdminDailyTrendPoint[];
  siteConfig: SiteOpsConfig;
  serverTime: number;
}

export interface AdminShareItem {
  id: string;
  slug: string;
  title: string;
  description: string;
  ownerId: string | null;
  sourceSessionId: string | null;
  versionNumber: number;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  status: ShareStatus;
  disableReason: string | null;
  featured: boolean;
  allowCodeView: boolean;
  allowFork: boolean;
  hasPassword: boolean;
  viewCount: number;
  forkCount: number;
  reportCount: number;
  likeCount?: number;
  exploreStatus?: ExploreReviewStatus;
  exploreCategory?: ExploreCategory;
  exploreTags?: string[];
  exploreRejectReason?: string | null;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AdminShareUpdateRequest {
  status?: ShareStatus;
  disableReason?: string | null;
  featured?: boolean;
  exploreStatus?: ExploreReviewStatus;
  exploreCategory?: ExploreCategory;
  exploreRejectReason?: string | null;
}

export interface AdminSharePreviewResponse {
  share: AdminShareItem;
  files: PublicShareFile[];
}

export interface AdminPluginHealthItem {
  pluginId: string;
  name: string;
  kind: PluginKind;
  sourceType: PluginSourceType;
  version: string;
  enabled: boolean;
  hasCode: boolean;
  codeApproved: boolean;
  codeSha256: string | null;
  workerAlive: boolean;
  toolCount: number;
  updatedAt: number;
}

export interface AdminMcpHealthItem {
  id: string;
  slug: string;
  name: string;
  transport: McpTransportType;
  enabled: boolean;
  pooledConnected: boolean;
  lastStatus: McpServerStatus;
  lastError: string | null;
  toolCount: number;
  lastCheckedAt: number | null;
  ownerId?: string | null;
}

export interface AdminPluginHealthResponse {
  plugins: AdminPluginHealthItem[];
  mcpServers: AdminMcpHealthItem[];
  allowStdioMcp: boolean;
}

export interface AdminRunItem {
  id: string;
  sessionId: string;
  sessionTitle: string;
  mode: AgentMode;
  providerId: string;
  modelName: string;
  status: GenerationRunStatus;
  stepCount: number;
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  isByok?: boolean;
  durationMs: number;
  stopReason?: AgentStopReason;
  continuationCount?: number;
  parentRunId?: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: number;
  finishedAt: number | null;
}

export interface AdminAuditLogItem {
  id: string;
  actorType: 'admin' | 'system' | 'user';
  actorId: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: Record<string, unknown>;
  ipHash: string;
  createdAt: number;
}

export interface AdminBackupItem {
  filename: string;
  sizeBytes: number;
  createdAt: number;
}

export interface AdminPaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminRestartPluginResponse {
  ok: true;
  workerAlive: boolean;
  toolCount: number;
}

export interface AdminSettingsResponse {
  config: SiteOpsConfig;
}

export interface AdminBackupListResponse {
  backups: AdminBackupItem[];
}

export interface AdminCreateBackupResponse {
  backup: AdminBackupItem;
  backups: AdminBackupItem[];
}

export type AuthConfigSource = 'db' | 'env' | 'none';

export interface AdminUserItem {
  id: string;
  email: string | null;
  emailVerified: boolean;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  role: UserRole;
  status: UserStatus;
  banReason: string | null;
  bannedAt: number | null;
  hasPassword: boolean;
  oauthProviders: OAuthProviderId[];
  sessionsCount: number;
  sharesCount: number;
  activeDevicesCount: number;
  lastLoginAt: number | null;
  dailyRunLimitOverride?: number | null;
  dailyTokenLimitOverride?: number | null;
  todayRuns?: number;
  todayByokRuns?: number;
  todayTokens?: number;
  todayCachedTokens?: number;
  createdAt: number;
  updatedAt: number;
}

export interface AdminUpdateUserRequest {
  status?: UserStatus;
  banReason?: string | null;
  role?: UserRole;
  emailVerified?: boolean;
  dailyRunLimitOverride?: number | null;
  dailyTokenLimitOverride?: number | null;
}

export interface AdminUpdateUserResponse {
  user: AdminUserItem;
  revokedSessions: number;
}

export interface AdminKickUserResponse {
  ok: true;
  revokedSessions: number;
}

export interface AdminSmtpConfigView {
  enabled: boolean;
  effectiveMode: MailDeliveryMode;
  source: AuthConfigSource;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  fromEmail: string;
  fromName: string;
  hasPassword: boolean;
  maskedPassword: string;
}

export interface AdminOAuthProviderConfigView {
  provider: OAuthProviderId;
  enabled: boolean;
  effectiveEnabled: boolean;
  source: AuthConfigSource;
  clientId: string;
  hasClientSecret: boolean;
  maskedClientSecret: string;
  callbackPath: string;
}

export interface AdminAuthIntegrationsResponse {
  publicBaseUrl: string;
  smtp: AdminSmtpConfigView;
  oauth: {
    github: AdminOAuthProviderConfigView;
    google: AdminOAuthProviderConfigView;
  };
}

export interface AdminUpdateAuthIntegrationsRequest {
  publicBaseUrl?: string;
  smtp?: {
    enabled?: boolean;
    host?: string;
    port?: number;
    secure?: boolean;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    fromEmail?: string;
    fromName?: string;
  };
  oauth?: {
    github?: {
      enabled?: boolean;
      clientId?: string;
      clientSecret?: string;
      clearClientSecret?: boolean;
    };
    google?: {
      enabled?: boolean;
      clientId?: string;
      clientSecret?: string;
      clearClientSecret?: boolean;
    };
  };
}

export interface AdminTestSmtpRequest {
  toEmail: string;
  overrides?: AdminUpdateAuthIntegrationsRequest['smtp'];
}

export interface AdminTestSmtpResponse {
  ok: boolean;
  mode: MailDeliveryMode;
  message: string;
  latencyMs: number;
}

export interface AdminSandboxInstanceItem {
  sessionId: string;
  ownerId: string;
  providerKind: 'local' | 'docker' | 'cloud';
  status: 'stopped' | 'starting' | 'running' | 'error';
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  vitePort: number | null;
  backendPort: number | null;
  backendRunning: boolean;
  startedAt: number | null;
  lastAccessAt: number;
  expiresAt: number;
  errorMessage: string | null;
}

export interface AdminSandboxesResponse {
  capabilities: {
    engineMode: 'workspace' | 'legacy';
    preferredProvider: 'local' | 'docker' | 'cloud';
    dockerAvailable: boolean;
    nodeAvailable: boolean;
    pythonAvailable: boolean;
    goAvailable: boolean;
    activeWorkspaces: number;
    maxWorkspaces: number;
  };
  activeSandboxes: AdminSandboxInstanceItem[];
  diskSummary: {
    totalBytes: number;
    workspaceCount: number;
    entries: Array<{
      sessionId: string;
      sizeBytes: number;
      mtimeMs: number;
    }>;
  };
}

export interface AdminPruneSandboxesResponse {
  ok: true;
  removedWorkspaces: number;
  freedBytes: number;
  removedShareBundles: number;
  remainingWorkspaces: number;
  remainingTotalBytes: number;
}
