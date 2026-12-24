import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  getLanguageFromPath,
  type AdminShareItem,
  type AgentRunCheckpoint,
  type AgentRunCheckpointSummary,
  type AgentStopReason,
  type AgentTaskItem,
  type AgentTaskStatus,
  type AgentToolSource,
  type AskUserQuestionItem,
  type AskUserQuestionOption,
  type AttachmentKind,
  type BackendStack,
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
  type MessageRole,
  type MessageStatus,
  type OAuthAccountItem,
  type PausedQuestionPayload,
  type PluginKind,
  type PluginManifest,
  type PluginPermission,
  type PluginRuntimeToolSummary,
  type PluginSourceType,
  type ProviderApiFormat,
  type PublicShareFile,
  type PublicShareMeta,
  type Session,
  type SessionSummary,
  type SharedArtifact,
  type ShareStatus,
  type SkillFileEntry,
  type SkillFileKind,
  type SkillItem,
  type TokenUsage,
  type UserRole,
  type UserStatus,
  type Version,
  type VersionFile,
  type VersionSource,
} from '@snapbuild/shared';
import { decryptSecrets, maskSecret } from '../../security/keyVault.js';
import { getShareStaticPreviewUrl } from '../../utils/sharePaths.js';

export type Row = Record<string, unknown>;

export interface ProviderConfigRow {
  providerId: string;
  enabled: boolean;
  isActive: boolean;
  configJson: string;
  encryptedSecrets: string;
  isCustom: boolean;
  apiFormat: ProviderApiFormat | null;
  displayName: string | null;
  description: string | null;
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
export function shouldUseStrictOwnerMatch(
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

export function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mapSessionRow(row: Row): Session {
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

export function mapSessionSummaryRow(row: Row): SessionSummary {
  return {
    ...mapSessionRow(row),
    activeVersionNumber:
      row.active_version_number == null ? null : Number(row.active_version_number),
  };
}

export function mapVersionRow(row: Row): Version {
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

export function mapVersionFileRow(row: Row): VersionFile {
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

export function mapMessageRow(row: Row): Message {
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

function parseProviderApiFormat(raw: unknown): ProviderApiFormat | null {
  if (raw === 'openai' || raw === 'anthropic' || raw === 'gemini') {
    return raw;
  }
  return null;
}

export function mapProviderConfigRow(row: Row): ProviderConfigRow {
  return {
    providerId: String(row.provider_id),
    enabled: row.enabled === undefined || row.enabled === null ? true : Number(row.enabled) !== 0,
    isActive: Number(row.is_active) === 1,
    configJson: String(row.config_json ?? '{}'),
    encryptedSecrets: String(row.encrypted_secrets ?? ''),
    isCustom: Number(row.is_custom ?? 0) === 1,
    apiFormat: parseProviderApiFormat(row.api_format),
    displayName: row.display_name == null ? null : String(row.display_name),
    description: row.description == null ? null : String(row.description),
    updatedAt: Number(row.updated_at),
  };
}

export const MAX_CONTINUATION_DEPTH = 5;
export const MAX_CHECKPOINT_JSON_BYTES = 16 * 1024;

const VALID_STOP_REASONS = new Set<AgentStopReason>([
  'completed',
  'awaiting_question',
  'max_steps',
  'max_duration',
  'stuck_loop',
  'verify_failed',
  'quota_exhausted',
  'server_restarted',
  'aborted',
  'error',
]);

function normalizePausedQuestion(raw: unknown): PausedQuestionPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const questionId = typeof obj.questionId === 'string' ? obj.questionId.trim().slice(0, 80) : '';
  if (!questionId || !Array.isArray(obj.questions)) {
    return null;
  }
  const questions: AskUserQuestionItem[] = [];
  for (const item of obj.questions) {
    if (questions.length >= 4) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const qObj = item as Record<string, unknown>;
    const id = typeof qObj.id === 'string' ? qObj.id.trim().slice(0, 48) : '';
    const header = typeof qObj.header === 'string' ? qObj.header.trim().slice(0, 48) : '';
    const question = typeof qObj.question === 'string' ? qObj.question.trim().slice(0, 320) : '';
    const selectionMode = qObj.selectionMode === 'multi' ? 'multi' : 'single';
    if (!id || !question || !Array.isArray(qObj.options)) continue;
    const options: AskUserQuestionOption[] = [];
    for (const opt of qObj.options) {
      if (options.length >= 6) break;
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
      const oObj = opt as Record<string, unknown>;
      const label = typeof oObj.label === 'string' ? oObj.label.trim().slice(0, 100) : '';
      if (!label) continue;
      const description =
        typeof oObj.description === 'string' && oObj.description.trim()
          ? oObj.description.trim().slice(0, 180)
          : undefined;
      options.push({
        label,
        ...(description ? { description } : {}),
        ...(oObj.recommended === true ? { recommended: true } : {}),
      });
    }
    if (options.length < 2) continue;
    questions.push({
      id,
      header: header || `问题 ${questions.length + 1}`,
      question,
      selectionMode,
      options,
      ...(qObj.allowCustomText === false ? { allowCustomText: false } : { allowCustomText: true }),
    });
  }
  if (questions.length === 0) {
    return null;
  }
  const title =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 80) : undefined;
  const createdAt =
    typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
      ? Math.floor(obj.createdAt)
      : Date.now();
  return {
    questionId,
    ...(title ? { title } : {}),
    questions,
    createdAt,
  };
}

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

export function parseCheckpointJson(raw: unknown): AgentRunCheckpoint | null {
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
  const pausedQuestion = normalizePausedQuestion(obj.pausedQuestion);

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
    ...(pausedQuestion ? { pausedQuestion } : {}),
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
    ...(cp.pausedQuestion ? { pausedQuestion: cp.pausedQuestion } : {}),
  };
}

/**
 * 将结构化断点裁剪并序列化为严格 <= 16KB（UTF-8 字节）的合法 JSON 字符串。
 */
export function serializeCheckpointBounded(
  cp: AgentRunCheckpoint,
  maxBytes = MAX_CHECKPOINT_JSON_BYTES,
): string {
  const pausedQuestion = normalizePausedQuestion(cp.pausedQuestion);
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
    ...(pausedQuestion ? { pausedQuestion } : {}),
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
    ...(clone.pausedQuestion ? { pausedQuestion: clone.pausedQuestion } : {}),
  } satisfies AgentRunCheckpoint);
}

export function resolveStopReason(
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

export function mapGenerationRunRow(row: Row): GenerationRun {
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

export function mapGenerationStepRow(row: Row): GenerationStep {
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

export function mapSkillRecordRow(row: Row): SkillRecord {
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
    ownerId: row.owner_id == null ? null : String(row.owner_id),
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

export function mapMcpServerRecordRow(row: Row): McpServerRecord {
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
    ownerId: row.owner_id == null ? null : String(row.owner_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toMcpServerItem(record: McpServerRecord): McpServerItem {
  const { encryptedSecrets: _encryptedSecrets, ...item } = record;
  return item;
}

export function mapInstalledPluginRecordRow(row: Row): InstalledPluginRecord {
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

export function mapCustomTemplateRow(row: Row): CustomTemplateItem {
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

export const EXPLORE_CATEGORY_LABELS: Record<ExploreCategory, string> = {
  landing: '落地页',
  dashboard: '数据看板',
  saas: 'SaaS',
  tool: '效率工具',
  ai: 'AI 应用',
  ecommerce: '电商',
  other: '其他',
};

export const VALID_EXPLORE_CATEGORIES = new Set<ExploreCategory>([
  'landing',
  'dashboard',
  'saas',
  'tool',
  'ai',
  'ecommerce',
  'other',
]);

export function normalizeExploreReviewStatus(raw: unknown): ExploreReviewStatus {
  const val = String(raw ?? 'none');
  if (val === 'pending' || val === 'approved' || val === 'rejected') {
    return val;
  }
  return 'none';
}

export function normalizeExploreCategory(raw: unknown): ExploreCategory {
  const val = String(raw ?? 'other') as ExploreCategory;
  return VALID_EXPLORE_CATEGORIES.has(val) ? val : 'other';
}

export function normalizeExploreTags(raw: unknown): string[] {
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

export function mapShareRow(row: Row): ShareRecord {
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
  return {
    ...pub,
    staticPreviewUrl: getShareStaticPreviewUrl(record.slug),
  };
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
    staticPreviewUrl: getShareStaticPreviewUrl(record.slug),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}


export function formatUtcYmd(timestampMs = Date.now()): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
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
