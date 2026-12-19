import crypto from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  getDefaultEntryFile,
  getLanguageFromPath,
  type AdminAuditLogItem,
  type AdminDailyTrendPoint,
  type AdminOverviewResponse,
  type AdminPaginatedResponse,
  type AdminRunItem,
  type AdminShareItem,
  type AdminUserItem,
  type AgentMode,
  type AgentRunCheckpoint,
  type AgentRunCheckpointSummary,
  type AgentStopReason,
  type AgentTaskItem,
  type AgentTaskStatus,
  type AgentToolSource,
  type AttachmentKind,
  type AuthUser,
  type BackendStack,
  type ClaimedAssetsSummary,
  type CustomTemplateItem,
  type EmailCodePurpose,
  type ExploreCategory,
  type ExploreReviewStatus,
  type FrontendStack,
  type GenerationRun,
  type GenerationRunStatus,
  type GenerationStep,
  type GenerationStepKind,
  type InstalledPluginItem,
  type McpApprovalPolicy,
  type McpServerItem,
  type McpServerStatus,
  type McpToolSummary,
  type McpTransportType,
  type Message,
  type MessageAttachment,
  type MessageRole,
  type MessageStatus,
  type OAuthAccountItem,
  type OAuthProviderId,
  type PluginKind,
  type PluginManifest,
  type PluginPermission,
  type PluginRuntimeToolSummary,
  type PluginSourceType,
  type PublicExploreResponse,
  type PublicShareFile,
  type PublicShareMeta,
  type PublicShowcaseItem,
  type PublicShowcaseResponse,
  type Session,
  type SessionSummary,
  type SharedArtifact,
  type ShareStatus,
  type SkillFileEntry,
  type SkillFileKind,
  type SkillItem,
  type SkillSource,
  type TokenUsage,
  type UserProfileStats,
  type UserRole,
  type UserStatus,
  type Version,
  type VersionFile,
  type VersionSource,
} from '@snapbuild/shared';
import { AppError } from '../utils/httpError.js';
import { decryptSecrets, maskSecret } from '../security/keyVault.js';
import { sanitizeFilePath, validateVersionFiles } from '../security/pathSanitizer.js';
import { withTransaction } from './index.js';

type Row = Record<string, unknown>;

export interface ProviderConfigRow {
  providerId: string;
  isActive: boolean;
  configJson: string;
  encryptedSecrets: string;
  updatedAt: number;
}

export interface ShareRecord extends SharedArtifact {
  ownerId: string | null;
  passwordHash: string | null;
  disableReason: string | null;
  featured: boolean;
  snapshotFiles: PublicShareFile[];
}

export interface MessageAttachmentRecord {
  id: string;
  ownerId: string | null;
  sessionId: string | null;
  messageId: string | null;
  kind: AttachmentKind;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string | null;
  contentText: string | null;
  width: number | null;
  height: number | null;
  createdAt: number;
}

export interface AdminSessionRecord {
  id: string;
  tokenHash: string;
  ipHash: string;
  userAgent: string;
  expiresAt: number;
  createdAt: number;
}

export interface SkillRecord extends SkillItem {
  storageDir: string | null;
}

export interface McpServerRecord extends McpServerItem {
  encryptedSecrets: string;
}

export interface InstalledPluginRecord extends InstalledPluginItem {
  encryptedSecrets: string;
  codePath: string | null;
}

export interface UserRecord {
  id: string;
  email: string | null;
  emailVerified: boolean;
  emailVerifiedAt: number | null;
  username: string | null;
  displayName: string;
  bio: string;
  avatarPath: string | null;
  avatarUrl: string | null;
  passwordHash: string | null;
  role: UserRole;
  status: UserStatus;
  banReason: string | null;
  bannedAt: number | null;
  lastLoginAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface UserSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  ipHash: string;
  ipPreview: string;
  userAgent: string;
  deviceLabel: string;
  lastActiveAt: number;
  expiresAt: number;
  createdAt: number;
}

export interface UserOAuthAccountRecord extends OAuthAccountItem {
  userId: string;
  providerUserId: string;
  updatedAt: number;
}

export interface EmailVerificationCodeRecord {
  id: string;
  userId: string | null;
  email: string;
  purpose: EmailCodePurpose;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  ipHash: string;
  expiresAt: number;
  consumedAt: number | null;
  createdAt: number;
}

export interface UserQuotaRecord {
  userId: string;
  dailyRunLimit: number | null;
  dailyTokenLimit: number | null;
  note: string;
  updatedAt: number;
}

export interface UserDailyUsageRecord {
  ownerId: string;
  ymd: string;
  runCount: number;
  byokRunCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  updatedAt: number;
}

export interface UserByokPrefRow {
  ownerId: string;
  usePersonalKey: boolean;
  activeProviderId: string | null;
  updatedAt: number;
}

export interface UserProviderConfigRow {
  ownerId: string;
  providerId: string;
  enabled: boolean;
  isActive: boolean;
  configJson: string;
  encryptedSecrets: string;
  updatedAt: number;
}

/**
 * 判别已登录注册用户资产归属标识（usr_<userId>）：
 * 该类归属必须严格匹配 owner_id = ?，绝不放行 owner_id IS NULL，保障多用户隔离。
 */
export function isUserOwnerId(ownerId?: string | null): boolean {
  return typeof ownerId === 'string' && ownerId.startsWith('usr_');
}

export function buildUserOwnerId(userId: string): string {
  return `usr_${userId}`;
}

/**
 * 判别当前查询是否必须严格精确匹配 owner_id = ?（绝不放行历史遗留 owner_id IS NULL）：
 * - 已登录用户（usr_*）始终严格匹配；
 * - 显式传入 strictOwnerMatch 时按调用方判定；
 * - 未显式传入时自动按站点 site_ops_config.requireLogin（默认 true）兜底，防止游客越权触碰遗留数据。
 */
function shouldUseStrictOwnerMatch(
  db: DatabaseSync,
  ownerId: string,
  strictOwnerMatch?: boolean,
): boolean {
  if (strictOwnerMatch === true || isUserOwnerId(ownerId)) {
    return true;
  }
  if (strictOwnerMatch === false) {
    return false;
  }
  const cfg = getAppSetting<{ requireLogin?: unknown } | null>(db, 'site_ops_config', null);
  return typeof cfg?.requireLogin === 'boolean' ? cfg.requireLogin : true;
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapSessionRow(row: Row): Session {
  return {
    id: String(row.id),
    title: String(row.title),
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    activeVersionId: row.active_version_id == null ? null : String(row.active_version_id),
    latestVersionNumber: Number(row.latest_version_number),
    providerId: row.provider_id == null ? null : String(row.provider_id),
    modelName: row.model_name == null ? null : String(row.model_name),
    ownerId: row.owner_id == null ? null : String(row.owner_id),
    forkedFromShareId: row.forked_from_share_id == null ? null : String(row.forked_from_share_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapSessionSummaryRow(row: Row): SessionSummary {
  return {
    ...mapSessionRow(row),
    activeVersionNumber:
      row.active_version_number == null ? null : Number(row.active_version_number),
  };
}

function mapVersionRow(row: Row): Version {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    versionNumber: Number(row.version_number),
    parentVersionId: row.parent_version_id == null ? null : String(row.parent_version_id),
    triggerMessageId: row.trigger_message_id == null ? null : String(row.trigger_message_id),
    source: String(row.source) as VersionSource,
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    entryFile: String(row.entry_file),
    title: String(row.title),
    summary: String(row.summary),
    createdAt: Number(row.created_at),
  };
}

function mapVersionFileRow(row: Row): VersionFile {
  return {
    id: String(row.id),
    versionId: String(row.version_id),
    path: String(row.path),
    content: String(row.content),
    language: String(row.language),
    contentHash: String(row.content_hash),
  };
}

function parseTokenUsage(raw: unknown): TokenUsage | null {
  const parsed = parseJsonSafe<TokenUsage | null>(raw, null);
  return parsed && typeof parsed === 'object' ? parsed : null;
}

function mapMessageRow(row: Row): Message {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    role: String(row.role) as MessageRole,
    content: String(row.content),
    baseVersionId: row.base_version_id == null ? null : String(row.base_version_id),
    resultVersionId: row.result_version_id == null ? null : String(row.result_version_id),
    runId: row.run_id == null ? null : String(row.run_id),
    status: String(row.status) as MessageStatus,
    errorMessage: row.error_message == null ? null : String(row.error_message),
    tokenUsage: parseTokenUsage(row.token_usage),
    createdAt: Number(row.created_at),
  };
}

function mapProviderConfigRow(row: Row): ProviderConfigRow {
  return {
    providerId: String(row.provider_id),
    isActive: Number(row.is_active) === 1,
    configJson: String(row.config_json ?? '{}'),
    encryptedSecrets: String(row.encrypted_secrets ?? ''),
    updatedAt: Number(row.updated_at),
  };
}

export const MAX_CONTINUATION_DEPTH = 5;
export const MAX_CHECKPOINT_JSON_BYTES = 16 * 1024;

const VALID_STOP_REASONS = new Set<AgentStopReason>([
  'completed',
  'max_steps',
  'max_duration',
  'stuck_loop',
  'verify_failed',
  'quota_exhausted',
  'aborted',
  'error',
]);

function normalizeTaskList(raw: unknown, maxItems = 20, maxTitleLen = 120): AgentTaskItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: AgentTaskItem[] = [];
  for (const item of raw) {
    if (out.length >= maxItems) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 48) : '';
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, maxTitleLen) : '';
    const rawStatus = String(obj.status ?? 'pending');
    const status: AgentTaskStatus =
      rawStatus === 'completed' || rawStatus === 'in_progress' ? rawStatus : 'pending';
    if (!id || !title) continue;
    out.push({ id, title, status });
  }
  return out;
}

function parseCheckpointJson(raw: unknown): AgentRunCheckpoint | null {
  const parsed = parseJsonSafe<unknown>(raw, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) {
    return null;
  }
  const originalPrompt = typeof obj.originalPrompt === 'string' ? obj.originalPrompt.trim() : '';
  const baseVersionId = obj.baseVersionId == null ? null : String(obj.baseVersionId);
  const completedTasks = normalizeTaskList(obj.completedTasks, 20, 120);
  const remainingTasks = normalizeTaskList(obj.remainingTasks, 20, 120);
  const lastVerifyOk = typeof obj.lastVerifyOk === 'boolean' ? obj.lastVerifyOk : null;
  const lastVerifyErrors = Array.isArray(obj.lastVerifyErrors)
    ? obj.lastVerifyErrors
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 300))
        .slice(0, 8)
    : [];
  const changedFiles = Array.isArray(obj.changedFiles)
    ? obj.changedFiles
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 260))
        .slice(0, 40)
    : [];
  const rawDepth = Number(obj.continuationDepth ?? 0);
  const continuationDepth =
    Number.isFinite(rawDepth) && rawDepth >= 0 ? Math.floor(rawDepth) : 0;
  const stuckHint =
    typeof obj.stuckHint === 'string' && obj.stuckHint.trim()
      ? obj.stuckHint.trim().slice(0, 300)
      : undefined;

  return {
    version: 1,
    originalPrompt,
    baseVersionId,
    completedTasks,
    remainingTasks,
    lastVerifyOk,
    lastVerifyErrors,
    changedFiles,
    continuationDepth,
    ...(stuckHint ? { stuckHint } : {}),
  };
}

export function toCheckpointSummary(
  cp: AgentRunCheckpoint | null,
): AgentRunCheckpointSummary | null {
  if (!cp) {
    return null;
  }
  return {
    completedTaskCount: cp.completedTasks.length,
    totalTaskCount: cp.completedTasks.length + cp.remainingTasks.length,
    remainingTasks: cp.remainingTasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
    })),
    lastVerifyOk: cp.lastVerifyOk,
    lastVerifyErrors: [...cp.lastVerifyErrors],
    changedFilesCount: cp.changedFiles.length,
    continuationDepth: cp.continuationDepth,
    ...(cp.stuckHint ? { stuckHint: cp.stuckHint } : {}),
  };
}

/**
 * 将结构化断点裁剪并序列化为严格 <= 16KB（UTF-8 字节）的合法 JSON 字符串。
 */
export function serializeCheckpointBounded(
  cp: AgentRunCheckpoint,
  maxBytes = MAX_CHECKPOINT_JSON_BYTES,
): string {
  const clone: AgentRunCheckpoint = {
    version: 1,
    originalPrompt: cp.originalPrompt.trim().slice(0, 1500),
    baseVersionId: cp.baseVersionId ?? null,
    completedTasks: normalizeTaskList(cp.completedTasks, 20, 120),
    remainingTasks: normalizeTaskList(cp.remainingTasks, 20, 120),
    lastVerifyOk: typeof cp.lastVerifyOk === 'boolean' ? cp.lastVerifyOk : null,
    lastVerifyErrors: cp.lastVerifyErrors
      .map((e) => String(e).trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 8),
    changedFiles: cp.changedFiles
      .map((f) => String(f).trim().slice(0, 260))
      .filter(Boolean)
      .slice(0, 40),
    continuationDepth:
      Number.isFinite(cp.continuationDepth) && cp.continuationDepth >= 0
        ? Math.floor(cp.continuationDepth)
        : 0,
    ...(cp.stuckHint && cp.stuckHint.trim()
      ? { stuckHint: cp.stuckHint.trim().slice(0, 300) }
      : {}),
  };

  let serialized = JSON.stringify(clone);
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
    return serialized;
  }

  // 分级瘦身，优先保住 remainingTasks 与核心报错信息
  const shrinkSteps: Array<() => void> = [
    () => {
      clone.lastVerifyErrors = clone.lastVerifyErrors.slice(0, 5).map((e) => e.slice(0, 160));
    },
    () => {
      clone.originalPrompt = clone.originalPrompt.slice(0, 600);
    },
    () => {
      clone.changedFiles = clone.changedFiles.slice(0, 20);
    },
    () => {
      clone.completedTasks = clone.completedTasks
        .slice(0, 12)
        .map((t) => ({ ...t, title: t.title.slice(0, 60) }));
      clone.remainingTasks = clone.remainingTasks
        .slice(0, 12)
        .map((t) => ({ ...t, title: t.title.slice(0, 60) }));
    },
    () => {
      clone.originalPrompt = clone.originalPrompt.slice(0, 200);
      if (clone.stuckHint) {
        clone.stuckHint = clone.stuckHint.slice(0, 120);
      }
      clone.lastVerifyErrors = clone.lastVerifyErrors.slice(0, 3).map((e) => e.slice(0, 100));
      clone.changedFiles = clone.changedFiles.slice(0, 10);
    },
    () => {
      clone.originalPrompt = clone.originalPrompt.slice(0, 80);
      clone.completedTasks = [];
      clone.changedFiles = [];
      clone.remainingTasks = clone.remainingTasks
        .slice(0, 5)
        .map((t) => ({ ...t, title: t.title.slice(0, 40) }));
      clone.lastVerifyErrors = clone.lastVerifyErrors.slice(0, 2).map((e) => e.slice(0, 80));
      if (clone.stuckHint) {
        clone.stuckHint = clone.stuckHint.slice(0, 80);
      }
    },
  ];

  for (const step of shrinkSteps) {
    step();
    serialized = JSON.stringify(clone);
    if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
      return serialized;
    }
  }

  return JSON.stringify({
    version: 1,
    originalPrompt: '',
    baseVersionId: clone.baseVersionId,
    completedTasks: [],
    remainingTasks: [],
    lastVerifyOk: clone.lastVerifyOk,
    lastVerifyErrors: [],
    changedFiles: [],
    continuationDepth: clone.continuationDepth,
  } satisfies AgentRunCheckpoint);
}

function resolveStopReason(
  rawStopReason: unknown,
  status: GenerationRunStatus,
): AgentStopReason | undefined {
  if (typeof rawStopReason === 'string' && VALID_STOP_REASONS.has(rawStopReason as AgentStopReason)) {
    return rawStopReason as AgentStopReason;
  }
  if (status === 'running') {
    return undefined;
  }
  if (status === 'aborted') {
    return 'aborted';
  }
  if (status === 'error') {
    return 'error';
  }
  return 'completed';
}

function mapGenerationRunRow(row: Row): GenerationRun {
  const parsedSkills = parseJsonSafe<unknown>(row.active_skills_json, []);
  const activeSkills = Array.isArray(parsedSkills)
    ? parsedSkills.filter((item): item is string => typeof item === 'string')
    : [];
  const status = String(row.status) as GenerationRunStatus;
  const stopReason = resolveStopReason(row.stop_reason, status);
  const continuationCount = Math.max(0, Number(row.continuation_count ?? 0) || 0);
  const parentRunId = row.parent_run_id == null ? null : String(row.parent_run_id);
  const checkpoint = parseCheckpointJson(row.checkpoint_json);
  const checkpointSummary = toCheckpointSummary(checkpoint);
  const canContinue =
    status !== 'running' &&
    stopReason !== 'completed' &&
    (checkpoint?.continuationDepth ?? 0) < MAX_CONTINUATION_DEPTH &&
    Boolean(checkpoint);

  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    messageId: row.message_id == null ? null : String(row.message_id),
    baseVersionId: row.base_version_id == null ? null : String(row.base_version_id),
    resultVersionId: row.result_version_id == null ? null : String(row.result_version_id),
    mode: String(row.mode) === 'fast' ? 'fast' : String(row.mode) === 'plan' ? 'plan' : 'agent',
    providerId: String(row.provider_id),
    modelName: String(row.model_name),
    activeSkills,
    status,
    stepCount: Number(row.step_count),
    toolCallCount: Number(row.tool_call_count),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cachedInputTokens: Number(row.cached_input_tokens ?? 0),
    isByok: Number(row.is_byok ?? 0) === 1,
    durationMs: Number(row.duration_ms),
    ...(stopReason !== undefined ? { stopReason } : {}),
    continuationCount,
    parentRunId,
    canContinue,
    checkpointSummary,
    errorCode: row.error_code == null ? null : String(row.error_code),
    errorMessage: row.error_message == null ? null : String(row.error_message),
    createdAt: Number(row.created_at),
    finishedAt: row.finished_at == null ? null : Number(row.finished_at),
  };
}

function mapToolSource(raw: unknown): AgentToolSource {
  const val = String(raw ?? 'builtin');
  if (val === 'skill' || val === 'mcp' || val === 'plugin') {
    return val;
  }
  return 'builtin';
}

function mapGenerationStepRow(row: Row): GenerationStep {
  const parsedArgs = parseJsonSafe<unknown>(row.args_preview_json, {});
  const argsPreview =
    parsedArgs && typeof parsedArgs === 'object' && !Array.isArray(parsedArgs)
      ? (parsedArgs as Record<string, unknown>)
      : {};

  return {
    id: String(row.id),
    runId: String(row.run_id),
    stepIndex: Number(row.step_index),
    callId: row.call_id == null ? null : String(row.call_id),
    kind: String(row.kind) as GenerationStepKind,
    toolName: String(row.tool_name),
    toolSource: mapToolSource(row.tool_source),
    argsPreview,
    resultSummary: String(row.result_summary ?? ''),
    isError: Number(row.is_error) === 1,
    durationMs: Number(row.duration_ms),
    createdAt: Number(row.created_at),
  };
}

function mapSkillRecordRow(row: Row): SkillRecord {
  const stacksRaw = parseJsonSafe<unknown>(row.stacks_json, []);
  const tagsRaw = parseJsonSafe<unknown>(row.tags_json, []);
  const filesRaw = parseJsonSafe<unknown>(row.files_json, []);

  const files: SkillFileEntry[] = Array.isArray(filesRaw)
    ? filesRaw
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).path === 'string'),
        )
        .map((item) => {
          const rawKind = String(item.kind ?? 'reference');
          const kind: SkillFileKind =
            rawKind === 'script' || rawKind === 'asset' ? rawKind : 'reference';
          return {
            path: String(item.path),
            kind,
            sizeBytes: Number(item.sizeBytes ?? 0),
          };
        })
    : [];

  const hasScripts = Number(row.has_scripts ?? 0) === 1 || files.some((f) => f.kind === 'script');

  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    description: String(row.description),
    triggerHint: String(row.trigger_hint ?? ''),
    contentMd: String(row.content_md),
    stacks: Array.isArray(stacksRaw)
      ? (stacksRaw.filter((s): s is string => typeof s === 'string') as Array<
          FrontendStack | BackendStack
        >)
      : [],
    tags: Array.isArray(tagsRaw)
      ? tagsRaw.filter((t): t is string => typeof t === 'string')
      : [],
    source: String(row.source) === 'builtin' ? 'builtin' : 'custom',
    enabled: Number(row.enabled) === 1,
    files,
    hasScripts,
    pluginId: row.plugin_id == null ? null : String(row.plugin_id),
    storageDir: row.storage_dir == null ? null : String(row.storage_dir),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toSkillItem(record: SkillRecord): SkillItem {
  const { storageDir: _storageDir, ...item } = record;
  return item;
}

function buildMaskedSecrets(encryptedSecrets: string): Record<string, string> {
  const decrypted = decryptSecrets(encryptedSecrets);
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(decrypted)) {
    if (v) {
      masked[k] = maskSecret(v);
    }
  }
  return masked;
}

function parseStringRecord(raw: unknown): Record<string, string> {
  const parsed = parseJsonSafe<unknown>(raw, {});
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

function parseConfigMap(raw: unknown): Record<string, string | number | boolean> {
  const parsed = parseJsonSafe<unknown>(raw, {});
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

function mapMcpServerRecordRow(row: Row): McpServerRecord {
  const argsRaw = parseJsonSafe<unknown>(row.args_json, []);
  const cachedToolsRaw = parseJsonSafe<unknown>(row.cached_tools_json, []);
  const encryptedSecrets = String(row.encrypted_secrets ?? '');

  const cachedTools: McpToolSummary[] = Array.isArray(cachedToolsRaw)
    ? cachedToolsRaw
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).name === 'string'),
        )
        .map((item) => ({
          name: String(item.name),
          exposedName: String(item.exposedName ?? item.name),
          description: String(item.description ?? ''),
          readOnlyHint: item.readOnlyHint === true ? true : undefined,
          inputSchema:
            item.inputSchema && typeof item.inputSchema === 'object' && !Array.isArray(item.inputSchema)
              ? (item.inputSchema as Record<string, unknown>)
              : undefined,
        }))
    : [];

  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    description: String(row.description ?? ''),
    transport: String(row.transport) as McpTransportType,
    endpointUrl: row.endpoint_url == null ? null : String(row.endpoint_url),
    command: row.command == null ? null : String(row.command),
    args: Array.isArray(argsRaw) ? argsRaw.filter((a): a is string => typeof a === 'string') : [],
    headers: parseStringRecord(row.headers_json),
    maskedSecrets: buildMaskedSecrets(encryptedSecrets),
    encryptedSecrets,
    approvalPolicy: String(row.approval_policy ?? 'write_only') as McpApprovalPolicy,
    enabled: Number(row.enabled) === 1,
    cachedTools,
    lastStatus: String(row.last_status ?? 'unknown') as McpServerStatus,
    lastError: row.last_error == null ? null : String(row.last_error),
    lastCheckedAt: row.last_checked_at == null ? null : Number(row.last_checked_at),
    pluginId: row.plugin_id == null ? null : String(row.plugin_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toMcpServerItem(record: McpServerRecord): McpServerItem {
  const { encryptedSecrets: _encryptedSecrets, ...item } = record;
  return item;
}

function mapInstalledPluginRecordRow(row: Row): InstalledPluginRecord {
  const encryptedSecrets = String(row.encrypted_secrets ?? '');
  const manifest = parseJsonSafe<PluginManifest>(row.manifest_json, {
    id: String(row.plugin_id),
    kind: String(row.kind) as PluginKind,
    name: String(row.plugin_id),
    description: '',
    version: String(row.version ?? '1.0.0'),
    author: 'unknown',
    tags: [],
  });
  const permsRaw = parseJsonSafe<unknown>(row.permissions_json, []);
  const permissions: PluginPermission[] = Array.isArray(permsRaw)
    ? (permsRaw.filter(
        (p): p is PluginPermission =>
          p === 'network' || p === 'env' || p === 'workspace_read',
      ) as PluginPermission[])
    : [];
  const codePath = row.code_path == null ? null : String(row.code_path);

  return {
    pluginId: String(row.plugin_id),
    kind: String(row.kind) as PluginKind,
    sourceType: String(row.source_type) as PluginSourceType,
    version: String(row.version),
    enabled: Number(row.enabled) === 1,
    manifest,
    config: parseConfigMap(row.config_json),
    maskedSecrets: buildMaskedSecrets(encryptedSecrets),
    encryptedSecrets,
    hasCode: Boolean(codePath),
    codePath,
    codeSha256: row.code_sha256 == null ? null : String(row.code_sha256),
    codeApproved: Number(row.code_approved ?? 0) === 1,
    permissions,
    installedAt: Number(row.installed_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toInstalledPluginItem(
  record: InstalledPluginRecord,
  runtimeTools?: PluginRuntimeToolSummary[],
): InstalledPluginItem {
  const { encryptedSecrets: _encryptedSecrets, codePath: _codePath, ...item } = record;
  return runtimeTools !== undefined ? { ...item, runtimeTools } : item;
}

function mapCustomTemplateRow(row: Row): CustomTemplateItem {
  const tagsRaw = parseJsonSafe<unknown>(row.tags_json, []);
  return {
    id: String(row.id),
    slug: String(row.slug),
    pluginId: row.plugin_id == null ? null : String(row.plugin_id),
    title: String(row.title),
    description: String(row.description ?? ''),
    prompt: String(row.prompt),
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    tags: Array.isArray(tagsRaw)
      ? tagsRaw.filter((t): t is string => typeof t === 'string')
      : [],
    enabled: Number(row.enabled) === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

const EXPLORE_CATEGORY_LABELS: Record<ExploreCategory, string> = {
  landing: '落地页',
  dashboard: '数据看板',
  saas: 'SaaS',
  tool: '效率工具',
  ai: 'AI 应用',
  ecommerce: '电商',
  other: '其他',
};

const VALID_EXPLORE_CATEGORIES = new Set<ExploreCategory>([
  'landing',
  'dashboard',
  'saas',
  'tool',
  'ai',
  'ecommerce',
  'other',
]);

function normalizeExploreReviewStatus(raw: unknown): ExploreReviewStatus {
  const val = String(raw ?? 'none');
  if (val === 'pending' || val === 'approved' || val === 'rejected') {
    return val;
  }
  return 'none';
}

function normalizeExploreCategory(raw: unknown): ExploreCategory {
  const val = String(raw ?? 'other') as ExploreCategory;
  return VALID_EXPLORE_CATEGORIES.has(val) ? val : 'other';
}

function normalizeExploreTags(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : parseJsonSafe<unknown>(raw, []);
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().slice(0, 24);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length >= 5) break;
  }
  return out;
}

function mapShareRow(row: Row): ShareRecord {
  const slug = String(row.slug);
  const passwordHash = row.password_hash == null ? null : String(row.password_hash);
  const parsedFiles = parseJsonSafe<unknown>(row.snapshot_files_json, []);
  const snapshotFiles: PublicShareFile[] = Array.isArray(parsedFiles)
    ? parsedFiles
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).path === 'string'),
        )
        .map((item) => ({
          path: String(item.path),
          content: typeof item.content === 'string' ? item.content : '',
          language:
            typeof item.language === 'string' && item.language
              ? item.language
              : getLanguageFromPath(String(item.path)),
        }))
    : [];

  return {
    id: String(row.id),
    slug,
    shareUrl: `/s/${slug}`,
    ownerId: row.owner_id == null ? null : String(row.owner_id),
    sourceSessionId: row.source_session_id == null ? null : String(row.source_session_id),
    sourceVersionId: row.source_version_id == null ? null : String(row.source_version_id),
    versionNumber: Number(row.version_number),
    title: String(row.title),
    description: String(row.description ?? ''),
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    entryFile: String(row.entry_file),
    status: String(row.status) as ShareStatus,
    disableReason: row.disable_reason == null ? null : String(row.disable_reason),
    featured: Number(row.featured ?? 0) === 1,
    allowCodeView: Number(row.allow_code_view) === 1,
    allowFork: Number(row.allow_fork) === 1,
    hasPassword: Boolean(passwordHash),
    passwordHash,
    viewCount: Number(row.view_count),
    forkCount: Number(row.fork_count),
    reportCount: Number(row.report_count),
    likeCount: Number(row.like_count ?? 0),
    exploreStatus: normalizeExploreReviewStatus(row.explore_status),
    exploreCategory: normalizeExploreCategory(row.explore_category),
    exploreTags: normalizeExploreTags(row.explore_tags_json),
    exploreRejectReason: row.explore_reject_reason == null ? null : String(row.explore_reject_reason),
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    snapshotFiles,
  };
}

export function toSharedArtifact(record: ShareRecord): SharedArtifact {
  const {
    ownerId: _ownerId,
    passwordHash: _passwordHash,
    featured: _featured,
    snapshotFiles: _files,
    ...pub
  } = record;
  return pub;
}

export function toAdminShareItem(record: ShareRecord): AdminShareItem {
  return {
    id: record.id,
    slug: record.slug,
    title: record.title,
    description: record.description,
    ownerId: record.ownerId,
    sourceSessionId: record.sourceSessionId,
    versionNumber: record.versionNumber,
    frontendStack: record.frontendStack,
    backendStack: record.backendStack,
    entryFile: record.entryFile,
    status: record.status,
    disableReason: record.disableReason,
    featured: record.featured,
    allowCodeView: record.allowCodeView,
    allowFork: record.allowFork,
    hasPassword: record.hasPassword,
    viewCount: record.viewCount,
    forkCount: record.forkCount,
    reportCount: record.reportCount,
    likeCount: record.likeCount ?? 0,
    exploreStatus: record.exploreStatus ?? 'none',
    exploreCategory: record.exploreCategory ?? 'other',
    exploreTags: record.exploreTags ?? [],
    exploreRejectReason: record.exploreRejectReason ?? null,
    expiresAt: record.expiresAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toPublicShareMeta(record: ShareRecord, likedByMe?: boolean): PublicShareMeta {
  return {
    slug: record.slug,
    title: record.title,
    description: record.description,
    frontendStack: record.frontendStack,
    backendStack: record.backendStack,
    entryFile: record.entryFile,
    versionNumber: record.versionNumber,
    allowCodeView: record.allowCodeView,
    allowFork: record.allowFork,
    hasPassword: record.hasPassword,
    viewCount: record.viewCount,
    forkCount: record.forkCount,
    likeCount: record.likeCount ?? 0,
    ...(likedByMe !== undefined ? { likedByMe } : {}),
    exploreStatus: record.exploreStatus ?? 'none',
    exploreCategory: record.exploreCategory ?? 'other',
    exploreTags: record.exploreTags ?? [],
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

// ========================= Sessions & Versions =========================

export function listSessions(
  db: DatabaseSync,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): SessionSummary[] {
  const rows = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? (db
          .prepare(
            `SELECT s.*, v.version_number AS active_version_number
             FROM sessions s
             LEFT JOIN versions v ON s.active_version_id = v.id
             WHERE s.owner_id = ?
             ORDER BY s.updated_at DESC`,
          )
          .all(ownerId) as Row[])
      : (db
          .prepare(
            `SELECT s.*, v.version_number AS active_version_number
             FROM sessions s
             LEFT JOIN versions v ON s.active_version_id = v.id
             WHERE s.owner_id IS NULL OR s.owner_id = ?
             ORDER BY s.updated_at DESC`,
          )
          .all(ownerId) as Row[])
    : (db
        .prepare(
          `SELECT s.*, v.version_number AS active_version_number
           FROM sessions s
           LEFT JOIN versions v ON s.active_version_id = v.id
           ORDER BY s.updated_at DESC`,
        )
        .all() as Row[]);
  return rows.map(mapSessionSummaryRow);
}

export function getSession(
  db: DatabaseSync,
  sessionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): Session | null {
  const row = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? (db
          .prepare('SELECT * FROM sessions WHERE id = ? AND owner_id = ?')
          .get(sessionId, ownerId) as Row | undefined)
      : (db
          .prepare(
            'SELECT * FROM sessions WHERE id = ? AND (owner_id IS NULL OR owner_id = ?)',
          )
          .get(sessionId, ownerId) as Row | undefined)
    : (db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as Row | undefined);
  return row ? mapSessionRow(row) : null;
}

export function createSession(
  db: DatabaseSync,
  input: {
    title?: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    providerId?: string | null;
    modelName?: string | null;
    ownerId?: string | null;
    forkedFromShareId?: string | null;
  },
): Session {
  const now = Date.now();
  const id = crypto.randomUUID();
  const title = input.title?.trim() || '未命名项目';

  db.prepare(
    `INSERT INTO sessions (
      id, title, frontend_stack, backend_stack,
      active_version_id, latest_version_number,
      provider_id, model_name, owner_id, forked_from_share_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    title,
    input.frontendStack,
    input.backendStack,
    input.providerId ?? null,
    input.modelName ?? null,
    input.ownerId ?? null,
    input.forkedFromShareId ?? null,
    now,
    now,
  );

  return getSession(db, id)!;
}

export function updateSession(
  db: DatabaseSync,
  sessionId: string,
  patch: {
    title?: string;
    frontendStack?: FrontendStack;
    backendStack?: BackendStack;
    providerId?: string | null;
    modelName?: string | null;
  },
  ownerId?: string,
  strictOwnerMatch?: boolean,
): Session | null {
  const existing = getSession(db, sessionId, ownerId, strictOwnerMatch);
  if (!existing) {
    return null;
  }

  const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const nextFrontend = patch.frontendStack ?? existing.frontendStack;
  const nextBackend = patch.backendStack ?? existing.backendStack;
  const nextProviderId = patch.providerId !== undefined ? patch.providerId : existing.providerId;
  const nextModelName = patch.modelName !== undefined ? patch.modelName : existing.modelName;
  const now = Date.now();

  db.prepare(
    `UPDATE sessions
     SET title = ?, frontend_stack = ?, backend_stack = ?,
         provider_id = ?, model_name = ?, updated_at = ?
     WHERE id = ?`,
  ).run(nextTitle, nextFrontend, nextBackend, nextProviderId, nextModelName, now, sessionId);

  return getSession(db, sessionId);
}

export function deleteSession(
  db: DatabaseSync,
  sessionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): boolean {
  const res = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? db.prepare('DELETE FROM sessions WHERE id = ? AND owner_id = ?').run(sessionId, ownerId)
      : db
          .prepare('DELETE FROM sessions WHERE id = ? AND (owner_id IS NULL OR owner_id = ?)')
          .run(sessionId, ownerId)
    : db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  return Number(res.changes) > 0;
}

export function listVersions(db: DatabaseSync, sessionId: string): Version[] {
  const rows = db
    .prepare('SELECT * FROM versions WHERE session_id = ? ORDER BY version_number DESC')
    .all(sessionId) as Row[];
  return rows.map(mapVersionRow);
}

export function getVersion(
  db: DatabaseSync,
  sessionId: string,
  versionId: string,
): Version | null {
  const row = db
    .prepare('SELECT * FROM versions WHERE id = ? AND session_id = ?')
    .get(versionId, sessionId) as Row | undefined;
  return row ? mapVersionRow(row) : null;
}

export function getVersionFiles(db: DatabaseSync, versionId: string): VersionFile[] {
  const rows = db
    .prepare('SELECT * FROM version_files WHERE version_id = ? ORDER BY path ASC')
    .all(versionId) as Row[];
  return rows.map(mapVersionFileRow);
}

export function listMessages(db: DatabaseSync, sessionId: string): Message[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(sessionId) as Row[];
  const messages = rows.map(mapMessageRow);
  if (messages.length === 0) {
    return messages;
  }

  const attachmentsMap = listAttachmentsByMessageIds(
    db,
    messages.map((m) => m.id),
  );
  for (const msg of messages) {
    const list = attachmentsMap.get(msg.id);
    if (list && list.length > 0) {
      msg.attachments = list;
    }
  }
  return messages;
}

export function createGenerationMessagesAtomic(
  db: DatabaseSync,
  input: {
    sessionId: string;
    userPrompt: string;
    baseVersionId: string | null;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    providerId: string;
    modelName: string;
    autoTitle?: string;
    runId?: string | null;
    mode?: AgentMode;
    activeSkills?: string[];
    attachmentIds?: string[];
    ownerId?: string;
    strictOwnerMatch?: boolean;
    isByok?: boolean;
    parentRunId?: string | null;
  },
): { userMessage: Message; assistantMessage: Message; run: GenerationRun | null } {
  return withTransaction(db, () => {
    const now = Date.now();
    const userMsgId = crypto.randomUUID();
    const assistantMsgId = crypto.randomUUID();
    const runId = input.runId ?? null;

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'user', ?, ?, NULL, NULL, 'completed', NULL, NULL, ?)`,
    ).run(userMsgId, input.sessionId, input.userPrompt, input.baseVersionId, now);

    if (input.attachmentIds && input.attachmentIds.length > 0) {
      const bindStmt = input.ownerId
        ? shouldUseStrictOwnerMatch(db, input.ownerId, input.strictOwnerMatch)
          ? db.prepare(
              `UPDATE message_attachments
               SET session_id = ?, message_id = ?
               WHERE id = ?
                 AND message_id IS NULL
                 AND (session_id IS NULL OR session_id = ?)
                 AND owner_id = ?`,
            )
          : db.prepare(
              `UPDATE message_attachments
               SET session_id = ?, message_id = ?
               WHERE id = ?
                 AND message_id IS NULL
                 AND (session_id IS NULL OR session_id = ?)
                 AND (owner_id IS NULL OR owner_id = ?)`,
            )
        : db.prepare(
            `UPDATE message_attachments
             SET session_id = ?, message_id = ?
             WHERE id = ?
               AND message_id IS NULL
               AND (session_id IS NULL OR session_id = ?)`,
          );

      for (const attId of input.attachmentIds) {
        const res = input.ownerId
          ? bindStmt.run(input.sessionId, userMsgId, attId, input.sessionId, input.ownerId)
          : bindStmt.run(input.sessionId, userMsgId, attId, input.sessionId);
        if (Number(res.changes) !== 1) {
          throw new AppError(
            400,
            'INVALID_ATTACHMENT',
            `附件 ${attId} 不存在、归属其他会话或已绑定到其他消息`,
          );
        }
      }
    }

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'assistant', '', ?, NULL, ?, 'streaming', NULL, NULL, ?)`,
    ).run(assistantMsgId, input.sessionId, input.baseVersionId, runId, now + 1);

    let createdRun: GenerationRun | null = null;
    if (runId) {
      db.prepare(
        `INSERT INTO generation_runs (
          id, session_id, message_id, base_version_id, result_version_id,
          mode, provider_id, model_name, active_skills_json,
          status, step_count, tool_call_count, input_tokens, output_tokens,
          cached_input_tokens, is_byok,
          duration_ms, stop_reason, continuation_count, parent_run_id, checkpoint_json,
          error_code, error_message, created_at, finished_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, 'running', 0, 0, 0, 0, 0, ?, 0, NULL, 0, ?, NULL, NULL, NULL, ?, NULL)`,
      ).run(
        runId,
        input.sessionId,
        assistantMsgId,
        input.baseVersionId,
        input.mode ?? 'agent',
        input.providerId,
        input.modelName,
        JSON.stringify(input.activeSkills ?? []),
        input.isByok ? 1 : 0,
        input.parentRunId ?? null,
        now,
      );
      const runRow = db.prepare('SELECT * FROM generation_runs WHERE id = ?').get(runId) as Row;
      createdRun = mapGenerationRunRow(runRow);
    }

    // 仅更新技术栈与活跃时间，不覆盖 sessions.provider_id / model_name，避免锁死全局模型切换
    if (input.autoTitle) {
      db.prepare(
        `UPDATE sessions
         SET title = ?, frontend_stack = ?, backend_stack = ?, updated_at = ?
         WHERE id = ?`,
      ).run(input.autoTitle, input.frontendStack, input.backendStack, now, input.sessionId);
    } else {
      db.prepare(
        `UPDATE sessions
         SET frontend_stack = ?, backend_stack = ?, updated_at = ?
         WHERE id = ?`,
      ).run(input.frontendStack, input.backendStack, now, input.sessionId);
    }

    const userRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(userMsgId) as Row;
    const assistantRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(assistantMsgId) as Row;
    const userMessage = mapMessageRow(userRow);
    if (input.attachmentIds && input.attachmentIds.length > 0) {
      const bound = listAttachmentsByMessageIds(db, [userMsgId]).get(userMsgId);
      if (bound && bound.length > 0) {
        userMessage.attachments = bound;
      }
    }

    return {
      userMessage,
      assistantMessage: mapMessageRow(assistantRow),
      run: createdRun,
    };
  });
}

export function updateMessageStatus(
  db: DatabaseSync,
  messageId: string,
  patch: {
    content?: string;
    status: MessageStatus;
    resultVersionId?: string | null;
    errorMessage?: string | null;
    tokenUsage?: TokenUsage | null;
  },
): void {
  const tokenUsageJson = patch.tokenUsage ? JSON.stringify(patch.tokenUsage) : null;
  db.prepare(
    `UPDATE messages
     SET content = COALESCE(?, content),
         status = ?,
         result_version_id = COALESCE(?, result_version_id),
         error_message = ?,
         token_usage = COALESCE(?, token_usage)
     WHERE id = ?`,
  ).run(
    patch.content ?? null,
    patch.status,
    patch.resultVersionId ?? null,
    patch.errorMessage ?? null,
    tokenUsageJson,
    messageId,
  );
}

function insertVersionFiles(
  db: DatabaseSync,
  versionId: string,
  files: Array<{ path: string; content: string }>,
): VersionFile[] {
  const stmt = db.prepare(
    `INSERT INTO version_files (id, version_id, path, content, language, content_hash)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  const inserted: VersionFile[] = [];
  for (const file of files) {
    const id = crypto.randomUUID();
    const language = getLanguageFromPath(file.path);
    const contentHash = sha256(file.content);
    stmt.run(id, versionId, file.path, file.content, language, contentHash);
    inserted.push({
      id,
      versionId,
      path: file.path,
      content: file.content,
      language,
      contentHash,
    });
  }
  return inserted;
}

export function createAiVersionAtomic(
  db: DatabaseSync,
  input: {
    sessionId: string;
    parentVersionId: string | null;
    triggerMessageId: string;
    assistantContent: string;
    tokenUsage: TokenUsage | null;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile: string;
    title: string;
    summary: string;
    files: Array<{ path: string; content: string }>;
    providerId: string;
    modelName: string;
  },
): { session: Session; version: Version; files: VersionFile[] } {
  const validatedFiles = validateVersionFiles(input.files);

  return withTransaction(db, () => {
    const session = getSession(db, input.sessionId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或已被删除');
    }

    const now = Date.now();
    const versionId = crypto.randomUUID();
    const nextVersionNumber = session.latestVersionNumber + 1;

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?, ?, ?)`,
    ).run(
      versionId,
      input.sessionId,
      nextVersionNumber,
      input.parentVersionId,
      input.triggerMessageId,
      input.frontendStack,
      input.backendStack,
      input.entryFile,
      input.title,
      input.summary,
      now,
    );

    const files = insertVersionFiles(db, versionId, validatedFiles);

    const tokenUsageJson = input.tokenUsage ? JSON.stringify(input.tokenUsage) : null;
    db.prepare(
      `UPDATE messages
       SET content = ?, status = 'completed', result_version_id = ?, error_message = NULL, token_usage = ?
       WHERE id = ?`,
    ).run(input.assistantContent, versionId, tokenUsageJson, input.triggerMessageId);

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?, latest_version_number = ?,
           frontend_stack = ?, backend_stack = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      versionId,
      nextVersionNumber,
      input.frontendStack,
      input.backendStack,
      now,
      input.sessionId,
    );

    const updatedSession = getSession(db, input.sessionId)!;
    const createdVersion = getVersion(db, input.sessionId, versionId)!;
    return { session: updatedSession, version: createdVersion, files };
  });
}

/**
 * 非破坏性版本回退：在单个 SQLite 事务内复制目标版本全量文件为新版本号，
 * 写入 system 恢复记录并同步更新会话的 active_version_id 与技术栈。
 */
export function restoreVersionAtomic(
  db: DatabaseSync,
  sessionId: string,
  targetVersionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): { session: Session; version: Version; files: VersionFile[]; systemMessage: Message } {
  return withTransaction(db, () => {
    const session = getSession(db, sessionId, ownerId, strictOwnerMatch);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    const targetVersion = getVersion(db, sessionId, targetVersionId);
    if (!targetVersion) {
      throw new AppError(404, 'VERSION_NOT_FOUND', '目标版本不存在');
    }

    const sourceFiles = getVersionFiles(db, targetVersion.id);
    if (sourceFiles.length === 0) {
      throw new AppError(400, 'EMPTY_VERSION_FILES', '目标版本没有可恢复的文件');
    }

    const now = Date.now();
    const newVersionId = crypto.randomUUID();
    const systemMsgId = crypto.randomUUID();
    const nextVersionNumber = session.latestVersionNumber + 1;
    const systemContent = `已从版本 v${targetVersion.versionNumber} 非破坏性恢复，生成新版本 v${nextVersionNumber}。`;

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, 'restore', ?, ?, ?, ?, ?, ?)`,
    ).run(
      newVersionId,
      sessionId,
      nextVersionNumber,
      targetVersion.id,
      systemMsgId,
      targetVersion.frontendStack,
      targetVersion.backendStack,
      targetVersion.entryFile,
      targetVersion.title,
      `恢复自 v${targetVersion.versionNumber}`,
      now,
    );

    const copiedFiles = insertVersionFiles(
      db,
      newVersionId,
      sourceFiles.map((f) => ({ path: f.path, content: f.content })),
    );

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'system', ?, ?, ?, NULL, 'completed', NULL, NULL, ?)`,
    ).run(systemMsgId, sessionId, systemContent, session.activeVersionId, newVersionId, now);

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?, latest_version_number = ?,
           frontend_stack = ?, backend_stack = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      newVersionId,
      nextVersionNumber,
      targetVersion.frontendStack,
      targetVersion.backendStack,
      now,
      sessionId,
    );

    const updatedSession = getSession(db, sessionId)!;
    const newVersion = getVersion(db, sessionId, newVersionId)!;
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(systemMsgId) as Row;

    return {
      session: updatedSession,
      version: newVersion,
      files: copiedFiles,
      systemMessage: mapMessageRow(msgRow),
    };
  });
}

export function saveManualVersionAtomic(
  db: DatabaseSync,
  sessionId: string,
  input: {
    parentVersionId: string | null;
    files: Array<{ path: string; content: string }>;
    entryFile?: string;
    title?: string;
    summary?: string;
  },
  ownerId?: string,
  strictOwnerMatch?: boolean,
): { session: Session; version: Version; files: VersionFile[]; systemMessage: Message } {
  const validatedFiles = validateVersionFiles(input.files);

  return withTransaction(db, () => {
    const session = getSession(db, sessionId, ownerId, strictOwnerMatch);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    let parentVersion: Version | null = null;
    if (input.parentVersionId) {
      parentVersion = getVersion(db, sessionId, input.parentVersionId);
      if (!parentVersion) {
        throw new AppError(404, 'VERSION_NOT_FOUND', '指定的父版本不存在');
      }
    }

    const parentFiles = parentVersion ? getVersionFiles(db, parentVersion.id) : [];
    const oldMap = new Map<string, string>(parentFiles.map((f) => [f.path, f.content]));
    const newMap = new Map<string, string>(validatedFiles.map((f) => [f.path, f.content]));
    const addedPaths: string[] = [];
    const modifiedPaths: string[] = [];
    const deletedPaths: string[] = [];
    for (const [p, content] of newMap.entries()) {
      if (!oldMap.has(p)) {
        addedPaths.push(p);
      } else if (oldMap.get(p) !== content) {
        modifiedPaths.push(p);
      }
    }
    for (const p of oldMap.keys()) {
      if (!newMap.has(p)) {
        deletedPaths.push(p);
      }
    }

    const frontendStack = parentVersion?.frontendStack ?? session.frontendStack;
    const backendStack = parentVersion?.backendStack ?? session.backendStack;
    const filePaths = new Set(validatedFiles.map((f) => f.path));

    let entryFile = getDefaultEntryFile(frontendStack, backendStack);
    if (input.entryFile) {
      const candidate = sanitizeFilePath(input.entryFile);
      if (filePaths.has(candidate)) {
        entryFile = candidate;
      }
    } else if (parentVersion && filePaths.has(parentVersion.entryFile)) {
      entryFile = parentVersion.entryFile;
    }

    if (!filePaths.has(entryFile)) {
      entryFile = validatedFiles[0].path;
    }

    const now = Date.now();
    const newVersionId = crypto.randomUUID();
    const systemMsgId = crypto.randomUUID();
    const nextVersionNumber = session.latestVersionNumber + 1;
    const title = input.title?.trim() || parentVersion?.title || `手动保存 v${nextVersionNumber}`;
    const summary = input.summary?.trim() || '在代码编辑器中手动修改并保存';

    const formatPathList = (items: string[]) =>
      items.length <= 4 ? items.join('、') : `${items.slice(0, 4).join('、')} 等 ${items.length} 个`;
    const diffParts: string[] = [];
    if (modifiedPaths.length > 0) {
      diffParts.push(`修改 ${modifiedPaths.length} 个文件（${formatPathList(modifiedPaths)}）`);
    }
    if (addedPaths.length > 0) {
      diffParts.push(`新增 ${addedPaths.length} 个文件（${formatPathList(addedPaths)}）`);
    }
    if (deletedPaths.length > 0) {
      diffParts.push(`删除 ${deletedPaths.length} 个文件（${formatPathList(deletedPaths)}）`);
    }
    const diffSummaryText =
      diffParts.length > 0 ? diffParts.join('，') : summary;
    const systemContent = `用户手动编辑并保存了版本 v${nextVersionNumber}：${diffSummaryText}。`;

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?)`,
    ).run(
      newVersionId,
      sessionId,
      nextVersionNumber,
      parentVersion?.id ?? null,
      systemMsgId,
      frontendStack,
      backendStack,
      entryFile,
      title,
      summary,
      now,
    );

    const savedFiles = insertVersionFiles(db, newVersionId, validatedFiles);

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'system', ?, ?, ?, NULL, 'completed', NULL, NULL, ?)`,
    ).run(systemMsgId, sessionId, systemContent, parentVersion?.id ?? session.activeVersionId, newVersionId, now);

    db.prepare(
      `UPDATE sessions
       SET active_version_id = ?, latest_version_number = ?,
           frontend_stack = ?, backend_stack = ?, updated_at = ?
       WHERE id = ?`,
    ).run(newVersionId, nextVersionNumber, frontendStack, backendStack, now, sessionId);

    const updatedSession = getSession(db, sessionId)!;
    const createdVersion = getVersion(db, sessionId, newVersionId)!;
    const msgRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(systemMsgId) as Row;
    return {
      session: updatedSession,
      version: createdVersion,
      files: savedFiles,
      systemMessage: mapMessageRow(msgRow),
    };
  });
}

// ========================= Generation Runs & Steps =========================

function sanitizeCheckpointJsonForStorage(raw: string | null): string | null {
  if (raw == null) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (Buffer.byteLength(trimmed, 'utf8') <= MAX_CHECKPOINT_JSON_BYTES) {
    return trimmed;
  }
  const parsed = parseCheckpointJson(trimmed);
  if (parsed) {
    return serializeCheckpointBounded(parsed, MAX_CHECKPOINT_JSON_BYTES);
  }
  console.warn('[db] checkpoint_json 超出 16KB 且无法解析为合法断点结构，已丢弃写入');
  return null;
}

export function updateGenerationRun(
  db: DatabaseSync,
  runId: string,
  patch: {
    resultVersionId?: string | null;
    mode?: AgentMode;
    activeSkills?: string[];
    status?: GenerationRunStatus;
    stepCount?: number;
    toolCallCount?: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    isByok?: boolean;
    durationMs?: number;
    stopReason?: AgentStopReason;
    continuationCount?: number;
    checkpointJson?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    finishedAt?: number | null;
  },
): void {
  const existingRow = db.prepare('SELECT * FROM generation_runs WHERE id = ?').get(runId) as
    | Row
    | undefined;
  if (!existingRow) {
    return;
  }
  const existing = mapGenerationRunRow(existingRow);
  const existingStopReason =
    existingRow.stop_reason == null ? null : String(existingRow.stop_reason);
  const existingCheckpointJson =
    existingRow.checkpoint_json == null ? null : String(existingRow.checkpoint_json);
  const nextCheckpointJson =
    patch.checkpointJson !== undefined
      ? sanitizeCheckpointJsonForStorage(patch.checkpointJson)
      : existingCheckpointJson;
  const nextContinuationCount =
    patch.continuationCount !== undefined
      ? Math.max(0, Math.floor(Number(patch.continuationCount) || 0))
      : existing.continuationCount ?? 0;

  db.prepare(
    `UPDATE generation_runs
     SET result_version_id = ?,
         mode = ?,
         active_skills_json = ?,
         status = ?,
         step_count = ?,
         tool_call_count = ?,
         input_tokens = ?,
         output_tokens = ?,
         cached_input_tokens = ?,
         is_byok = ?,
         duration_ms = ?,
         stop_reason = ?,
         continuation_count = ?,
         checkpoint_json = ?,
         error_code = ?,
         error_message = ?,
         finished_at = ?
     WHERE id = ?`,
  ).run(
    patch.resultVersionId !== undefined ? patch.resultVersionId : existing.resultVersionId,
    patch.mode ?? existing.mode,
    JSON.stringify(patch.activeSkills ?? existing.activeSkills),
    patch.status ?? existing.status,
    patch.stepCount ?? existing.stepCount,
    patch.toolCallCount ?? existing.toolCallCount,
    patch.inputTokens ?? existing.inputTokens,
    patch.outputTokens ?? existing.outputTokens,
    patch.cachedInputTokens ?? existing.cachedInputTokens ?? 0,
    (patch.isByok ?? existing.isByok ?? false) ? 1 : 0,
    patch.durationMs ?? existing.durationMs,
    patch.stopReason !== undefined ? patch.stopReason : existingStopReason,
    nextContinuationCount,
    nextCheckpointJson,
    patch.errorCode !== undefined ? patch.errorCode : existing.errorCode,
    patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
    patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt,
    runId,
  );
}

export function createGenerationStep(
  db: DatabaseSync,
  input: {
    runId: string;
    stepIndex: number;
    callId?: string | null;
    kind: GenerationStepKind;
    toolName: string;
    toolSource: AgentToolSource;
    argsPreview: Record<string, unknown>;
    resultSummary: string;
    isError: boolean;
    durationMs: number;
  },
): GenerationStep {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO generation_steps (
      id, run_id, step_index, call_id, kind, tool_name, tool_source,
      args_preview_json, result_summary, is_error, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.runId,
    input.stepIndex,
    input.callId ?? null,
    input.kind,
    input.toolName,
    input.toolSource,
    JSON.stringify(input.argsPreview ?? {}),
    input.resultSummary,
    input.isError ? 1 : 0,
    Math.max(0, Math.round(input.durationMs)),
    now,
  );

  const row = db.prepare('SELECT * FROM generation_steps WHERE id = ?').get(id) as Row;
  return mapGenerationStepRow(row);
}

export function getGenerationRun(db: DatabaseSync, runId: string): GenerationRun | null {
  const row = db.prepare('SELECT * FROM generation_runs WHERE id = ?').get(runId) as
    | Row
    | undefined;
  return row ? mapGenerationRunRow(row) : null;
}

export function getGenerationRunCheckpoint(
  db: DatabaseSync,
  runId: string,
): AgentRunCheckpoint | null {
  const row = db
    .prepare('SELECT checkpoint_json FROM generation_runs WHERE id = ?')
    .get(runId) as Row | undefined;
  if (!row) {
    return null;
  }
  return parseCheckpointJson(row.checkpoint_json);
}

export function listGenerationSteps(db: DatabaseSync, runId: string): GenerationStep[] {
  const rows = db
    .prepare(
      `SELECT * FROM generation_steps
       WHERE run_id = ?
       ORDER BY step_index ASC, created_at ASC, rowid ASC`,
    )
    .all(runId) as Row[];
  return rows.map(mapGenerationStepRow);
}

export function listGenerationRuns(
  db: DatabaseSync,
  sessionId: string,
  limit = 30,
  includeSteps = true,
): GenerationRun[] {
  const rows = db
    .prepare(
      `SELECT * FROM generation_runs
       WHERE session_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(sessionId, limit) as Row[];

  const runs = rows.map(mapGenerationRunRow);
  if (!includeSteps || runs.length === 0) {
    return runs;
  }

  const placeholders = runs.map(() => '?').join(', ');
  const stepRows = db
    .prepare(
      `SELECT * FROM generation_steps
       WHERE run_id IN (${placeholders})
       ORDER BY step_index ASC, created_at ASC, rowid ASC`,
    )
    .all(...runs.map((r) => r.id)) as Row[];

  const stepsByRunId = new Map<string, GenerationStep[]>();
  for (const stepRow of stepRows) {
    const step = mapGenerationStepRow(stepRow);
    const list = stepsByRunId.get(step.runId);
    if (list) {
      list.push(step);
    } else {
      stepsByRunId.set(step.runId, [step]);
    }
  }

  for (const run of runs) {
    run.steps = stepsByRunId.get(run.id) ?? [];
  }

  return runs;
}

// ========================= Skills =========================

export function listSkills(db: DatabaseSync): SkillItem[] {
  const rows = db
    .prepare(
      `SELECT * FROM skills
       ORDER BY CASE WHEN source = 'builtin' THEN 0 ELSE 1 END, created_at ASC, slug ASC`,
    )
    .all() as Row[];
  return rows.map((row) => toSkillItem(mapSkillRecordRow(row)));
}

export function getSkillRecordById(db: DatabaseSync, id: string): SkillRecord | null {
  const row = db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row | undefined;
  return row ? mapSkillRecordRow(row) : null;
}

export function getSkillRecordBySlug(db: DatabaseSync, slug: string): SkillRecord | null {
  const row = db.prepare('SELECT * FROM skills WHERE slug = ?').get(slug) as Row | undefined;
  return row ? mapSkillRecordRow(row) : null;
}

export function listSkillRecordsByPluginId(db: DatabaseSync, pluginId: string): SkillRecord[] {
  const rows = db
    .prepare('SELECT * FROM skills WHERE plugin_id = ? ORDER BY slug ASC')
    .all(pluginId) as Row[];
  return rows.map(mapSkillRecordRow);
}

export function getSkillById(db: DatabaseSync, id: string): SkillItem | null {
  const record = getSkillRecordById(db, id);
  return record ? toSkillItem(record) : null;
}

export function getSkillBySlug(db: DatabaseSync, slug: string): SkillItem | null {
  const record = getSkillRecordBySlug(db, slug);
  return record ? toSkillItem(record) : null;
}

export function createCustomSkill(
  db: DatabaseSync,
  input: {
    slug: string;
    name: string;
    description: string;
    triggerHint: string;
    contentMd: string;
    stacks: Array<FrontendStack | BackendStack>;
    tags: string[];
    enabled: boolean;
    files?: SkillFileEntry[];
    hasScripts?: boolean;
    storageDir?: string | null;
    pluginId?: string | null;
  },
): SkillItem {
  const id = crypto.randomUUID();
  const now = Date.now();
  const files = input.files ?? [];
  const hasScripts = input.hasScripts ?? files.some((f) => f.kind === 'script');
  db.prepare(
    `INSERT INTO skills (
      id, slug, name, description, trigger_hint, content_md,
      stacks_json, tags_json, source, enabled,
      files_json, has_scripts, storage_dir, plugin_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'custom', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.slug,
    input.name,
    input.description,
    input.triggerHint,
    input.contentMd,
    JSON.stringify(input.stacks),
    JSON.stringify(input.tags),
    input.enabled ? 1 : 0,
    JSON.stringify(files),
    hasScripts ? 1 : 0,
    input.storageDir ?? null,
    input.pluginId ?? null,
    now,
    now,
  );
  return getSkillById(db, id)!;
}

export function updateSkill(
  db: DatabaseSync,
  id: string,
  patch: {
    name?: string;
    description?: string;
    triggerHint?: string;
    contentMd?: string;
    stacks?: Array<FrontendStack | BackendStack>;
    tags?: string[];
    enabled?: boolean;
    files?: SkillFileEntry[];
    hasScripts?: boolean;
    storageDir?: string | null;
    pluginId?: string | null;
  },
): SkillItem | null {
  const existing = getSkillRecordById(db, id);
  if (!existing) {
    return null;
  }

  const nextFiles = patch.files ?? existing.files ?? [];
  const nextHasScripts =
    patch.hasScripts !== undefined
      ? patch.hasScripts
      : patch.files !== undefined
        ? nextFiles.some((f) => f.kind === 'script')
        : Boolean(existing.hasScripts);
  const nextStorageDir =
    patch.storageDir !== undefined ? patch.storageDir : existing.storageDir;
  const nextPluginId = patch.pluginId !== undefined ? patch.pluginId : (existing.pluginId ?? null);

  const now = Date.now();
  db.prepare(
    `UPDATE skills
     SET name = ?, description = ?, trigger_hint = ?, content_md = ?,
         stacks_json = ?, tags_json = ?, enabled = ?,
         files_json = ?, has_scripts = ?, storage_dir = ?, plugin_id = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name ?? existing.name,
    patch.description ?? existing.description,
    patch.triggerHint ?? existing.triggerHint,
    patch.contentMd ?? existing.contentMd,
    JSON.stringify(patch.stacks ?? existing.stacks),
    JSON.stringify(patch.tags ?? existing.tags),
    (patch.enabled ?? existing.enabled) ? 1 : 0,
    JSON.stringify(nextFiles),
    nextHasScripts ? 1 : 0,
    nextStorageDir,
    nextPluginId,
    now,
    id,
  );
  return getSkillById(db, id);
}

export function setSkillsEnabledByPluginId(
  db: DatabaseSync,
  pluginId: string,
  enabled: boolean,
): void {
  db.prepare('UPDATE skills SET enabled = ?, updated_at = ? WHERE plugin_id = ?').run(
    enabled ? 1 : 0,
    Date.now(),
    pluginId,
  );
}

export function deleteSkillsByPluginId(db: DatabaseSync, pluginId: string): number {
  const res = db.prepare('DELETE FROM skills WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes);
}

export function deleteSkill(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM skills WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

/**
 * 同步内置精选 Skill：
 * - 已有同 slug 的 custom 记录时跳过，绝不覆盖用户自定义技能；
 * - 已有同 slug 的 builtin 记录时仅刷新文案、元数据和附属文件清单，保留用户调整过的 enabled 开关。
 */
export function upsertBuiltinSkill(
  db: DatabaseSync,
  input: {
    slug: string;
    name: string;
    description: string;
    triggerHint: string;
    contentMd: string;
    stacks: Array<FrontendStack | BackendStack>;
    tags: string[];
    defaultEnabled: boolean;
    files?: SkillFileEntry[];
    hasScripts?: boolean;
    storageDir?: string | null;
  },
): { synced: boolean; skill: SkillItem } {
  const existing = getSkillRecordBySlug(db, input.slug);
  const now = Date.now();
  const files = input.files ?? [];
  const hasScripts = input.hasScripts ?? files.some((f) => f.kind === 'script');

  if (existing) {
    if (existing.source === 'custom') {
      return { synced: false, skill: toSkillItem(existing) };
    }
    db.prepare(
      `UPDATE skills
       SET name = ?, description = ?, trigger_hint = ?, content_md = ?,
           stacks_json = ?, tags_json = ?,
           files_json = ?, has_scripts = ?, storage_dir = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      input.name,
      input.description,
      input.triggerHint,
      input.contentMd,
      JSON.stringify(input.stacks),
      JSON.stringify(input.tags),
      JSON.stringify(files),
      hasScripts ? 1 : 0,
      input.storageDir ?? null,
      now,
      existing.id,
    );
    return { synced: true, skill: getSkillById(db, existing.id)! };
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO skills (
      id, slug, name, description, trigger_hint, content_md,
      stacks_json, tags_json, source, enabled,
      files_json, has_scripts, storage_dir, plugin_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'builtin', ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    input.slug,
    input.name,
    input.description,
    input.triggerHint,
    input.contentMd,
    JSON.stringify(input.stacks),
    JSON.stringify(input.tags),
    input.defaultEnabled ? 1 : 0,
    JSON.stringify(files),
    hasScripts ? 1 : 0,
    input.storageDir ?? null,
    now,
    now,
  );
  return { synced: true, skill: getSkillById(db, id)! };
}

// ========================= Shares & Share Events =========================

export function createShareRecord(
  db: DatabaseSync,
  input: {
    slug: string;
    ownerId: string | null;
    sourceSessionId: string;
    sourceVersionId: string;
    versionNumber: number;
    title: string;
    description: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    entryFile: string;
    snapshotFiles: PublicShareFile[];
    allowCodeView: boolean;
    allowFork: boolean;
    passwordHash: string | null;
    expiresAt: number | null;
    exploreStatus?: ExploreReviewStatus;
    exploreCategory?: ExploreCategory;
    exploreTags?: string[];
  },
): ShareRecord {
  const id = crypto.randomUUID();
  const now = Date.now();
  const allowFork = input.allowCodeView ? input.allowFork : false;
  const exploreStatus = normalizeExploreReviewStatus(input.exploreStatus);
  const exploreCategory = normalizeExploreCategory(input.exploreCategory);
  const exploreTags = normalizeExploreTags(input.exploreTags ?? []);

  db.prepare(
    `INSERT INTO shared_artifacts (
      id, slug, owner_id, source_session_id, source_version_id, version_number,
      title, description, frontend_stack, backend_stack, entry_file, snapshot_files_json,
      status, allow_code_view, allow_fork, password_hash,
      view_count, fork_count, report_count, like_count,
      explore_status, explore_category, explore_tags_json, explore_reject_reason,
      expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, NULL, ?, ?, ?)`,
  ).run(
    id,
    input.slug,
    input.ownerId,
    input.sourceSessionId,
    input.sourceVersionId,
    input.versionNumber,
    input.title,
    input.description,
    input.frontendStack,
    input.backendStack,
    input.entryFile,
    JSON.stringify(input.snapshotFiles),
    input.allowCodeView ? 1 : 0,
    allowFork ? 1 : 0,
    input.passwordHash,
    exploreStatus,
    exploreCategory,
    JSON.stringify(exploreTags),
    input.expiresAt,
    now,
    now,
  );

  return getShareRecordById(db, id, true)!;
}

export function getShareRecordById(
  db: DatabaseSync,
  shareId: string,
  includeDeleted = false,
): ShareRecord | null {
  const row = includeDeleted
    ? (db.prepare('SELECT * FROM shared_artifacts WHERE id = ?').get(shareId) as Row | undefined)
    : (db
        .prepare("SELECT * FROM shared_artifacts WHERE id = ? AND status != 'deleted'")
        .get(shareId) as Row | undefined);
  return row ? mapShareRow(row) : null;
}

export function getShareRecordBySlug(db: DatabaseSync, slug: string): ShareRecord | null {
  const row = db.prepare('SELECT * FROM shared_artifacts WHERE slug = ?').get(slug) as
    | Row
    | undefined;
  return row ? mapShareRow(row) : null;
}

export function listSharesBySession(
  db: DatabaseSync,
  sessionId: string,
  ownerId?: string,
  strictOwnerMatch?: boolean,
): SharedArtifact[] {
  const rows = ownerId
    ? shouldUseStrictOwnerMatch(db, ownerId, strictOwnerMatch)
      ? (db
          .prepare(
            `SELECT * FROM shared_artifacts
             WHERE source_session_id = ? AND status != 'deleted' AND owner_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(sessionId, ownerId) as Row[])
      : (db
          .prepare(
            `SELECT * FROM shared_artifacts
             WHERE source_session_id = ? AND status != 'deleted' AND (owner_id IS NULL OR owner_id = ?)
             ORDER BY updated_at DESC`,
          )
          .all(sessionId, ownerId) as Row[])
    : (db
        .prepare(
          `SELECT * FROM shared_artifacts
           WHERE source_session_id = ? AND status != 'deleted'
           ORDER BY updated_at DESC`,
        )
        .all(sessionId) as Row[]);
  return rows.map((row) => toSharedArtifact(mapShareRow(row)));
}

export function updateShareRecord(
  db: DatabaseSync,
  shareId: string,
  patch: {
    sourceVersionId?: string | null;
    versionNumber?: number;
    frontendStack?: FrontendStack;
    backendStack?: BackendStack;
    entryFile?: string;
    snapshotFiles?: PublicShareFile[];
    title?: string;
    description?: string;
    allowCodeView?: boolean;
    allowFork?: boolean;
    passwordHash?: string | null;
    expiresAt?: number | null;
    status?: ShareStatus;
    disableReason?: string | null;
    featured?: boolean;
    exploreStatus?: ExploreReviewStatus;
    exploreCategory?: ExploreCategory;
    exploreTags?: string[];
    exploreRejectReason?: string | null;
  },
): ShareRecord | null {
  const existing = getShareRecordById(db, shareId, false);
  if (!existing) {
    return null;
  }

  const nextAllowCodeView = patch.allowCodeView ?? existing.allowCodeView;
  const nextAllowFork = nextAllowCodeView ? (patch.allowFork ?? existing.allowFork) : false;
  const nextStatus = patch.status ?? existing.status;
  const nextDisableReason =
    patch.disableReason !== undefined
      ? patch.disableReason
      : patch.status === 'active'
        ? null
        : existing.disableReason;
  const nextFeatured = patch.featured ?? existing.featured;
  const nextExploreStatus =
    patch.exploreStatus !== undefined
      ? normalizeExploreReviewStatus(patch.exploreStatus)
      : (existing.exploreStatus ?? 'none');
  const nextExploreCategory =
    patch.exploreCategory !== undefined
      ? normalizeExploreCategory(patch.exploreCategory)
      : (existing.exploreCategory ?? 'other');
  const nextExploreTags =
    patch.exploreTags !== undefined
      ? normalizeExploreTags(patch.exploreTags)
      : (existing.exploreTags ?? []);
  const nextExploreRejectReason =
    patch.exploreRejectReason !== undefined
      ? patch.exploreRejectReason
      : nextExploreStatus !== 'rejected'
        ? null
        : (existing.exploreRejectReason ?? null);
  const now = Date.now();

  db.prepare(
    `UPDATE shared_artifacts
     SET source_version_id = ?,
         version_number = ?,
         frontend_stack = ?,
         backend_stack = ?,
         entry_file = ?,
         snapshot_files_json = ?,
         title = ?,
         description = ?,
         allow_code_view = ?,
         allow_fork = ?,
         password_hash = ?,
         expires_at = ?,
         status = ?,
         disable_reason = ?,
         featured = ?,
         explore_status = ?,
         explore_category = ?,
         explore_tags_json = ?,
         explore_reject_reason = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.sourceVersionId !== undefined ? patch.sourceVersionId : existing.sourceVersionId,
    patch.versionNumber ?? existing.versionNumber,
    patch.frontendStack ?? existing.frontendStack,
    patch.backendStack ?? existing.backendStack,
    patch.entryFile ?? existing.entryFile,
    JSON.stringify(patch.snapshotFiles ?? existing.snapshotFiles),
    patch.title ?? existing.title,
    patch.description ?? existing.description,
    nextAllowCodeView ? 1 : 0,
    nextAllowFork ? 1 : 0,
    patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash,
    patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
    nextStatus,
    nextDisableReason,
    nextFeatured ? 1 : 0,
    nextExploreStatus,
    nextExploreCategory,
    JSON.stringify(nextExploreTags),
    nextExploreRejectReason,
    now,
    shareId,
  );

  return getShareRecordById(db, shareId, true);
}

export function adminUpdateShareRecord(
  db: DatabaseSync,
  shareId: string,
  patch: {
    status?: ShareStatus;
    disableReason?: string | null;
    featured?: boolean;
    exploreStatus?: ExploreReviewStatus;
    exploreCategory?: ExploreCategory;
    exploreRejectReason?: string | null;
  },
): ShareRecord | null {
  const existing = getShareRecordById(db, shareId, true);
  if (!existing) {
    return null;
  }

  const nextStatus = patch.status ?? existing.status;
  const nextDisableReason =
    patch.disableReason !== undefined
      ? patch.disableReason
      : patch.status === 'active'
        ? null
        : existing.disableReason;
  const nextFeatured = patch.featured ?? existing.featured;
  const nextExploreStatus =
    patch.exploreStatus !== undefined
      ? normalizeExploreReviewStatus(patch.exploreStatus)
      : (existing.exploreStatus ?? 'none');
  const nextExploreCategory =
    patch.exploreCategory !== undefined
      ? normalizeExploreCategory(patch.exploreCategory)
      : (existing.exploreCategory ?? 'other');
  const nextExploreRejectReason =
    patch.exploreRejectReason !== undefined
      ? patch.exploreRejectReason
      : nextExploreStatus !== 'rejected'
        ? null
        : (existing.exploreRejectReason ?? null);
  const now = Date.now();

  db.prepare(
    `UPDATE shared_artifacts
     SET status = ?,
         disable_reason = ?,
         featured = ?,
         explore_status = ?,
         explore_category = ?,
         explore_reject_reason = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    nextStatus,
    nextDisableReason,
    nextFeatured ? 1 : 0,
    nextExploreStatus,
    nextExploreCategory,
    nextExploreRejectReason,
    now,
    shareId,
  );

  return getShareRecordById(db, shareId, true);
}

export function listAdminSharesPaginated(
  db: DatabaseSync,
  filter: {
    status?: ShareStatus;
    exploreStatus?: ExploreReviewStatus;
    q?: string;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminShareItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.status) {
    whereParts.push('status = ?');
    params.push(filter.status);
  } else {
    whereParts.push("status != 'deleted'");
  }

  if (filter.exploreStatus) {
    whereParts.push('explore_status = ?');
    params.push(filter.exploreStatus);
  }

  const q = filter.q?.trim().toLowerCase();
  if (q) {
    whereParts.push('(LOWER(slug) LIKE ? OR LOWER(title) LIKE ? OR LOWER(description) LIKE ?)');
    const pattern = `%${q}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM shared_artifacts ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT * FROM shared_artifacts
       ${whereSql}
       ORDER BY featured DESC, updated_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  return {
    items: rows.map((row) => toAdminShareItem(mapShareRow(row))),
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}

export function softDeleteShare(db: DatabaseSync, shareId: string): boolean {
  const res = db
    .prepare("UPDATE shared_artifacts SET status = 'deleted', updated_at = ? WHERE id = ? AND status != 'deleted'")
    .run(Date.now(), shareId);
  return Number(res.changes) > 0;
}

export function recordShareViewIfNotRecent(
  db: DatabaseSync,
  shareId: string,
  viewerHash: string,
  dedupWindowMs = 30 * 60 * 1000,
): number {
  return withTransaction(db, () => {
    const now = Date.now();
    const recent = db
      .prepare(
        `SELECT id FROM share_events
         WHERE share_id = ? AND event_type = 'view' AND viewer_hash = ? AND created_at > ?
         LIMIT 1`,
      )
      .get(shareId, viewerHash, now - dedupWindowMs) as Row | undefined;

    if (!recent) {
      db.prepare(
        `INSERT INTO share_events (id, share_id, event_type, viewer_hash, reason, created_at)
         VALUES (?, ?, 'view', ?, NULL, ?)`,
      ).run(crypto.randomUUID(), shareId, viewerHash, now);

      db.prepare('UPDATE shared_artifacts SET view_count = view_count + 1 WHERE id = ?').run(
        shareId,
      );
    }

    const row = db
      .prepare('SELECT view_count FROM shared_artifacts WHERE id = ?')
      .get(shareId) as Row | undefined;
    return row ? Number(row.view_count) : 0;
  });
}

export function recordShareReportAtomic(
  db: DatabaseSync,
  shareId: string,
  viewerHash: string,
  reason: string,
  rateLimitWindowMs = 60 * 60 * 1000,
): { reportCount: number; autoReported: boolean } {
  return withTransaction(db, () => {
    const now = Date.now();
    const recent = db
      .prepare(
        `SELECT id FROM share_events
         WHERE share_id = ? AND event_type = 'report' AND viewer_hash = ? AND created_at > ?
         LIMIT 1`,
      )
      .get(shareId, viewerHash, now - rateLimitWindowMs) as Row | undefined;

    if (recent) {
      throw new AppError(429, 'REPORT_RATE_LIMITED', '同一作品每小时最多举报一次，请稍后再试');
    }

    db.prepare(
      `INSERT INTO share_events (id, share_id, event_type, viewer_hash, reason, created_at)
       VALUES (?, ?, 'report', ?, ?, ?)`,
    ).run(crypto.randomUUID(), shareId, viewerHash, reason, now);

    db.prepare(
      `UPDATE shared_artifacts
       SET report_count = report_count + 1,
           status = CASE WHEN report_count + 1 >= 5 THEN 'reported' ELSE status END,
           updated_at = ?
       WHERE id = ?`,
    ).run(now, shareId);

    const row = db
      .prepare('SELECT report_count, status FROM shared_artifacts WHERE id = ?')
      .get(shareId) as Row | undefined;
    const reportCount = row ? Number(row.report_count) : 1;
    const autoReported = row ? String(row.status) === 'reported' : false;
    return { reportCount, autoReported };
  });
}

export function forkShareAtomic(
  db: DatabaseSync,
  input: {
    share: ShareRecord;
    ownerId: string;
    viewerHash: string;
  },
): { session: Session; version: Version } {
  const { share, ownerId, viewerHash } = input;
  const validatedFiles = validateVersionFiles(
    share.snapshotFiles.map((f) => ({ path: f.path, content: f.content })),
  );

  return withTransaction(db, () => {
    const now = Date.now();
    const sessionId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const systemMsgId = crypto.randomUUID();
    const baseTitle = share.title.trim() || '分享作品';
    const forkedTitle =
      baseTitle.length > 110 ? `${baseTitle.slice(0, 110)}（复刻）` : `${baseTitle}（复刻）`;

    const filePaths = new Set(validatedFiles.map((f) => f.path));
    const entryFile = filePaths.has(share.entryFile)
      ? share.entryFile
      : validatedFiles[0].path;

    db.prepare(
      `INSERT INTO sessions (
        id, title, frontend_stack, backend_stack,
        active_version_id, latest_version_number,
        provider_id, model_name, owner_id, forked_from_share_id,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, 1, NULL, NULL, ?, ?, ?, ?)`,
    ).run(
      sessionId,
      forkedTitle,
      share.frontendStack,
      share.backendStack,
      ownerId,
      share.id,
      now,
      now,
    );

    db.prepare(
      `INSERT INTO versions (
        id, session_id, version_number, parent_version_id, trigger_message_id,
        source, frontend_stack, backend_stack, entry_file, title, summary, created_at
      ) VALUES (?, ?, 1, NULL, ?, 'manual', ?, ?, ?, ?, ?, ?)`,
    ).run(
      versionId,
      sessionId,
      systemMsgId,
      share.frontendStack,
      share.backendStack,
      entryFile,
      share.title,
      `复刻自分享作品 /s/${share.slug} (v${share.versionNumber})`,
      now,
    );

    insertVersionFiles(db, versionId, validatedFiles);

    db.prepare(
      `INSERT INTO messages (
        id, session_id, role, content, base_version_id, result_version_id,
        run_id, status, error_message, token_usage, created_at
      ) VALUES (?, ?, 'system', ?, NULL, ?, NULL, 'completed', NULL, NULL, ?)`,
    ).run(
      systemMsgId,
      sessionId,
      `已从分享作品「${share.title}」（/s/${share.slug}）复刻创建工作区版本 v1，可直接预览或继续对话修改。`,
      versionId,
      now,
    );

    db.prepare('UPDATE sessions SET active_version_id = ?, updated_at = ? WHERE id = ?').run(
      versionId,
      now,
      sessionId,
    );

    db.prepare(
      `INSERT INTO share_events (id, share_id, event_type, viewer_hash, reason, created_at)
       VALUES (?, ?, 'fork', ?, NULL, ?)`,
    ).run(crypto.randomUUID(), share.id, viewerHash, now);

    db.prepare('UPDATE shared_artifacts SET fork_count = fork_count + 1 WHERE id = ?').run(
      share.id,
    );

    return {
      session: getSession(db, sessionId)!,
      version: getVersion(db, sessionId, versionId)!,
    };
  });
}

// ========================= Provider Configs =========================

export function listProviderConfigRows(db: DatabaseSync): ProviderConfigRow[] {
  const rows = db.prepare('SELECT * FROM provider_configs').all() as Row[];
  return rows.map(mapProviderConfigRow);
}

export function getProviderConfigRow(
  db: DatabaseSync,
  providerId: string,
): ProviderConfigRow | null {
  const row = db
    .prepare('SELECT * FROM provider_configs WHERE provider_id = ?')
    .get(providerId) as Row | undefined;
  return row ? mapProviderConfigRow(row) : null;
}

export function upsertProviderConfigAtomic(
  db: DatabaseSync,
  input: {
    providerId: string;
    configJson: string;
    encryptedSecrets: string;
    setActive?: boolean;
  },
): ProviderConfigRow {
  return withTransaction(db, () => {
    const now = Date.now();
    const existing = getProviderConfigRow(db, input.providerId);
    const shouldBeActive = input.setActive ? 1 : existing?.isActive ? 1 : 0;

    if (input.setActive) {
      db.prepare('UPDATE provider_configs SET is_active = 0').run();
    }

    db.prepare(
      `INSERT INTO provider_configs (provider_id, is_active, config_json, encrypted_secrets, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(provider_id) DO UPDATE SET
         is_active = excluded.is_active,
         config_json = excluded.config_json,
         encrypted_secrets = excluded.encrypted_secrets,
         updated_at = excluded.updated_at`,
    ).run(input.providerId, shouldBeActive, input.configJson, input.encryptedSecrets, now);

    return getProviderConfigRow(db, input.providerId)!;
  });
}

// ========================= MCP Servers =========================

export function listMcpServerRecords(db: DatabaseSync): McpServerRecord[] {
  const rows = db
    .prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC, slug ASC')
    .all() as Row[];
  return rows.map(mapMcpServerRecordRow);
}

export function listMcpServers(db: DatabaseSync): McpServerItem[] {
  return listMcpServerRecords(db).map(toMcpServerItem);
}

export function getMcpServerRecordById(db: DatabaseSync, id: string): McpServerRecord | null {
  const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
  return row ? mapMcpServerRecordRow(row) : null;
}

export function getMcpServerRecordBySlug(db: DatabaseSync, slug: string): McpServerRecord | null {
  const row = db.prepare('SELECT * FROM mcp_servers WHERE slug = ?').get(slug) as Row | undefined;
  return row ? mapMcpServerRecordRow(row) : null;
}

export function listMcpServerRecordsByPluginId(
  db: DatabaseSync,
  pluginId: string,
): McpServerRecord[] {
  const rows = db
    .prepare('SELECT * FROM mcp_servers WHERE plugin_id = ? ORDER BY slug ASC')
    .all(pluginId) as Row[];
  return rows.map(mapMcpServerRecordRow);
}

export function createMcpServerRecord(
  db: DatabaseSync,
  input: {
    slug: string;
    name: string;
    description: string;
    transport: McpTransportType;
    endpointUrl: string | null;
    command: string | null;
    args: string[];
    headers: Record<string, string>;
    encryptedSecrets: string;
    approvalPolicy: McpApprovalPolicy;
    enabled: boolean;
    pluginId?: string | null;
  },
): McpServerRecord {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO mcp_servers (
      id, slug, name, description, transport, endpoint_url, command,
      args_json, headers_json, encrypted_secrets, approval_policy,
      enabled, cached_tools_json, last_status, last_error, last_checked_at,
      plugin_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'unknown', NULL, NULL, ?, ?, ?)`,
  ).run(
    id,
    input.slug,
    input.name,
    input.description,
    input.transport,
    input.endpointUrl,
    input.command,
    JSON.stringify(input.args),
    JSON.stringify(input.headers),
    input.encryptedSecrets,
    input.approvalPolicy,
    input.enabled ? 1 : 0,
    input.pluginId ?? null,
    now,
    now,
  );
  return getMcpServerRecordById(db, id)!;
}

export function updateMcpServerRecord(
  db: DatabaseSync,
  id: string,
  patch: {
    name?: string;
    description?: string;
    endpointUrl?: string | null;
    command?: string | null;
    args?: string[];
    headers?: Record<string, string>;
    encryptedSecrets?: string;
    approvalPolicy?: McpApprovalPolicy;
    enabled?: boolean;
  },
): McpServerRecord | null {
  const existing = getMcpServerRecordById(db, id);
  if (!existing) {
    return null;
  }

  const now = Date.now();
  db.prepare(
    `UPDATE mcp_servers
     SET name = ?, description = ?, endpoint_url = ?, command = ?,
         args_json = ?, headers_json = ?, encrypted_secrets = ?,
         approval_policy = ?, enabled = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name ?? existing.name,
    patch.description ?? existing.description,
    patch.endpointUrl !== undefined ? patch.endpointUrl : existing.endpointUrl,
    patch.command !== undefined ? patch.command : existing.command,
    JSON.stringify(patch.args ?? existing.args),
    JSON.stringify(patch.headers ?? existing.headers),
    patch.encryptedSecrets !== undefined ? patch.encryptedSecrets : existing.encryptedSecrets,
    patch.approvalPolicy ?? existing.approvalPolicy,
    (patch.enabled ?? existing.enabled) ? 1 : 0,
    now,
    id,
  );
  return getMcpServerRecordById(db, id);
}

export function updateMcpServerProbeResult(
  db: DatabaseSync,
  id: string,
  probe: {
    cachedTools: McpToolSummary[];
    lastStatus: McpServerStatus;
    lastError: string | null;
    lastCheckedAt: number;
  },
): McpServerRecord | null {
  db.prepare(
    `UPDATE mcp_servers
     SET cached_tools_json = ?, last_status = ?, last_error = ?, last_checked_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    JSON.stringify(probe.cachedTools),
    probe.lastStatus,
    probe.lastError,
    probe.lastCheckedAt,
    Date.now(),
    id,
  );
  return getMcpServerRecordById(db, id);
}

export function setMcpServersEnabledByPluginId(
  db: DatabaseSync,
  pluginId: string,
  enabled: boolean,
): void {
  db.prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE plugin_id = ?').run(
    enabled ? 1 : 0,
    Date.now(),
    pluginId,
  );
}

export function deleteMcpServer(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function deleteMcpServersByPluginId(db: DatabaseSync, pluginId: string): number {
  const res = db.prepare('DELETE FROM mcp_servers WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes);
}

// ========================= Installed Plugins =========================

export function listInstalledPluginRecords(db: DatabaseSync): InstalledPluginRecord[] {
  const rows = db
    .prepare('SELECT * FROM installed_plugins ORDER BY installed_at DESC, plugin_id ASC')
    .all() as Row[];
  return rows.map(mapInstalledPluginRecordRow);
}

export function getInstalledPluginRecord(
  db: DatabaseSync,
  pluginId: string,
): InstalledPluginRecord | null {
  const row = db
    .prepare('SELECT * FROM installed_plugins WHERE plugin_id = ?')
    .get(pluginId) as Row | undefined;
  return row ? mapInstalledPluginRecordRow(row) : null;
}

export function upsertInstalledPluginRecord(
  db: DatabaseSync,
  input: {
    pluginId: string;
    kind: PluginKind;
    sourceType: PluginSourceType;
    version: string;
    enabled: boolean;
    manifest: PluginManifest;
    config: Record<string, string | number | boolean>;
    encryptedSecrets: string;
    codePath: string | null;
    codeSha256: string | null;
    codeApproved: boolean;
    permissions: PluginPermission[];
  },
): InstalledPluginRecord {
  const now = Date.now();
  db.prepare(
    `INSERT INTO installed_plugins (
      plugin_id, kind, source_type, version, enabled, manifest_json,
      config_json, encrypted_secrets, code_path, code_sha256, code_approved,
      permissions_json, installed_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(plugin_id) DO UPDATE SET
      kind = excluded.kind,
      source_type = excluded.source_type,
      version = excluded.version,
      enabled = excluded.enabled,
      manifest_json = excluded.manifest_json,
      config_json = excluded.config_json,
      encrypted_secrets = excluded.encrypted_secrets,
      code_path = excluded.code_path,
      code_sha256 = excluded.code_sha256,
      code_approved = excluded.code_approved,
      permissions_json = excluded.permissions_json,
      updated_at = excluded.updated_at`,
  ).run(
    input.pluginId,
    input.kind,
    input.sourceType,
    input.version,
    input.enabled ? 1 : 0,
    JSON.stringify(input.manifest),
    JSON.stringify(input.config),
    input.encryptedSecrets,
    input.codePath,
    input.codeSha256,
    input.codeApproved ? 1 : 0,
    JSON.stringify(input.permissions),
    now,
    now,
  );
  return getInstalledPluginRecord(db, input.pluginId)!;
}

export function updateInstalledPluginRecord(
  db: DatabaseSync,
  pluginId: string,
  patch: {
    enabled?: boolean;
    config?: Record<string, string | number | boolean>;
    encryptedSecrets?: string;
  },
): InstalledPluginRecord | null {
  const existing = getInstalledPluginRecord(db, pluginId);
  if (!existing) {
    return null;
  }

  db.prepare(
    `UPDATE installed_plugins
     SET enabled = ?, config_json = ?, encrypted_secrets = ?, updated_at = ?
     WHERE plugin_id = ?`,
  ).run(
    (patch.enabled ?? existing.enabled) ? 1 : 0,
    JSON.stringify(patch.config ?? existing.config),
    patch.encryptedSecrets !== undefined ? patch.encryptedSecrets : existing.encryptedSecrets,
    Date.now(),
    pluginId,
  );
  return getInstalledPluginRecord(db, pluginId);
}

export function deleteInstalledPluginRecord(db: DatabaseSync, pluginId: string): boolean {
  const res = db.prepare('DELETE FROM installed_plugins WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes) > 0;
}

// ========================= Custom Templates =========================

export function listCustomTemplates(
  db: DatabaseSync,
  onlyEnabled = false,
): CustomTemplateItem[] {
  const rows = onlyEnabled
    ? (db
        .prepare('SELECT * FROM custom_templates WHERE enabled = 1 ORDER BY updated_at DESC, slug ASC')
        .all() as Row[])
    : (db
        .prepare('SELECT * FROM custom_templates ORDER BY updated_at DESC, slug ASC')
        .all() as Row[]);
  return rows.map(mapCustomTemplateRow);
}

export function getCustomTemplateBySlug(
  db: DatabaseSync,
  slug: string,
): CustomTemplateItem | null {
  const row = db.prepare('SELECT * FROM custom_templates WHERE slug = ?').get(slug) as
    | Row
    | undefined;
  return row ? mapCustomTemplateRow(row) : null;
}

export function upsertCustomTemplate(
  db: DatabaseSync,
  input: {
    slug: string;
    pluginId: string | null;
    title: string;
    description: string;
    prompt: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    tags: string[];
    enabled: boolean;
  },
): CustomTemplateItem {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO custom_templates (
      id, slug, plugin_id, title, description, prompt,
      frontend_stack, backend_stack, tags_json, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      plugin_id = excluded.plugin_id,
      title = excluded.title,
      description = excluded.description,
      prompt = excluded.prompt,
      frontend_stack = excluded.frontend_stack,
      backend_stack = excluded.backend_stack,
      tags_json = excluded.tags_json,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at`,
  ).run(
    id,
    input.slug,
    input.pluginId,
    input.title,
    input.description,
    input.prompt,
    input.frontendStack,
    input.backendStack,
    JSON.stringify(input.tags),
    input.enabled ? 1 : 0,
    now,
    now,
  );
  return getCustomTemplateBySlug(db, input.slug)!;
}

export function setCustomTemplatesEnabledByPluginId(
  db: DatabaseSync,
  pluginId: string,
  enabled: boolean,
): void {
  db.prepare('UPDATE custom_templates SET enabled = ?, updated_at = ? WHERE plugin_id = ?').run(
    enabled ? 1 : 0,
    Date.now(),
    pluginId,
  );
}

export function deleteCustomTemplatesByPluginId(db: DatabaseSync, pluginId: string): number {
  const res = db.prepare('DELETE FROM custom_templates WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes);
}

// ========================= App Settings =========================

export function getAppSetting<T>(db: DatabaseSync, key: string, fallback: T): T {
  const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(key) as
    | Row
    | undefined;
  if (!row) {
    return fallback;
  }
  return parseJsonSafe<T>(row.value_json, fallback);
}

export function setAppSetting(db: DatabaseSync, key: string, value: unknown): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), now);
}

export function deleteAppSetting(db: DatabaseSync, key: string): boolean {
  const res = db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
  return Number(res.changes) > 0;
}

// ========================= Message Attachments =========================

function countTextLines(content: string | null): number {
  if (!content) {
    return 0;
  }
  return content.split(/\r?\n/).length;
}

function mapAttachmentRecordRow(row: Row): MessageAttachmentRecord {
  return {
    id: String(row.id),
    ownerId: row.owner_id == null ? null : String(row.owner_id),
    sessionId: row.session_id == null ? null : String(row.session_id),
    messageId: row.message_id == null ? null : String(row.message_id),
    kind: String(row.kind) === 'image' ? 'image' : 'text',
    name: String(row.name),
    relativePath: String(row.relative_path),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    storagePath: row.storage_path == null ? null : String(row.storage_path),
    contentText: row.content_text == null ? null : String(row.content_text),
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    createdAt: Number(row.created_at),
  };
}

export function toMessageAttachment(record: MessageAttachmentRecord): MessageAttachment {
  if (record.kind === 'image') {
    return {
      id: record.id,
      kind: 'image',
      name: record.name,
      relativePath: record.relativePath,
      mimeType: record.mimeType,
      sizeBytes: record.sizeBytes,
      width: record.width,
      height: record.height,
      lineCount: null,
      contentUrl: `/api/attachments/${record.id}/content`,
      createdAt: record.createdAt,
    };
  }
  return {
    id: record.id,
    kind: 'text',
    name: record.name,
    relativePath: record.relativePath,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    width: null,
    height: null,
    lineCount: countTextLines(record.contentText),
    createdAt: record.createdAt,
  };
}

export function createAttachmentRecord(
  db: DatabaseSync,
  input: {
    id?: string;
    ownerId: string | null;
    sessionId?: string | null;
    messageId?: string | null;
    kind: AttachmentKind;
    name: string;
    relativePath: string;
    mimeType: string;
    sizeBytes: number;
    storagePath?: string | null;
    contentText?: string | null;
    width?: number | null;
    height?: number | null;
    createdAt?: number;
  },
): MessageAttachmentRecord {
  const id = input.id ?? crypto.randomUUID();
  const createdAt = input.createdAt ?? Date.now();
  db.prepare(
    `INSERT INTO message_attachments (
      id, owner_id, session_id, message_id, kind, name, relative_path,
      mime_type, size_bytes, storage_path, content_text, width, height, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.ownerId,
    input.sessionId ?? null,
    input.messageId ?? null,
    input.kind,
    input.name,
    input.relativePath,
    input.mimeType,
    input.sizeBytes,
    input.storagePath ?? null,
    input.contentText ?? null,
    input.width ?? null,
    input.height ?? null,
    createdAt,
  );
  return getAttachmentRecordById(db, id)!;
}

export function getAttachmentRecordById(
  db: DatabaseSync,
  id: string,
): MessageAttachmentRecord | null {
  const row = db
    .prepare('SELECT * FROM message_attachments WHERE id = ?')
    .get(id) as Row | undefined;
  return row ? mapAttachmentRecordRow(row) : null;
}

export function listAttachmentRecordsByIds(
  db: DatabaseSync,
  ids: string[],
): MessageAttachmentRecord[] {
  if (ids.length === 0) {
    return [];
  }
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT * FROM message_attachments WHERE id IN (${placeholders}) ORDER BY created_at ASC`,
    )
    .all(...ids) as Row[];
  const byId = new Map<string, MessageAttachmentRecord>();
  for (const row of rows) {
    const rec = mapAttachmentRecordRow(row);
    byId.set(rec.id, rec);
  }
  const ordered: MessageAttachmentRecord[] = [];
  for (const id of ids) {
    const found = byId.get(id);
    if (found) {
      ordered.push(found);
    }
  }
  return ordered;
}

export function listAttachmentRecordsBySession(
  db: DatabaseSync,
  sessionId: string,
): MessageAttachmentRecord[] {
  const rows = db
    .prepare('SELECT * FROM message_attachments WHERE session_id = ? ORDER BY created_at ASC')
    .all(sessionId) as Row[];
  return rows.map(mapAttachmentRecordRow);
}

export function listAttachmentsByMessageIds(
  db: DatabaseSync,
  messageIds: string[],
): Map<string, MessageAttachment[]> {
  const result = new Map<string, MessageAttachment[]>();
  if (messageIds.length === 0) {
    return result;
  }
  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT * FROM message_attachments
       WHERE message_id IN (${placeholders})
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(...messageIds) as Row[];

  for (const row of rows) {
    const rec = mapAttachmentRecordRow(row);
    if (!rec.messageId) {
      continue;
    }
    const list = result.get(rec.messageId);
    const item = toMessageAttachment(rec);
    if (list) {
      list.push(item);
    } else {
      result.set(rec.messageId, [item]);
    }
  }
  return result;
}

export function deleteAttachmentRecord(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM message_attachments WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function listExpiredOrphanAttachments(
  db: DatabaseSync,
  cutoffTimestamp: number,
  limit = 200,
): MessageAttachmentRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM message_attachments
       WHERE message_id IS NULL AND created_at < ?
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .all(cutoffTimestamp, limit) as Row[];
  return rows.map(mapAttachmentRecordRow);
}

export function deleteAttachmentRecordsByIds(db: DatabaseSync, ids: string[]): number {
  if (ids.length === 0) {
    return 0;
  }
  const placeholders = ids.map(() => '?').join(', ');
  const res = db
    .prepare(`DELETE FROM message_attachments WHERE id IN (${placeholders})`)
    .run(...ids);
  return Number(res.changes);
}

// ========================= Admin Sessions =========================

function mapAdminSessionRow(row: Row): AdminSessionRecord {
  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    ipHash: String(row.ip_hash),
    userAgent: String(row.user_agent ?? ''),
    expiresAt: Number(row.expires_at),
    createdAt: Number(row.created_at),
  };
}

export function createAdminSession(
  db: DatabaseSync,
  input: {
    tokenHash: string;
    ipHash: string;
    userAgent: string;
    expiresAt: number;
  },
): AdminSessionRecord {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  db.prepare(
    `INSERT INTO admin_sessions (id, token_hash, ip_hash, user_agent, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, input.tokenHash, input.ipHash, input.userAgent, input.expiresAt, createdAt);
  return {
    id,
    tokenHash: input.tokenHash,
    ipHash: input.ipHash,
    userAgent: input.userAgent,
    expiresAt: input.expiresAt,
    createdAt,
  };
}

export function getAdminSessionByTokenHash(
  db: DatabaseSync,
  tokenHash: string,
): AdminSessionRecord | null {
  const row = db
    .prepare('SELECT * FROM admin_sessions WHERE token_hash = ?')
    .get(tokenHash) as Row | undefined;
  return row ? mapAdminSessionRow(row) : null;
}

export function deleteAdminSessionByTokenHash(db: DatabaseSync, tokenHash: string): boolean {
  const res = db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
  return Number(res.changes) > 0;
}

export function deleteAllAdminSessions(db: DatabaseSync): number {
  const res = db.prepare('DELETE FROM admin_sessions').run();
  return Number(res.changes);
}

export function deleteExpiredAdminSessions(db: DatabaseSync, now = Date.now()): number {
  const res = db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(now);
  return Number(res.changes);
}

// ========================= Audit Logs =========================

function mapAuditLogRow(row: Row): AdminAuditLogItem {
  const parsedDetail = parseJsonSafe<unknown>(row.detail_json, {});
  const detail =
    parsedDetail && typeof parsedDetail === 'object' && !Array.isArray(parsedDetail)
      ? (parsedDetail as Record<string, unknown>)
      : {};
  const rawActorType = String(row.actor_type);
  const actorType: 'admin' | 'system' | 'user' =
    rawActorType === 'admin' || rawActorType === 'system' ? rawActorType : 'user';

  return {
    id: String(row.id),
    actorType,
    actorId: String(row.actor_id),
    action: String(row.action),
    targetType: row.target_type == null ? null : String(row.target_type),
    targetId: row.target_id == null ? null : String(row.target_id),
    detail,
    ipHash: String(row.ip_hash ?? ''),
    createdAt: Number(row.created_at),
  };
}

export function createAuditLog(
  db: DatabaseSync,
  input: {
    actorType: 'admin' | 'system' | 'user';
    actorId: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    detail?: Record<string, unknown>;
    ipHash?: string;
  },
): AdminAuditLogItem {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const detailJson = JSON.stringify(input.detail ?? {});
  db.prepare(
    `INSERT INTO audit_logs (
      id, actor_type, actor_id, action, target_type, target_id,
      detail_json, ip_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.actorType,
    input.actorId,
    input.action,
    input.targetType ?? null,
    input.targetId ?? null,
    detailJson,
    input.ipHash ?? '',
    createdAt,
  );
  return {
    id,
    actorType: input.actorType,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    detail: input.detail ?? {},
    ipHash: input.ipHash ?? '',
    createdAt,
  };
}

export function listAuditLogsPaginated(
  db: DatabaseSync,
  filter: {
    action?: string;
    actorType?: 'admin' | 'system' | 'user';
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminAuditLogItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.action && filter.action.trim()) {
    whereParts.push('LOWER(action) LIKE ?');
    params.push(`%${filter.action.trim().toLowerCase()}%`);
  }
  if (filter.actorType) {
    whereParts.push('actor_type = ?');
    params.push(filter.actorType);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM audit_logs ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT * FROM audit_logs
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  return {
    items: rows.map(mapAuditLogRow),
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}

// ========================= Admin Runs & Overview Stats =========================

export function listAdminRunsPaginated(
  db: DatabaseSync,
  filter: {
    status?: GenerationRunStatus;
    mode?: AgentMode;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminRunItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.status) {
    whereParts.push('r.status = ?');
    params.push(filter.status);
  }
  if (filter.mode) {
    whereParts.push('r.mode = ?');
    params.push(filter.mode);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM generation_runs r ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT r.*, s.title AS session_title
       FROM generation_runs r
       LEFT JOIN sessions s ON r.session_id = s.id
       ${whereSql}
       ORDER BY r.created_at DESC, r.rowid DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  const items: AdminRunItem[] = rows.map((row) => {
    const status = String(row.status) as GenerationRunStatus;
    const stopReason = resolveStopReason(row.stop_reason, status);
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      sessionTitle: row.session_title == null ? '已删除会话' : String(row.session_title),
      mode: String(row.mode) === 'fast' ? 'fast' : String(row.mode) === 'plan' ? 'plan' : 'agent',
      providerId: String(row.provider_id),
      modelName: String(row.model_name),
      status,
      stepCount: Number(row.step_count),
      toolCallCount: Number(row.tool_call_count),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      isByok: Number(row.is_byok ?? 0) === 1,
      durationMs: Number(row.duration_ms),
      ...(stopReason !== undefined ? { stopReason } : {}),
      continuationCount: Math.max(0, Number(row.continuation_count ?? 0) || 0),
      parentRunId: row.parent_run_id == null ? null : String(row.parent_run_id),
      errorCode: row.error_code == null ? null : String(row.error_code),
      errorMessage: row.error_message == null ? null : String(row.error_message),
      createdAt: Number(row.created_at),
      finishedAt: row.finished_at == null ? null : Number(row.finished_at),
    };
  });

  return {
    items,
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}

function formatLocalYmd(timestampMs: number): string {
  const d = new Date(timestampMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getAdminOverviewDbStats(
  db: DatabaseSync,
  now = Date.now(),
): {
  totals: AdminOverviewResponse['totals'];
  trend7d: AdminDailyTrendPoint[];
} {
  const nowDate = new Date(now);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startOf7d = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 6,
  ).getTime();

  const countSingle = (sql: string, ...args: SQLInputValue[]): number => {
    const row = db.prepare(sql).get(...args) as Row | undefined;
    return Number(row?.c ?? 0);
  };

  const sessions = countSingle('SELECT COUNT(*) AS c FROM sessions');
  const versions = countSingle('SELECT COUNT(*) AS c FROM versions');
  const runs = countSingle('SELECT COUNT(*) AS c FROM generation_runs');
  const runsToday = countSingle(
    'SELECT COUNT(*) AS c FROM generation_runs WHERE created_at >= ?',
    startOfToday,
  );
  const completedRuns = countSingle(
    "SELECT COUNT(*) AS c FROM generation_runs WHERE status = 'completed'",
  );
  const finishedRuns = countSingle(
    "SELECT COUNT(*) AS c FROM generation_runs WHERE status != 'running'",
  );
  const runSuccessRate =
    finishedRuns > 0 ? Math.round((completedRuns / finishedRuns) * 1000) / 1000 : 0;

  const activeShares = countSingle(
    "SELECT COUNT(*) AS c FROM shared_artifacts WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?)",
    now,
  );
  const reportedShares = countSingle(
    "SELECT COUNT(*) AS c FROM shared_artifacts WHERE status = 'reported'",
  );
  const shareAggRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(view_count), 0) AS total_views,
         COALESCE(SUM(fork_count), 0) AS total_forks
       FROM shared_artifacts
       WHERE status != 'deleted'`,
    )
    .get() as Row | undefined;
  const totalShareViews = Number(shareAggRow?.total_views ?? 0);
  const totalShareForks = Number(shareAggRow?.total_forks ?? 0);

  const enabledSkills = countSingle('SELECT COUNT(*) AS c FROM skills WHERE enabled = 1');
  const enabledMcpServers = countSingle('SELECT COUNT(*) AS c FROM mcp_servers WHERE enabled = 1');
  const installedPlugins = countSingle('SELECT COUNT(*) AS c FROM installed_plugins');
  const attachmentsCount = countSingle('SELECT COUNT(*) AS c FROM message_attachments');
  const totalUsers = countSingle('SELECT COUNT(*) AS c FROM users');
  const activeUsers = countSingle("SELECT COUNT(*) AS c FROM users WHERE status = 'active'");
  const bannedUsers = countSingle("SELECT COUNT(*) AS c FROM users WHERE status = 'banned'");
  const todayTokenStats = getTodayTotalTokenStats(db, formatUtcYmd(now));

  const trendMap = new Map<string, AdminDailyTrendPoint>();
  const trend7d: AdminDailyTrendPoint[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const dayMs = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate() - offset,
    ).getTime();
    const ymd = formatLocalYmd(dayMs);
    const point: AdminDailyTrendPoint = {
      date: ymd,
      runs: 0,
      shares: 0,
      shareViews: 0,
    };
    trendMap.set(ymd, point);
    trend7d.push(point);
  }

  const runRows = db
    .prepare('SELECT created_at FROM generation_runs WHERE created_at >= ?')
    .all(startOf7d) as Row[];
  for (const row of runRows) {
    const bucket = trendMap.get(formatLocalYmd(Number(row.created_at)));
    if (bucket) {
      bucket.runs += 1;
    }
  }

  const shareRows = db
    .prepare('SELECT created_at FROM shared_artifacts WHERE created_at >= ?')
    .all(startOf7d) as Row[];
  for (const row of shareRows) {
    const bucket = trendMap.get(formatLocalYmd(Number(row.created_at)));
    if (bucket) {
      bucket.shares += 1;
    }
  }

  const viewRows = db
    .prepare(
      "SELECT created_at FROM share_events WHERE event_type = 'view' AND created_at >= ?",
    )
    .all(startOf7d) as Row[];
  for (const row of viewRows) {
    const bucket = trendMap.get(formatLocalYmd(Number(row.created_at)));
    if (bucket) {
      bucket.shareViews += 1;
    }
  }

  return {
    totals: {
      sessions,
      versions,
      runs,
      runsToday,
      runSuccessRate,
      activeShares,
      reportedShares,
      totalShareViews,
      totalShareForks,
      enabledSkills,
      enabledMcpServers,
      installedPlugins,
      attachmentsCount,
      totalUsers,
      activeUsers,
      bannedUsers,
      tokensToday: todayTokenStats.totalTokens,
      cachedTokensToday: todayTokenStats.cachedTokens,
    },
    trend7d,
  };
}

// ========================= Users, User Sessions, OAuth & Email Codes =========================

function mapUserRow(row: Row): UserRecord {
  return {
    id: String(row.id),
    email: row.email == null ? null : String(row.email),
    emailVerified: Number(row.email_verified ?? 0) === 1,
    emailVerifiedAt: row.email_verified_at == null ? null : Number(row.email_verified_at),
    username: row.username == null ? null : String(row.username),
    displayName: String(row.display_name),
    bio: String(row.bio ?? ''),
    avatarPath: row.avatar_path == null ? null : String(row.avatar_path),
    avatarUrl: row.avatar_url == null ? null : String(row.avatar_url),
    passwordHash: row.password_hash == null ? null : String(row.password_hash),
    role: String(row.role) === 'admin' ? 'admin' : 'user',
    status: String(row.status) === 'banned' ? 'banned' : 'active',
    banReason: row.ban_reason == null ? null : String(row.ban_reason),
    bannedAt: row.banned_at == null ? null : Number(row.banned_at),
    lastLoginAt: row.last_login_at == null ? null : Number(row.last_login_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toAuthUser(record: UserRecord): AuthUser {
  return {
    id: record.id,
    email: record.email,
    emailVerified: record.emailVerified,
    username: record.username,
    displayName: record.displayName,
    bio: record.bio,
    avatarUrl: record.avatarUrl,
    hasPassword: Boolean(record.passwordHash),
    role: record.role,
    status: record.status,
    lastLoginAt: record.lastLoginAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function mapUserSessionRow(row: Row): UserSessionRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    tokenHash: String(row.token_hash),
    ipHash: String(row.ip_hash ?? ''),
    ipPreview: String(row.ip_preview ?? ''),
    userAgent: String(row.user_agent ?? ''),
    deviceLabel: String(row.device_label ?? ''),
    lastActiveAt: Number(row.last_active_at),
    expiresAt: Number(row.expires_at),
    createdAt: Number(row.created_at),
  };
}

function mapUserOAuthAccountRow(row: Row): UserOAuthAccountRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    provider: String(row.provider) === 'google' ? 'google' : 'github',
    providerUserId: String(row.provider_user_id),
    providerEmail: row.provider_email == null ? null : String(row.provider_email),
    providerUsername: row.provider_username == null ? null : String(row.provider_username),
    providerAvatarUrl: row.provider_avatar_url == null ? null : String(row.provider_avatar_url),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toOAuthAccountItem(record: UserOAuthAccountRecord): OAuthAccountItem {
  return {
    id: record.id,
    provider: record.provider,
    providerEmail: record.providerEmail,
    providerUsername: record.providerUsername,
    providerAvatarUrl: record.providerAvatarUrl,
    createdAt: record.createdAt,
  };
}

function mapEmailVerificationCodeRow(row: Row): EmailVerificationCodeRecord {
  return {
    id: String(row.id),
    userId: row.user_id == null ? null : String(row.user_id),
    email: String(row.email),
    purpose: String(row.purpose) === 'reset_password' ? 'reset_password' : 'verify_email',
    codeHash: String(row.code_hash),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 5),
    ipHash: String(row.ip_hash ?? ''),
    expiresAt: Number(row.expires_at),
    consumedAt: row.consumed_at == null ? null : Number(row.consumed_at),
    createdAt: Number(row.created_at),
  };
}

export function getUserById(db: DatabaseSync, id: string): UserRecord | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function getUserByEmail(db: DatabaseSync, email: string): UserRecord | null {
  const normalized = email.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1')
    .get(normalized) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function getUserByUsername(db: DatabaseSync, username: string): UserRecord | null {
  const normalized = username.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(username) = ? LIMIT 1')
    .get(normalized) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function getUserByEmailOrUsername(db: DatabaseSync, account: string): UserRecord | null {
  const normalized = account.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(email) = ? OR LOWER(username) = ? LIMIT 1')
    .get(normalized, normalized) as Row | undefined;
  return row ? mapUserRow(row) : null;
}

export function countUsers(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM users').get() as Row | undefined;
  return Number(row?.c ?? 0);
}

export function createUser(
  db: DatabaseSync,
  input: {
    id?: string;
    email?: string | null;
    emailVerified?: boolean;
    emailVerifiedAt?: number | null;
    username?: string | null;
    displayName: string;
    bio?: string;
    avatarPath?: string | null;
    avatarUrl?: string | null;
    passwordHash?: string | null;
    role?: UserRole;
    status?: UserStatus;
    lastLoginAt?: number | null;
  },
): UserRecord {
  const id = input.id ?? crypto.randomUUID();
  const now = Date.now();
  const email = input.email ? input.email.trim().toLowerCase() : null;
  const username = input.username ? input.username.trim().toLowerCase() : null;
  const emailVerified = Boolean(input.emailVerified);
  const emailVerifiedAt =
    input.emailVerifiedAt !== undefined
      ? input.emailVerifiedAt
      : emailVerified
        ? now
        : null;

  db.prepare(
    `INSERT INTO users (
      id, email, email_verified, email_verified_at, username, display_name, bio,
      avatar_path, avatar_url, password_hash, role, status, ban_reason, banned_at,
      last_login_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
  ).run(
    id,
    email,
    emailVerified ? 1 : 0,
    emailVerifiedAt,
    username,
    input.displayName.trim(),
    input.bio?.trim() ?? '',
    input.avatarPath ?? null,
    input.avatarUrl ?? null,
    input.passwordHash ?? null,
    input.role ?? 'user',
    input.status ?? 'active',
    input.lastLoginAt ?? null,
    now,
    now,
  );

  return getUserById(db, id)!;
}

export function updateUser(
  db: DatabaseSync,
  id: string,
  patch: {
    email?: string | null;
    emailVerified?: boolean;
    emailVerifiedAt?: number | null;
    username?: string | null;
    displayName?: string;
    bio?: string;
    avatarPath?: string | null;
    avatarUrl?: string | null;
    passwordHash?: string | null;
    role?: UserRole;
    status?: UserStatus;
    banReason?: string | null;
    bannedAt?: number | null;
    lastLoginAt?: number | null;
  },
): UserRecord | null {
  const existing = getUserById(db, id);
  if (!existing) {
    return null;
  }

  const now = Date.now();
  const nextEmail =
    patch.email !== undefined
      ? patch.email
        ? patch.email.trim().toLowerCase()
        : null
      : existing.email;
  const nextEmailVerified =
    patch.emailVerified !== undefined ? patch.emailVerified : existing.emailVerified;
  const nextEmailVerifiedAt =
    patch.emailVerifiedAt !== undefined
      ? patch.emailVerifiedAt
      : patch.emailVerified === true
        ? existing.emailVerifiedAt ?? now
        : patch.emailVerified === false
          ? null
          : existing.emailVerifiedAt;
  const nextUsername =
    patch.username !== undefined
      ? patch.username
        ? patch.username.trim().toLowerCase()
        : null
      : existing.username;

  db.prepare(
    `UPDATE users
     SET email = ?,
         email_verified = ?,
         email_verified_at = ?,
         username = ?,
         display_name = ?,
         bio = ?,
         avatar_path = ?,
         avatar_url = ?,
         password_hash = ?,
         role = ?,
         status = ?,
         ban_reason = ?,
         banned_at = ?,
         last_login_at = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    nextEmail,
    nextEmailVerified ? 1 : 0,
    nextEmailVerifiedAt,
    nextUsername,
    patch.displayName !== undefined ? patch.displayName.trim() : existing.displayName,
    patch.bio !== undefined ? patch.bio.trim() : existing.bio,
    patch.avatarPath !== undefined ? patch.avatarPath : existing.avatarPath,
    patch.avatarUrl !== undefined ? patch.avatarUrl : existing.avatarUrl,
    patch.passwordHash !== undefined ? patch.passwordHash : existing.passwordHash,
    patch.role ?? existing.role,
    patch.status ?? existing.status,
    patch.banReason !== undefined ? patch.banReason : existing.banReason,
    patch.bannedAt !== undefined ? patch.bannedAt : existing.bannedAt,
    patch.lastLoginAt !== undefined ? patch.lastLoginAt : existing.lastLoginAt,
    now,
    id,
  );

  return getUserById(db, id);
}

export function deleteUserById(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function touchUserLastLogin(db: DatabaseSync, id: string, now = Date.now()): void {
  db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
}

export function createUserSession(
  db: DatabaseSync,
  input: {
    userId: string;
    tokenHash: string;
    ipHash: string;
    ipPreview: string;
    userAgent: string;
    deviceLabel: string;
    expiresAt: number;
    now?: number;
  },
): UserSessionRecord {
  const id = crypto.randomUUID();
  const now = input.now ?? Date.now();
  db.prepare(
    `INSERT INTO user_sessions (
      id, user_id, token_hash, ip_hash, ip_preview, user_agent, device_label,
      last_active_at, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.userId,
    input.tokenHash,
    input.ipHash,
    input.ipPreview,
    input.userAgent,
    input.deviceLabel,
    now,
    input.expiresAt,
    now,
  );
  return {
    id,
    userId: input.userId,
    tokenHash: input.tokenHash,
    ipHash: input.ipHash,
    ipPreview: input.ipPreview,
    userAgent: input.userAgent,
    deviceLabel: input.deviceLabel,
    lastActiveAt: now,
    expiresAt: input.expiresAt,
    createdAt: now,
  };
}

export function getUserSessionWithUserByTokenHash(
  db: DatabaseSync,
  tokenHash: string,
): { session: UserSessionRecord; user: UserRecord } | null {
  const row = db
    .prepare(
      `SELECT
         s.id AS s_id,
         s.user_id AS s_user_id,
         s.token_hash AS s_token_hash,
         s.ip_hash AS s_ip_hash,
         s.ip_preview AS s_ip_preview,
         s.user_agent AS s_user_agent,
         s.device_label AS s_device_label,
         s.last_active_at AS s_last_active_at,
         s.expires_at AS s_expires_at,
         s.created_at AS s_created_at,
         u.id AS u_id,
         u.email AS u_email,
         u.email_verified AS u_email_verified,
         u.email_verified_at AS u_email_verified_at,
         u.username AS u_username,
         u.display_name AS u_display_name,
         u.bio AS u_bio,
         u.avatar_path AS u_avatar_path,
         u.avatar_url AS u_avatar_url,
         u.password_hash AS u_password_hash,
         u.role AS u_role,
         u.status AS u_status,
         u.ban_reason AS u_ban_reason,
         u.banned_at AS u_banned_at,
         u.last_login_at AS u_last_login_at,
         u.created_at AS u_created_at,
         u.updated_at AS u_updated_at
       FROM user_sessions s
       INNER JOIN users u ON s.user_id = u.id
       WHERE s.token_hash = ?
       LIMIT 1`,
    )
    .get(tokenHash) as Row | undefined;

  if (!row) {
    return null;
  }

  const session: UserSessionRecord = {
    id: String(row.s_id),
    userId: String(row.s_user_id),
    tokenHash: String(row.s_token_hash),
    ipHash: String(row.s_ip_hash ?? ''),
    ipPreview: String(row.s_ip_preview ?? ''),
    userAgent: String(row.s_user_agent ?? ''),
    deviceLabel: String(row.s_device_label ?? ''),
    lastActiveAt: Number(row.s_last_active_at),
    expiresAt: Number(row.s_expires_at),
    createdAt: Number(row.s_created_at),
  };

  const user = mapUserRow({
    id: row.u_id,
    email: row.u_email,
    email_verified: row.u_email_verified,
    email_verified_at: row.u_email_verified_at,
    username: row.u_username,
    display_name: row.u_display_name,
    bio: row.u_bio,
    avatar_path: row.u_avatar_path,
    avatar_url: row.u_avatar_url,
    password_hash: row.u_password_hash,
    role: row.u_role,
    status: row.u_status,
    ban_reason: row.u_ban_reason,
    banned_at: row.u_banned_at,
    last_login_at: row.u_last_login_at,
    created_at: row.u_created_at,
    updated_at: row.u_updated_at,
  });

  return { session, user };
}

export function getUserSessionById(db: DatabaseSync, sessionId: string): UserSessionRecord | null {
  const row = db.prepare('SELECT * FROM user_sessions WHERE id = ?').get(sessionId) as
    | Row
    | undefined;
  return row ? mapUserSessionRow(row) : null;
}

export function listUserSessionsByUserId(
  db: DatabaseSync,
  userId: string,
  now = Date.now(),
): UserSessionRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM user_sessions
       WHERE user_id = ? AND expires_at > ?
       ORDER BY last_active_at DESC, created_at DESC`,
    )
    .all(userId, now) as Row[];
  return rows.map(mapUserSessionRow);
}

export function updateUserSessionActivity(
  db: DatabaseSync,
  sessionId: string,
  lastActiveAt: number,
  expiresAt?: number,
): void {
  if (expiresAt !== undefined) {
    db.prepare('UPDATE user_sessions SET last_active_at = ?, expires_at = ? WHERE id = ?').run(
      lastActiveAt,
      expiresAt,
      sessionId,
    );
  } else {
    db.prepare('UPDATE user_sessions SET last_active_at = ? WHERE id = ?').run(
      lastActiveAt,
      sessionId,
    );
  }
}

export function deleteUserSessionById(
  db: DatabaseSync,
  sessionId: string,
  userId?: string,
): boolean {
  const res = userId
    ? db
        .prepare('DELETE FROM user_sessions WHERE id = ? AND user_id = ?')
        .run(sessionId, userId)
    : db.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId);
  return Number(res.changes) > 0;
}

export function deleteUserSessionByTokenHash(db: DatabaseSync, tokenHash: string): boolean {
  const res = db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
  return Number(res.changes) > 0;
}

export function deleteAllUserSessionsByUserId(db: DatabaseSync, userId: string): number {
  const res = db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  return Number(res.changes);
}

export function deleteOtherUserSessionsByUserId(
  db: DatabaseSync,
  userId: string,
  keepSessionId: string,
): number {
  const res = db
    .prepare('DELETE FROM user_sessions WHERE user_id = ? AND id != ?')
    .run(userId, keepSessionId);
  return Number(res.changes);
}

export function deleteExpiredUserSessions(db: DatabaseSync, now = Date.now()): number {
  const res = db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(now);
  return Number(res.changes);
}

export function getOAuthAccountByProviderUser(
  db: DatabaseSync,
  provider: OAuthProviderId,
  providerUserId: string,
): UserOAuthAccountRecord | null {
  const row = db
    .prepare(
      'SELECT * FROM user_oauth_accounts WHERE provider = ? AND provider_user_id = ? LIMIT 1',
    )
    .get(provider, providerUserId) as Row | undefined;
  return row ? mapUserOAuthAccountRow(row) : null;
}

export function getOAuthAccountByUserAndProvider(
  db: DatabaseSync,
  userId: string,
  provider: OAuthProviderId,
): UserOAuthAccountRecord | null {
  const row = db
    .prepare('SELECT * FROM user_oauth_accounts WHERE user_id = ? AND provider = ? LIMIT 1')
    .get(userId, provider) as Row | undefined;
  return row ? mapUserOAuthAccountRow(row) : null;
}

export function listOAuthAccountsByUserId(db: DatabaseSync, userId: string): OAuthAccountItem[] {
  const rows = db
    .prepare('SELECT * FROM user_oauth_accounts WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Row[];
  return rows.map((row) => toOAuthAccountItem(mapUserOAuthAccountRow(row)));
}

export function upsertOAuthAccount(
  db: DatabaseSync,
  input: {
    userId: string;
    provider: OAuthProviderId;
    providerUserId: string;
    providerEmail?: string | null;
    providerUsername?: string | null;
    providerAvatarUrl?: string | null;
  },
): UserOAuthAccountRecord {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO user_oauth_accounts (
      id, user_id, provider, provider_user_id, provider_email,
      provider_username, provider_avatar_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, provider) DO UPDATE SET
      provider_user_id = excluded.provider_user_id,
      provider_email = excluded.provider_email,
      provider_username = excluded.provider_username,
      provider_avatar_url = excluded.provider_avatar_url,
      updated_at = excluded.updated_at`,
  ).run(
    id,
    input.userId,
    input.provider,
    input.providerUserId,
    input.providerEmail ? input.providerEmail.trim().toLowerCase() : null,
    input.providerUsername ?? null,
    input.providerAvatarUrl ?? null,
    now,
    now,
  );
  return getOAuthAccountByUserAndProvider(db, input.userId, input.provider)!;
}

export function deleteOAuthAccountByUserAndProvider(
  db: DatabaseSync,
  userId: string,
  provider: OAuthProviderId,
): boolean {
  const res = db
    .prepare('DELETE FROM user_oauth_accounts WHERE user_id = ? AND provider = ?')
    .run(userId, provider);
  return Number(res.changes) > 0;
}

export function createEmailVerificationCode(
  db: DatabaseSync,
  input: {
    userId?: string | null;
    email: string;
    purpose: EmailCodePurpose;
    codeHash: string;
    maxAttempts?: number;
    ipHash: string;
    expiresAt: number;
    now?: number;
  },
): EmailVerificationCodeRecord {
  const id = crypto.randomUUID();
  const now = input.now ?? Date.now();
  const email = input.email.trim().toLowerCase();
  const maxAttempts = input.maxAttempts ?? 5;

  db.prepare(
    `INSERT INTO email_verification_codes (
      id, user_id, email, purpose, code_hash, attempts, max_attempts,
      ip_hash, expires_at, consumed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?)`,
  ).run(
    id,
    input.userId ?? null,
    email,
    input.purpose,
    input.codeHash,
    maxAttempts,
    input.ipHash,
    input.expiresAt,
    now,
  );

  return {
    id,
    userId: input.userId ?? null,
    email,
    purpose: input.purpose,
    codeHash: input.codeHash,
    attempts: 0,
    maxAttempts,
    ipHash: input.ipHash,
    expiresAt: input.expiresAt,
    consumedAt: null,
    createdAt: now,
  };
}

export function invalidatePendingEmailCodes(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
  now = Date.now(),
): number {
  const res = db
    .prepare(
      `UPDATE email_verification_codes
       SET consumed_at = ?
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL`,
    )
    .run(now, email.trim().toLowerCase(), purpose);
  return Number(res.changes);
}

export function getLatestActiveEmailCode(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
): EmailVerificationCodeRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM email_verification_codes
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(email.trim().toLowerCase(), purpose) as Row | undefined;
  return row ? mapEmailVerificationCodeRow(row) : null;
}

export function getLatestEmailCodeCreatedAt(
  db: DatabaseSync,
  email: string,
  purpose: EmailCodePurpose,
): number | null {
  const row = db
    .prepare(
      `SELECT created_at FROM email_verification_codes
       WHERE email = ? AND purpose = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get(email.trim().toLowerCase(), purpose) as Row | undefined;
  return row?.created_at != null ? Number(row.created_at) : null;
}

export function countRecentEmailCodesByEmail(
  db: DatabaseSync,
  email: string,
  sinceMs: number,
): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS c FROM email_verification_codes WHERE email = ? AND created_at >= ?',
    )
    .get(email.trim().toLowerCase(), sinceMs) as Row | undefined;
  return Number(row?.c ?? 0);
}

export function countRecentEmailCodesByIpHash(
  db: DatabaseSync,
  ipHash: string,
  sinceMs: number,
): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS c FROM email_verification_codes WHERE ip_hash = ? AND created_at >= ?',
    )
    .get(ipHash, sinceMs) as Row | undefined;
  return Number(row?.c ?? 0);
}

export function incrementEmailCodeAttempts(db: DatabaseSync, id: string): number {
  db.prepare('UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?').run(id);
  const row = db
    .prepare('SELECT attempts FROM email_verification_codes WHERE id = ?')
    .get(id) as Row | undefined;
  return Number(row?.attempts ?? 0);
}

export function consumeEmailVerificationCode(
  db: DatabaseSync,
  id: string,
  now = Date.now(),
): void {
  db.prepare('UPDATE email_verification_codes SET consumed_at = ? WHERE id = ?').run(now, id);
}

export function deleteExpiredEmailVerificationCodes(db: DatabaseSync, now = Date.now()): number {
  const res = db
    .prepare('DELETE FROM email_verification_codes WHERE expires_at <= ?')
    .run(now);
  return Number(res.changes);
}

export function migrateAnonAssetsToUserAtomic(
  db: DatabaseSync,
  anonId: string,
  userId: string,
): ClaimedAssetsSummary {
  if (!anonId || !anonId.startsWith('anon_')) {
    return { sessions: 0, shares: 0, attachments: 0 };
  }
  const targetOwnerId = buildUserOwnerId(userId);
  return withTransaction(db, () => {
    const sRes = db
      .prepare('UPDATE sessions SET owner_id = ? WHERE owner_id = ?')
      .run(targetOwnerId, anonId);
    const shRes = db
      .prepare('UPDATE shared_artifacts SET owner_id = ? WHERE owner_id = ?')
      .run(targetOwnerId, anonId);
    const aRes = db
      .prepare('UPDATE message_attachments SET owner_id = ? WHERE owner_id = ?')
      .run(targetOwnerId, anonId);

    return {
      sessions: Number(sRes.changes),
      shares: Number(shRes.changes),
      attachments: Number(aRes.changes),
    };
  });
}

export function getLegacyNullAssetsCounts(db: DatabaseSync): {
  sessionsCount: number;
  sharesCount: number;
  attachmentsCount: number;
} {
  const sRow = db
    .prepare('SELECT COUNT(*) AS c FROM sessions WHERE owner_id IS NULL')
    .get() as Row | undefined;
  const shRow = db
    .prepare(
      "SELECT COUNT(*) AS c FROM shared_artifacts WHERE owner_id IS NULL AND status != 'deleted'",
    )
    .get() as Row | undefined;
  const aRow = db
    .prepare('SELECT COUNT(*) AS c FROM message_attachments WHERE owner_id IS NULL')
    .get() as Row | undefined;

  return {
    sessionsCount: Number(sRow?.c ?? 0),
    sharesCount: Number(shRow?.c ?? 0),
    attachmentsCount: Number(aRow?.c ?? 0),
  };
}

/**
 * 在 BEGIN IMMEDIATE 写事务内原子校验权限并认领 M1 遗留的 owner_id IS NULL 资产，避免多端并发争抢。
 */
export function claimLegacyNullAssetsAtomic(
  db: DatabaseSync,
  user: UserRecord,
  options: {
    claimSessions: boolean;
    claimShares: boolean;
    claimAttachments: boolean;
  },
): ClaimedAssetsSummary {
  const targetOwnerId = buildUserOwnerId(user.id);
  return withTransaction(db, () => {
    const totalUsers = countUsers(db);
    if (user.role !== 'admin' && totalUsers > 1) {
      throw new AppError(
        403,
        'LEGACY_CLAIM_FORBIDDEN',
        '无权认领系统遗留资产：仅管理员或站点唯一注册账号可执行认领',
      );
    }

    let sessions = 0;
    let shares = 0;
    let attachments = 0;

    if (options.claimSessions) {
      const res = db
        .prepare('UPDATE sessions SET owner_id = ? WHERE owner_id IS NULL')
        .run(targetOwnerId);
      sessions = Number(res.changes);
    }
    if (options.claimShares) {
      const res = db
        .prepare(
          "UPDATE shared_artifacts SET owner_id = ? WHERE owner_id IS NULL AND status != 'deleted'",
        )
        .run(targetOwnerId);
      shares = Number(res.changes);
    }
    if (options.claimAttachments) {
      const res = db
        .prepare('UPDATE message_attachments SET owner_id = ? WHERE owner_id IS NULL')
        .run(targetOwnerId);
      attachments = Number(res.changes);
    }

    return { sessions, shares, attachments };
  });
}

export function getUserProfileStats(
  db: DatabaseSync,
  userId: string,
  now = Date.now(),
): UserProfileStats {
  const ownerId = buildUserOwnerId(userId);
  const countSingle = (sql: string, ...args: SQLInputValue[]): number => {
    const row = db.prepare(sql).get(...args) as Row | undefined;
    return Number(row?.c ?? 0);
  };

  const sessionsCount = countSingle('SELECT COUNT(*) AS c FROM sessions WHERE owner_id = ?', ownerId);
  const versionsCount = countSingle(
    `SELECT COUNT(*) AS c
     FROM versions v
     INNER JOIN sessions s ON v.session_id = s.id
     WHERE s.owner_id = ?`,
    ownerId,
  );
  const runsCount = countSingle(
    `SELECT COUNT(*) AS c
     FROM generation_runs r
     INNER JOIN sessions s ON r.session_id = s.id
     WHERE s.owner_id = ?`,
    ownerId,
  );
  const activeSharesCount = countSingle(
    `SELECT COUNT(*) AS c
     FROM shared_artifacts
     WHERE owner_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`,
    ownerId,
    now,
  );
  const shareAgg = db
    .prepare(
      `SELECT
         COALESCE(SUM(view_count), 0) AS total_views,
         COALESCE(SUM(fork_count), 0) AS total_forks
       FROM shared_artifacts
       WHERE owner_id = ? AND status != 'deleted'`,
    )
    .get(ownerId) as Row | undefined;

  return {
    sessionsCount,
    versionsCount,
    runsCount,
    activeSharesCount,
    totalShareViews: Number(shareAgg?.total_views ?? 0),
    totalShareForks: Number(shareAgg?.total_forks ?? 0),
  };
}

function hydrateAdminUserItems(
  db: DatabaseSync,
  users: UserRecord[],
  now = Date.now(),
): AdminUserItem[] {
  if (users.length === 0) {
    return [];
  }

  const userIds = users.map((u) => u.id);
  const ownerIds = users.map((u) => buildUserOwnerId(u.id));
  const userPlaceholders = userIds.map(() => '?').join(', ');
  const ownerPlaceholders = ownerIds.map(() => '?').join(', ');

  const oauthRows = db
    .prepare(
      `SELECT user_id, provider FROM user_oauth_accounts
       WHERE user_id IN (${userPlaceholders})
       ORDER BY created_at ASC`,
    )
    .all(...userIds) as Row[];
  const oauthMap = new Map<string, OAuthProviderId[]>();
  for (const row of oauthRows) {
    const uid = String(row.user_id);
    const provider: OAuthProviderId = String(row.provider) === 'google' ? 'google' : 'github';
    const list = oauthMap.get(uid);
    if (list) {
      list.push(provider);
    } else {
      oauthMap.set(uid, [provider]);
    }
  }

  const sessionRows = db
    .prepare(
      `SELECT owner_id, COUNT(*) AS c FROM sessions
       WHERE owner_id IN (${ownerPlaceholders})
       GROUP BY owner_id`,
    )
    .all(...ownerIds) as Row[];
  const sessionsCountMap = new Map<string, number>();
  for (const row of sessionRows) {
    sessionsCountMap.set(String(row.owner_id), Number(row.c ?? 0));
  }

  const shareRows = db
    .prepare(
      `SELECT owner_id, COUNT(*) AS c FROM shared_artifacts
       WHERE status != 'deleted' AND owner_id IN (${ownerPlaceholders})
       GROUP BY owner_id`,
    )
    .all(...ownerIds) as Row[];
  const sharesCountMap = new Map<string, number>();
  for (const row of shareRows) {
    sharesCountMap.set(String(row.owner_id), Number(row.c ?? 0));
  }

  const deviceRows = db
    .prepare(
      `SELECT user_id, COUNT(*) AS c FROM user_sessions
       WHERE expires_at > ? AND user_id IN (${userPlaceholders})
       GROUP BY user_id`,
    )
    .all(now, ...userIds) as Row[];
  const activeDevicesMap = new Map<string, number>();
  for (const row of deviceRows) {
    activeDevicesMap.set(String(row.user_id), Number(row.c ?? 0));
  }

  const quotaRows = db
    .prepare(
      `SELECT user_id, daily_run_limit, daily_token_limit FROM user_quotas
       WHERE user_id IN (${userPlaceholders})`,
    )
    .all(...userIds) as Row[];
  const quotaMap = new Map<
    string,
    { dailyRunLimit: number | null; dailyTokenLimit: number | null }
  >();
  for (const row of quotaRows) {
    quotaMap.set(String(row.user_id), {
      dailyRunLimit: row.daily_run_limit == null ? null : Number(row.daily_run_limit),
      dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
    });
  }

  const todayYmd = formatUtcYmd(now);
  const usageRows = db
    .prepare(
      `SELECT owner_id, run_count, byok_run_count, input_tokens, output_tokens, cached_tokens
       FROM user_daily_usage
       WHERE ymd = ? AND owner_id IN (${ownerPlaceholders})`,
    )
    .all(todayYmd, ...ownerIds) as Row[];
  const usageMap = new Map<
    string,
    { runs: number; byokRuns: number; tokens: number; cachedTokens: number }
  >();
  for (const row of usageRows) {
    usageMap.set(String(row.owner_id), {
      runs: Number(row.run_count ?? 0),
      byokRuns: Number(row.byok_run_count ?? 0),
      tokens: Number(row.input_tokens ?? 0) + Number(row.output_tokens ?? 0),
      cachedTokens: Number(row.cached_tokens ?? 0),
    });
  }

  return users.map((u) => {
    const ownerId = buildUserOwnerId(u.id);
    const quota = quotaMap.get(u.id);
    const usage = usageMap.get(ownerId);
    return {
      id: u.id,
      email: u.email,
      emailVerified: u.emailVerified,
      username: u.username,
      displayName: u.displayName,
      avatarUrl: u.avatarUrl,
      role: u.role,
      status: u.status,
      banReason: u.banReason,
      bannedAt: u.bannedAt,
      hasPassword: Boolean(u.passwordHash),
      oauthProviders: oauthMap.get(u.id) ?? [],
      sessionsCount: sessionsCountMap.get(ownerId) ?? 0,
      sharesCount: sharesCountMap.get(ownerId) ?? 0,
      activeDevicesCount: activeDevicesMap.get(u.id) ?? 0,
      lastLoginAt: u.lastLoginAt,
      dailyRunLimitOverride: quota?.dailyRunLimit ?? null,
      dailyTokenLimitOverride: quota?.dailyTokenLimit ?? null,
      todayRuns: usage?.runs ?? 0,
      todayByokRuns: usage?.byokRuns ?? 0,
      todayTokens: usage?.tokens ?? 0,
      todayCachedTokens: usage?.cachedTokens ?? 0,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    };
  });
}

export function getAdminUserItemById(db: DatabaseSync, userId: string): AdminUserItem | null {
  const user = getUserById(db, userId);
  if (!user) {
    return null;
  }
  return hydrateAdminUserItems(db, [user])[0] ?? null;
}

export function listAdminUsersPaginated(
  db: DatabaseSync,
  filter: {
    status?: UserStatus;
    role?: UserRole;
    q?: string;
    page: number;
    pageSize: number;
  },
): AdminPaginatedResponse<AdminUserItem> {
  const whereParts: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.status) {
    whereParts.push('status = ?');
    params.push(filter.status);
  }
  if (filter.role) {
    whereParts.push('role = ?');
    params.push(filter.role);
  }
  const q = filter.q?.trim().toLowerCase();
  if (q) {
    whereParts.push(
      "(LOWER(COALESCE(email, '')) LIKE ? OR LOWER(COALESCE(username, '')) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(id) LIKE ?)",
    );
    const pattern = `%${q}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM users ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT * FROM users
       ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  const users = rows.map(mapUserRow);
  return {
    items: hydrateAdminUserItems(db, users),
    total,
    page: filter.page,
    pageSize: filter.pageSize,
  };
}

export function adminUpdateUserAtomic(
  db: DatabaseSync,
  userId: string,
  patch: {
    status?: UserStatus;
    banReason?: string | null;
    role?: UserRole;
    emailVerified?: boolean;
  },
): {
  before: UserRecord;
  after: UserRecord;
  revokedSessions: number;
  revokedTokenHashes: string[];
} | null {
  return withTransaction(db, () => {
    const existing = getUserById(db, userId);
    if (!existing) {
      return null;
    }

    const now = Date.now();
    const nextStatus = patch.status ?? existing.status;
    let nextBanReason = existing.banReason;
    let nextBannedAt = existing.bannedAt;
    let revokedSessions = 0;
    let revokedTokenHashes: string[] = [];

    if (nextStatus === 'banned') {
      if (patch.banReason !== undefined) {
        nextBanReason = patch.banReason ? patch.banReason.trim() || null : null;
      }
      nextBannedAt = existing.status === 'banned' && existing.bannedAt ? existing.bannedAt : now;
      const hashRows = db
        .prepare('SELECT token_hash FROM user_sessions WHERE user_id = ?')
        .all(userId) as Array<{ token_hash?: string }>;
      revokedTokenHashes = hashRows
        .map((r) => (typeof r.token_hash === 'string' ? r.token_hash : ''))
        .filter(Boolean);
      revokedSessions = deleteAllUserSessionsByUserId(db, userId);
    } else if (patch.status === 'active') {
      nextBanReason = null;
      nextBannedAt = null;
    } else if (patch.banReason !== undefined) {
      nextBanReason = patch.banReason ? patch.banReason.trim() || null : null;
    }

    const updated = updateUser(db, userId, {
      status: nextStatus,
      banReason: nextBanReason,
      bannedAt: nextBannedAt,
      role: patch.role,
      emailVerified: patch.emailVerified,
    })!;

    return {
      before: existing,
      after: updated,
      revokedSessions,
      revokedTokenHashes,
    };
  });
}

// ========================= Quotas, Daily Usage, BYOK & Public Showcase =========================

export function formatUtcYmd(timestampMs = Date.now()): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

function mapUserQuotaRow(row: Row): UserQuotaRecord {
  return {
    userId: String(row.user_id),
    dailyRunLimit: row.daily_run_limit == null ? null : Number(row.daily_run_limit),
    dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit),
    note: String(row.note ?? ''),
    updatedAt: Number(row.updated_at),
  };
}

function mapUserDailyUsageRow(row: Row): UserDailyUsageRecord {
  return {
    ownerId: String(row.owner_id),
    ymd: String(row.ymd),
    runCount: Number(row.run_count ?? 0),
    byokRunCount: Number(row.byok_run_count ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cachedTokens: Number(row.cached_tokens ?? 0),
    updatedAt: Number(row.updated_at),
  };
}

function mapUserByokPrefRow(row: Row): UserByokPrefRow {
  return {
    ownerId: String(row.owner_id),
    usePersonalKey: Number(row.use_personal_key ?? 0) === 1,
    activeProviderId: row.active_provider_id == null ? null : String(row.active_provider_id),
    updatedAt: Number(row.updated_at),
  };
}

function mapUserProviderConfigRow(row: Row): UserProviderConfigRow {
  return {
    ownerId: String(row.owner_id),
    providerId: String(row.provider_id),
    enabled: Number(row.enabled ?? 0) === 1,
    isActive: Number(row.is_active ?? 0) === 1,
    configJson: String(row.config_json ?? '{}'),
    encryptedSecrets: String(row.encrypted_secrets ?? ''),
    updatedAt: Number(row.updated_at),
  };
}

export function getUserQuotaOverride(
  db: DatabaseSync,
  userId: string,
): UserQuotaRecord | null {
  const row = db.prepare('SELECT * FROM user_quotas WHERE user_id = ?').get(userId) as
    | Row
    | undefined;
  return row ? mapUserQuotaRow(row) : null;
}

export function upsertUserQuotaOverride(
  db: DatabaseSync,
  input: {
    userId: string;
    dailyRunLimit?: number | null;
    dailyTokenLimit?: number | null;
    note?: string;
  },
): UserQuotaRecord {
  const existing = getUserQuotaOverride(db, input.userId);
  const nextDailyRunLimit =
    input.dailyRunLimit !== undefined ? input.dailyRunLimit : (existing?.dailyRunLimit ?? null);
  const nextDailyTokenLimit =
    input.dailyTokenLimit !== undefined
      ? input.dailyTokenLimit
      : (existing?.dailyTokenLimit ?? null);
  const nextNote = input.note !== undefined ? input.note.trim() : (existing?.note ?? '');
  const now = Date.now();

  db.prepare(
    `INSERT INTO user_quotas (user_id, daily_run_limit, daily_token_limit, note, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       daily_run_limit = excluded.daily_run_limit,
       daily_token_limit = excluded.daily_token_limit,
       note = excluded.note,
       updated_at = excluded.updated_at`,
  ).run(input.userId, nextDailyRunLimit, nextDailyTokenLimit, nextNote, now);

  return getUserQuotaOverride(db, input.userId)!;
}

export function getDailyUsage(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
): UserDailyUsageRecord | null {
  const row = db
    .prepare('SELECT * FROM user_daily_usage WHERE owner_id = ? AND ymd = ?')
    .get(ownerId, ymd) as Row | undefined;
  return row ? mapUserDailyUsageRow(row) : null;
}

/**
 * 单条 SQLite UPSERT 原子递增当日运行计数，兼容外部 BEGIN IMMEDIATE 事务（不嵌套事务）。
 */
export function incrementDailyRunAtomic(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
  isByok = false,
): UserDailyUsageRecord {
  const now = Date.now();
  const runDelta = isByok ? 0 : 1;
  const byokDelta = isByok ? 1 : 0;

  db.prepare(
    `INSERT INTO user_daily_usage (
      owner_id, ymd, run_count, byok_run_count, input_tokens, output_tokens, cached_tokens, updated_at
    ) VALUES (?, ?, ?, ?, 0, 0, 0, ?)
    ON CONFLICT(owner_id, ymd) DO UPDATE SET
      run_count = run_count + excluded.run_count,
      byok_run_count = byok_run_count + excluded.byok_run_count,
      updated_at = excluded.updated_at`,
  ).run(ownerId, ymd, runDelta, byokDelta, now);

  return getDailyUsage(db, ownerId, ymd)!;
}

export function decrementDailyRunAtomic(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
  isByok = false,
): UserDailyUsageRecord | null {
  const now = Date.now();
  const runDelta = isByok ? 0 : 1;
  const byokDelta = isByok ? 1 : 0;

  db.prepare(
    `UPDATE user_daily_usage
     SET run_count = MAX(0, run_count - ?),
         byok_run_count = MAX(0, byok_run_count - ?),
         updated_at = ?
     WHERE owner_id = ? AND ymd = ?`,
  ).run(runDelta, byokDelta, now, ownerId, ymd);

  return getDailyUsage(db, ownerId, ymd);
}

export function addDailyTokenUsage(
  db: DatabaseSync,
  ownerId: string,
  ymd: string,
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
  },
): UserDailyUsageRecord {
  const now = Date.now();
  const inputTokens = Math.max(0, Math.round(Number(usage.inputTokens) || 0));
  const outputTokens = Math.max(0, Math.round(Number(usage.outputTokens) || 0));
  const cachedTokens = Math.max(0, Math.round(Number(usage.cachedTokens) || 0));

  db.prepare(
    `INSERT INTO user_daily_usage (
      owner_id, ymd, run_count, byok_run_count, input_tokens, output_tokens, cached_tokens, updated_at
    ) VALUES (?, ?, 0, 0, ?, ?, ?, ?)
    ON CONFLICT(owner_id, ymd) DO UPDATE SET
      input_tokens = input_tokens + excluded.input_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      cached_tokens = cached_tokens + excluded.cached_tokens,
      updated_at = excluded.updated_at`,
  ).run(ownerId, ymd, inputTokens, outputTokens, cachedTokens, now);

  return getDailyUsage(db, ownerId, ymd)!;
}

export function getTodayTotalTokenStats(
  db: DatabaseSync,
  ymd = formatUtcYmd(),
): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
  runs: number;
  byokRuns: number;
} {
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
         COALESCE(SUM(run_count), 0) AS run_count,
         COALESCE(SUM(byok_run_count), 0) AS byok_run_count
       FROM user_daily_usage
       WHERE ymd = ? AND owner_id NOT LIKE 'guest_ip:%'`,
    )
    .get(ymd) as Row | undefined;

  const inputTokens = Number(row?.input_tokens ?? 0);
  const outputTokens = Number(row?.output_tokens ?? 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: Number(row?.cached_tokens ?? 0),
    runs: Number(row?.run_count ?? 0),
    byokRuns: Number(row?.byok_run_count ?? 0),
  };
}

export function getUserByokPref(db: DatabaseSync, ownerId: string): UserByokPrefRow | null {
  const row = db
    .prepare('SELECT * FROM user_byok_prefs WHERE owner_id = ?')
    .get(ownerId) as Row | undefined;
  return row ? mapUserByokPrefRow(row) : null;
}

export function upsertUserByokPref(
  db: DatabaseSync,
  input: {
    ownerId: string;
    usePersonalKey?: boolean;
    activeProviderId?: string | null;
  },
): UserByokPrefRow {
  const existing = getUserByokPref(db, input.ownerId);
  const nextUsePersonalKey =
    input.usePersonalKey !== undefined
      ? input.usePersonalKey
      : (existing?.usePersonalKey ?? false);
  const nextActiveProviderId =
    input.activeProviderId !== undefined
      ? input.activeProviderId
      : (existing?.activeProviderId ?? null);
  const now = Date.now();

  db.prepare(
    `INSERT INTO user_byok_prefs (owner_id, use_personal_key, active_provider_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET
       use_personal_key = excluded.use_personal_key,
       active_provider_id = excluded.active_provider_id,
       updated_at = excluded.updated_at`,
  ).run(input.ownerId, nextUsePersonalKey ? 1 : 0, nextActiveProviderId, now);

  return getUserByokPref(db, input.ownerId)!;
}

export function listUserProviderConfigRows(
  db: DatabaseSync,
  ownerId: string,
): UserProviderConfigRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM user_provider_configs
       WHERE owner_id = ?
       ORDER BY is_active DESC, updated_at DESC, provider_id ASC`,
    )
    .all(ownerId) as Row[];
  return rows.map(mapUserProviderConfigRow);
}

export function getUserProviderConfigRow(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
): UserProviderConfigRow | null {
  const row = db
    .prepare('SELECT * FROM user_provider_configs WHERE owner_id = ? AND provider_id = ?')
    .get(ownerId, providerId) as Row | undefined;
  return row ? mapUserProviderConfigRow(row) : null;
}

export function upsertUserProviderConfigAtomic(
  db: DatabaseSync,
  input: {
    ownerId: string;
    providerId: string;
    enabled?: boolean;
    configJson: string;
    encryptedSecrets: string;
    setActive?: boolean;
  },
): UserProviderConfigRow {
  return withTransaction(db, () => {
    const now = Date.now();
    const existing = getUserProviderConfigRow(db, input.ownerId, input.providerId);
    const shouldBeEnabled =
      input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing?.enabled ? 1 : 1;
    const shouldBeActive = input.setActive ? 1 : existing?.isActive ? 1 : 0;

    if (input.setActive) {
      db.prepare('UPDATE user_provider_configs SET is_active = 0 WHERE owner_id = ?').run(
        input.ownerId,
      );
    }

    db.prepare(
      `INSERT INTO user_provider_configs (
        owner_id, provider_id, enabled, is_active, config_json, encrypted_secrets, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, provider_id) DO UPDATE SET
        enabled = excluded.enabled,
        is_active = excluded.is_active,
        config_json = excluded.config_json,
        encrypted_secrets = excluded.encrypted_secrets,
        updated_at = excluded.updated_at`,
    ).run(
      input.ownerId,
      input.providerId,
      shouldBeEnabled,
      shouldBeActive,
      input.configJson,
      input.encryptedSecrets,
      now,
    );

    return getUserProviderConfigRow(db, input.ownerId, input.providerId)!;
  });
}

export function deleteUserProviderConfigRow(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
): boolean {
  const res = db
    .prepare('DELETE FROM user_provider_configs WHERE owner_id = ? AND provider_id = ?')
    .run(ownerId, providerId);
  return Number(res.changes) > 0;
}

export function listPublicShowcaseShares(
  db: DatabaseSync,
  limit = 6,
  now = Date.now(),
  actorKey?: string,
): PublicShowcaseResponse {
  const safeLimit = Math.max(1, Math.min(24, Math.floor(Number(limit) || 6)));
  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM shared_artifacts
       WHERE status = 'active'
         AND password_hash IS NULL
         AND (expires_at IS NULL OR expires_at > ?)`,
    )
    .get(now) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const rows = db
    .prepare(
      `SELECT
         sa.id,
         sa.slug,
         sa.title,
         sa.description,
         sa.frontend_stack,
         sa.backend_stack,
         sa.featured,
         sa.view_count,
         sa.fork_count,
         sa.like_count,
         sa.explore_category,
         sa.explore_tags_json,
         sa.allow_fork,
         sa.allow_code_view,
         sa.created_at,
         sa.updated_at,
         u.display_name AS author_name
       FROM shared_artifacts sa
       LEFT JOIN users u ON sa.owner_id = ('usr_' || u.id)
       WHERE sa.status = 'active'
         AND sa.password_hash IS NULL
         AND (sa.expires_at IS NULL OR sa.expires_at > ?)
       ORDER BY sa.featured DESC, (sa.explore_status = 'approved') DESC, sa.like_count DESC, sa.fork_count DESC, sa.view_count DESC, sa.updated_at DESC
       LIMIT ?`,
    )
    .all(now, safeLimit) as Row[];

  const likedIds = actorKey ? getActorLikedShareIds(db, actorKey, rows.map((r) => String(r.id))) : new Set<string>();

  const items: PublicShowcaseItem[] = rows.map((row) => ({
    slug: String(row.slug),
    title: String(row.title),
    description: String(row.description ?? ''),
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    featured: Number(row.featured ?? 0) === 1,
    viewCount: Number(row.view_count ?? 0),
    forkCount: Number(row.fork_count ?? 0),
    likeCount: Number(row.like_count ?? 0),
    ...(actorKey ? { likedByMe: likedIds.has(String(row.id)) } : {}),
    exploreCategory: normalizeExploreCategory(row.explore_category),
    exploreTags: normalizeExploreTags(row.explore_tags_json),
    allowFork: Number(row.allow_fork ?? 0) === 1,
    allowCodeView: Number(row.allow_code_view ?? 0) === 1,
    authorName: row.author_name == null ? null : String(row.author_name),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }));

  return { items, total };
}

export interface SessionContextSummaryRow {
  summary: string;
  compactedCount: number;
  updatedAt: number | null;
}

export function getSessionContextSummary(
  db: DatabaseSync,
  sessionId: string,
): SessionContextSummaryRow {
  const row = db
    .prepare(
      'SELECT context_summary, context_compacted_count, context_summary_updated_at FROM sessions WHERE id = ?',
    )
    .get(sessionId) as Row | undefined;
  return {
    summary: row ? String(row.context_summary ?? '') : '',
    compactedCount: row ? Number(row.context_compacted_count ?? 0) : 0,
    updatedAt: row && row.context_summary_updated_at != null ? Number(row.context_summary_updated_at) : null,
  };
}

export function updateSessionContextSummary(
  db: DatabaseSync,
  sessionId: string,
  summary: string,
  compactedCount: number,
  updatedAt = Date.now(),
): void {
  db.prepare(
    `UPDATE sessions
     SET context_summary = ?, context_compacted_count = ?, context_summary_updated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(summary, Math.max(0, Math.floor(compactedCount)), updatedAt, updatedAt, sessionId);
}

export function insertSystemMessage(
  db: DatabaseSync,
  sessionId: string,
  content: string,
  baseVersionId: string | null = null,
  resultVersionId: string | null = null,
): Message {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO messages (
      id, session_id, role, content, base_version_id, result_version_id,
      run_id, status, error_message, token_usage, created_at
    ) VALUES (?, ?, 'system', ?, ?, ?, NULL, 'completed', NULL, NULL, ?)`,
  ).run(id, sessionId, content, baseVersionId, resultVersionId, now);
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row;
  return mapMessageRow(row);
}

export function hasActorLikedShare(
  db: DatabaseSync,
  shareId: string,
  actorKey: string,
): boolean {
  const row = db
    .prepare('SELECT 1 AS ok FROM share_likes WHERE share_id = ? AND actor_key = ? LIMIT 1')
    .get(shareId, actorKey) as Row | undefined;
  return Boolean(row);
}

function getActorLikedShareIds(
  db: DatabaseSync,
  actorKey: string,
  shareIds: string[],
): Set<string> {
  const result = new Set<string>();
  if (!actorKey || shareIds.length === 0) {
    return result;
  }
  const placeholders = shareIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT share_id FROM share_likes WHERE actor_key = ? AND share_id IN (${placeholders})`)
    .all(actorKey, ...shareIds) as Row[];
  for (const r of rows) {
    result.add(String(r.share_id));
  }
  return result;
}

export function toggleShareLikeAtomic(
  db: DatabaseSync,
  shareId: string,
  actorKey: string,
): { liked: boolean; likeCount: number } {
  return withTransaction(db, () => {
    const existing = db
      .prepare('SELECT 1 AS ok FROM share_likes WHERE share_id = ? AND actor_key = ?')
      .get(shareId, actorKey) as Row | undefined;
    let liked: boolean;
    if (existing) {
      db.prepare('DELETE FROM share_likes WHERE share_id = ? AND actor_key = ?').run(
        shareId,
        actorKey,
      );
      db.prepare(
        'UPDATE shared_artifacts SET like_count = MAX(0, like_count - 1) WHERE id = ?',
      ).run(shareId);
      liked = false;
    } else {
      db.prepare(
        'INSERT INTO share_likes (share_id, actor_key, created_at) VALUES (?, ?, ?)',
      ).run(shareId, actorKey, Date.now());
      db.prepare('UPDATE shared_artifacts SET like_count = like_count + 1 WHERE id = ?').run(
        shareId,
      );
      liked = true;
    }
    const row = db
      .prepare('SELECT like_count FROM shared_artifacts WHERE id = ?')
      .get(shareId) as Row | undefined;
    return {
      liked,
      likeCount: Number(row?.like_count ?? 0),
    };
  });
}

export function listPublicExploreShares(
  db: DatabaseSync,
  filter: {
    q?: string;
    category?: string;
    stack?: string;
    sort?: 'featured' | 'popular' | 'newest';
    page: number;
    pageSize: number;
    actorKey?: string;
    now?: number;
  },
): PublicExploreResponse {
  const now = filter.now ?? Date.now();
  const baseWhere =
    "sa.status = 'active' AND sa.password_hash IS NULL AND (sa.expires_at IS NULL OR sa.expires_at > ?) AND sa.explore_status = 'approved'";

  const catCountRows = db
    .prepare(
      `SELECT sa.explore_category AS category, COUNT(*) AS c
       FROM shared_artifacts sa
       WHERE ${baseWhere}
       GROUP BY sa.explore_category`,
    )
    .all(now) as Row[];
  const catCountMap = new Map<ExploreCategory, number>();
  for (const r of catCountRows) {
    const cat = normalizeExploreCategory(r.category);
    catCountMap.set(cat, (catCountMap.get(cat) ?? 0) + Number(r.c ?? 0));
  }
  const categories = (Object.keys(EXPLORE_CATEGORY_LABELS) as ExploreCategory[]).map((id) => ({
    id,
    label: EXPLORE_CATEGORY_LABELS[id],
    count: catCountMap.get(id) ?? 0,
  }));

  const whereParts: string[] = [baseWhere];
  const params: SQLInputValue[] = [now];

  if (filter.category && VALID_EXPLORE_CATEGORIES.has(filter.category as ExploreCategory)) {
    whereParts.push('sa.explore_category = ?');
    params.push(filter.category);
  }

  if (filter.stack && ['react-ts', 'react-js', 'vue-ts', 'html'].includes(filter.stack)) {
    whereParts.push('sa.frontend_stack = ?');
    params.push(filter.stack);
  }

  const q = filter.q?.trim().toLowerCase();
  if (q) {
    const escapedQ = q.replace(/[\\%_]/g, '\\$&');
    whereParts.push(
      "(LOWER(sa.title) LIKE ? ESCAPE '\\' OR LOWER(sa.description) LIKE ? ESCAPE '\\' OR LOWER(sa.explore_tags_json) LIKE ? ESCAPE '\\' OR LOWER(sa.slug) LIKE ? ESCAPE '\\')",
    );
    const pat = `%${escapedQ}%`;
    params.push(pat, pat, pat, pat);
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM shared_artifacts sa ${whereSql}`)
    .get(...params) as Row | undefined;
  const total = Number(totalRow?.total ?? 0);

  const orderBy =
    filter.sort === 'newest'
      ? 'sa.created_at DESC, sa.updated_at DESC'
      : filter.sort === 'popular'
        ? '(sa.fork_count * 3 + sa.like_count * 2 + sa.view_count) DESC, sa.updated_at DESC'
        : 'sa.featured DESC, sa.like_count DESC, sa.fork_count DESC, sa.updated_at DESC';

  const offset = (filter.page - 1) * filter.pageSize;
  const rows = db
    .prepare(
      `SELECT
         sa.id,
         sa.slug,
         sa.title,
         sa.description,
         sa.frontend_stack,
         sa.backend_stack,
         sa.featured,
         sa.view_count,
         sa.fork_count,
         sa.like_count,
         sa.explore_category,
         sa.explore_tags_json,
         sa.allow_fork,
         sa.allow_code_view,
         sa.created_at,
         sa.updated_at,
         u.display_name AS author_name
       FROM shared_artifacts sa
       LEFT JOIN users u ON sa.owner_id = ('usr_' || u.id)
       ${whereSql}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, filter.pageSize, offset) as Row[];

  const likedIds = filter.actorKey
    ? getActorLikedShareIds(
        db,
        filter.actorKey,
        rows.map((r) => String(r.id)),
      )
    : new Set<string>();

  const items: PublicShowcaseItem[] = rows.map((row) => ({
    slug: String(row.slug),
    title: String(row.title),
    description: String(row.description ?? ''),
    frontendStack: String(row.frontend_stack) as FrontendStack,
    backendStack: String(row.backend_stack) as BackendStack,
    featured: Number(row.featured ?? 0) === 1,
    viewCount: Number(row.view_count ?? 0),
    forkCount: Number(row.fork_count ?? 0),
    likeCount: Number(row.like_count ?? 0),
    ...(filter.actorKey ? { likedByMe: likedIds.has(String(row.id)) } : {}),
    exploreCategory: normalizeExploreCategory(row.explore_category),
    exploreTags: normalizeExploreTags(row.explore_tags_json),
    allowFork: Number(row.allow_fork ?? 0) === 1,
    allowCodeView: Number(row.allow_code_view ?? 0) === 1,
    authorName: row.author_name == null ? null : String(row.author_name),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }));

  return {
    items,
    total,
    page: filter.page,
    pageSize: filter.pageSize,
    categories,
  };
}
