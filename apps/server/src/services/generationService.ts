import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  getDefaultEntryFile,
  type AgentMode,
  type AgentPlanSummary,
  type AgentRunCheckpoint,
  type AgentRunCheckpointSummary,
  type AgentStopReason,
  type BackendStack,
  type ContinueRunRequest,
  type FrontendStack,
  type GenerateRequest,
  type GenerateSSEEvent,
  type GenerationRunStatus,
  type PausedQuestionPayload,
  type RunModelRoutingSummary,
  type Session,
  type StepMediaPreviewItem,
  type TokenUsage,
  type Version,
  type VersionFile,
  type VisualInspectAnchor,
} from '@snapbuild/shared';
import { approvalCoordinator } from '../agent/approvalCoordinator.js';
import {
  DEFAULT_QUESTION_TIMEOUT_SEC,
  formatQuestionAnswersForLlm,
  normalizeSubmittedQuestionAnswers,
  questionCoordinator,
} from '../agent/questionCoordinator.js';
import {
  readScriptCodePreview,
  validateSkillScriptArgs,
} from '../agent/skillScriptRunner.js';
import {
  PLAN_MODE_READONLY_TOOLS,
  SUBMIT_PLAN_TOOL,
  executeAgentTool,
  getBuiltinAgentTools,
  getPlanModeTools,
  getToolSource,
  normalizeAskUserQuestions,
  sanitizeArgsPreview,
  type AgentToolExecutionResult,
} from '../agent/tools.js';
import {
  ToolCallStreamTracker,
  type StreamedFileRecord,
} from '../agent/toolCallStreamTracker.js';
import { VirtualWorkspace } from '../agent/virtualWorkspace.js';
import {
  MAX_CONTINUATION_DEPTH,
  createAiVersionAtomic,
  createGenerationMessagesAtomic,
  createGenerationStep,
  getGenerationRun,
  getGenerationRunCheckpoint,
  getSession,
  getSessionContextSummary,
  getVersion,
  getVersionFiles,
  listGenerationRuns,
  listMessages,
  serializeCheckpointBounded,
  toCheckpointSummary,
  updateGenerationRun,
  updateMessageStatus,
  type UserRecord,
} from '../db/repositories.js';
import type {
  LLMAgentMessage,
  LLMAttachmentImage,
  LLMAttachmentTextFile,
  LLMSessionImageAsset,
  LLMToolCall,
  LLMToolDefinition,
} from '../llm/plugin.js';
import {
  buildAgentInitialMessages,
  buildAgentSystemPrompt,
  buildPlanSystemPrompt,
} from '../llm/prompts.js';
import { ProviderRequestError } from '../llm/providers/streamHelpers.js';
import type { ResolvedProviderRuntime } from '../llm/registry.js';
import { mcpManager, needsMcpToolApproval } from '../mcp/mcpManager.js';
import { pluginWorkerRunner } from '../plugins/pluginWorkerRunner.js';
import { sessionLock } from '../security/sessionLock.js';
import { AppError } from '../utils/httpError.js';
import {
  MAX_ACTIVE_RUNS_PER_OWNER,
  activeRunRegistry,
} from './activeRunRegistry.js';
import {
  collectSessionAttachmentContext,
  resolveAndValidateGenerationAttachments,
} from './attachmentService.js';
import { assertSafeByokUrls } from './byokService.js';
import {
  AUTO_COMPACT_MESSAGE_THRESHOLD,
  AUTO_COMPACT_USAGE_PERCENT_THRESHOLD,
  COMPACT_SYSTEM_PREFIX,
  compactSessionContext,
  computeSessionContextStatus,
} from './contextCompactionService.js';
import { modelRoutingService, type ResolvedRoleTarget } from './modelRoutingService.js';
import { ProtocolStreamParser } from './protocolParser.js';
import {
  assertAndReserveDailyQuota,
  checkMidRunTokenBudget,
  getTodayYmd,
  recordRunTokenUsage,
  releaseReservedRunQuota,
} from './quotaService.js';
import { siteConfigService } from './siteConfigService.js';
import { imageConfigService } from './imageConfigService.js';
import { MAX_MEDIA_IMAGES_PER_RUN, MediaRunBudget } from './mediaAssetService.js';
import {
  MAX_EXPLICIT_SKILLS,
  readSkillBundleFile,
  resolveSkillsForGeneration,
} from './skillService.js';
import { verifyBuild } from './verifyBuild.js';
import { autoFormatDenseWorkspaceFiles } from './codeFormatter.js';
import {
  formatRenderCriticFeedbackMessage,
  runRenderCritic,
  type RenderCriticResult,
  type RenderCriticVisionTarget,
} from './renderCriticService.js';
import {
  inspectLivePreviewUrl,
  runBrowserSessionManager,
} from './sandbox/liveBrowserInspector.js';
import { formatBrowserSkipHumanReason } from './sandbox/browserResourceGuard.js';
import { workspaceSandboxManager } from './sandbox/workspaceSandboxManager.js';
import {
  buildStyleDirectionQuestionItem,
  buildStyleDirectionsRequest,
  formatStyleDirectionBriefForExecution,
  parseStyleDirections,
  resolveSelectedStyleDirection,
} from './generation/styleDirections.js';
import { executeFastFallbackPipeline } from './generation/fastFallback.js';
import {
  ProgressTracker,
  buildContinuePromptFromCheckpoint,
  buildStageHandoffMessage,
} from './generation/progressTracker.js';
import {
  AGENT_SOFT_TOKEN_BUDGET,
  ARCHITECT_BRIEF_MAX_CHARS,
  AUTO_CONTINUE_MIN_REMAINING_SEC,
  CONTEXT_FOLD_TOKEN_THRESHOLD,
  CONTINUATION_CONTEXT_FOLD_TOKEN_THRESHOLD,
  MAX_QUESTIONS_PER_RUN,
  MAX_TOOL_CALLS_PER_STEP,
  READ_ONLY_TOOLS,
  STAGE_WRAPUP_REMAINING_SEC,
  STUCK_CONSULT_MAX_CHARS,
  STUCK_CONSULT_MAX_PER_RUN,
  VISION_BRIDGE_MAX_CHARS,
  addTokenUsage,
  appendAskUserQuestionGuidance,
  appendVisionReportToPrompt,
  buildAutoSessionTitle,
  buildFallbackPlanFromText,
  buildPlanSubmitRecoveryNudge,
  buildPreviousPlanContextMessage,
  findLatestSessionPlan,
  buildPausedQuestionContinuePrompt,
  buildPausedQuestionReplyBubble,
  buildStuckConsultRequest,
  buildThinkerBriefRequest,
  buildVisionBridgeRequest,
  computeEffectiveBillableTokens,
  ensureFollowUpSuggestions,
  estimateAgentContextTokens,
  extractAndStripInlineSuggestions,
  extractRelevantFilesForConsult,
  foldMiddleToolOutputsInPlace,
  formatConsultGuidanceMessage,
  injectArchitectBriefIntoAgentMessages,
  injectInheritedStyleSpecIntoAgentMessages,
  injectVisionReportIntoAgentMessages,
  isLikelyConversationalOnlyPrompt,
  isTargetedLocalEditPrompt,
  shouldInjectStageWrapUpNudge,
  shouldRunArchitectBriefTurn,
  isToolCallingUnsupportedError,
  mergeAgentTurnTools,
  mergeInheritedPlanSkills,
  pruneOldToolImagesInPlace,
  resolveEntryFile,
  resolveInitialAgentStageBudget,
  sanitizeInspectAnchors,
  sanitizeMentionedFiles,
  sanitizePlainTextPhaseOutput,
  serializePlanComment,
  serializeSuggestionsComment,
} from './generation/promptHelpers.js';

export { mergeAgentTurnTools };

function toStepMediaPreviews(
  assets?: LLMSessionImageAsset[] | null,
): StepMediaPreviewItem[] {
  if (!assets || assets.length === 0) return [];
  const previews: StepMediaPreviewItem[] = [];
  for (const asset of assets.slice(0, 6)) {
    const raw = (asset.assetUrl || '').trim();
    const publicUrl = raw.startsWith('/__snap_asset__/')
      ? `/api/public/assets/${raw.slice('/__snap_asset__/'.length)}`
      : raw.startsWith('/api/')
        ? raw
        : `/api/attachments/${encodeURIComponent(asset.id)}/content`;
    previews.push({
      id: asset.id,
      name: asset.name,
      url: publicUrl,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      width: asset.width ?? null,
      height: asset.height ?? null,
    });
  }
  return previews;
}

export interface PreparedGenerationContext {
  runId: string;
  session: Session;
  ownerId: string;
  currentUser: UserRecord | null;
  parentRunId: string | null;
  initialContinuationDepth: number;
  isContinuation: boolean;
  skipRunQuotaReservation: boolean;
  originalPromptForCheckpoint: string;
  displayUserPrompt?: string;
  runtime: ResolvedProviderRuntime;
  providerId: string;
  model: string;
  isByok: boolean;
  thinkingTarget: ResolvedRoleTarget;
  executionTarget: ResolvedRoleTarget;
  visionTarget: ResolvedRoleTarget | null;
  effectiveEnableDualAgent: boolean;
  effectiveEnableStuckConsult: boolean;
  effectiveEnableVisionBridge: boolean;
  quotaYmd: string;
  clientIpHash?: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  mode: AgentMode;
  skillSlugs: string[];
  enabledMcpSlugs?: string[];
  attachmentIds: string[];
  attachmentImages: LLMAttachmentImage[];
  sessionImageAssets: LLMSessionImageAsset[];
  attachmentTextFiles: LLMAttachmentTextFile[];
  baseVersion: Version | null;
  baseFiles: VersionFile[];
  inspectAnchors: VisualInspectAnchor[];
  mentionedFiles: string[];
  approvedPlanText?: string;
  abortController: AbortController;
  request: GenerateRequest;
}

/**
 * 流打开前的同步预检、BYOK 解析、配额预扣与会话加锁，保证参数/鉴权/配额/并发冲突直接返回标准 HTTP JSON 错误。
 */
export function prepareGeneration(
  db: DatabaseSync,
  sessionId: string,
  request: GenerateRequest,
  ownerId?: string,
  currentUser?: UserRecord | null,
  clientIpHash?: string,
  options: {
    skipRunQuotaReservation?: boolean;
    isContinuation?: boolean;
  } = {},
): PreparedGenerationContext {
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  const session = getSession(db, sessionId, ownerId, strictOwner);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
  }

  const effectiveOwnerId = ownerId || session.ownerId || 'anon:local';
  const frontendStack = request.frontendStack ?? session.frontendStack;
  const backendStack = request.backendStack ?? session.backendStack;
  const mode: AgentMode =
    request.mode === 'fast' ? 'fast' : request.mode === 'plan' ? 'plan' : 'agent';

  const routingConfig = modelRoutingService.getConfig(db);
  const routingOverride = request.routingOverride;
  const legacyOverrideProviderId = request.providerId?.trim() || null;
  const legacyOverrideModel = request.model?.trim() || null;

  const thinkingOverrideProviderId =
    routingOverride?.thinkingProviderId !== undefined
      ? routingOverride.thinkingProviderId?.trim() || null
      : legacyOverrideProviderId;
  const thinkingOverrideModel =
    routingOverride?.thinkingModel !== undefined
      ? routingOverride.thinkingModel?.trim() || null
      : routingOverride?.thinkingProviderId === undefined
        ? legacyOverrideModel
        : null;

  const executionOverrideProviderId =
    routingOverride?.executionProviderId !== undefined
      ? routingOverride.executionProviderId?.trim() || null
      : legacyOverrideProviderId;
  const executionOverrideModel =
    routingOverride?.executionModel !== undefined
      ? routingOverride.executionModel?.trim() || null
      : routingOverride?.executionProviderId === undefined
        ? legacyOverrideModel
        : null;

  const thinkingTarget = modelRoutingService.resolveRoleTarget(db, effectiveOwnerId, 'thinking', {
    overrideProviderId: thinkingOverrideProviderId,
    overrideModel: thinkingOverrideModel,
    sessionProviderId: session.providerId,
    sessionModel: session.modelName,
  });
  const executionTarget = modelRoutingService.resolveRoleTarget(db, effectiveOwnerId, 'execution', {
    overrideProviderId: executionOverrideProviderId,
    overrideModel: executionOverrideModel,
    sessionProviderId: session.providerId,
    sessionModel: session.modelName,
  });

  const visionOverrideProviderId =
    routingOverride?.visionProviderId !== undefined
      ? routingOverride.visionProviderId?.trim() || null
      : null;
  const visionOverrideModel =
    routingOverride?.visionModel !== undefined
      ? routingOverride.visionModel?.trim() || null
      : null;
  const visionTarget = modelRoutingService.resolveVisionTarget(db, effectiveOwnerId, {
    overrideProviderId: visionOverrideProviderId,
    overrideModel: visionOverrideModel,
  });

  // 按模式确定主执行器：plan 模式直接使用思考模型，fast/agent 模式使用执行模型
  const primaryTarget = mode === 'plan' ? thinkingTarget : executionTarget;
  const { providerId, runtime, model, isByok } = primaryTarget;

  if (!runtime.isConfigured) {
    throw new AppError(
      400,
      'PROVIDER_NOT_CONFIGURED',
      `当前模型提供方「${runtime.plugin.meta.name}」尚未完成配置，请先在右上角模型设置中填写 API Key`,
    );
  }

  const effectiveEnableDualAgent =
    routingOverride?.enableDualAgent !== undefined
      ? Boolean(routingOverride.enableDualAgent)
      : routingConfig.enableDualAgent;
  const effectiveEnableStuckConsult = routingConfig.enableStuckConsult;
  const effectiveEnableVisionBridge =
    routingOverride?.enableVisionBridge !== undefined
      ? Boolean(routingOverride.enableVisionBridge)
      : routingConfig.enableVisionBridge;
  const inspectAnchors = sanitizeInspectAnchors(request.inspectAnchors);
  const mentionedFiles = sanitizeMentionedFiles(request.mentionedFiles);
  const approvedPlanText =
    typeof request.approvedPlanText === 'string' && request.approvedPlanText.trim()
      ? request.approvedPlanText.trim().slice(0, 4000)
      : undefined;
  const skillSlugs = Array.isArray(request.skillSlugs)
    ? Array.from(
        new Set(request.skillSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
      ).slice(0, MAX_EXPLICIT_SKILLS)
    : [];
  const enabledMcpSlugs = Array.isArray(request.enabledMcpSlugs)
    ? Array.from(
        new Set(request.enabledMcpSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
      )
    : undefined;

  const baseVersionId =
    request.baseVersionId !== undefined ? request.baseVersionId : session.activeVersionId;

  let baseVersion: Version | null = null;
  let baseFiles: VersionFile[] = [];
  if (baseVersionId) {
    baseVersion = getVersion(db, sessionId, baseVersionId);
    if (!baseVersion) {
      throw new AppError(404, 'BASE_VERSION_NOT_FOUND', '指定的基准版本不存在');
    }
    baseFiles = getVersionFiles(db, baseVersion.id);
  }

  const resolvedAttachments = resolveAndValidateGenerationAttachments(
    db,
    request.attachmentIds,
    ownerId,
    sessionId,
  );
  const sessionAttachmentCtx = collectSessionAttachmentContext(db, sessionId, resolvedAttachments);

  // 先检查并发上限与会话锁，确认可进入执行后再原子预扣每日配额，避免冲突请求误扣次数
  if (activeRunRegistry.countActiveRunsForOwner(effectiveOwnerId) >= MAX_ACTIVE_RUNS_PER_OWNER) {
    throw new AppError(
      429,
      'TOO_MANY_ACTIVE_RUNS',
      `当前已有 ${MAX_ACTIVE_RUNS_PER_OWNER} 个正在运行的后台生成任务，请等待任一任务完成或手动取消后再发起新任务`,
    );
  }

  const abortController = sessionLock.acquire(sessionId);
  if (!abortController) {
    throw new AppError(409, 'SESSION_BUSY', '当前会话已有正在进行的生成任务，请稍候或先中止');
  }

  const skipRunQuotaReservation = Boolean(options.skipRunQuotaReservation);
  const isContinuation = Boolean(options.isContinuation);

  let quotaYmd: string;
  try {
    if (skipRunQuotaReservation) {
      // 1B 等待提问暂停恢复免扣今日运行次数，但仍严格检查并发槽位与剩余 Token 预算
      quotaYmd = getTodayYmd();
      const tokenBudget = checkMidRunTokenBudget(db, effectiveOwnerId, {
        isByok,
        user: currentUser ?? null,
        quotaYmd,
        inRunTokens: 0,
      });
      if (!tokenBudget.ok) {
        throw new AppError(
          429,
          'DAILY_TOKEN_QUOTA_EXCEEDED',
          '今日 Token 配额已达上限，请明日再试或在模型设置中切换为个人 API Key（BYOK）',
        );
      }
    } else {
      const reserved = assertAndReserveDailyQuota(db, effectiveOwnerId, {
        isByok,
        user: currentUser ?? null,
        clientIpHash,
      });
      quotaYmd = reserved.quotaYmd;
    }
  } catch (err) {
    sessionLock.release(sessionId, abortController);
    throw err;
  }

  return {
    runId: crypto.randomUUID(),
    session,
    ownerId: effectiveOwnerId,
    currentUser: currentUser ?? null,
    parentRunId: null,
    initialContinuationDepth: 0,
    isContinuation,
    skipRunQuotaReservation,
    originalPromptForCheckpoint: request.prompt,
    runtime,
    providerId,
    model,
    isByok,
    thinkingTarget,
    executionTarget,
    visionTarget,
    effectiveEnableDualAgent,
    effectiveEnableStuckConsult,
    effectiveEnableVisionBridge,
    quotaYmd,
    clientIpHash,
    frontendStack,
    backendStack,
    mode,
    skillSlugs,
    enabledMcpSlugs,
    attachmentIds: resolvedAttachments.attachmentIds,
    attachmentImages: sessionAttachmentCtx.visionImages,
    sessionImageAssets: sessionAttachmentCtx.imageAssets,
    attachmentTextFiles: sessionAttachmentCtx.textFiles,
    baseVersion,
    baseFiles,
    inspectAnchors,
    mentionedFiles,
    approvedPlanText,
    abortController,
    request,
  };
}

/**
 * 校验并准备一次基于服务端持久化 checkpoint_json 的手动断点续做任务：
 * 严禁信任客户端传入的断点状态，强制从 SQLite 读取 prevRun 断点并锁定基准版本，
 * 复用 prepareGeneration 的 BYOK 解析、并发锁与日配额预扣流程。
 */
export function prepareContinueGeneration(
  db: DatabaseSync,
  sessionId: string,
  prevRunId: string,
  req: ContinueRunRequest = {},
  ownerId?: string,
  currentUser?: UserRecord | null,
  clientIpHash?: string,
): PreparedGenerationContext {
  const siteConfig = siteConfigService.getConfig(db);
  const strictOwner = siteConfig.requireLogin;
  const session = getSession(db, sessionId, ownerId, strictOwner);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
  }

  const prevRun = getGenerationRun(db, prevRunId);
  if (!prevRun || prevRun.sessionId !== sessionId) {
    throw new AppError(404, 'RUN_NOT_FOUND', '指定的运行记录不存在或不属于当前会话');
  }
  if (prevRun.status === 'running') {
    throw new AppError(409, 'RUN_STILL_RUNNING', '该运行任务仍在执行中，请待结束后再续做');
  }

  const checkpoint = getGenerationRunCheckpoint(db, prevRunId);
  const isAwaitingQuestionResume =
    prevRun.stopReason === 'awaiting_question' && Boolean(checkpoint?.pausedQuestion);

  // 安全兜底：游客试跑白名单仅允许恢复 1B 暂停提问任务，严禁游客走普通步数续跑绕过体验次数限制
  if (!currentUser && siteConfig.requireLogin && !isAwaitingQuestionResume) {
    throw new AppError(
      401,
      'AUTH_REQUIRED',
      '游客体验仅支持恢复因等待澄清提问而暂停的任务，普通断点续做请先登录账号',
    );
  }

  if (
    !checkpoint ||
    prevRun.stopReason === 'completed' ||
    (prevRun.mode === 'plan' && !isAwaitingQuestionResume)
  ) {
    throw new AppError(400, 'RUN_NOT_CONTINUABLE', '该运行记录不支持断点续做或已正常完成');
  }
  if (checkpoint.continuationDepth >= MAX_CONTINUATION_DEPTH) {
    throw new AppError(
      400,
      'MAX_CONTINUATION_DEPTH_EXCEEDED',
      `已达到断点续做最大深度上限（${MAX_CONTINUATION_DEPTH} 次），建议拆分为新的具体需求继续迭代`,
    );
  }

  if (isAwaitingQuestionResume) {
    // 防止重放同一 awaiting_question 暂停记录无限免扣次续跑
    const existingResume = db
      .prepare(
        `SELECT id FROM generation_runs
         WHERE parent_run_id = ?
           AND (status != 'error' OR input_tokens > 0 OR output_tokens > 0)
         LIMIT 1`,
      )
      .get(prevRunId) as { id?: string } | undefined;
    if (existingResume?.id) {
      throw new AppError(
        409,
        'QUESTION_ALREADY_RESUMED',
        '该暂停提问已回复并恢复执行，请勿重复提交',
      );
    }
  }

  const lockedBaseVersionId = prevRun.resultVersionId ?? prevRun.baseVersionId ?? null;
  const userHint = typeof req.userHint === 'string' ? req.userHint.trim().slice(0, 2000) : '';
  const targetMode: AgentMode =
    isAwaitingQuestionResume && prevRun.mode === 'plan' ? 'plan' : 'agent';

  let continuePrompt: string;
  let displayUserPrompt: string;

  if (isAwaitingQuestionResume && checkpoint.pausedQuestion) {
    const questionAction: 'submit' | 'skip' = req.questionAction === 'skip' ? 'skip' : 'submit';
    const pausedQuestions = checkpoint.pausedQuestion.questions;
    const normalizedAnswers =
      questionAction === 'skip'
        ? []
        : normalizeSubmittedQuestionAnswers(pausedQuestions, req.questionAnswers);
    const formattedAnswers =
      checkpoint.pausedQuestion.styleDirections &&
      checkpoint.pausedQuestion.styleDirections.length > 0
        ? (() => {
            const resolvedStyle = resolveSelectedStyleDirection(
              checkpoint.pausedQuestion.styleDirections,
              {
                status: questionAction === 'skip' ? 'skipped' : 'answered',
                answers: normalizedAnswers,
                ...(userHint ? { freeformReply: userHint } : {}),
              },
            );
            return formatStyleDirectionBriefForExecution({
              card: resolvedStyle.selectedCard,
              userNote: resolvedStyle.userNote,
              wasCustomized: resolvedStyle.wasCustomized,
              wasSkipped: resolvedStyle.wasSkipped,
            });
          })()
        : formatQuestionAnswersForLlm(pausedQuestions, {
            status: questionAction === 'skip' ? 'skipped' : 'answered',
            answers: normalizedAnswers,
            ...(userHint ? { freeformReply: userHint } : {}),
          });
    continuePrompt = buildPausedQuestionContinuePrompt({
      checkpoint,
      isPlanMode: targetMode === 'plan',
      formattedAnswers,
    });
    displayUserPrompt = buildPausedQuestionReplyBubble(
      pausedQuestions,
      questionAction,
      normalizedAnswers,
      userHint,
    );
  } else {
    continuePrompt = buildContinuePromptFromCheckpoint(checkpoint, userHint);
    displayUserPrompt = userHint
      ? `继续完成剩余任务（补充：${userHint}）`
      : '继续完成剩余任务';
  }

  const prepared = prepareGeneration(
    db,
    sessionId,
    {
      prompt: continuePrompt,
      baseVersionId: lockedBaseVersionId,
      mode: targetMode,
      skillSlugs: prevRun.activeSkills.slice(0, MAX_EXPLICIT_SKILLS),
    },
    ownerId,
    currentUser,
    clientIpHash,
    {
      skipRunQuotaReservation: isAwaitingQuestionResume,
      isContinuation: true,
    },
  );

  return {
    ...prepared,
    parentRunId: prevRunId,
    initialContinuationDepth: checkpoint.continuationDepth + 1,
    originalPromptForCheckpoint: checkpoint.originalPrompt || continuePrompt,
    displayUserPrompt,
  };
}

/**
 * 执行完整流式生成主链路（Agent Harness 1.0 多步工具链 + M1 快速流式模式 + 四层降级兜底），
 * 无论成功、失败或客户端断连中止，均确保更新 generation_runs、释放会话互斥锁且不落盘脏版本。
 */
export async function executeGenerationStream(
  db: DatabaseSync,
  prepared: PreparedGenerationContext,
  emit: (event: GenerateSSEEvent) => Promise<void> | void,
): Promise<void> {
  const {
    runId,
    session,
    ownerId,
    currentUser,
    parentRunId,
    initialContinuationDepth,
    isContinuation,
    skipRunQuotaReservation,
    originalPromptForCheckpoint,
    displayUserPrompt,
    runtime,
    providerId,
    model,
    isByok,
    thinkingTarget,
    executionTarget,
    visionTarget,
    effectiveEnableDualAgent,
    effectiveEnableStuckConsult,
    effectiveEnableVisionBridge,
    quotaYmd,
    clientIpHash,
    frontendStack,
    backendStack,
    mode: requestedMode,
    skillSlugs,
    enabledMcpSlugs,
    attachmentIds,
    attachmentImages,
    sessionImageAssets,
    attachmentTextFiles,
    baseVersion,
    baseFiles,
    inspectAnchors,
    mentionedFiles,
    approvedPlanText,
    abortController,
    request,
  } = prepared;

  const siteConfig = siteConfigService.getConfig(db);
  const maxAgentSteps = siteConfig.maxAgentSteps;
  const maxTotalAgentSteps = Math.max(maxAgentSteps, siteConfig.maxTotalAgentSteps);
  const maxAgentDurationSec = siteConfig.maxAgentDurationSec;
  const maxAgentDurationMs = maxAgentDurationSec * 1000;
  const questionTimeoutSec = siteConfig.questionTimeoutSec ?? DEFAULT_QUESTION_TIMEOUT_SEC;
  const questionTimeoutAction =
    siteConfig.questionTimeoutAction === 'pause_wait' ? 'pause_wait' : 'auto_proceed';
  const allowUserSkillScripts = Boolean(siteConfig.allowUserSkillScripts);
  // 游客试跑强制禁止同 Run 自动续跑，防止匿名配额被长任务放大
  const effectiveMaxAutoContinuations =
    !currentUser && siteConfig.requireLogin ? 0 : siteConfig.maxAutoContinuations;

  const attachmentsPayload =
    attachmentImages.length > 0 || sessionImageAssets.length > 0 || attachmentTextFiles.length > 0
      ? {
          images: attachmentImages,
          imageAssets: sessionImageAssets,
          textFiles: attachmentTextFiles,
        }
      : undefined;

  const runStartTime = Date.now();
  // 扣除人工审批与反问澄清挂起等待时长，避免用户思考时间挤占 Agent 有效耗时上限
  let pausedDurationMs = 0;
  const getEffectiveElapsedMs = (): number =>
    Math.max(0, Date.now() - runStartTime - pausedDurationMs);
  let runCreated = false;
  let assistantMessageId = '';
  let finalStatus: Exclude<GenerationRunStatus, 'running'> = 'error';
  let finalizeAbortedContinuationHook: (() => Promise<boolean>) | null = null;
  let finalizeErrorRecoveryHook: ((code: string, message: string) => Promise<boolean>) | null = null;

  const mergedUsage: TokenUsage = {};
  let hasUsage = false;
  let totalSteps = 0;
  let totalToolCalls = 0;
  let continuationCount = 0;
  let activeMode: AgentMode = requestedMode;
  const usedSkills = new Set<string>();
  const activeState: {
    explanationSegments: string[];
    currentStepProse: string;
    parser: ProtocolStreamParser | null;
  } = {
    explanationSegments: [],
    currentStepProse: '',
    parser: null,
  };

  const appendExplanationSegment = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed) {
      activeState.explanationSegments.push(trimmed);
    }
  };

  const getAccumulatedExplanation = (): string => {
    const parts = [...activeState.explanationSegments];
    const trailing = activeState.currentStepProse.trim();
    if (trailing) {
      parts.push(trailing);
    }
    return parts.join('\n\n');
  };

  const finalizeRunRecord = (
    status: Exclude<GenerationRunStatus, 'running'>,
    extra: {
      resultVersionId?: string | null;
      stopReason?: AgentStopReason;
      continuationCount?: number;
      checkpointJson?: string | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    } = {},
  ): number => {
    finalStatus = status;
    const durationMs = Date.now() - runStartTime;
    if (runCreated) {
      updateGenerationRun(db, runId, {
        mode: activeMode,
        activeSkills: Array.from(usedSkills),
        status,
        ...(extra.resultVersionId !== undefined ? { resultVersionId: extra.resultVersionId } : {}),
        stepCount: totalSteps,
        toolCallCount: totalToolCalls,
        inputTokens: mergedUsage.inputTokens ?? 0,
        outputTokens: mergedUsage.outputTokens ?? 0,
        cachedInputTokens: mergedUsage.cachedInputTokens ?? 0,
        isByok,
        durationMs,
        ...(extra.stopReason !== undefined ? { stopReason: extra.stopReason } : {}),
        continuationCount: extra.continuationCount ?? continuationCount,
        ...(extra.checkpointJson !== undefined ? { checkpointJson: extra.checkpointJson } : {}),
        ...(extra.errorCode !== undefined ? { errorCode: extra.errorCode } : {}),
        ...(extra.errorMessage !== undefined ? { errorMessage: extra.errorMessage } : {}),
        finishedAt: Date.now(),
      });
    }
    return durationMs;
  };

  const emitAbortedEvent = async () => {
    try {
      await emit({
        event: 'error',
        data: {
          code: 'ABORTED',
          message: '已取消本次生成任务',
          recoverable: true,
        },
      });
    } catch {
      // 忽略订阅流关闭导致的推送异常
    }
  };

  try {
    if (abortController.signal.aborted) {
      finalStatus = 'aborted';
      await emitAbortedEvent();
      return;
    }

    // 防止 BYOK 自定义域名在保存后通过 DNS 重绑定指向内网或云元数据地址（思考、执行与视觉组合槽位均需校验）
    if (thinkingTarget.isByok) {
      await assertSafeByokUrls(thinkingTarget.runtime.plugin, thinkingTarget.runtime.config);
    }
    if (
      executionTarget.isByok &&
      (executionTarget.providerId !== thinkingTarget.providerId || !thinkingTarget.isByok)
    ) {
      await assertSafeByokUrls(executionTarget.runtime.plugin, executionTarget.runtime.config);
    }
    if (
      visionTarget?.isByok &&
      (visionTarget.providerId !== thinkingTarget.providerId || !thinkingTarget.isByok) &&
      (visionTarget.providerId !== executionTarget.providerId || !executionTarget.isByok)
    ) {
      await assertSafeByokUrls(visionTarget.runtime.plugin, visionTarget.runtime.config);
    }

    const historyRows = listMessages(db, session.id);
    const shouldAutoTitle =
      session.latestVersionNumber === 0 &&
      (!session.title || session.title === '未命名项目' || session.title === '新项目');

    // Plan -> Agent 视觉与风格连续性：当按已批准计划构建（或首版刚做完 Plan 紧接构建）时，
    // 自动继承 Plan 阶段选定的 ui-style-* 风格包与已查阅的 references/*.md 风格规范（用户显式选定的风格包始终优先）。
    let effectiveSkillSlugs = skillSlugs;
    let inheritedStyleSpecPayload: {
      visualDirection?: string;
      styleSkills?: string[];
      specExcerpts?: Array<{ refPath: string; content: string }>;
    } | null = null;

    if (requestedMode !== 'plan') {
      const latestCompletedPlan = findLatestSessionPlan(historyRows);
      const shouldInheritFromPlan =
        Boolean(approvedPlanText) ||
        (latestCompletedPlan !== null && session.latestVersionNumber === 0);

      if (shouldInheritFromPlan) {
        const recentRuns = listGenerationRuns(db, session.id, 10, true);
        const latestPlanRun = recentRuns.find(
          (r) => r.mode === 'plan' && r.status === 'completed',
        );
        const mergedPlanSkills = mergeInheritedPlanSkills({
          requestedSlugs: skillSlugs,
          planStyleSkills: latestCompletedPlan?.styleSkills,
          planRunActiveSkills: latestPlanRun?.activeSkills,
          maxTotal: MAX_EXPLICIT_SKILLS,
        });
        effectiveSkillSlugs = mergedPlanSkills.mergedSlugs;

        const userSelectedStylePacks = new Set(
          skillSlugs.filter((s) => s.startsWith('ui-style-')),
        );
        const activeStylePackSet = new Set(
          effectiveSkillSlugs.filter((s) => s.startsWith('ui-style-')),
        );

        const planReadSpecPaths: string[] = [];
        for (const step of latestPlanRun?.steps ?? []) {
          if (step.toolName !== 'read_skill_resource' || step.isError) continue;
          const sSlug =
            typeof step.argsPreview.slug === 'string'
              ? step.argsPreview.slug.trim().toLowerCase()
              : '';
          const sPath =
            typeof step.argsPreview.path === 'string' ? step.argsPreview.path.trim() : '';
          if (sSlug && sPath) {
            planReadSpecPaths.push(`${sSlug}/${sPath}`);
          }
        }

        const candidateSpecPaths = Array.from(
          new Set([...(latestCompletedPlan?.styleSpecPaths ?? []), ...planReadSpecPaths]),
        ).slice(0, 4);

        const specExcerpts: Array<{ refPath: string; content: string }> = [];
        for (const fullRef of candidateSpecPaths) {
          const slashIdx = fullRef.indexOf('/');
          if (slashIdx <= 0) continue;
          const refSlug = fullRef.slice(0, slashIdx).trim().toLowerCase();
          const refRelPath = fullRef.slice(slashIdx + 1).trim();
          if (!refSlug || !refRelPath) continue;
          // 若用户本轮显式切换了另一套 ui-style-*，跳过旧风格包的参考文档避免视觉冲突
          if (
            refSlug.startsWith('ui-style-') &&
            userSelectedStylePacks.size > 0 &&
            !userSelectedStylePacks.has(refSlug)
          ) {
            continue;
          }
          if (
            refSlug.startsWith('ui-style-') &&
            activeStylePackSet.size > 0 &&
            !activeStylePackSet.has(refSlug)
          ) {
            continue;
          }
          try {
            const bundleFile = readSkillBundleFile(db, { slug: refSlug }, refRelPath, ownerId);
            if (bundleFile.content.trim()) {
              specExcerpts.push({
                refPath: `${refSlug}/${bundleFile.path}`,
                content: bundleFile.content,
              });
            }
          } catch {
            // 忽略已停用或路径变更的参考文档
          }
        }

        const visualDirection =
          userSelectedStylePacks.size === 0 ? latestCompletedPlan?.visualDirection : undefined;
        if (
          visualDirection ||
          mergedPlanSkills.inheritedStyleSlugs.length > 0 ||
          specExcerpts.length > 0
        ) {
          inheritedStyleSpecPayload = {
            ...(visualDirection ? { visualDirection } : {}),
            ...(mergedPlanSkills.inheritedStyleSlugs.length > 0
              ? { styleSkills: mergedPlanSkills.inheritedStyleSlugs }
              : {}),
            ...(specExcerpts.length > 0 ? { specExcerpts } : {}),
          };
        }
      }
    }

    const { explicitSkills, catalogSkills } = resolveSkillsForGeneration(
      db,
      frontendStack,
      backendStack,
      effectiveSkillSlugs,
      ownerId,
    );
    const loadedStyleSkills = new Set<string>();
    const readSkillResourcePaths = new Set<string>();
    const mediaBudget = new MediaRunBudget(MAX_MEDIA_IMAGES_PER_RUN);
    const registerGeneratedImageAssets = (
      assets: LLMSessionImageAsset[] | undefined,
    ): boolean => {
      if (!assets || assets.length === 0) {
        return false;
      }
      let addedAny = false;
      for (const asset of assets) {
        if (!sessionImageAssets.some((existing) => existing.id === asset.id)) {
          sessionImageAssets.push(asset);
          addedAny = true;
        }
        if (!attachmentIds.includes(asset.id)) {
          attachmentIds.push(asset.id);
        }
      }
      return addedAny;
    };
    for (const s of explicitSkills) {
      usedSkills.add(s.slug);
      if (s.slug.startsWith('ui-style-')) {
        loadedStyleSkills.add(s.slug);
      }
    }

    // 长对话滚动摘要：超过 10 条历史消息或上下文估算超 75% 时自动执行增量压缩
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    let contextSummaryText = getSessionContextSummary(db, session.id).summary;
    const preCompactEffectiveCount = historyRows.filter(
      (m) =>
        m.status === 'completed' &&
        m.content.trim().length > 0 &&
        !(m.role === 'system' && m.content.startsWith(COMPACT_SYSTEM_PREFIX)),
    ).length;
    const preCompactStatus = computeSessionContextStatus(db, session.id);
    let autoCompactedEvent:
      | {
          compactedCount: number;
          summaryPreview: string;
          usagePercentBefore: number;
          usagePercentAfter: number;
        }
      | null = null;

    if (
      preCompactEffectiveCount > AUTO_COMPACT_MESSAGE_THRESHOLD ||
      preCompactStatus.usagePercent >= AUTO_COMPACT_USAGE_PERCENT_THRESHOLD
    ) {
      const compactRes = compactSessionContext(db, session.id, ownerId, {
        force: false,
        strictOwnerMatch: strictOwner,
        insertSystemRecord: true,
      });
      if (compactRes.didCompact) {
        contextSummaryText = compactRes.summary;
        autoCompactedEvent = {
          compactedCount: compactRes.compactedMessageCount,
          summaryPreview: compactRes.summary.slice(0, 300),
          usagePercentBefore: compactRes.usagePercentBefore,
          usagePercentAfter: compactRes.usagePercent,
        };
      }
    }

    const latestSummaryState = getSessionContextSummary(db, session.id);
    if (latestSummaryState.summary) {
      contextSummaryText = latestSummaryState.summary;
    }

    // 降级层 1：插件未实现 streamAgentTurn 时，agent 自动降级为 fast（plan 模式保持只读规划兜底不写版本）
    const supportsAgentTurn = typeof runtime.plugin.streamAgentTurn === 'function';
    if (activeMode === 'agent' && !supportsAgentTurn) {
      activeMode = 'fast';
    }

    const { assistantMessage } = createGenerationMessagesAtomic(db, {
      sessionId: session.id,
      userPrompt: displayUserPrompt ?? request.prompt,
      baseVersionId: baseVersion?.id ?? null,
      frontendStack,
      backendStack,
      providerId,
      modelName: model,
      autoTitle: shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : undefined,
      runId,
      mode: activeMode,
      activeSkills: Array.from(usedSkills),
      attachmentIds,
      ownerId,
      strictOwnerMatch: siteConfig.requireLogin,
      isByok,
      parentRunId,
    });
    assistantMessageId = assistantMessage.id;
    runCreated = true;

    const hasDistinctThinkingModel =
      thinkingTarget.providerId !== executionTarget.providerId ||
      thinkingTarget.model !== executionTarget.model;

    const runRoutingSummary: RunModelRoutingSummary = {
      dualAgentEnabled:
        activeMode === 'agent' &&
        effectiveEnableDualAgent &&
        hasDistinctThinkingModel &&
        thinkingTarget.runtime.isConfigured,
      visionBridgeEnabled: effectiveEnableVisionBridge,
      thinking: thinkingTarget.summary,
      execution: executionTarget.summary,
      ...(visionTarget ? { vision: visionTarget.summary } : {}),
    };

    await emit({
      event: 'run_started',
      data: {
        messageId: assistantMessage.id,
        baseVersionId: baseVersion?.id ?? null,
        providerId,
        model,
        runId,
        mode: activeMode,
        activeSkills: Array.from(usedSkills),
        isByok,
        routing: runRoutingSummary,
      },
    });

    if (autoCompactedEvent) {
      await emit({
        event: 'context_compacted',
        data: {
          sessionId: session.id,
          ...autoCompactedEvent,
        },
      });
    }

    const completedHistory = historyRows.filter(
      (m) =>
        m.status === 'completed' &&
        !(m.role === 'system' && m.content.startsWith(COMPACT_SYSTEM_PREFIX)),
    );
    const unsummarizedHistory =
      latestSummaryState.compactedCount > 0 && latestSummaryState.summary.trim().length > 0
        ? completedHistory.slice(
            Math.max(0, Math.min(latestSummaryState.compactedCount, completedHistory.length)),
          )
        : completedHistory;
    const historyForLlm = unsummarizedHistory.map((m) => ({
      role: m.role,
      content: m.content,
      hasResultVersion: Boolean(m.resultVersionId),
    }));

    // 串行排空事件回调，避免流式推送顺序错乱
    let eventQueue: Promise<void> = Promise.resolve();
    const enqueueEvent = (event: GenerateSSEEvent) => {
      if (abortController.signal.aborted) {
        return;
      }
      eventQueue = eventQueue.then(async () => {
        if (!abortController.signal.aborted) {
          await emit(event);
        }
      });
    };

    const defaultEntry = getDefaultEntryFile(frontendStack, backendStack);
    const stackChanged =
      baseVersion !== null &&
      (baseVersion.frontendStack !== frontendStack || baseVersion.backendStack !== backendStack);

    const isPlanMode = activeMode === 'plan';
    const isPureConversationalTurn =
      isLikelyConversationalOnlyPrompt(request.prompt) &&
      !attachmentsPayload &&
      inspectAnchors.length === 0 &&
      mentionedFiles.length === 0 &&
      !approvedPlanText &&
      !request.errorContext;
    const isFastLocalEditTurn = isTargetedLocalEditPrompt({
      prompt: request.prompt,
      hasExistingFiles: baseFiles.length > 0 && !stackChanged,
      inspectAnchorsCount: inspectAnchors.length,
      mentionedFilesCount: mentionedFiles.length,
      hasAttachments: Boolean(attachmentsPayload && (attachmentImages.length > 0 || attachmentTextFiles.length > 0)),
    });
    const mediaCapabilities = imageConfigService.getCapabilities(db);
    const hasMediaServiceConfigured =
      mediaCapabilities.imageGenerationEnabled || mediaCapabilities.stockSearchEnabled;
    const shouldRunThinkerBrief = shouldRunArchitectBriefTurn({
      activeMode,
      effectiveEnableDualAgent,
      hasDistinctThinkingModel,
      thinkingModelConfigured: thinkingTarget.runtime.isConfigured,
      hasBaseVersion: baseVersion !== null,
      stackChanged,
      prompt: request.prompt,
      approvedPlanText,
      isPureConversationalTurn,
      isFastLocalEditTurn,
      isContinuation,
      hasParentRun: Boolean(parentRunId),
      initialContinuationDepth,
      isAutoHeal: request.errorContext?.autoHeal === true,
    });
    const shouldRunDesignBlueprint = shouldRunThinkerBrief;
    const blueprintTarget = thinkingTarget;

    // ==================== 视觉组合桥接前置阶段（Vision Bridge · 覆盖 agent / plan / fast 全模式） ====================
    const needsVisionBridgeForDownstream =
      activeMode === 'plan'
        ? thinkingTarget.summary.supportsVision === false
        : activeMode === 'fast'
          ? executionTarget.summary.supportsVision === false
          : executionTarget.summary.supportsVision === false ||
            (shouldRunThinkerBrief && thinkingTarget.summary.supportsVision === false);

    const shouldRunVisionBridge =
      attachmentImages.length > 0 &&
      !isContinuation &&
      !parentRunId &&
      initialContinuationDepth === 0 &&
      !(isPlanMode && !supportsAgentTurn) &&
      needsVisionBridgeForDownstream &&
      effectiveEnableVisionBridge &&
      Boolean(
        visionTarget &&
          visionTarget.runtime.isConfigured &&
          visionTarget.summary.supportsVision !== false,
      );

    let visionReport: string | undefined;
    const visionReportMeta = visionTarget
      ? {
          providerName: visionTarget.summary.providerName,
          model: visionTarget.model,
          imageCount: attachmentImages.length,
        }
      : undefined;

    if (shouldRunVisionBridge && visionTarget && !abortController.signal.aborted) {
      const visionStart = Date.now();
      const visionUsage: TokenUsage = {};
      let hasVisionUsage = false;
      let visionRaw = '';
      let visionReasoningRaw = '';

      const nextPhaseAfterVision: 'thinking' | 'execution' =
        activeMode === 'plan' || shouldRunThinkerBrief ? 'thinking' : 'execution';
      const nextTargetAfterVision =
        nextPhaseAfterVision === 'thinking' ? thinkingTarget : executionTarget;

      await emit({
        event: 'model_phase_switched',
        data: {
          runId,
          phase: 'vision',
          providerId: visionTarget.providerId,
          providerName: visionTarget.summary.providerName,
          model: visionTarget.model,
          reason: '当前模型不支持多模态，已组合视觉模型解析上传图片',
        },
      });

      const visionReq = buildVisionBridgeRequest({
        frontendStack,
        backendStack,
        userPrompt: request.prompt,
        images: attachmentImages,
        imageAssets: sessionImageAssets,
      });

      try {
        const visionStream = visionTarget.runtime.plugin.streamGenerate({
          systemPrompt: visionReq.systemPrompt,
          messages: visionReq.messages,
          model: visionTarget.model,
          config: visionTarget.runtime.config,
          secrets: visionTarget.runtime.secrets,
          signal: abortController.signal,
          context: {
            sessionId: session.id,
            userPrompt: request.prompt,
            frontendStack,
            backendStack,
            baseFiles: [],
            history: [],
            attachments: attachmentsPayload,
          },
        });

        for await (const chunk of visionStream) {
          if (abortController.signal.aborted) {
            break;
          }
          if (chunk.type === 'reasoning_delta' && chunk.text) {
            visionReasoningRaw += chunk.text;
            enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
          } else if (chunk.type === 'text_delta' && chunk.text) {
            visionRaw += chunk.text;
          } else if (chunk.type === 'usage' && chunk.usage) {
            if (addTokenUsage(visionUsage, chunk.usage)) {
              hasVisionUsage = true;
            }
            if (addTokenUsage(mergedUsage, chunk.usage)) {
              hasUsage = true;
            }
          }
        }
        await eventQueue;

        if (abortController.signal.aborted) {
          const abortErr = new Error('用户中止了本次生成');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        const visionDurationMs = Date.now() - visionStart;
        const cleanedVisionReport = sanitizePlainTextPhaseOutput(
          visionRaw.trim() ? visionRaw : visionReasoningRaw,
          visionTarget.providerId,
          VISION_BRIDGE_MAX_CHARS,
        );

        if (cleanedVisionReport) {
          visionReport = cleanedVisionReport;
          const briefPreview = cleanedVisionReport.slice(0, 300);
          const handoffArgs = {
            phase: nextPhaseAfterVision,
            fromPhase: 'vision',
            visionProviderId: visionTarget.providerId,
            visionProviderName: visionTarget.summary.providerName,
            visionModel: visionTarget.model,
            targetProviderId: nextTargetAfterVision.providerId,
            targetProviderName: nextTargetAfterVision.summary.providerName,
            targetModel: nextTargetAfterVision.model,
            imageCount: attachmentImages.length,
            durationMs: visionDurationMs,
            briefPreview,
          };
          createGenerationStep(db, {
            runId,
            stepIndex: 0,
            callId: 'model_phase_switch_vision_handoff',
            kind: 'fallback',
            toolName: 'model_phase_switch',
            toolSource: 'builtin',
            argsPreview: handoffArgs,
            resultSummary: `视觉组合模型（${visionTarget.summary.providerName} / ${visionTarget.model}）已完成 ${attachmentImages.length} 张图片解析，已移交下游模型（${nextTargetAfterVision.summary.providerName} / ${nextTargetAfterVision.model}）继续构建`,
            isError: false,
            durationMs: visionDurationMs,
          });
          await emit({
            event: 'model_phase_switched',
            data: {
              runId,
              phase: nextPhaseAfterVision,
              fromPhase: 'vision',
              providerId: nextTargetAfterVision.providerId,
              providerName: nextTargetAfterVision.summary.providerName,
              model: nextTargetAfterVision.model,
              durationMs: visionDurationMs,
              usage: hasVisionUsage ? visionUsage : null,
              reason: '视觉图片解析完成，已移交下游模型继续构建',
            },
          });
        } else {
          const fallbackArgs = {
            phase: nextPhaseAfterVision,
            fromPhase: 'vision',
            fallback: true,
            visionProviderId: visionTarget.providerId,
            visionProviderName: visionTarget.summary.providerName,
            visionModel: visionTarget.model,
            targetProviderId: nextTargetAfterVision.providerId,
            targetProviderName: nextTargetAfterVision.summary.providerName,
            targetModel: nextTargetAfterVision.model,
            imageCount: attachmentImages.length,
            durationMs: visionDurationMs,
            briefPreview: '',
          };
          createGenerationStep(db, {
            runId,
            stepIndex: 0,
            callId: 'model_phase_switch_vision_fallback',
            kind: 'fallback',
            toolName: 'model_phase_switch',
            toolSource: 'builtin',
            argsPreview: fallbackArgs,
            resultSummary: '视觉组合模型未产出有效图片解析，已自动降级跳过并继续主流程',
            isError: false,
            durationMs: visionDurationMs,
          });
          await emit({
            event: 'model_phase_switched',
            data: {
              runId,
              phase: nextPhaseAfterVision,
              fromPhase: 'vision',
              providerId: nextTargetAfterVision.providerId,
              providerName: nextTargetAfterVision.summary.providerName,
              model: nextTargetAfterVision.model,
              fallback: true,
              durationMs: visionDurationMs,
              usage: hasVisionUsage ? visionUsage : null,
              reason: '视觉模型未产出有效解析，已自动降级继续主流程',
            },
          });
        }
      } catch (visionErr) {
        await eventQueue;
        const isVisionAbort =
          abortController.signal.aborted ||
          (visionErr instanceof Error && visionErr.name === 'AbortError');
        if (isVisionAbort) {
          throw visionErr;
        }
        const visionDurationMs = Date.now() - visionStart;
        const errMsg = visionErr instanceof Error ? visionErr.message : String(visionErr);
        console.warn('[generation] 视觉组合桥接阶段异常，已自动降级跳过并继续主流程:', errMsg);
        const fallbackArgs = {
          phase: nextPhaseAfterVision,
          fromPhase: 'vision',
          fallback: true,
          visionProviderId: visionTarget.providerId,
          visionProviderName: visionTarget.summary.providerName,
          visionModel: visionTarget.model,
          targetProviderId: nextTargetAfterVision.providerId,
          targetProviderName: nextTargetAfterVision.summary.providerName,
          targetModel: nextTargetAfterVision.model,
          imageCount: attachmentImages.length,
          durationMs: visionDurationMs,
          error: errMsg.slice(0, 200),
          briefPreview: '',
        };
        createGenerationStep(db, {
          runId,
          stepIndex: 0,
          callId: 'model_phase_switch_vision_fallback',
          kind: 'fallback',
          toolName: 'model_phase_switch',
          toolSource: 'builtin',
          argsPreview: fallbackArgs,
          resultSummary: '视觉组合模型调用受阻，已自动降级跳过并继续主流程',
          isError: false,
          durationMs: visionDurationMs,
        });
        await emit({
          event: 'model_phase_switched',
          data: {
            runId,
            phase: nextPhaseAfterVision,
            fromPhase: 'vision',
            providerId: nextTargetAfterVision.providerId,
            providerName: nextTargetAfterVision.summary.providerName,
            model: nextTargetAfterVision.model,
            fallback: true,
            durationMs: visionDurationMs,
            usage: hasVisionUsage ? visionUsage : null,
            reason: '视觉模型调用受阻，已自动降级跳过并继续主流程',
          },
        });
      }
    }

    // ==================== Fast 模式执行器（委派至 generation/fastFallback.ts） ====================
    const runFastPipeline = async (): Promise<void> => {
      const shouldStripFastImages =
        Boolean(visionReport) && executionTarget.summary.supportsVision === false;
      const fastAttachmentsPayload =
        attachmentsPayload && shouldStripFastImages
          ? {
              ...attachmentsPayload,
              images: [],
            }
          : attachmentsPayload;
      const fastRequest = visionReport
        ? {
            ...request,
            prompt: appendVisionReportToPrompt(request.prompt, visionReport, visionReportMeta),
          }
        : request;

      await executeFastFallbackPipeline({
        db,
        runId,
        session,
        assistantMessage,
        runtime,
        providerId,
        model,
        isByok,
        frontendStack,
        backendStack,
        defaultEntry,
        stackChanged,
        shouldAutoTitle,
        baseVersion,
        baseFiles,
        explicitSkills,
        historyForLlm,
        contextSummaryText,
        inspectAnchors,
        mentionedFiles,
        approvedPlanText,
        attachmentsPayload: fastAttachmentsPayload,
        request: fastRequest,
        abortController,
        mergedUsage,
        getHasUsage: () => hasUsage,
        markHasUsage: () => {
          hasUsage = true;
        },
        incrementTotalSteps: () => {
          totalSteps += 1;
        },
        setActiveParser: (parser) => {
          activeState.parser = parser;
        },
        emit,
        enqueueEvent,
        flushEventQueue: async () => {
          await eventQueue;
        },
        emitAbortedEvent,
        finalizeRunRecord,
      });
    };

    if (activeMode === 'fast') {
      await runFastPipeline();
      return;
    }

    // Plan 模式遇不支持工具调用的提供方：直接输出只读计划卡，绝不写入新版本
    if (isPlanMode && !supportsAgentTurn) {
      const fallbackPlan = buildFallbackPlanFromText(
        request.prompt,
        '',
        baseFiles,
        defaultEntry,
        findLatestSessionPlan(historyRows.filter((m) => m.id !== assistantMessage.id)),
      );
      const replyText = `已根据你的需求与当前工作区结构整理好只读执行计划（共涉及 ${fallbackPlan.files.length} 个文件、${fallbackPlan.steps.length} 个步骤）。确认无误后点击下方「按计划开始构建」即可进入代码实现。`;
      await emit({ event: 'text_delta', data: { delta: replyText } });
      await emit({ event: 'plan_ready', data: { runId, plan: fallbackPlan } });
      const storedContent = `${replyText}\n\n${serializePlanComment(fallbackPlan)}`;
      updateMessageStatus(db, assistantMessage.id, {
        content: storedContent,
        status: 'completed',
        tokenUsage: null,
      });
      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: null,
        stopReason: 'completed',
        continuationCount: 0,
      });
      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: null,
          usage: null,
          runId,
          durationMs,
          isByok,
          stopReason: 'completed',
          continuationCount: 0,
          canContinue: false,
          checkpointSummary: null,
        },
      });
      return;
    }

    // ==================== Agent Harness 2.0 多步工具循环（含 Plan 只读规划 / Skill / MCP / 插件 / 人工审批） ====================
    const workspaceSeedFiles = stackChanged
      ? []
      : baseFiles.map((f) => ({ path: f.path, content: f.content, language: f.language }));
    const workspace = new VirtualWorkspace(workspaceSeedFiles);
    let devServerWarmupTriggered = false;

    // 磁盘优先实时直写（Disk-First Write-Through）：非规划模式下把工作区文件直接落盘并绑定直写钩子，
    // 让每次 write/patch/delete 实时触发 Vite HMR；已有工程会话同时后台预热 Dev Server。
    if (!isPlanMode && workspaceSandboxManager.getEngineMode() === 'workspace') {
      try {
        workspaceSandboxManager.syncWorkspaceFromFiles({
          sessionId: session.id,
          files: workspaceSeedFiles,
          frontendStack,
          backendStack,
          entryFile: baseVersion?.entryFile ?? null,
          title: session.title,
          pruneRemovedSources: stackChanged,
        });
        // 将磁盘工作区预生成的标准脚手架文件同步回 VirtualWorkspace 基线，确保 list_files / read_file / patch_file 与 run_command 视图 100% 一致
        const initialDiskFiles = workspaceSandboxManager.readWorkspaceTextFiles(session.id);
        workspace.seedBaselineFiles(initialDiskFiles);
        workspace.setDiskMirror({
          onWriteFile: (relPath, content) =>
            workspaceSandboxManager.writeWorkspaceFileDirect(session.id, relPath, content),
          onDeleteFile: (relPath) =>
            workspaceSandboxManager.deleteWorkspaceFileDirect(session.id, relPath),
        });
        if (workspaceSeedFiles.length > 0 && !isPureConversationalTurn) {
          devServerWarmupTriggered = true;
          workspaceSandboxManager.warmupLivePreviewBackground({
            sessionId: session.id,
            ownerId,
            filesOverride: workspace.getFileMap(),
            frontendStack,
            backendStack,
            entryFile: baseVersion?.entryFile ?? null,
            title: session.title,
          });
        }
      } catch {
        // 初始化磁盘工作区失败不阻断生成，后续工具调用会兜底同步
      }
    }

    const mcpResolved = isPlanMode
      ? { toolDefinitions: [] as LLMToolDefinition[], routeMap: new Map() }
      : await mcpManager.resolveAgentTools(db, enabledMcpSlugs, abortController.signal, ownerId);
    const pluginResolved = isPlanMode
      ? { toolDefinitions: [] as LLMToolDefinition[], routeMap: new Map() }
      : await pluginWorkerRunner.resolveAgentTools(db);

    // 禁用条件：fast 模式（已在上方提前 return）、自动修复、按已批准计划执行或任意续跑均直接从工具定义中移除 ask_user_question
    const allowAskUserQuestion =
      request.errorContext?.autoHeal !== true &&
      !approvedPlanText &&
      !isContinuation &&
      !parentRunId &&
      initialContinuationDepth === 0;

    const runCommandShellHint = workspaceSandboxManager.getRunCommandShellHint();
    const builtinAgentTools = getBuiltinAgentTools({
      allowAskUserQuestion,
      runCommandShellHint,
      stockSearchEnabled: mediaCapabilities.stockSearchEnabled,
      imageGenerationEnabled: mediaCapabilities.imageGenerationEnabled,
    });

    const {
      activeTurnTools,
      externalToolsForPrompt,
      activeMcpRouteMap,
      activePluginRouteMap,
    } = isPlanMode
      ? {
          activeTurnTools: getPlanModeTools({ allowAskUserQuestion }),
          externalToolsForPrompt: [],
          activeMcpRouteMap: new Map(),
          activePluginRouteMap: new Map(),
        }
      : mergeAgentTurnTools(
          builtinAgentTools,
          mcpResolved.toolDefinitions,
          mcpResolved.routeMap,
          pluginResolved.toolDefinitions,
          pluginResolved.routeMap,
        );

    const baseSystemPrompt = isPlanMode
      ? buildPlanSystemPrompt(frontendStack, backendStack, {
          explicitSkills,
          catalogSkills,
        })
      : buildAgentSystemPrompt(frontendStack, backendStack, {
          explicitSkills,
          catalogSkills,
          hasTextAttachments: attachmentTextFiles.length > 0,
          externalTools: externalToolsForPrompt,
        });
    const agentSystemPrompt = allowAskUserQuestion
      ? appendAskUserQuestionGuidance(baseSystemPrompt, { isPlanMode })
      : baseSystemPrompt;
    const catalogSlugs = catalogSkills.map((s) => s.slug);
    const knownToolNames = new Set(activeTurnTools.map((t) => t.name));

    // ==================== 新会话首版风格预选 Demo 卡片（可选视觉方向参考，不偷偷预写文件） ====================
    let architectBrief: string | undefined;
    let styleDirectionCompleted = false;
    let prePausedStyleQuestion: PausedQuestionPayload | null = null;

    const hasExplicitStyleSkill = explicitSkills.some((s) => s.slug.startsWith('ui-style-'));
    const shouldOfferStyleDirections =
      !abortController.signal.aborted &&
      (activeMode === 'agent' || activeMode === 'plan') &&
      !request.skipStylePreview &&
      baseVersion === null &&
      workspaceSeedFiles.length === 0 &&
      !approvedPlanText &&
      !request.errorContext &&
      !isContinuation &&
      !parentRunId &&
      initialContinuationDepth === 0 &&
      !hasExplicitStyleSkill &&
      attachmentImages.length === 0 &&
      request.prompt.trim().length >= 6 &&
      !isLikelyConversationalOnlyPrompt(request.prompt);

    if (shouldOfferStyleDirections) {
      const styleTarget = effectiveEnableDualAgent ? thinkingTarget : executionTarget;
      const styleStart = Date.now();
      const styleUsage: TokenUsage = {};
      let hasStyleUsage = false;
      let styleRaw = '';

      await emit({
        event: 'model_phase_switched',
        data: {
          runId,
          phase: 'thinking',
          providerId: styleTarget.providerId,
          providerName: styleTarget.summary.providerName,
          model: styleTarget.model,
          reason: '正在生成 3 套视觉风格参考方向供挑选',
        },
      });

      try {
        const styleReq = buildStyleDirectionsRequest({
          userPrompt: request.prompt,
          frontendStack,
          backendStack,
        });
        const styleStream = styleTarget.runtime.plugin.streamGenerate({
          systemPrompt: styleReq.systemPrompt,
          messages: styleReq.messages,
          model: styleTarget.model,
          config: styleTarget.runtime.config,
          secrets: styleTarget.runtime.secrets,
          signal: abortController.signal,
          context: {
            sessionId: session.id,
            userPrompt: request.prompt,
            frontendStack,
            backendStack,
            baseFiles: [],
            history: [],
          },
        });

        for await (const chunk of styleStream) {
          if (abortController.signal.aborted) break;
          if (chunk.type === 'text_delta' && chunk.text) {
            styleRaw += chunk.text;
          } else if (chunk.type === 'usage' && chunk.usage) {
            if (addTokenUsage(styleUsage, chunk.usage)) {
              hasStyleUsage = true;
            }
            if (addTokenUsage(mergedUsage, chunk.usage)) {
              hasUsage = true;
            }
          }
        }
        await eventQueue;

        const parsedStyleCards = !abortController.signal.aborted
          ? parseStyleDirections(styleRaw)
          : null;

        if (parsedStyleCards && parsedStyleCards.length >= 2 && !abortController.signal.aborted) {
          const styleQuestionItem = buildStyleDirectionQuestionItem(parsedStyleCards);
          const styleWaitStart = Date.now();
          let styleOutcome: Awaited<ReturnType<typeof questionCoordinator.requestQuestion>>;
          try {
            styleOutcome = await questionCoordinator.requestQuestion({
              db,
              sessionId: session.id,
              runId,
              stepIndex: 0,
              callId: 'style_direction_preview',
              title: '先挑一套视觉风格方向，或跳过按推荐直接构建',
              questions: [styleQuestionItem],
              styleDirections: parsedStyleCards,
              timeoutSec: questionTimeoutSec,
              timeoutAction: questionTimeoutAction,
              signal: abortController.signal,
              emit,
            });
          } finally {
            pausedDurationMs += Math.max(0, Date.now() - styleWaitStart);
          }

          if (styleOutcome.status === 'timeout_paused') {
            prePausedStyleQuestion = {
              questionId: styleOutcome.questionId ?? crypto.randomUUID(),
              title: '先挑一套视觉风格方向，或跳过按推荐直接构建',
              questions: [styleQuestionItem],
              styleDirections: parsedStyleCards,
              createdAt: styleOutcome.createdAt,
            };
          } else if (styleOutcome.status !== 'aborted' && !abortController.signal.aborted) {
            const resolvedStyle = resolveSelectedStyleDirection(parsedStyleCards, styleOutcome);
            architectBrief = formatStyleDirectionBriefForExecution({
              card: resolvedStyle.selectedCard,
              userNote: resolvedStyle.userNote,
              wasCustomized: resolvedStyle.wasCustomized,
              wasSkipped: resolvedStyle.wasSkipped,
            });
            styleDirectionCompleted = true;

            const styleDurationMs = Math.max(0, Date.now() - styleStart - styleOutcome.durationMs);
            await emit({
              event: 'model_phase_switched',
              data: {
                runId,
                phase: 'execution',
                fromPhase: 'thinking',
                providerId: executionTarget.providerId,
                providerName: executionTarget.summary.providerName,
                model: executionTarget.model,
                durationMs: styleDurationMs,
                usage: hasStyleUsage ? styleUsage : null,
                reason: `已选定「${resolvedStyle.selectedCard.name}」，开始正式构建`,
              },
            });
          }
        }
      } catch (styleErr) {
        const isStyleAbort =
          abortController.signal.aborted ||
          (styleErr instanceof Error && styleErr.name === 'AbortError');
        if (isStyleAbort) {
          throw styleErr;
        }
        console.warn(
          '[generation] 风格方向卡片预生成异常，自动降级进入常规构建流程:',
          styleErr instanceof Error ? styleErr.message : styleErr,
        );
      }
    }

    // ==================== 思考模型架构简报预研（仅双阶段接力或首版需要时执行，零硬编码蓝图/零预生图抢跑） ====================
    if (
      shouldRunDesignBlueprint &&
      !styleDirectionCompleted &&
      !prePausedStyleQuestion &&
      !abortController.signal.aborted
    ) {
      const thinkingStart = Date.now();
      const thinkingUsage: TokenUsage = {};
      let hasThinkingUsage = false;
      let briefRaw = '';
      let briefReasoningRaw = '';

      await emit({
        event: 'model_phase_switched',
        data: {
          runId,
          phase: 'thinking',
          providerId: blueprintTarget.providerId,
          providerName: blueprintTarget.summary.providerName,
          model: blueprintTarget.model,
          reason: shouldRunThinkerBrief
            ? '思考模型正在规划架构与模块拆分'
            : '正在规划架构与设计方向',
        },
      });

      const shouldStripThinkerImages =
        Boolean(visionReport) && blueprintTarget.summary.supportsVision === false;
      const thinkerAttachmentsPayload =
        attachmentsPayload && shouldStripThinkerImages
          ? {
              ...attachmentsPayload,
              images: [],
            }
          : attachmentsPayload;
      const thinkerUserPrompt = shouldStripThinkerImages
        ? appendVisionReportToPrompt(request.prompt, visionReport, visionReportMeta)
        : request.prompt;

      const briefReq = buildThinkerBriefRequest({
        userPrompt: thinkerUserPrompt,
        frontendStack,
        backendStack,
        baseFiles: workspaceSeedFiles,
        history: historyForLlm,
        stackChanged,
        contextSummary: contextSummaryText || undefined,
        inspectAnchors,
        mentionedFiles,
        explicitSkills,
        attachments: thinkerAttachmentsPayload,
        errorContext: request.errorContext,
      });

      try {
        const briefStream = blueprintTarget.runtime.plugin.streamGenerate({
          systemPrompt: briefReq.systemPrompt,
          messages: briefReq.messages,
          model: blueprintTarget.model,
          config: blueprintTarget.runtime.config,
          secrets: blueprintTarget.runtime.secrets,
          signal: abortController.signal,
          context: {
            sessionId: session.id,
            userPrompt: thinkerUserPrompt,
            frontendStack,
            backendStack,
            baseFiles: workspaceSeedFiles,
            history: historyForLlm,
            attachments: thinkerAttachmentsPayload,
            errorContext: request.errorContext,
          },
        });

        for await (const chunk of briefStream) {
          if (abortController.signal.aborted) {
            break;
          }
          if (chunk.type === 'reasoning_delta' && chunk.text) {
            briefReasoningRaw += chunk.text;
            enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
          } else if (chunk.type === 'text_delta' && chunk.text) {
            briefRaw += chunk.text;
          } else if (chunk.type === 'usage' && chunk.usage) {
            if (addTokenUsage(thinkingUsage, chunk.usage)) {
              hasThinkingUsage = true;
            }
            if (addTokenUsage(mergedUsage, chunk.usage)) {
              hasUsage = true;
            }
          }
        }
        await eventQueue;

        if (!abortController.signal.aborted) {
          const thinkingDurationMs = Date.now() - thinkingStart;
          const cleanedBrief = sanitizePlainTextPhaseOutput(
            briefRaw.trim() ? briefRaw : briefReasoningRaw,
            blueprintTarget.providerId,
            ARCHITECT_BRIEF_MAX_CHARS,
          );

          if (cleanedBrief) {
            architectBrief = cleanedBrief;
            const briefPreview = cleanedBrief.slice(0, 300);
            const handoffArgs = {
              phase: 'execution',
              fromPhase: 'thinking',
              thinkingProviderId: blueprintTarget.providerId,
              thinkingProviderName: blueprintTarget.summary.providerName,
              thinkingModel: blueprintTarget.model,
              executionProviderId: executionTarget.providerId,
              executionProviderName: executionTarget.summary.providerName,
              executionModel: executionTarget.model,
              durationMs: thinkingDurationMs,
              briefPreview,
            };
            createGenerationStep(db, {
              runId,
              stepIndex: 0,
              callId: 'model_phase_switch_thinking_to_execution',
              kind: 'fallback',
              toolName: 'model_phase_switch',
              toolSource: 'builtin',
              argsPreview: handoffArgs,
              resultSummary: `架构规划已完成（${blueprintTarget.summary.providerName} / ${blueprintTarget.model}），交由执行模型（${executionTarget.summary.providerName} / ${executionTarget.model}）写码与校验`,
              isError: false,
              durationMs: thinkingDurationMs,
            });
            await emit({
              event: 'model_phase_switched',
              data: {
                runId,
                phase: 'execution',
                fromPhase: 'thinking',
                providerId: executionTarget.providerId,
                providerName: executionTarget.summary.providerName,
                model: executionTarget.model,
                durationMs: thinkingDurationMs,
                usage: hasThinkingUsage ? thinkingUsage : null,
                reason: '架构规划完成，开始编写源码与校验',
              },
            });
          } else {
            const fallbackArgs = {
              phase: 'execution',
              fromPhase: 'thinking',
              fallback: true,
              thinkingProviderId: blueprintTarget.providerId,
              thinkingProviderName: blueprintTarget.summary.providerName,
              thinkingModel: blueprintTarget.model,
              executionProviderId: executionTarget.providerId,
              executionProviderName: executionTarget.summary.providerName,
              executionModel: executionTarget.model,
              durationMs: thinkingDurationMs,
              briefPreview: '',
            };
            createGenerationStep(db, {
              runId,
              stepIndex: 0,
              callId: 'model_phase_switch_thinking_fallback',
              kind: 'fallback',
              toolName: 'model_phase_switch',
              toolSource: 'builtin',
              argsPreview: fallbackArgs,
              resultSummary: '架构规划未产出有效内容，已自动交由执行模型独立完成',
              isError: false,
              durationMs: thinkingDurationMs,
            });
            await emit({
              event: 'model_phase_switched',
              data: {
                runId,
                phase: 'execution',
                fromPhase: 'thinking',
                providerId: executionTarget.providerId,
                providerName: executionTarget.summary.providerName,
                model: executionTarget.model,
                fallback: true,
                durationMs: thinkingDurationMs,
                usage: hasThinkingUsage ? thinkingUsage : null,
                reason: '架构规划跳过，已交由执行模型独立完成',
              },
            });
          }
        }
      } catch (thinkErr) {
        await eventQueue;
        const isThinkAbort =
          abortController.signal.aborted ||
          (thinkErr instanceof Error && thinkErr.name === 'AbortError');
        if (isThinkAbort) {
          throw thinkErr;
        }
        const thinkingDurationMs = Date.now() - thinkingStart;
        const errMsg = thinkErr instanceof Error ? thinkErr.message : String(thinkErr);
        console.warn('[generation] 架构规划阶段异常，已自动降级由执行模型独立完成:', errMsg);
        const fallbackArgs = {
          phase: 'execution',
          fromPhase: 'thinking',
          fallback: true,
          thinkingProviderId: blueprintTarget.providerId,
          thinkingProviderName: blueprintTarget.summary.providerName,
          thinkingModel: blueprintTarget.model,
          executionProviderId: executionTarget.providerId,
          executionProviderName: executionTarget.summary.providerName,
          executionModel: executionTarget.model,
          durationMs: thinkingDurationMs,
          error: errMsg.slice(0, 200),
          briefPreview: '',
        };
        createGenerationStep(db, {
          runId,
          stepIndex: 0,
          callId: 'model_phase_switch_thinking_fallback',
          kind: 'fallback',
          toolName: 'model_phase_switch',
          toolSource: 'builtin',
          argsPreview: fallbackArgs,
          resultSummary: '架构规划调用受阻，已自动降级由执行模型独立完成',
          isError: false,
          durationMs: thinkingDurationMs,
        });
        await emit({
          event: 'model_phase_switched',
          data: {
            runId,
            phase: 'execution',
            fromPhase: 'thinking',
            providerId: executionTarget.providerId,
            providerName: executionTarget.summary.providerName,
            model: executionTarget.model,
            fallback: true,
            durationMs: thinkingDurationMs,
            usage: hasThinkingUsage ? thinkingUsage : null,
            reason: '架构规划调用受阻，已自动降级由执行模型独立完成',
          },
        });
      }
    }

    const mainLoopSupportsVision =
      (isPlanMode ? thinkingTarget : executionTarget).summary.supportsVision !== false;
    const shouldStripMainLoopImages = Boolean(visionReport) && !mainLoopSupportsVision;
    const mainLoopAttachmentsPayload =
      attachmentsPayload && shouldStripMainLoopImages
        ? {
            ...attachmentsPayload,
            images: [],
          }
        : attachmentsPayload;

    const initialPromptFiles = workspace.getAllFiles();
    const baseAgentMessages: LLMAgentMessage[] = buildAgentInitialMessages({
      userPrompt: request.prompt,
      baseFiles: initialPromptFiles,
      history: historyForLlm,
      stackChanged,
      contextSummary: contextSummaryText || undefined,
      inspectAnchors,
      mentionedFiles,
      approvedPlanText,
      attachments: attachmentsPayload,
      errorContext: request.errorContext,
    });
    const messagesWithVision: LLMAgentMessage[] = injectVisionReportIntoAgentMessages(
      baseAgentMessages,
      visionReport,
      {
        ...visionReportMeta,
        stripImages: shouldStripMainLoopImages,
      },
    );
    const messagesWithArchitectBrief: LLMAgentMessage[] = injectArchitectBriefIntoAgentMessages(
      messagesWithVision,
      architectBrief,
      {
        providerName: thinkingTarget.summary.providerName,
        model: thinkingTarget.model,
      },
    );
    const agentMessages: LLMAgentMessage[] = injectInheritedStyleSpecIntoAgentMessages(
      messagesWithArchitectBrief,
      isPlanMode ? null : inheritedStyleSpecPayload,
    );

    let shouldFallbackToFast = false;
    let hasRunVerifySinceLastEdit = false;
    let lastVerifyEntryFile: string | null = null;
    let artifactTitleHint: string | null = null;
    let artifactSummaryHint: string | null = null;
    let hasEmittedAnyProse = false;
    let budgetReminderInjected = false;
    let earlyExploreNudgeInjected = false;
    let stageWrapUpNudgeInjected = false;
    let renderCriticRounds = 0;
    const MAX_RENDER_CRITIC_AUTOFIX_ROUNDS = 2;
    const mediaMissingGateState = { blockedOnce: false };
    const techAuthenticityGateState = { blockedOnce: false };
    const inspectPreviewState = {
      calls: 0,
      passedSinceLastEdit: false,
      visionScoredSinceLastEdit: false,
    };
    const activeVisionTargetForTools: RenderCriticVisionTarget | null =
      siteConfig.enableRenderCriticVision
        ? visionTarget &&
          visionTarget.runtime.isConfigured &&
          visionTarget.summary.supportsVision !== false
          ? {
              providerId: visionTarget.providerId,
              providerName: visionTarget.summary.providerName,
              model: visionTarget.model,
              runtime: visionTarget.runtime,
            }
          : executionTarget.summary.supportsVision !== false
            ? {
                providerId: executionTarget.providerId,
                providerName: executionTarget.summary.providerName,
                model: executionTarget.model,
                runtime: executionTarget.runtime,
              }
            : null
        : null;
    let lastStepInputTokens = 0;
    let submittedPlan: AgentPlanSummary | null = null;
    // Plan 模式多轮修订：取同一会话最近一份已完成的计划卡，供上下文注入与兜底继承
    const previousSessionPlan: AgentPlanSummary | null = isPlanMode
      ? findLatestSessionPlan(historyRows.filter((m) => m.id !== assistantMessage.id))
      : null;
    const enrichPlanWithStyleContext = (rawPlan: AgentPlanSummary): AgentPlanSummary => {
      const mergedStyleSkills = Array.from(
        new Set([
          ...(rawPlan.styleSkills ?? []),
          ...Array.from(loadedStyleSkills),
          ...(rawPlan.styleSkills?.length || loadedStyleSkills.size > 0
            ? []
            : (previousSessionPlan?.styleSkills ?? [])),
        ]),
      ).slice(0, 6);
      const mergedStyleSpecPaths = Array.from(
        new Set([
          ...(rawPlan.styleSpecPaths ?? []),
          ...Array.from(readSkillResourcePaths),
          ...(rawPlan.styleSpecPaths?.length || readSkillResourcePaths.size > 0
            ? []
            : (previousSessionPlan?.styleSpecPaths ?? [])),
        ]),
      ).slice(0, 6);
      const visualDirection = rawPlan.visualDirection || previousSessionPlan?.visualDirection;
      return {
        ...rawPlan,
        ...(visualDirection ? { visualDirection } : {}),
        ...(mergedStyleSkills.length > 0 ? { styleSkills: mergedStyleSkills } : {}),
        ...(mergedStyleSpecPaths.length > 0 ? { styleSpecPaths: mergedStyleSpecPaths } : {}),
      };
    };
    let planToolCallingUnsupported = false;
    let planLastStepStoppedWithoutTools = false;
    if (isPlanMode && previousSessionPlan) {
      agentMessages.push({
        role: 'user',
        content: buildPreviousPlanContextMessage(previousSessionPlan),
      });
    }
    let isStuck = false;
    let forcedStopReason: AgentStopReason | null = prePausedStyleQuestion
      ? 'awaiting_question'
      : null;
    let stuckHint: string | undefined;
    let lastStepStillWorking = false;
    let questionsAskedInRun = 0;
    let pausedQuestionPayload: PausedQuestionPayload | null = prePausedStyleQuestion;
    let consultUsedInRun = 0;
    let consecutiveVerifyFailures = 0;

    const progress = new ProgressTracker(workspace.getFileMap());
    let writeStepsSinceLastCheckpoint = 0;
    const stageBudget = resolveInitialAgentStageBudget({
      isPlanMode,
      isFastLocalEditTurn,
      maxAgentSteps,
      maxTotalAgentSteps,
      maxAutoContinuations: effectiveMaxAutoContinuations,
    });
    const effectiveStageStepSpan = stageBudget.stageStepSpan;
    const effectiveMaxTotalAgentSteps = stageBudget.effectiveMaxTotalSteps;
    const effectiveRunAutoContinuations = stageBudget.effectiveMaxAutoContinuations;
    let stageEndStep = stageBudget.stageEndStep;

    const buildRunCheckpointPayload = (
      stopReason: AgentStopReason,
      checkpointBaseVersionId: string | null,
    ): {
      checkpointJson: string | null;
      checkpointSummary: AgentRunCheckpointSummary | null;
      canContinue: boolean;
    } => {
      const isAwaitingQuestion =
        stopReason === 'awaiting_question' && pausedQuestionPayload !== null;
      if ((!isAwaitingQuestion && isPlanMode) || stopReason === 'completed') {
        return {
          checkpointJson: null,
          checkpointSummary: null,
          canContinue: false,
        };
      }
      const changed = workspace.getChangedSummary();
      const changedFiles = Array.from(
        new Set([...changed.created, ...changed.modified, ...changed.deleted]),
      ).slice(0, 40);
      const rawCheckpoint: AgentRunCheckpoint = {
        version: 1,
        originalPrompt: (originalPromptForCheckpoint || request.prompt).trim().slice(0, 1500),
        baseVersionId: checkpointBaseVersionId,
        completedTasks: progress.getCompletedTasks(),
        remainingTasks: progress.getRemainingTasks(),
        lastVerifyOk: progress.lastVerifyOk,
        lastVerifyErrors: [...progress.lastVerifyErrors],
        changedFiles,
        continuationDepth: initialContinuationDepth,
        ...(stuckHint ? { stuckHint: stuckHint.slice(0, 300) } : {}),
        ...(isAwaitingQuestion && pausedQuestionPayload
          ? { pausedQuestion: pausedQuestionPayload }
          : {}),
      };
      let checkpointJson = serializeCheckpointBounded(rawCheckpoint);
      let bounded = JSON.parse(checkpointJson) as AgentRunCheckpoint;
      // 兼容尚未保留 pausedQuestion 字段的旧版序列化函数，确保 1B 暂停问题必定落库且 <= 16KB
      if (isAwaitingQuestion && pausedQuestionPayload && !bounded.pausedQuestion) {
        bounded = {
          ...bounded,
          pausedQuestion: pausedQuestionPayload,
        };
        const withQuestion = JSON.stringify(bounded);
        if (Buffer.byteLength(withQuestion, 'utf8') <= 16 * 1024) {
          checkpointJson = withQuestion;
        } else {
          const compact: AgentRunCheckpoint = {
            version: 1,
            originalPrompt: rawCheckpoint.originalPrompt.slice(0, 400),
            baseVersionId: checkpointBaseVersionId,
            completedTasks: rawCheckpoint.completedTasks.slice(0, 8),
            remainingTasks: rawCheckpoint.remainingTasks.slice(0, 8),
            lastVerifyOk: rawCheckpoint.lastVerifyOk,
            lastVerifyErrors: rawCheckpoint.lastVerifyErrors.slice(0, 3),
            changedFiles: rawCheckpoint.changedFiles.slice(0, 15),
            continuationDepth: rawCheckpoint.continuationDepth,
            pausedQuestion: pausedQuestionPayload,
          };
          bounded = compact;
          checkpointJson = JSON.stringify(compact);
        }
      }
      const rawSummary = toCheckpointSummary(bounded);
      const checkpointSummary: AgentRunCheckpointSummary | null = rawSummary
        ? {
            ...rawSummary,
            ...(isAwaitingQuestion && pausedQuestionPayload
              ? { pausedQuestion: pausedQuestionPayload }
              : {}),
          }
        : null;
      const canContinue = bounded.continuationDepth < MAX_CONTINUATION_DEPTH;
      return {
        checkpointJson,
        checkpointSummary,
        canContinue,
      };
    };

    // 自动续跑阶段被用户点击「暂停并保存」时，将已完成工具调用落盘为可续做阶段快照，避免阶段成果丢失
    finalizeAbortedContinuationHook = async (): Promise<boolean> => {
      const abortReason = abortController.signal.reason;
      if (
        abortReason === 'session_deleted' ||
        abortReason === 'user_banned' ||
        abortReason === 'user_kicked'
      ) {
        return false;
      }
      if (isPlanMode || continuationCount <= 0 || !workspace.hasChanges() || !assistantMessageId) {
        return false;
      }
      const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;
      if (!hasRunVerifySinceLastEdit) {
        try {
          const verifyRes = await verifyBuild({
            files: workspace.getFileMap(),
            frontendStack,
            backendStack,
            entryFile: lastVerifyEntryFile,
            qualityMode: 'warn_only',
          });
          hasRunVerifySinceLastEdit = true;
          consecutiveVerifyFailures = verifyRes.ok ? 0 : consecutiveVerifyFailures + 1;
          progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
          if (verifyRes.entryFile) {
            lastVerifyEntryFile = verifyRes.entryFile;
          }
        } catch {
          // 忽略暂停收尾时的编译校验异常，优先保全阶段代码
        }
      }

      const mergedFiles = workspace.getAllFiles();
      if (mergedFiles.length === 0) {
        return false;
      }
      const entryFile = resolveEntryFile(
        lastVerifyEntryFile,
        frontendStack,
        backendStack,
        baseVersion,
        mergedFiles,
      );
      const changeSummary = workspace.getChangedSummary();
      const accumulatedExplanation = getAccumulatedExplanation();
      const versionTitle =
        artifactTitleHint ||
        (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
      const versionSummary = `已暂停并保存阶段进度（共变更 ${changeSummary.totalChanged} 个文件）`;
      const assistantContent =
        accumulatedExplanation ||
        `已按你的要求暂停自动续跑并保存当前阶段进度，共变更 ${changeSummary.totalChanged} 个文件，可随时点击下方按钮继续完成剩余任务。`;

      const created = createAiVersionAtomic(db, {
        sessionId: session.id,
        parentVersionId: baseVersion?.id ?? null,
        triggerMessageId: assistantMessageId,
        assistantContent,
        tokenUsage,
        frontendStack,
        backendStack,
        entryFile,
        title: versionTitle,
        summary: versionSummary,
        files: mergedFiles,
        providerId,
        modelName: model,
      });

      const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
        'aborted',
        created.version.id,
      );
      const durationMs = finalizeRunRecord('aborted', {
        resultVersionId: created.version.id,
        stopReason: 'aborted',
        continuationCount,
        checkpointJson,
        errorCode: 'ABORTED',
        errorMessage: '用户暂停自动续跑并保存阶段进度',
      });

      try {
        await emit({
          event: 'version_created',
          data: {
            version: created.version,
            files: created.files,
          },
        });
        await emit({
          event: 'done',
          data: {
            messageId: assistantMessageId,
            versionId: created.version.id,
            usage: tokenUsage,
            runId,
            durationMs,
            isByok,
            stopReason: 'aborted',
            continuationCount,
            canContinue,
            checkpointSummary,
          },
        });
      } catch {
        // 客户端已断开时忽略写流异常，数据库快照与断点已安全落盘
      }
      return true;
    };

    // 非规划模式下若中途遇到网络闪断或上游报错，只要工作区已有可运行文件变更，自动保存阶段快照与断点，
    // 防止前面多步已验证成果被直接丢弃或在用户点「继续」时被旧版本覆写回滚。
    finalizeErrorRecoveryHook = async (code: string, message: string): Promise<boolean> => {
      if (isPlanMode || !assistantMessageId || !workspace.hasChanges()) {
        return false;
      }
      const isExecutableFrontendPathLocal = (filePath: string): boolean => {
        const lower = filePath.toLowerCase();
        if (lower.startsWith('backend/')) return false;
        if (frontendStack === 'html') return lower.endsWith('.html');
        return /\.(?:tsx|ts|jsx|js|mjs|vue)$/i.test(lower);
      };
      const changeSummary = workspace.getChangedSummary();
      const hasExecutableFrontendFileLocal =
        baseVersion === null
          ? [...changeSummary.created, ...changeSummary.modified].some(isExecutableFrontendPathLocal)
          : workspace.getAllFiles().some((f) => isExecutableFrontendPathLocal(f.path));
      if (!hasExecutableFrontendFileLocal) {
        return false;
      }

      const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;
      if (!hasRunVerifySinceLastEdit) {
        try {
          const verifyRes = await verifyBuild({
            files: workspace.getFileMap(),
            frontendStack,
            backendStack,
            entryFile: lastVerifyEntryFile,
            qualityMode: 'warn_only',
          });
          hasRunVerifySinceLastEdit = true;
          consecutiveVerifyFailures = verifyRes.ok ? 0 : consecutiveVerifyFailures + 1;
          progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
          if (verifyRes.entryFile) {
            lastVerifyEntryFile = verifyRes.entryFile;
          }
        } catch {
          // 忽略异常兜底时的编译校验错误，优先保全阶段代码
        }
      }

      const mergedFiles = workspace.getAllFiles();
      if (mergedFiles.length === 0) {
        return false;
      }
      const entryFile = resolveEntryFile(
        lastVerifyEntryFile,
        frontendStack,
        backendStack,
        baseVersion,
        mergedFiles,
      );
      const accumulatedExplanation = getAccumulatedExplanation();
      const versionTitle =
        artifactTitleHint ||
        (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
      const versionSummary = `中断前自动保存阶段进度（共变更 ${changeSummary.totalChanged} 个文件）`;
      const assistantContent =
        accumulatedExplanation ||
        `生成过程中途遇到异常，已自动保留中断前完成的 ${changeSummary.totalChanged} 个文件变更，可点击下方按钮继续完成剩余任务。`;
      const recoveryErrorMessage = `${message}（已自动保存中断前的阶段版本，可点击继续）`;

      const created = createAiVersionAtomic(db, {
        sessionId: session.id,
        parentVersionId: baseVersion?.id ?? null,
        triggerMessageId: assistantMessageId,
        assistantContent,
        tokenUsage,
        frontendStack,
        backendStack,
        entryFile,
        title: versionTitle,
        summary: versionSummary,
        files: mergedFiles,
        providerId,
        modelName: model,
      });

      // createAiVersionAtomic 会将消息标为 completed，需立刻保留 resultVersionId 并还原 error 状态提示原因
      updateMessageStatus(db, assistantMessageId, {
        content: assistantContent,
        status: 'error',
        resultVersionId: created.version.id,
        errorMessage: recoveryErrorMessage,
        tokenUsage,
      });

      if (workspaceSandboxManager.getEngineMode() === 'workspace') {
        try {
          workspaceSandboxManager.syncWorkspaceFromFiles({
            sessionId: session.id,
            files: mergedFiles,
            frontendStack,
            backendStack,
            entryFile,
            title: versionTitle,
            pruneRemovedSources: true,
          });
        } catch {
          // 磁盘同步失败不阻断阶段快照落库
        }
      }

      const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
        'error',
        created.version.id,
      );
      finalizeRunRecord('error', {
        resultVersionId: created.version.id,
        stopReason: 'error',
        continuationCount,
        checkpointJson,
        errorCode: code,
        errorMessage: recoveryErrorMessage,
      });

      try {
        await emit({
          event: 'version_created',
          data: {
            version: created.version,
            files: created.files,
          },
        });
        await emit({
          event: 'error',
          data: {
            code,
            message: recoveryErrorMessage,
            recoverable: true,
            savedVersionId: created.version.id,
            stopReason: 'error',
            continuationCount,
            canContinue,
            checkpointSummary,
          },
        });
      } catch {
        // 客户端已断连时忽略写流失败，数据库阶段版本与断点已安全落盘
      }
      return true;
    };

    let pushedGuidanceInCurrentStep = false;
    const pushAgentGuidance = (content: string) => {
      // 同一轮次内合并多条提醒避免连续 user 消息，跨轮只追加绝不改写历史前缀，保全 Prompt Cache
      if (pushedGuidanceInCurrentStep) {
        const last = agentMessages[agentMessages.length - 1];
        if (last && last.role === 'user' && (!last.images || last.images.length === 0)) {
          last.content = `${last.content}\n\n${content}`;
          return;
        }
      }
      agentMessages.push({ role: 'user', content });
      pushedGuidanceInCurrentStep = true;
    };

    const tryAutoContinue = async (
      currentStepIndex: number,
    ): Promise<'continued' | 'quota_exhausted' | 'denied'> => {
      if (isPlanMode || abortController.signal.aborted || isStuck) {
        return 'denied';
      }
      const currentFileMap = workspace.getFileMap();
      if (!progress.hasPositiveProgressInStage(currentFileMap)) {
        return 'denied';
      }
      if (continuationCount >= effectiveRunAutoContinuations) {
        return 'denied';
      }
      if (currentStepIndex >= effectiveMaxTotalAgentSteps) {
        return 'denied';
      }
      const elapsedSec = getEffectiveElapsedMs() / 1000;
      if (elapsedSec >= maxAgentDurationSec - AUTO_CONTINUE_MIN_REMAINING_SEC) {
        forcedStopReason = 'max_duration';
        return 'denied';
      }

      const inRunTokens = (mergedUsage.inputTokens ?? 0) + (mergedUsage.outputTokens ?? 0);
      const midBudget = checkMidRunTokenBudget(db, ownerId, {
        isByok,
        user: currentUser,
        quotaYmd,
        inRunTokens,
      });
      if (!midBudget.ok) {
        forcedStopReason = 'quota_exhausted';
        return 'quota_exhausted';
      }

      continuationCount += 1;
      stageEndStep = Math.min(
        effectiveMaxTotalAgentSteps,
        currentStepIndex + effectiveStageStepSpan,
      );
      stageWrapUpNudgeInjected = false;

      // 续跑前若上下文估算超 65k Token，先执行一次中间轮次工具输出安全折叠以保留前缀缓存
      const estimatedCtx = estimateAgentContextTokens(
        agentSystemPrompt,
        agentMessages,
        activeTurnTools.length,
      );
      if (Math.max(estimatedCtx, lastStepInputTokens) > CONTINUATION_CONTEXT_FOLD_TOKEN_THRESHOLD) {
        if (foldMiddleToolOutputsInPlace(agentMessages)) {
          lastStepInputTokens = 0;
        }
      }

      const reason: 'unfinished_tasks' | 'verify_failed' =
        progress.lastVerifyOk === false ? 'verify_failed' : 'unfinished_tasks';
      const handoffMessage = buildStageHandoffMessage({
        progress,
        changedSummary: workspace.getChangedSummary(),
        nextContinuationIndex: continuationCount,
        effectiveMaxAutoContinuations: effectiveRunAutoContinuations,
        nextStageEndStep: stageEndStep,
        reason,
      });
      pushAgentGuidance(handoffMessage);
      progress.markNewStage(currentFileMap);

      await emit({
        event: 'continuation_started',
        data: {
          runId,
          continuationIndex: continuationCount,
          maxContinuations: effectiveRunAutoContinuations,
          nextStepIndex: currentStepIndex + 1,
          maxTotalSteps: effectiveMaxTotalAgentSteps,
          reason,
          completedTaskCount: progress.getCompletedTasks().length,
          totalTaskCount: progress.latestTasks.length,
          verifyErrorCount:
            progress.lastVerifyOk === false ? progress.lastVerifyErrors.length : 0,
          usedTokens: inRunTokens,
        },
      });

      return 'continued';
    };

    for (let stepIndex = 1; stepIndex <= stageEndStep; stepIndex++) {
      if (abortController.signal.aborted || forcedStopReason === 'awaiting_question') {
        break;
      }

      // 全局跨步总耗时硬上限（可由 /admin 热配置，已扣除人工审批/反问等待耗时）：超时立即跳出循环，交由收尾预检与落库流程保底不丢代码
      if (getEffectiveElapsedMs() >= maxAgentDurationMs) {
        forcedStopReason = 'max_duration';
        break;
      }

      totalSteps = stepIndex;
      pushedGuidanceInCurrentStep = false;
      await emit({
        event: 'step_start',
        data: {
          runId,
          stepIndex,
          maxSteps: stageEndStep,
          phase: isPlanMode ? 'thinking' : 'execution',
          providerId,
          model,
        },
      });

      const effectiveBillableTokens = computeEffectiveBillableTokens(mergedUsage);
      const overSoftBudget = effectiveBillableTokens >= AGENT_SOFT_TOKEN_BUDGET;
      if (overSoftBudget && !budgetReminderInjected && stepIndex > 1) {
        budgetReminderInjected = true;
        pushAgentGuidance(
          `【预算收敛提醒】当前有效新增 Token（扣除缓存命中）已触及 ${Math.round(AGENT_SOFT_TOKEN_BUDGET / 1000)}k 软上限，请停止进一步发散探索，立刻完成必要代码修补、执行 verify_build 预检并直接输出简明总结结束。`,
        );
      }

      // 事中节奏纠偏（仅非 Plan 模式）
      if (!isPlanMode) {
        // 1. 防前期过度空转：放宽至第 6 步仍未写入任何代码时提醒（给前 5 步留足查文档、装包、拉素材空间）
        if (stepIndex === 6 && !workspace.hasChanges() && !earlyExploreNudgeInjected) {
          earlyExploreNudgeInjected = true;
          pushAgentGuidance(
            '【节奏纠偏提醒】前 6 轮尚未写入源码文件，请在完成必要的环境/素材准备后立即编写核心页面与组件代码。',
          );
        }

        // 2. 最终收尾预警：仅在逼近总耗时硬帽（60 秒内），或无剩余自动续跑额度且逼近最终步数硬顶时触发，避免与自动续跑打架
        const elapsedMs = getEffectiveElapsedMs();
        const remainingDurationMs = maxAgentDurationMs - elapsedMs;
        const remainingStepsAfterCurrent = stageEndStep - stepIndex;
        const nearDurationCap =
          stepIndex > 1 && remainingDurationMs <= STAGE_WRAPUP_REMAINING_SEC * 1000;
        const needWrapUpNudge = shouldInjectStageWrapUpNudge({
          stepIndex,
          stageEndStep,
          maxTotalAgentSteps: effectiveMaxTotalAgentSteps,
          continuationCount,
          effectiveMaxAutoContinuations: effectiveRunAutoContinuations,
          remainingDurationMs,
        });
        if (needWrapUpNudge && !stageWrapUpNudgeInjected) {
          stageWrapUpNudgeInjected = true;
          const remainingTasks = progress.getRemainingTasks();
          const taskBlock =
            remainingTasks.length > 0
              ? `\n当前剩余未完成任务：\n${remainingTasks
                  .slice(0, 8)
                  .map((t) => `- [${t.status}] ${t.title}`)
                  .join('\n')}`
              : '';
          const reasonPhrase = nearDurationCap
            ? `距单次任务总耗时上限仅剩约 ${Math.max(1, Math.round(remainingDurationMs / 1000))} 秒（已耗时 ${Math.round(elapsedMs / 1000)}s / 上限 ${maxAgentDurationSec}s）`
            : `距最终步数上限仅剩 ${Math.max(1, remainingStepsAfterCurrent + 1)} 轮（已耗时 ${Math.round(elapsedMs / 1000)}s / 上限 ${maxAgentDurationSec}s）`;
          pushAgentGuidance(
            `【阶段收尾预警】${reasonPhrase}。请立刻补齐当前文件、执行 verify_build 编译预检并调用 update_task_list 更新最新任务进度。${taskBlock}`,
          );
        }
      }

      // 始终保留最近 2 轮浏览器自检截图的原始像素，自动清理更早期调试截图以免撑爆多模态上下文
      pruneOldToolImagesInPlace(agentMessages, 2);

      // 保全 Prompt Cache：常规步骤严禁原地改写早期消息；仅在上下文超过阈值时安全折叠中间旧工具输出一次
      const estimatedContextTokens = estimateAgentContextTokens(
        agentSystemPrompt,
        agentMessages,
        activeTurnTools.length,
      );
      if (Math.max(estimatedContextTokens, lastStepInputTokens) > CONTEXT_FOLD_TOKEN_THRESHOLD) {
        if (foldMiddleToolOutputsInPlace(agentMessages)) {
          lastStepInputTokens = 0;
        }
      }

      const messagesForTurn = agentMessages;

      const stepToolCalls: LLMToolCall[] = [];
      let stepStreamedFiles = new Map<string, StreamedFileRecord>();
      let stepUsage: TokenUsage | null = null;
      let stepEmittedText = false;
      activeState.currentStepProse = '';

      const stepToolTracker = new ToolCallStreamTracker({
        maxToolCalls: MAX_TOOL_CALLS_PER_STEP,
        resolveToolSource: (toolName) =>
          activeMcpRouteMap.has(toolName)
            ? 'mcp'
            : activePluginRouteMap.has(toolName)
              ? 'plugin'
              : getToolSource(toolName),
        isKnownToolName: (toolName) => knownToolNames.has(toolName),
        onToolCallPreview: ({ callId, toolName, toolSource, argsPreview }) => {
          enqueueEvent({
            event: 'tool_call',
            data: {
              runId,
              stepIndex,
              callId,
              toolName,
              toolSource,
              argsPreview,
            },
          });
        },
        onFileStart: (filePath, action) => {
          enqueueEvent({ event: 'file_start', data: { path: filePath, action } });
        },
        onFileDelta: (filePath, delta) => {
          enqueueEvent({ event: 'file_delta', data: { path: filePath, delta } });
        },
        onFileEnd: (filePath) => {
          enqueueEvent({ event: 'file_end', data: { path: filePath } });
        },
      });

      // 统一多步实时流式文本与持久化回放：跨步首次收到正文时先发射 \n\n 分隔符
      const emitAgentProseDelta = (delta: string) => {
        if (!delta) {
          return;
        }
        if (!stepEmittedText) {
          if (!delta.trim()) {
            return;
          }
          if (hasEmittedAnyProse) {
            enqueueEvent({ event: 'text_delta', data: { delta: '\n\n' } });
          }
          stepEmittedText = true;
          hasEmittedAnyProse = true;
        }
        activeState.currentStepProse += delta;
        enqueueEvent({ event: 'text_delta', data: { delta } });
      };

      // 第 1 步借用 ProtocolStreamParser 防止不支持 tools 而直接吐 <snap_artifact> 的模型将 XML 裸露到对话流；Plan 模式纯只读，严禁走协议提取
      const step1Parser =
        stepIndex === 1 && !isPlanMode
          ? new ProtocolStreamParser(defaultEntry, {
              onTextDelta: (delta) => emitAgentProseDelta(delta),
            })
          : null;

      try {
        // 若上游反代先返回 200 响应头随后在产出首包前断开连接（0 chunk），安全自动重试一次当前步
        let stepReceivedAnyChunk = false;
        for (let streamAttempt = 0; streamAttempt <= 1; streamAttempt++) {
          try {
            const turnStream = runtime.plugin.streamAgentTurn!({
              systemPrompt: agentSystemPrompt,
              messages: messagesForTurn,
              tools: activeTurnTools,
              model,
              config: runtime.config,
              secrets: runtime.secrets,
              signal: abortController.signal,
              stepIndex,
              maxSteps: stageEndStep,
              context: {
                sessionId: session.id,
                userPrompt: request.prompt,
                frontendStack,
                backendStack,
                baseFiles: workspaceSeedFiles,
                history: historyForLlm,
                attachments: mainLoopAttachmentsPayload,
                errorContext: request.errorContext,
                availableSkillSlugs: catalogSlugs,
                explicitSkillSlugs: explicitSkills.map((s) => s.slug),
              },
            });

            for await (const chunk of turnStream) {
              if (abortController.signal.aborted) {
                break;
              }
              stepReceivedAnyChunk = true;
              if (chunk.type === 'reasoning_delta' && chunk.text) {
                enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
              } else if (chunk.type === 'text_delta' && chunk.text) {
                if (step1Parser) {
                  step1Parser.push(chunk.text);
                } else {
                  emitAgentProseDelta(chunk.text);
                }
              } else if (chunk.type === 'tool_call_delta') {
                stepToolTracker.pushDelta(chunk);
              } else if (chunk.type === 'tool_call_complete') {
                stepToolCalls.push(chunk.call);
              } else if (chunk.type === 'usage' && chunk.usage) {
                stepUsage = chunk.usage;
                if (typeof chunk.usage.inputTokens === 'number') {
                  lastStepInputTokens = chunk.usage.inputTokens;
                }
                if (addTokenUsage(mergedUsage, chunk.usage)) {
                  hasUsage = true;
                }
              }
            }
            break;
          } catch (streamErr) {
            const canRetryEmptyStream =
              streamAttempt === 0 &&
              !stepReceivedAnyChunk &&
              stepToolCalls.length === 0 &&
              !abortController.signal.aborted &&
              streamErr instanceof ProviderRequestError &&
              streamErr.code === 'PROVIDER_STREAM_INTERRUPTED';
            if (!canRetryEmptyStream) {
              throw streamErr;
            }
            console.warn(
              `[agent] run=${runId} step=${stepIndex} 上游在产出首包前中断流连接，1 秒后自动重试一次：${streamErr.message}`,
            );
            await new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                abortController.signal.removeEventListener('abort', onAbortSleep);
                resolve();
              }, 1000);
              const onAbortSleep = () => {
                clearTimeout(timer);
                resolve();
              };
              abortController.signal.addEventListener('abort', onAbortSleep, { once: true });
            });
            if (abortController.signal.aborted) {
              break;
            }
          }
        }
        stepStreamedFiles = stepToolTracker.finishStep();
        await eventQueue;
      } catch (turnErr) {
        // 降级层 2：第 1 步上游返回 400/422 提示不支持 tools/function 且工作区无改动 -> 仅非 Plan 模式无缝降级 fast
        if (
          stepIndex === 1 &&
          !isPlanMode &&
          !workspace.hasChanges() &&
          !abortController.signal.aborted &&
          isToolCallingUnsupportedError(turnErr)
        ) {
          const fallbackMsg =
            turnErr instanceof Error ? turnErr.message.slice(0, 200) : '模型不支持 Tool Calling';
          const fallbackCallId = `fallback_fast_${stepIndex}`;
          const fallbackArgs = { reason: fallbackMsg };
          const fallbackSummary = '当前模型不支持工具调用，已无缝降级为快速流式生成模式';

          await emit({
            event: 'tool_call',
            data: {
              runId,
              stepIndex,
              callId: fallbackCallId,
              toolName: 'fallback_fast',
              toolSource: 'builtin',
              argsPreview: fallbackArgs,
            },
          });
          await emit({
            event: 'tool_result',
            data: {
              runId,
              stepIndex,
              callId: fallbackCallId,
              toolName: 'fallback_fast',
              ok: true,
              summary: fallbackSummary,
              durationMs: 0,
            },
          });

          createGenerationStep(db, {
            runId,
            stepIndex,
            callId: fallbackCallId,
            kind: 'fallback',
            toolName: 'fallback_fast',
            toolSource: 'builtin',
            argsPreview: fallbackArgs,
            resultSummary: fallbackSummary,
            isError: false,
            durationMs: 0,
          });
          await emit({
            event: 'step_end',
            data: { runId, stepIndex, usage: null },
          });
          activeMode = 'fast';
          shouldFallbackToFast = true;
          updateGenerationRun(db, runId, { mode: 'fast' });
          break;
        }
        // Plan 模式遇工具调用不支持：保持 activeMode = 'plan' 绝不改写为 fast，直接跳出走只读兜底计划卡
        if (
          isPlanMode &&
          !abortController.signal.aborted &&
          isToolCallingUnsupportedError(turnErr)
        ) {
          await emit({
            event: 'step_end',
            data: { runId, stepIndex, usage: null },
          });
          planToolCallingUnsupported = true;
          break;
        }
        throw turnErr;
      }

      if (abortController.signal.aborted) {
        break;
      }

      // 分支 A：本步无任何工具调用
      if (stepToolCalls.length === 0) {
        if (step1Parser) {
          const parsedStep1 = step1Parser.finish();
          await eventQueue;

          // 降级层 3：第 1 步模型未调用工具但直接输出了 <snap_artifact> 或 Markdown 代码块（Plan 模式严禁提取写入）
          if (parsedStep1.fileOps.length > 0 && !isPlanMode) {
            const fallbackStart = Date.now();
            const extractCallId = `protocol_extract_${stepIndex}`;
            let appliedCount = 0;
            for (const op of parsedStep1.fileOps) {
              if (op.action === 'delete') {
                const del = workspace.deleteFile(op.path);
                if (del.deleted) {
                  await emit({ event: 'file_start', data: { path: del.path, action: 'delete' } });
                  await emit({ event: 'file_end', data: { path: del.path } });
                  appliedCount += 1;
                }
              } else {
                const written = workspace.writeFile(op.path, op.content);
                await emit({ event: 'file_start', data: { path: written.path, action: 'upsert' } });
                await emit({
                  event: 'file_delta',
                  data: { path: written.path, delta: op.content },
                });
                await emit({ event: 'file_end', data: { path: written.path } });
                appliedCount += 1;
              }
            }

            artifactTitleHint = parsedStep1.artifactMeta.title;
            artifactSummaryHint = parsedStep1.artifactMeta.summary;
            if (parsedStep1.artifactMeta.entry) {
              lastVerifyEntryFile = parsedStep1.artifactMeta.entry;
            }
            activeState.currentStepProse = '';
            appendExplanationSegment(parsedStep1.explanationText);

            const extractDurationMs = Date.now() - fallbackStart;
            const extractArgs = {
              fileCount: appliedCount,
              usedMarkdownFallback: parsedStep1.usedFallback,
            };
            const extractSummary = `模型直接输出了源码文本，已自动解析并写入 ${appliedCount} 个文件到工作区`;

            await emit({
              event: 'tool_call',
              data: {
                runId,
                stepIndex,
                callId: extractCallId,
                toolName: 'protocol_extract',
                toolSource: 'builtin',
                argsPreview: extractArgs,
              },
            });
            await emit({
              event: 'tool_result',
              data: {
                runId,
                stepIndex,
                callId: extractCallId,
                toolName: 'protocol_extract',
                ok: true,
                summary: extractSummary,
                durationMs: extractDurationMs,
              },
            });

            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: extractCallId,
              kind: 'fallback',
              toolName: 'protocol_extract',
              toolSource: 'builtin',
              argsPreview: extractArgs,
              resultSummary: extractSummary,
              isError: false,
              durationMs: extractDurationMs,
            });

            // 补跑 verify_build 预检
            const verifyRes = await verifyBuild({
              files: workspace.getFileMap(),
              frontendStack,
              backendStack,
              entryFile: lastVerifyEntryFile,
              qualityMode: 'warn_only',
            });
            hasRunVerifySinceLastEdit = true;
            progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
            if (verifyRes.entryFile) {
              lastVerifyEntryFile = verifyRes.entryFile;
            }

            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: null,
              kind: 'verify',
              toolName: 'verify_build',
              toolSource: 'builtin',
              argsPreview: { entry_file: verifyRes.entryFile },
              resultSummary: verifyRes.ok
                ? `编译预检通过（入口：${verifyRes.entryFile}，${verifyRes.durationMs}ms）`
                : `编译预检发现 ${verifyRes.errors.length} 处错误（${verifyRes.durationMs}ms）`,
              isError: !verifyRes.ok,
              durationMs: verifyRes.durationMs,
            });

            await emit({
              event: 'verify_result',
              data: {
                runId,
                stepIndex,
                ok: verifyRes.ok,
                errorCount: verifyRes.errors.length,
                errors: verifyRes.errors,
                warnings: verifyRes.warnings,
              },
            });

            await emit({
              event: 'step_end',
              data: { runId, stepIndex, usage: stepUsage },
            });
            lastStepStillWorking = false;
            break;
          }

          const step1ProseText = parsedStep1.explanationText;
          activeState.currentStepProse = '';
          appendExplanationSegment(step1ProseText);
          await emit({
            event: 'step_end',
            data: { runId, stepIndex, usage: stepUsage },
          });
          lastStepStillWorking = false;
          break;
        }

        const stepProseText = activeState.currentStepProse;
        appendExplanationSegment(stepProseText);
        activeState.currentStepProse = '';

        // 若模型提前停止调用工具且已有未验证的代码变更，先自动预检一次：通过且无剩余任务则直接完成，失败则带报错尝试续跑
        if (!isPlanMode && workspace.hasChanges() && !hasRunVerifySinceLastEdit) {
          const verifyRes = await verifyBuild({
            files: workspace.getFileMap(),
            frontendStack,
            backendStack,
            entryFile: lastVerifyEntryFile,
            qualityMode: 'warn_only',
          });
          hasRunVerifySinceLastEdit = true;
          consecutiveVerifyFailures = verifyRes.ok ? 0 : consecutiveVerifyFailures + 1;
          progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
          if (verifyRes.entryFile) {
            lastVerifyEntryFile = verifyRes.entryFile;
          }

          createGenerationStep(db, {
            runId,
            stepIndex,
            callId: null,
            kind: 'verify',
            toolName: 'verify_build',
            toolSource: 'builtin',
            argsPreview: { entry_file: verifyRes.entryFile, autoCheckOnStop: true },
            resultSummary: verifyRes.ok
              ? `编译预检通过（入口：${verifyRes.entryFile}，${verifyRes.durationMs}ms）`
              : `编译预检发现 ${verifyRes.errors.length} 处错误（${verifyRes.durationMs}ms）`,
            isError: !verifyRes.ok,
            durationMs: verifyRes.durationMs,
          });

          await emit({
            event: 'verify_result',
            data: {
              runId,
              stepIndex,
              ok: verifyRes.ok,
              errorCount: verifyRes.errors.length,
              errors: verifyRes.errors,
              warnings: verifyRes.warnings,
            },
          });
        }

        await emit({
          event: 'step_end',
          data: { runId, stepIndex, usage: stepUsage },
        });

        if (!isPlanMode) {
          const normallyCompleted =
            (!workspace.hasChanges() &&
              !progress.hasUnfinishedTasks() &&
              progress.lastVerifyOk !== false) ||
            (workspace.hasChanges() &&
              hasRunVerifySinceLastEdit &&
              progress.lastVerifyOk === true &&
              !progress.hasUnfinishedTasks());

          if (!normallyCompleted) {
            agentMessages.push({
              role: 'assistant',
              content: stepProseText.trim() || '（本步未调用工具）',
            });
            pushedGuidanceInCurrentStep = false;
            const continueOutcome = await tryAutoContinue(stepIndex);
            if (continueOutcome === 'continued') {
              lastStepStillWorking = true;
              continue;
            }
          } else if (
            workspace.hasChanges() &&
            progress.lastVerifyOk === true &&
            renderCriticRounds <= MAX_RENDER_CRITIC_AUTOFIX_ROUNDS &&
            !abortController.signal.aborted &&
            (!isFastLocalEditTurn || renderCriticRounds > 0)
          ) {
            // 服务端无头全页面视觉自审（Render Critic + axe-core + 独立 Vision MLLM 审美复核）：
            // 即使 inspect_preview 已通过技术 P0，非局部微调构建在开启 Vision 时仍触发 1 次独立全页面审美验收
            const latestSiteOps = siteConfigService.getConfig(db);
            const criticVisionTarget: RenderCriticVisionTarget | null =
              latestSiteOps.enableRenderCritic && latestSiteOps.enableRenderCriticVision
                ? visionTarget &&
                  visionTarget.runtime.isConfigured &&
                  visionTarget.summary.supportsVision !== false
                  ? {
                      providerId: visionTarget.providerId,
                      providerName: visionTarget.summary.providerName,
                      model: visionTarget.model,
                      runtime: visionTarget.runtime,
                    }
                  : executionTarget.summary.supportsVision !== false
                    ? {
                        providerId: executionTarget.providerId,
                        providerName: executionTarget.summary.providerName,
                        model: executionTarget.model,
                        runtime: executionTarget.runtime,
                      }
                    : null
                : null;
            const needsTechnicalCritic = !inspectPreviewState.passedSinceLastEdit;
            const needsVisionAestheticCritic =
              !isFastLocalEditTurn &&
              latestSiteOps.enableRenderCriticVision &&
              !inspectPreviewState.visionScoredSinceLastEdit &&
              criticVisionTarget !== null;
            const needsPostBuildCritic =
              latestSiteOps.enableRenderCritic &&
              (needsTechnicalCritic || needsVisionAestheticCritic);

            if (needsPostBuildCritic) {
              const criticRoundIndex = renderCriticRounds + 1;
              renderCriticRounds = criticRoundIndex;

              if (criticVisionTarget) {
                await emit({
                  event: 'model_phase_switched',
                  data: {
                    runId,
                    phase: 'critic',
                    fromPhase: 'execution',
                    providerId: criticVisionTarget.providerId,
                    providerName: criticVisionTarget.providerName,
                    model: criticVisionTarget.model,
                    reason: `正在执行全页面真机渲染与视觉审美验收（第 ${criticRoundIndex} 轮）`,
                  },
                });
              }

              let liveCriticImages: LLMAttachmentImage[] = [];
              let criticRes: RenderCriticResult;
              if (workspaceSandboxManager.getEngineMode() === 'workspace') {
                const liveSb = await workspaceSandboxManager.ensureLivePreview({
                  sessionId: session.id,
                  ownerId,
                  filesOverride: workspace.getFileMap(),
                  frontendStack,
                  backendStack,
                  entryFile: lastVerifyEntryFile,
                  title: session.title,
                  signal: abortController.signal,
                });
                const targetCriticUrl = liveSb.internalPreviewUrl || liveSb.previewUrl;
                if (liveSb.status === 'running' && targetCriticUrl) {
                  const live = await inspectLivePreviewUrl({
                    baseUrl: targetCriticUrl,
                    runId,
                    mode: 'audit',
                    includeTablet: true,
                    includeMobile: true,
                    visionTarget: latestSiteOps.enableRenderCriticVision ? criticVisionTarget : null,
                    skipExternalVisionWhenDirect: false,
                    userPrompt: request.prompt,
                    signal: abortController.signal,
                  });
                  if (mainLoopSupportsVision && live.screenshots.length > 0) {
                    liveCriticImages = live.screenshots
                      .filter((s) => Boolean(s.base64))
                      .slice(0, 4)
                      .map((s, idx) => ({
                        id: `critic-r${criticRoundIndex}-${idx}`,
                        name: `${s.label}.jpg`,
                        mimeType: s.mimeType || 'image/jpeg',
                        base64: s.base64,
                      }));
                  }
                  const toVp = (
                    vp: typeof live.desktop,
                    vpName: 'desktop' | 'tablet' | 'mobile',
                  ) =>
                    vp
                      ? {
                          viewport: vpName,
                          width: vp.width,
                          height: vp.height,
                          rootHeight: vp.rootHeight,
                          isEmptyRoot: vp.isEmptyRoot,
                          textLength: vp.textLength,
                          horizontalOverflowPx: vp.horizontalOverflowPx,
                          brokenImages: vp.brokenImages,
                          loadedFontsCount: vp.loadedFontFamilies?.length ?? 0,
                          loadedFontFamilies: vp.loadedFontFamilies ?? [],
                          canvasCount: vp.canvasCount,
                          largeEmojiNodesCount: vp.designHealthSignals?.largeEmojiCount ?? 0,
                          nestedBorderDepth3PlusCount: 0,
                          runtimeErrors: vp.consoleErrors,
                          consoleWarnings: vp.consoleWarnings,
                          cspViolations: [],
                          axeViolations: vp.axeViolations,
                          screenshotBase64: vp.screenshotBase64,
                          ...(vp.midPageScreenshotBase64
                            ? { midPageScreenshotBase64: vp.midPageScreenshotBase64 }
                            : {}),
                        }
                      : null;
                  const axeCount =
                    (live.desktop?.axeViolations.reduce((s, v) => s + v.nodeCount, 0) ?? 0) +
                    (live.mobile?.axeViolations.reduce((s, v) => s + v.nodeCount, 0) ?? 0);
                  criticRes = {
                    passed: live.passed,
                    skipped: live.skipped,
                    skipReason: live.skipReason,
                    entryFile: lastVerifyEntryFile ?? '',
                    detectedTheme: 'dark',
                    desktop: toVp(live.desktop, 'desktop'),
                    tablet: toVp(live.tablet, 'tablet'),
                    mobile: toVp(live.mobile, 'mobile'),
                    p0Issues: live.p0Issues,
                    axeViolationCount: axeCount,
                    vision: live.vision,
                    durationMs: live.durationMs,
                  };
                } else {
                  criticRes = await runRenderCritic({
                    db,
                    files: workspace.getFileMap(),
                    frontendStack,
                    backendStack,
                    entryFile: lastVerifyEntryFile,
                    enableCjkFonts: latestSiteOps.enableSandboxCjkFonts,
                    userPrompt: request.prompt,
                    includeTablet: true,
                    enableInteractiveSmoke: false,
                    enableVisionCritique: latestSiteOps.enableRenderCriticVision,
                    visionTarget: criticVisionTarget,
                    signal: abortController.signal,
                  });
                }
              } else {
                criticRes = await runRenderCritic({
                  db,
                  files: workspace.getFileMap(),
                  frontendStack,
                  backendStack,
                  entryFile: lastVerifyEntryFile,
                  enableCjkFonts: latestSiteOps.enableSandboxCjkFonts,
                  userPrompt: request.prompt,
                  includeTablet: true,
                  enableInteractiveSmoke: false,
                  enableVisionCritique: latestSiteOps.enableRenderCriticVision,
                  visionTarget: criticVisionTarget,
                  signal: abortController.signal,
                });
              }

              inspectPreviewState.passedSinceLastEdit = criticRes.passed || criticRes.skipped;
              inspectPreviewState.visionScoredSinceLastEdit = true;

              if (criticRes.vision?.usage && addTokenUsage(mergedUsage, criticRes.vision.usage)) {
                hasUsage = true;
              }

              const canAutoFixNow =
                !criticRes.skipped &&
                !criticRes.passed &&
                criticRoundIndex <= MAX_RENDER_CRITIC_AUTOFIX_ROUNDS &&
                stepIndex < stageEndStep &&
                Date.now() - runStartTime < maxAgentDurationMs - 25_000;

              const desktopOverflowPx = criticRes.desktop?.horizontalOverflowPx ?? 0;
              const mobileOverflowPx = criticRes.mobile?.horizontalOverflowPx ?? 0;
              const brokenImagesCount =
                (criticRes.desktop?.brokenImages.length ?? 0) +
                (criticRes.mobile?.brokenImages.length ?? 0);

              if (criticRes.skipped && criticRoundIndex === 1) {
                const skipReason = criticRes.skipReason ?? 'skipped';
                const humanSummary = formatBrowserSkipHumanReason(skipReason);
                createGenerationStep(db, {
                  runId,
                  stepIndex,
                  callId: `render_critic_skipped_${skipReason.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`,
                  kind: 'verify',
                  toolName: 'render_critic',
                  toolSource: 'builtin',
                  argsPreview: { skipped: true, skipReason },
                  resultSummary: `${humanSummary}（${skipReason}），不视为页面渲染错误`,
                  isError: false,
                  durationMs: criticRes.durationMs,
                });
              }

              if (!criticRes.skipped) {
                const criticSummary = criticRes.passed
                  ? `双视口视觉验收通过${criticRes.vision ? `（评分 ${criticRes.vision.score}/5）` : ''}（桌面/移动溢出 ${desktopOverflowPx}/${mobileOverflowPx}px，axe 违规 ${criticRes.axeViolationCount}，${criticRes.durationMs}ms）`
                  : `双视口视觉验收发现 ${criticRes.p0Issues.length} 处硬伤${criticRes.vision ? `（评分 ${criticRes.vision.score}/5）` : ''}${canAutoFixNow ? '，正在静默自动定向修补' : ''}`;

                createGenerationStep(db, {
                  runId,
                  stepIndex,
                  callId: `render_critic_round_${criticRoundIndex}`,
                  kind: 'verify',
                  toolName: 'render_critic',
                  toolSource: 'builtin',
                  argsPreview: {
                    round: criticRoundIndex,
                    passed: criticRes.passed,
                    score: criticRes.vision?.score ?? null,
                    desktopOverflowPx,
                    mobileOverflowPx,
                    brokenImagesCount,
                    axeViolationCount: criticRes.axeViolationCount,
                    p0Issues: criticRes.p0Issues,
                    willAutoFix: canAutoFixNow,
                  },
                  resultSummary: criticSummary,
                  isError: !criticRes.passed,
                  durationMs: criticRes.durationMs,
                });

                await emit({
                  event: 'render_critic_result',
                  data: {
                    runId,
                    stepIndex,
                    round: criticRoundIndex,
                    passed: criticRes.passed,
                    score: criticRes.vision?.score ?? null,
                    desktopOverflowPx,
                    mobileOverflowPx,
                    brokenImagesCount,
                    axeViolationCount: criticRes.axeViolationCount,
                    p0Issues: criticRes.p0Issues,
                    ...(criticRes.vision?.summary ? { visionSummary: criticRes.vision.summary } : {}),
                    willAutoFix: canAutoFixNow,
                    durationMs: criticRes.durationMs,
                  },
                });
              }

              if (canAutoFixNow) {
                if (criticVisionTarget) {
                  await emit({
                    event: 'model_phase_switched',
                    data: {
                      runId,
                      phase: 'execution',
                      fromPhase: 'critic',
                      providerId: executionTarget.providerId,
                      providerName: executionTarget.summary.providerName,
                      model: executionTarget.model,
                      reason: `视觉验收发现问题，已切回执行模型定向修补（${criticRoundIndex}/${MAX_RENDER_CRITIC_AUTOFIX_ROUNDS} 轮）`,
                    },
                  });
                }
                agentMessages.push({
                  role: 'assistant',
                  content: stepProseText.trim() || '已完成当前版本构建与预检。',
                });
                agentMessages.push({
                  role: 'user',
                  content: formatRenderCriticFeedbackMessage(criticRes),
                  ...(liveCriticImages.length > 0 ? { images: liveCriticImages } : {}),
                });
                hasRunVerifySinceLastEdit = false;
                lastStepStillWorking = true;
                continue;
              }
            }
          }
        }

        lastStepStillWorking = false;
        if (isPlanMode) {
          planLastStepStoppedWithoutTools = true;
        }
        break;
      }

      // 分支 B：执行本步工具调用（单步上限 8 个，截断后保证 assistant.toolCalls 与 tool 结果一一对应）
      // 相邻无副作用只读内置工具合并为批次经 Promise.all 并行执行，严格按原序落库并回填 agentMessages；
      // 写文件、删除、校验、import_attachment、脚本审批及外部 MCP/Plugin 工具严格按原序串行执行。
      const executedCalls = stepToolCalls.slice(0, MAX_TOOL_CALLS_PER_STEP);
      let stepVerifyHitSameError = false;
      let stepRanVerifyOk = false;
      let stepRanVerifyFailed = false;
      let stepExecutedQuestion = false;
      let stepLoadedNewSkill = false;
      let stepGeneratedMedia = false;
      let stepRanDiagnosticTool = false;
      const stepDiagnosticParts: string[] = [];
      let pausedForQuestion = false;
      const stepProse = (
        step1Parser ? step1Parser.getExplanationText() : activeState.currentStepProse
      ).trim();
      activeState.currentStepProse = '';
      appendExplanationSegment(stepProse);

      agentMessages.push({
        role: 'assistant',
        content: stepProse,
        toolCalls: executedCalls,
      });

      const isReadOnlyBuiltinCall = (call: LLMToolCall): boolean =>
        !activeMcpRouteMap.has(call.name) &&
        !activePluginRouteMap.has(call.name) &&
        READ_ONLY_TOOLS.has(call.name);

      const isParallelSafeBuiltinCall = (call: LLMToolCall): boolean =>
        isReadOnlyBuiltinCall(call) ||
        (!activeMcpRouteMap.has(call.name) &&
          !activePluginRouteMap.has(call.name) &&
          (call.name === 'generate_image' || call.name === 'search_stock_image'));

      const primaryAskIdx = executedCalls.findIndex((call) => call.name === 'ask_user_question');
      const shouldPartitionAskTurn =
        primaryAskIdx !== -1 &&
        allowAskUserQuestion &&
        questionsAskedInRun < MAX_QUESTIONS_PER_RUN;

      if (shouldPartitionAskTurn) {
        // 并行工具冲突分区调度：先执行同轮纯只读探索，再串行执行首个 ask_user_question，
        // 同轮其余写工具/副作用工具/重复提问一律延后并按原顺序 1:1 回填合成 tool_result 闭合协议。
        const toolMessagesByIdx = new Map<number, LLMAgentMessage>();
        const readonlyEntries = executedCalls
          .map((call, idx) => ({
            call,
            idx,
            toolSource: getToolSource(call.name),
            argsPreview: sanitizeArgsPreview(call.name, call.arguments),
          }))
          .filter((item) => isReadOnlyBuiltinCall(item.call));

        if (readonlyEntries.length > 0 && !abortController.signal.aborted) {
          for (const item of readonlyEntries) {
            totalToolCalls += 1;
            await emit({
              event: 'tool_call',
              data: {
                runId,
                stepIndex,
                callId: item.call.id,
                toolName: item.call.name,
                toolSource: item.toolSource,
                argsPreview: item.argsPreview,
              },
            });
          }

          const readonlyResults = await Promise.all(
            readonlyEntries.map(async (item) => {
              const toolRes = await executeAgentTool(item.call, {
                db,
                workspace,
                frontendStack,
                backendStack,
                runId,
                sessionId: session.id,
                messageId: assistantMessage.id,
                ownerId,
                executionSupportsVision: mainLoopSupportsVision,
                allowUserSkillScripts,
                availableSkillSlugs: catalogSlugs,
                loadedStyleSkills,
                mediaBudget,
                attachments: attachmentTextFiles,
                imageAttachments: sessionImageAssets,
                signal: abortController.signal,
                planModeOnly: isPlanMode,
              });
              return { ...item, toolRes };
            }),
          );

          if (!abortController.signal.aborted) {
            for (const { call, idx, toolSource, argsPreview, toolRes } of readonlyResults) {
              if (toolRes.loadedSkillSlug) {
                if (!usedSkills.has(toolRes.loadedSkillSlug)) {
                  stepLoadedNewSkill = true;
                }
                usedSkills.add(toolRes.loadedSkillSlug);
                if (toolRes.loadedSkillSlug.startsWith('ui-style-')) {
                  loadedStyleSkills.add(toolRes.loadedSkillSlug);
                }
              }
              if (toolRes.loadedSkillResourcePath) {
                readSkillResourcePaths.add(toolRes.loadedSkillResourcePath);
              }
              await emit({
                event: 'tool_result',
                data: {
                  runId,
                  stepIndex,
                  callId: call.id,
                  toolName: call.name,
                  ok: toolRes.ok,
                  summary: toolRes.summary,
                  durationMs: toolRes.durationMs,
                },
              });
              createGenerationStep(db, {
                runId,
                stepIndex,
                callId: call.id,
                kind: 'tool_call',
                toolName: call.name,
                toolSource,
                argsPreview,
                resultSummary: toolRes.summary,
                isError: !toolRes.ok,
                durationMs: toolRes.durationMs,
              });
              toolMessagesByIdx.set(idx, {
                role: 'tool',
                toolCallId: call.id,
                toolName: call.name,
                content: toolRes.llmOutput,
                isError: !toolRes.ok,
              });
            }
          }
        }

        if (!abortController.signal.aborted) {
          const primaryCall = executedCalls[primaryAskIdx];
          totalToolCalls += 1;
          const primaryArgsPreview = sanitizeArgsPreview(primaryCall.name, primaryCall.arguments);
          await emit({
            event: 'tool_call',
            data: {
              runId,
              stepIndex,
              callId: primaryCall.id,
              toolName: primaryCall.name,
              toolSource: 'builtin',
              argsPreview: primaryArgsPreview,
            },
          });

          const normalized = normalizeAskUserQuestions(primaryCall.arguments);
          if (!normalized.ok) {
            const errSummary = `提问参数无效：${normalized.error.slice(0, 90)}`;
            await emit({
              event: 'tool_result',
              data: {
                runId,
                stepIndex,
                callId: primaryCall.id,
                toolName: primaryCall.name,
                ok: false,
                summary: errSummary,
                durationMs: 0,
              },
            });
            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: primaryCall.id,
              kind: 'tool_call',
              toolName: primaryCall.name,
              toolSource: 'builtin',
              argsPreview: primaryArgsPreview,
              resultSummary: errSummary,
              isError: true,
              durationMs: 0,
            });
            toolMessagesByIdx.set(primaryAskIdx, {
              role: 'tool',
              toolCallId: primaryCall.id,
              toolName: primaryCall.name,
              content: normalized.error,
              isError: true,
            });
          } else {
            questionsAskedInRun += 1;
            stepExecutedQuestion = true;

            const questionWaitStart = Date.now();
            let qOutcome: Awaited<ReturnType<typeof questionCoordinator.requestQuestion>>;
            try {
              qOutcome = await questionCoordinator.requestQuestion({
                db,
                sessionId: session.id,
                runId,
                stepIndex,
                callId: primaryCall.id,
                title: normalized.title,
                questions: normalized.questions,
                timeoutSec: questionTimeoutSec,
                timeoutAction: questionTimeoutAction,
                signal: abortController.signal,
                emit,
              });
            } finally {
              pausedDurationMs += Math.max(0, Date.now() - questionWaitStart);
            }

            if (qOutcome.status !== 'aborted' && !abortController.signal.aborted) {
              await emit({
                event: 'tool_result',
                data: {
                  runId,
                  stepIndex,
                  callId: primaryCall.id,
                  toolName: primaryCall.name,
                  ok: true,
                  summary: qOutcome.summary,
                  durationMs: qOutcome.durationMs,
                },
              });

              if (qOutcome.status === 'timeout_paused') {
                pausedQuestionPayload = {
                  questionId: qOutcome.questionId ?? crypto.randomUUID(),
                  ...(normalized.title ? { title: normalized.title } : {}),
                  questions: normalized.questions,
                  createdAt: qOutcome.createdAt,
                };
                forcedStopReason = 'awaiting_question';
                pausedForQuestion = true;
              } else {
                toolMessagesByIdx.set(primaryAskIdx, {
                  role: 'tool',
                  toolCallId: primaryCall.id,
                  toolName: primaryCall.name,
                  content: formatQuestionAnswersForLlm(normalized.questions, qOutcome),
                  isError: false,
                });
              }
            }
          }
        }

        if (!pausedForQuestion && !abortController.signal.aborted) {
          for (let idx = 0; idx < executedCalls.length; idx++) {
            if (toolMessagesByIdx.has(idx)) {
              continue;
            }
            const skippedCall = executedCalls[idx];
            totalToolCalls += 1;
            const mcpRoute = activeMcpRouteMap.get(skippedCall.name);
            const pluginRoute = activePluginRouteMap.get(skippedCall.name);
            const toolSource = mcpRoute
              ? 'mcp'
              : pluginRoute
                ? 'plugin'
                : getToolSource(skippedCall.name);
            const argsPreview = sanitizeArgsPreview(skippedCall.name, skippedCall.arguments);

            await emit({
              event: 'tool_call',
              data: {
                runId,
                stepIndex,
                callId: skippedCall.id,
                toolName: skippedCall.name,
                toolSource,
                argsPreview,
              },
            });

            const isDuplicateAsk = skippedCall.name === 'ask_user_question';
            const summary = isDuplicateAsk
              ? '单轮仅允许 1 次澄清提问，已忽略重复提问'
              : `因本轮先发起澄清提问，已延后执行 ${skippedCall.name}`;
            const llmOutput = isDuplicateAsk
              ? '单轮仅允许发起 1 次 ask_user_question，已忽略重复提问。请依据上方用户回答继续推进，不要再次提问。'
              : `因本轮先向用户发起澄清提问，该工具（${skippedCall.name}）已延后执行且未生效，请收到用户回答后再按最终方案调用。`;

            await emit({
              event: 'tool_result',
              data: {
                runId,
                stepIndex,
                callId: skippedCall.id,
                toolName: skippedCall.name,
                ok: false,
                summary,
                durationMs: 0,
              },
            });

            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: skippedCall.id,
              kind: 'tool_call',
              toolName: skippedCall.name,
              toolSource,
              argsPreview,
              resultSummary: summary,
              isError: false,
              durationMs: 0,
            });

            toolMessagesByIdx.set(idx, {
              role: 'tool',
              toolCallId: skippedCall.id,
              toolName: skippedCall.name,
              content: llmOutput,
              isError: true,
            });
          }

          // 严格按 executedCalls 原顺序回填全部 tool 消息，满足 OpenAI / Claude / Gemini 的 1:1 协议闭合要求
          for (let idx = 0; idx < executedCalls.length; idx++) {
            const msg = toolMessagesByIdx.get(idx);
            if (msg) {
              agentMessages.push(msg);
            }
          }
        }
      } else {
        const executionBatches: Array<{ parallel: boolean; calls: LLMToolCall[] }> = [];
        for (const call of executedCalls) {
          const canParallel = isParallelSafeBuiltinCall(call);
          const prev = executionBatches[executionBatches.length - 1];
          if (canParallel && prev && prev.parallel) {
            prev.calls.push(call);
          } else if (canParallel) {
            executionBatches.push({ parallel: true, calls: [call] });
          } else {
            executionBatches.push({ parallel: false, calls: [call] });
          }
        }

        for (const batch of executionBatches) {
          if (abortController.signal.aborted) {
            break;
          }

          if (batch.parallel && batch.calls.length > 1) {
            const preparedBatch = batch.calls.map((call) => ({
              call,
              toolSource: getToolSource(call.name),
              argsPreview: sanitizeArgsPreview(call.name, call.arguments),
            }));

            for (const item of preparedBatch) {
              totalToolCalls += 1;
              await emit({
                event: 'tool_call',
                data: {
                  runId,
                  stepIndex,
                  callId: item.call.id,
                  toolName: item.call.name,
                  toolSource: item.toolSource,
                  argsPreview: item.argsPreview,
                },
              });
            }

            const batchResults = await Promise.all(
              preparedBatch.map(async (item) => {
                const toolRes = await executeAgentTool(item.call, {
                  db,
                  workspace,
                  frontendStack,
                  backendStack,
                  runId,
                  sessionId: session.id,
                  messageId: assistantMessage.id,
                  ownerId,
                  executionSupportsVision: mainLoopSupportsVision,
                  allowUserSkillScripts,
                  availableSkillSlugs: catalogSlugs,
                  loadedStyleSkills,
                  mediaBudget,
                  attachments: attachmentTextFiles,
                  imageAttachments: sessionImageAssets,
                  signal: abortController.signal,
                  planModeOnly: isPlanMode,
                });
                return { ...item, toolRes };
              }),
            );

            if (abortController.signal.aborted) {
              break;
            }

            for (const { call, toolSource, argsPreview, toolRes } of batchResults) {
              if (toolRes.loadedSkillSlug) {
                if (!usedSkills.has(toolRes.loadedSkillSlug)) {
                  stepLoadedNewSkill = true;
                }
                usedSkills.add(toolRes.loadedSkillSlug);
                if (toolRes.loadedSkillSlug.startsWith('ui-style-')) {
                  loadedStyleSkills.add(toolRes.loadedSkillSlug);
                }
              }
              if (toolRes.loadedSkillResourcePath) {
                readSkillResourcePaths.add(toolRes.loadedSkillResourcePath);
              }
              if (registerGeneratedImageAssets(toolRes.generatedImageAssets)) {
                stepGeneratedMedia = true;
              }
              if (call.name === 'web_search' || call.name === 'fetch_url') {
                stepRanDiagnosticTool = true;
                stepDiagnosticParts.push(
                  `${call.name}:${JSON.stringify(argsPreview).slice(0, 120)}:${toolRes.ok}`,
                );
              }

              const mediaPreviews = [
                ...toStepMediaPreviews(toolRes.generatedImageAssets),
                ...(toolRes.stepMediaPreviews ?? []),
              ].slice(0, 6);
              const persistedArgsPreview =
                mediaPreviews.length > 0 ? { ...argsPreview, mediaPreviews } : argsPreview;

              await emit({
                event: 'tool_result',
                data: {
                  runId,
                  stepIndex,
                  callId: call.id,
                  toolName: call.name,
                  ok: toolRes.ok,
                  summary: toolRes.summary,
                  durationMs: toolRes.durationMs,
                  ...(mediaPreviews.length > 0 ? { mediaPreviews } : {}),
                },
              });

              createGenerationStep(db, {
                runId,
                stepIndex,
                callId: call.id,
                kind: 'tool_call',
                toolName: call.name,
                toolSource,
                argsPreview: persistedArgsPreview,
                resultSummary: toolRes.summary,
                isError: !toolRes.ok,
                durationMs: toolRes.durationMs,
              });

              agentMessages.push({
                role: 'tool',
                toolCallId: call.id,
                toolName: call.name,
                content: toolRes.llmOutput,
                isError: !toolRes.ok,
              });
            }
            continue;
          }

          for (const call of batch.calls) {
            if (abortController.signal.aborted) {
              break;
            }

            totalToolCalls += 1;
            const mcpRoute = activeMcpRouteMap.get(call.name);
            const pluginRoute = activePluginRouteMap.get(call.name);
            const toolSource = mcpRoute
              ? 'mcp'
              : pluginRoute
                ? 'plugin'
                : getToolSource(call.name);
            const argsPreview = sanitizeArgsPreview(call.name, call.arguments);

            await emit({
              event: 'tool_call',
              data: {
                runId,
                stepIndex,
                callId: call.id,
                toolName: call.name,
                toolSource,
                argsPreview,
              },
            });

            let toolRes: AgentToolExecutionResult | null = null;
            let approvalBlocked = false;

            // Plan 模式只读强拦截：先于脚本预检、MCP、插件与审批弹窗阻断所有非只读工具
            if (isPlanMode && !PLAN_MODE_READONLY_TOOLS.has(call.name)) {
              toolRes = {
                ok: false,
                toolName: call.name,
                toolSource,
                summary: `规划模式已拦截写工具：${call.name}`,
                llmOutput: `当前处于只读规划模式（Plan Mode），严禁调用 "${call.name}"。请仅使用只读工具分析并调用 submit_plan 提交计划。`,
                durationMs: 0,
              };
              approvalBlocked = true;
            } else if (call.name === 'ask_user_question') {
              const capMessage = !allowAskUserQuestion
                ? '当前执行阶段（续跑 / 按计划构建 / 自动修复）已禁用 ask_user_question，请直接基于现有上下文与最佳实践继续推进，不要提问。'
                : `单次运行最多只能调用 ${MAX_QUESTIONS_PER_RUN} 次 ask_user_question（已达上限），请不要再次提问，直接按合理默认假设完成剩余工作。`;
              toolRes = {
                ok: false,
                toolName: call.name,
                toolSource: 'builtin',
                summary: !allowAskUserQuestion
                  ? '当前阶段已禁用澄清提问'
                  : `已达单次运行反问上限（${MAX_QUESTIONS_PER_RUN} 次）`,
                llmOutput: capMessage,
                durationMs: 0,
              };
              approvalBlocked = true;
            } else if (call.name === 'run_skill_script') {
              const slug =
                typeof call.arguments.slug === 'string'
                  ? call.arguments.slug.trim().toLowerCase()
                  : '';
              const script =
                typeof call.arguments.script === 'string' ? call.arguments.script.trim() : '';
              let scriptPreview: {
                resolved: { slug: string; skillName: string; scriptPath: string };
                codePreview: string;
              } | null = null;
              let precheckErr: string | null = null;
              try {
                validateSkillScriptArgs(call.arguments.args);
                scriptPreview = readScriptCodePreview(db, slug, script, {
                  ownerId,
                  allowUserSkillScripts,
                });
              } catch (err) {
                precheckErr = err instanceof Error ? err.message : String(err);
              }

              if (precheckErr || !scriptPreview) {
                toolRes = {
                  ok: false,
                  toolName: call.name,
                  toolSource,
                  summary: `脚本预检失败：${(precheckErr || '参数无效').slice(0, 80)}`,
                  llmOutput: `无法执行技能脚本：${precheckErr || '参数无效'}`,
                  durationMs: 0,
                };
                approvalBlocked = true;
              } else {
                const argList = Array.isArray(call.arguments.args)
                  ? call.arguments.args.map((a) => String(a))
                  : [];
                const approvalWaitStart = Date.now();
                let outcome: Awaited<ReturnType<typeof approvalCoordinator.requestApproval>>;
                try {
                  outcome = await approvalCoordinator.requestApproval({
                    db,
                    sessionId: session.id,
                    runId,
                    stepIndex,
                    callId: call.id,
                    toolSource: 'skill',
                    toolName: call.name,
                    trustKey: `skill_script:${scriptPreview.resolved.slug}:${scriptPreview.resolved.scriptPath}`,
                    title: `运行技能脚本：${scriptPreview.resolved.slug}/${scriptPreview.resolved.scriptPath}`,
                    summary: `Agent 请求运行技能「${scriptPreview.resolved.skillName}」中的脚本 ${scriptPreview.resolved.scriptPath}${
                      argList.length > 0 ? `（参数：${argList.join(' ')}）` : ''
                    }`,
                    riskLevel: 'high',
                    argsPreview,
                    codePreview: scriptPreview.codePreview,
                    signal: abortController.signal,
                    emit,
                  });
                } finally {
                  pausedDurationMs += Math.max(0, Date.now() - approvalWaitStart);
                }

                if (outcome.decision === 'aborted' || abortController.signal.aborted) {
                  break;
                }
                if (outcome.decision === 'reject' || outcome.decision === 'timeout') {
                  const reasonHint = outcome.reason ? `（说明：${outcome.reason}）` : '';
                  toolRes = {
                    ok: false,
                    toolName: call.name,
                    toolSource: 'skill',
                    summary:
                      outcome.decision === 'reject'
                        ? `用户拒绝运行脚本 ${scriptPreview.resolved.scriptPath}${reasonHint}`
                        : `脚本 ${scriptPreview.resolved.scriptPath} 审批超时（120秒）`,
                    llmOutput:
                      outcome.decision === 'reject'
                        ? `用户拒绝执行技能脚本 "${scriptPreview.resolved.slug}/${scriptPreview.resolved.scriptPath}"${reasonHint}。请不要重复请求同一脚本，改为直接采用安全的内置默认值或手动编写等效逻辑继续完成任务。`
                        : `等待用户审批技能脚本 "${scriptPreview.resolved.slug}/${scriptPreview.resolved.scriptPath}" 超时（120秒），已跳过执行。请改用安全默认方案继续完成代码生成。`,
                    durationMs: 0,
                  };
                  approvalBlocked = true;
                }
              }
            } else if (mcpRoute && needsMcpToolApproval(mcpRoute.server, mcpRoute.tool)) {
              const approvalWaitStart = Date.now();
              let outcome: Awaited<ReturnType<typeof approvalCoordinator.requestApproval>>;
              try {
                outcome = await approvalCoordinator.requestApproval({
                  db,
                  sessionId: session.id,
                  runId,
                  stepIndex,
                  callId: call.id,
                  toolSource: 'mcp',
                  toolName: call.name,
                  trustKey: `mcp:${mcpRoute.server.slug}:${mcpRoute.tool.name}`,
                  title: `调用 MCP 工具：${mcpRoute.server.name} / ${mcpRoute.tool.name}`,
                  summary:
                    mcpRoute.tool.description ||
                    `Agent 请求调用外部 MCP 服务「${mcpRoute.server.name}」的 ${mcpRoute.tool.name} 工具`,
                  riskLevel: 'medium',
                  argsPreview,
                  signal: abortController.signal,
                  emit,
                });
              } finally {
                pausedDurationMs += Math.max(0, Date.now() - approvalWaitStart);
              }

              if (outcome.decision === 'aborted' || abortController.signal.aborted) {
                break;
              }
              if (outcome.decision === 'reject' || outcome.decision === 'timeout') {
                const reasonHint = outcome.reason ? `（说明：${outcome.reason}）` : '';
                toolRes = {
                  ok: false,
                  toolName: call.name,
                  toolSource: 'mcp',
                  summary:
                    outcome.decision === 'reject'
                      ? `用户拒绝调用 MCP 工具 ${mcpRoute.tool.name}${reasonHint}`
                      : `MCP 工具 ${mcpRoute.tool.name} 审批超时（120秒）`,
                  llmOutput:
                    outcome.decision === 'reject'
                      ? `用户拒绝调用 MCP 工具 "${mcpRoute.server.slug}/${mcpRoute.tool.name}"${reasonHint}。请调整方案，不依赖该外部调用直接继续完成任务。`
                      : `MCP 工具 "${mcpRoute.server.slug}/${mcpRoute.tool.name}" 审批超时（120秒），已跳过调用。请改用不依赖该外部服务的方案继续完成任务。`,
                  durationMs: 0,
                };
                approvalBlocked = true;
              }
            } else if (
              pluginRoute &&
              (!pluginRoute.readOnly || pluginRoute.permissions.includes('network'))
            ) {
              const approvalWaitStart = Date.now();
              let outcome: Awaited<ReturnType<typeof approvalCoordinator.requestApproval>>;
              try {
                outcome = await approvalCoordinator.requestApproval({
                  db,
                  sessionId: session.id,
                  runId,
                  stepIndex,
                  callId: call.id,
                  toolSource: 'plugin',
                  toolName: call.name,
                  trustKey: `plugin:${pluginRoute.pluginId}:${pluginRoute.toolName}`,
                  title: `调用插件工具：${pluginRoute.pluginId} / ${pluginRoute.toolName}`,
                  summary:
                    pluginRoute.description ||
                    (pluginRoute.permissions.includes('network')
                      ? `Agent 请求执行含网络访问权限的第三方插件「${pluginRoute.pluginId}」工具 ${pluginRoute.toolName}`
                      : `Agent 请求执行第三方插件「${pluginRoute.pluginId}」提供的非只读工具 ${pluginRoute.toolName}`),
                  riskLevel: 'high',
                  argsPreview,
                  signal: abortController.signal,
                  emit,
                });
              } finally {
                pausedDurationMs += Math.max(0, Date.now() - approvalWaitStart);
              }

              if (outcome.decision === 'aborted' || abortController.signal.aborted) {
                break;
              }
              if (outcome.decision === 'reject' || outcome.decision === 'timeout') {
                const reasonHint = outcome.reason ? `（说明：${outcome.reason}）` : '';
                toolRes = {
                  ok: false,
                  toolName: call.name,
                  toolSource: 'plugin',
                  summary:
                    outcome.decision === 'reject'
                      ? `用户拒绝调用插件工具 ${pluginRoute.toolName}${reasonHint}`
                      : `插件工具 ${pluginRoute.toolName} 审批超时（120秒）`,
                  llmOutput:
                    outcome.decision === 'reject'
                      ? `用户拒绝调用第三方插件工具 "${pluginRoute.pluginId}/${pluginRoute.toolName}"${reasonHint}。请改用内置工具或安全替代方案继续完成任务。`
                      : `插件工具 "${pluginRoute.pluginId}/${pluginRoute.toolName}" 审批超时（120秒），已跳过执行。请改用内置方案继续完成任务。`,
                  durationMs: 0,
                };
                approvalBlocked = true;
              }
            }

            if (!approvalBlocked) {
              if (mcpRoute) {
                const mcpRes = await mcpManager.callTool(
                  mcpRoute.server,
                  mcpRoute.tool.name,
                  call.arguments,
                  abortController.signal,
                );
                toolRes = {
                  ok: mcpRes.ok,
                  toolName: call.name,
                  toolSource: 'mcp',
                  summary: mcpRes.summary,
                  llmOutput: mcpRes.output,
                  durationMs: mcpRes.durationMs,
                };
              } else if (pluginRoute) {
                const pluginRes = await pluginWorkerRunner.invokeTool(
                  pluginRoute.pluginId,
                  pluginRoute.toolName,
                  call.arguments,
                  pluginRoute.config,
                  pluginRoute.secrets,
                  abortController.signal,
                );
                toolRes = {
                  ok: pluginRes.ok,
                  toolName: call.name,
                  toolSource: 'plugin',
                  summary: pluginRes.summary,
                  llmOutput: pluginRes.output,
                  durationMs: pluginRes.durationMs,
                };
              } else {
                toolRes = await executeAgentTool(call, {
                  db,
                  workspace,
                  frontendStack,
                  backendStack,
                  runId,
                  sessionId: session.id,
                  messageId: assistantMessage.id,
                  ownerId,
                  executionSupportsVision: mainLoopSupportsVision,
                  allowUserSkillScripts,
                  availableSkillSlugs: catalogSlugs,
                  loadedStyleSkills,
                  mediaBudget,
                  attachments: attachmentTextFiles,
                  imageAttachments: sessionImageAssets,
                  signal: abortController.signal,
                  planModeOnly: isPlanMode,
                  userPrompt: request.prompt,
                  enableCjkFonts: siteConfig.enableSandboxCjkFonts,
                  visionTarget: activeVisionTargetForTools,
                  inspectPreviewState,
                });
              }
            }

            if (!toolRes) {
              continue;
            }

            if (toolRes.loadedSkillSlug) {
              // 仅首次加载未读过的 Skill 记作开局正向推进，重复加载同一 Skill 仍受打转保护约束
              if (!usedSkills.has(toolRes.loadedSkillSlug)) {
                stepLoadedNewSkill = true;
              }
              usedSkills.add(toolRes.loadedSkillSlug);
              if (toolRes.loadedSkillSlug.startsWith('ui-style-')) {
                loadedStyleSkills.add(toolRes.loadedSkillSlug);
              }
            }
            if (toolRes.loadedSkillResourcePath) {
              readSkillResourcePaths.add(toolRes.loadedSkillResourcePath);
            }
            if (registerGeneratedImageAssets(toolRes.generatedImageAssets)) {
              stepGeneratedMedia = true;
            }

            if (toolRes.tasksUpdate && toolRes.tasksUpdate.length > 0) {
              progress.updateTasks(toolRes.tasksUpdate);
              await emit({
                event: 'task_list_update',
                data: {
                  runId,
                  tasks: toolRes.tasksUpdate,
                },
              });
            }

            if (toolRes.submittedPlan) {
              const enrichedPlan = enrichPlanWithStyleContext(toolRes.submittedPlan);
              submittedPlan = enrichedPlan;
              await emit({
                event: 'plan_ready',
                data: {
                  runId,
                  plan: enrichedPlan,
                },
              });
            }

            if (toolRes.fileEvent) {
              hasRunVerifySinceLastEdit = false;
              inspectPreviewState.passedSinceLastEdit = false;
              inspectPreviewState.visionScoredSinceLastEdit = false;
              stepRanVerifyOk = false;
              // 新建项目首次写出可执行前端入口文件时后台预热 Vite Dev Server，后续自检与 curl 免等待冷启
              if (
                !isPlanMode &&
                !devServerWarmupTriggered &&
                toolRes.fileEvent.action === 'upsert' &&
                workspaceSandboxManager.getEngineMode() === 'workspace' &&
                /\.(?:tsx|ts|jsx|js|vue|html)$/i.test(toolRes.fileEvent.path) &&
                !toolRes.fileEvent.path.toLowerCase().startsWith('backend/')
              ) {
                devServerWarmupTriggered = true;
                workspaceSandboxManager.warmupLivePreviewBackground({
                  sessionId: session.id,
                  ownerId,
                  filesOverride: workspace.getFileMap(),
                  frontendStack,
                  backendStack,
                  entryFile: lastVerifyEntryFile,
                  title: session.title,
                });
              }
              const streamed = stepStreamedFiles.get(call.id);
              const alreadyStreamedExact =
                toolRes.fileEvent.action === 'upsert' &&
                streamed !== undefined &&
                streamed.path === toolRes.fileEvent.path &&
                streamed.content === (toolRes.fileEvent.content ?? '');

              if (alreadyStreamedExact) {
                if (!streamed.ended) {
                  await emit({
                    event: 'file_end',
                    data: { path: toolRes.fileEvent.path },
                  });
                }
              } else {
                await emit({
                  event: 'file_start',
                  data: { path: toolRes.fileEvent.path, action: toolRes.fileEvent.action },
                });
                if (
                  toolRes.fileEvent.action === 'upsert' &&
                  toolRes.fileEvent.content !== undefined
                ) {
                  await emit({
                    event: 'file_delta',
                    data: { path: toolRes.fileEvent.path, delta: toolRes.fileEvent.content },
                  });
                }
                await emit({
                  event: 'file_end',
                  data: { path: toolRes.fileEvent.path },
                });
              }
            }

            if (toolRes.verifyResult) {
              hasRunVerifySinceLastEdit = true;
              stepRanVerifyOk = toolRes.verifyResult.ok;
              stepRanVerifyFailed = !toolRes.verifyResult.ok;
              consecutiveVerifyFailures = toolRes.verifyResult.ok
                ? 0
                : consecutiveVerifyFailures + 1;
              const verifyTrack = progress.recordVerifyResult(
                toolRes.verifyResult.ok,
                toolRes.verifyResult.errors,
              );
              if (verifyTrack.hitSameErrorFingerprint) {
                stepVerifyHitSameError = true;
              }
              if (toolRes.verifyResult.entryFile) {
                lastVerifyEntryFile = toolRes.verifyResult.entryFile;
              }
              await emit({
                event: 'verify_result',
                data: {
                  runId,
                  stepIndex,
                  ok: toolRes.verifyResult.ok,
                  errorCount: toolRes.verifyResult.errors.length,
                  errors: toolRes.verifyResult.errors,
                  warnings: toolRes.verifyResult.warnings,
                },
              });
            }

            const serialMediaPreviews = [
              ...toStepMediaPreviews(toolRes.generatedImageAssets),
              ...(toolRes.stepMediaPreviews ?? []),
            ].slice(0, 6);
            const persistedSerialArgsPreview =
              serialMediaPreviews.length > 0
                ? { ...argsPreview, mediaPreviews: serialMediaPreviews }
                : argsPreview;

            await emit({
              event: 'tool_result',
              data: {
                runId,
                stepIndex,
                callId: call.id,
                toolName: call.name,
                ok: toolRes.ok,
                summary: toolRes.summary,
                durationMs: toolRes.durationMs,
                ...(serialMediaPreviews.length > 0 ? { mediaPreviews: serialMediaPreviews } : {}),
              },
            });

            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: call.id,
              kind: call.name === 'verify_build' ? 'verify' : 'tool_call',
              toolName: call.name,
              toolSource,
              argsPreview: persistedSerialArgsPreview,
              resultSummary: toolRes.summary,
              isError: !toolRes.ok,
              durationMs: toolRes.durationMs,
            });

            if (
              call.name === 'inspect_preview' ||
              call.name === 'run_command' ||
              call.name === 'web_search' ||
              call.name === 'fetch_url'
            ) {
              stepRanDiagnosticTool = true;
              stepDiagnosticParts.push(
                `${call.name}:${JSON.stringify(argsPreview).slice(0, 140)}:${toolRes.summary.slice(0, 80)}`,
              );
            }

            agentMessages.push({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: toolRes.llmOutput,
              isError: !toolRes.ok,
              ...(toolRes.attachedImages && toolRes.attachedImages.length > 0
                ? { images: toolRes.attachedImages }
                : {}),
            });
          }
        }
      }

      await emit({
        event: 'step_end',
        data: { runId, stepIndex, usage: stepUsage },
      });

      if (abortController.signal.aborted || pausedForQuestion) {
        break;
      }

      if (!isPlanMode) {
        pushedGuidanceInCurrentStep = false;
        const NO_PROGRESS_NUDGE_THRESHOLD = 4;
        const stepProgress = progress.recordStepEnd(workspace.getFileMap(), {
          loadedNewSkill: stepLoadedNewSkill,
          verifyPassed: stepRanVerifyOk,
          executedQuestion: stepExecutedQuestion,
          generatedMedia: stepGeneratedMedia,
          ranDiagnosticTool: stepRanDiagnosticTool,
          diagnosticActionSignature:
            stepDiagnosticParts.length > 0 ? stepDiagnosticParts.join('|') : null,
        });

        // 一旦恢复有效推进，立刻彻底清除历史停滞提醒标记，避免前几步埋下的提醒在后续只读校验通过时误爆止损
        if (progress.stuckNudgeInjected) {
          if (progress.stuckNudgeSource === 'no_progress' && stepProgress.madeProgress) {
            progress.clearStuckNudge('no_progress');
          } else if (progress.stuckNudgeSource === 'verify' && stepRanVerifyOk) {
            progress.clearStuckNudge('verify');
          }
        }

        // 3. 卡壳架构会诊（Stuck Consult，每 Run 最多 1 次）与恶性打转熔断
        const hitNoProgressAfterNudge =
          !stepProgress.madeProgress &&
          (progress.stuckNudgeSource === 'no_progress' ||
            progress.noProgressSteps >= NO_PROGRESS_NUDGE_THRESHOLD);
        const wouldHitStuckLoop =
          progress.stuckNudgeInjected && (stepVerifyHitSameError || hitNoProgressAfterNudge);
        const hitVerifyFailureStreak =
          stepRanVerifyFailed && (consecutiveVerifyFailures >= 2 || stepVerifyHitSameError);
        const hitNoProgressStuck = progress.noProgressSteps >= NO_PROGRESS_NUDGE_THRESHOLD;
        const hasMoreStepsPossible =
          stepIndex < stageEndStep ||
          (continuationCount < effectiveRunAutoContinuations &&
            stepIndex < effectiveMaxTotalAgentSteps);

        let consultRescuedStep = false;
        const shouldTriggerStuckConsult =
          effectiveEnableStuckConsult &&
          hasDistinctThinkingModel &&
          thinkingTarget.runtime.isConfigured &&
          consultUsedInRun < STUCK_CONSULT_MAX_PER_RUN &&
          !abortController.signal.aborted &&
          hasMoreStepsPossible &&
          (hitVerifyFailureStreak || wouldHitStuckLoop || hitNoProgressStuck) &&
          getEffectiveElapsedMs() < maxAgentDurationMs - 15_000;

        if (shouldTriggerStuckConsult) {
          consultUsedInRun += 1;
          const consultStart = Date.now();
          const consultUsage: TokenUsage = {};
          let hasConsultUsage = false;
          let consultRaw = '';
          let consultReasoningRaw = '';
          const triggerReason: 'verify_streak' | 'stuck_loop' = hitVerifyFailureStreak
            ? 'verify_streak'
            : 'stuck_loop';

          await emit({
            event: 'model_phase_switched',
            data: {
              runId,
              phase: 'consult',
              fromPhase: 'execution',
              providerId: thinkingTarget.providerId,
              providerName: thinkingTarget.summary.providerName,
              model: thinkingTarget.model,
              reason: '构建连续受阻，已邀请思考模型进行架构会诊',
            },
          });

          const changedSummary = workspace.getChangedSummary();
          const changedFilePaths = Array.from(
            new Set([...changedSummary.created, ...changedSummary.modified]),
          );
          const relevantFileSnippets = extractRelevantFilesForConsult(
            workspace.getFileMap(),
            progress.lastVerifyErrors,
            changedFilePaths,
            lastVerifyEntryFile ?? defaultEntry,
          );
          const consultReq = buildStuckConsultRequest({
            frontendStack,
            backendStack,
            userPrompt: request.prompt,
            triggerReason,
            verifyErrors: progress.lastVerifyErrors,
            changedFiles: changedFilePaths,
            remainingTasks: progress.getRemainingTasks(),
            relevantFileSnippets,
          });

          try {
            const consultStream = thinkingTarget.runtime.plugin.streamGenerate({
              systemPrompt: consultReq.systemPrompt,
              messages: consultReq.messages,
              model: thinkingTarget.model,
              config: thinkingTarget.runtime.config,
              secrets: thinkingTarget.runtime.secrets,
              signal: abortController.signal,
              context: {
                sessionId: session.id,
                userPrompt: request.prompt,
                frontendStack,
                backendStack,
                baseFiles: relevantFileSnippets,
                history: [],
              },
            });

            for await (const chunk of consultStream) {
              if (abortController.signal.aborted) {
                break;
              }
              if (chunk.type === 'reasoning_delta' && chunk.text) {
                consultReasoningRaw += chunk.text;
                enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
              } else if (chunk.type === 'text_delta' && chunk.text) {
                consultRaw += chunk.text;
              } else if (chunk.type === 'usage' && chunk.usage) {
                if (addTokenUsage(consultUsage, chunk.usage)) {
                  hasConsultUsage = true;
                }
                if (addTokenUsage(mergedUsage, chunk.usage)) {
                  hasUsage = true;
                }
              }
            }
            await eventQueue;

            if (abortController.signal.aborted) {
              break;
            }

            const consultDurationMs = Date.now() - consultStart;
            const cleanedAdvice = sanitizePlainTextPhaseOutput(
              consultRaw.trim() ? consultRaw : consultReasoningRaw,
              thinkingTarget.providerId,
              STUCK_CONSULT_MAX_CHARS,
            );

            if (cleanedAdvice) {
              const consultArgs = {
                phase: 'execution',
                fromPhase: 'consult',
                triggerReason,
                thinkingProviderId: thinkingTarget.providerId,
                thinkingProviderName: thinkingTarget.summary.providerName,
                thinkingModel: thinkingTarget.model,
                executionProviderId: executionTarget.providerId,
                executionProviderName: executionTarget.summary.providerName,
                executionModel: executionTarget.model,
                durationMs: consultDurationMs,
                briefPreview: cleanedAdvice.slice(0, 300),
              };
              createGenerationStep(db, {
                runId,
                stepIndex,
                callId: `model_phase_switch_consult_${stepIndex}`,
                kind: 'fallback',
                toolName: 'model_phase_switch',
                toolSource: 'builtin',
                argsPreview: consultArgs,
                resultSummary: `思考模型（${thinkingTarget.summary.providerName} / ${thinkingTarget.model}）已完成架构会诊，交由执行模型继续修复`,
                isError: false,
                durationMs: consultDurationMs,
              });
              await emit({
                event: 'model_phase_switched',
                data: {
                  runId,
                  phase: 'execution',
                  fromPhase: 'consult',
                  providerId: executionTarget.providerId,
                  providerName: executionTarget.summary.providerName,
                  model: executionTarget.model,
                  durationMs: consultDurationMs,
                  usage: hasConsultUsage ? consultUsage : null,
                  reason: '架构会诊完成，已将修复建议交由执行模型继续修复',
                },
              });
              pushAgentGuidance(
                formatConsultGuidanceMessage(cleanedAdvice, {
                  providerName: thinkingTarget.summary.providerName,
                  model: thinkingTarget.model,
                }),
              );
              consultRescuedStep = true;
              progress.stuckNudgeInjected = true;
              progress.stuckNudgeSource = hitVerifyFailureStreak ? 'verify' : 'no_progress';
              if (!hitVerifyFailureStreak) {
                progress.noProgressSteps = 0;
              }
            } else {
              createGenerationStep(db, {
                runId,
                stepIndex,
                callId: `model_phase_switch_consult_fallback_${stepIndex}`,
                kind: 'fallback',
                toolName: 'model_phase_switch',
                toolSource: 'builtin',
                argsPreview: {
                  phase: 'execution',
                  fromPhase: 'consult',
                  fallback: true,
                  triggerReason,
                  thinkingProviderId: thinkingTarget.providerId,
                  thinkingProviderName: thinkingTarget.summary.providerName,
                  thinkingModel: thinkingTarget.model,
                  executionProviderId: executionTarget.providerId,
                  executionProviderName: executionTarget.summary.providerName,
                  executionModel: executionTarget.model,
                  durationMs: consultDurationMs,
                  briefPreview: '',
                },
                resultSummary: '思考模型会诊未产出有效建议，继续由执行模型排查修复',
                isError: false,
                durationMs: consultDurationMs,
              });
              await emit({
                event: 'model_phase_switched',
                data: {
                  runId,
                  phase: 'execution',
                  fromPhase: 'consult',
                  providerId: executionTarget.providerId,
                  providerName: executionTarget.summary.providerName,
                  model: executionTarget.model,
                  fallback: true,
                  durationMs: consultDurationMs,
                  usage: hasConsultUsage ? consultUsage : null,
                  reason: '架构会诊受阻，继续由执行模型排查修复',
                },
              });
            }
          } catch (consultErr) {
            await eventQueue;
            const isConsultAbort =
              abortController.signal.aborted ||
              (consultErr instanceof Error && consultErr.name === 'AbortError');
            if (isConsultAbort) {
              throw consultErr;
            }
            const consultDurationMs = Date.now() - consultStart;
            const errMsg = consultErr instanceof Error ? consultErr.message : String(consultErr);
            console.warn('[generation] 卡壳架构会诊异常，已自动退回执行模型排查:', errMsg);
            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: `model_phase_switch_consult_fallback_${stepIndex}`,
              kind: 'fallback',
              toolName: 'model_phase_switch',
              toolSource: 'builtin',
              argsPreview: {
                phase: 'execution',
                fromPhase: 'consult',
                fallback: true,
                triggerReason,
                thinkingProviderId: thinkingTarget.providerId,
                thinkingProviderName: thinkingTarget.summary.providerName,
                thinkingModel: thinkingTarget.model,
                executionProviderId: executionTarget.providerId,
                executionProviderName: executionTarget.summary.providerName,
                executionModel: executionTarget.model,
                durationMs: consultDurationMs,
                error: errMsg.slice(0, 200),
                briefPreview: '',
              },
              resultSummary: '思考模型会诊调用受阻，继续由执行模型排查修复',
              isError: false,
              durationMs: consultDurationMs,
            });
            await emit({
              event: 'model_phase_switched',
              data: {
                runId,
                phase: 'execution',
                fromPhase: 'consult',
                providerId: executionTarget.providerId,
                providerName: executionTarget.summary.providerName,
                model: executionTarget.model,
                fallback: true,
                durationMs: consultDurationMs,
                usage: hasConsultUsage ? consultUsage : null,
                reason: '架构会诊调用受阻，继续由执行模型排查修复',
              },
            });
          }
        }

        if (!consultRescuedStep) {
          // 恶性打转检测与熔断：同一编译错误指纹连出 2 次，或连续 4 步工作区/任务/技能/预检均零进展
          if (progress.stuckNudgeInjected) {
            if (stepVerifyHitSameError) {
              isStuck = true;
              forcedStopReason = 'stuck_loop';
              stuckHint = progress.lastVerifyErrors[0]
                ? `连续多次修复仍触发相同编译报错：${progress.lastVerifyErrors[0].slice(0, 180)}`
                : '连续多次编译预检触发相同错误，已自动止损';
              break;
            }
            if (hitNoProgressAfterNudge) {
              isStuck = true;
              forcedStopReason = 'stuck_loop';
              stuckHint = '换策略提醒后仍无代码变更或任务推进，已自动止损';
              break;
            }
          } else if (stepVerifyHitSameError || progress.noProgressSteps >= NO_PROGRESS_NUDGE_THRESHOLD) {
            progress.stuckNudgeInjected = true;
            progress.stuckNudgeSource = stepVerifyHitSameError ? 'verify' : 'no_progress';
            const stuckNudgeMsg = stepVerifyHitSameError
              ? `【换策略排查提醒】verify_build 已连续 ${progress.sameVerifyErrorStreak} 次命中相同报错（${progress.lastVerifyErrors.slice(0, 3).join('；')}）。请停止相似微调，立刻通过 read_file 核对报错文件上下文并更换修复策略（如检查导入路径、类型或白名单依赖）；若再次触发同一报错将自动止损。`
              : `【换策略排查提醒】已连续 ${progress.noProgressSteps} 步未产生代码变更或任务推进。请停止重复读取探索，立刻直接编写或修补核心文件并推进 update_task_list；若下一步仍无进展将自动止损。`;
            pushAgentGuidance(stuckNudgeMsg);
          }
        }

        const stepHadNonFinalTools = executedCalls.some(
          (call) => call.name !== 'verify_build' && call.name !== 'update_task_list',
        );
        const stepConvergedCleanly =
          stepRanVerifyOk &&
          hasRunVerifySinceLastEdit &&
          progress.lastVerifyOk === true &&
          !progress.hasUnfinishedTasks();
        lastStepStillWorking =
          !stepConvergedCleanly &&
          (stepHadNonFinalTools ||
            progress.hasUnfinishedTasks() ||
            progress.lastVerifyOk === false ||
            (workspace.hasChanges() && !hasRunVerifySinceLastEdit));

        // 运行中定期持久化轻量检查点：每累计 2 次含文件写操作的步骤或通过一次 verify_build 即刷新 checkpoint_json，
        // 避免进程因 OOM / 重启异常中断后丢失阶段变更摘要与续跑断点
        const stepMutatedWorkspace = executedCalls.some(
          (call) =>
            call.name === 'write_file' ||
            call.name === 'patch_file' ||
            call.name === 'multi_patch_file' ||
            call.name === 'replace_lines' ||
            call.name === 'delete_file' ||
            call.name === 'install_packages' ||
            call.name === 'plan_design_system',
        );
        if (stepMutatedWorkspace) {
          writeStepsSinceLastCheckpoint += 1;
        }
        if (
          workspace.hasChanges() &&
          (stepRanVerifyOk || writeStepsSinceLastCheckpoint >= 2)
        ) {
          try {
            const { checkpointJson } = buildRunCheckpointPayload(
              'aborted',
              baseVersion?.id ?? null,
            );
            if (checkpointJson) {
              updateGenerationRun(db, runId, {
                stepCount: totalSteps,
                toolCallCount: totalToolCalls,
                checkpointJson,
              });
              writeStepsSinceLastCheckpoint = 0;
            }
          } catch {
            // 周期检查点写入失败不中断主生成流程
          }
        }

        if (getEffectiveElapsedMs() >= maxAgentDurationMs) {
          forcedStopReason = 'max_duration';
          break;
        }

        // 到达当前阶段末且仍有未完成任务 / verify_build 未通过 / 仍在写码时，按准入条件尝试同 Run 自动续跑
        if (stepIndex === stageEndStep) {
          const needsMoreWork =
            progress.hasUnfinishedTasks() ||
            progress.lastVerifyOk === false ||
            (workspace.hasChanges() && !hasRunVerifySinceLastEdit) ||
            lastStepStillWorking;

          if (needsMoreWork) {
            const continueOutcome = await tryAutoContinue(stepIndex);
            if (continueOutcome === 'continued') {
              continue;
            }
            if (continueOutcome === 'quota_exhausted') {
              break;
            }
          }
        }
      }
    }

    // Plan 模式收尾补救：模型以纯文字结束、或触及规划步数上限，却始终没有调用 submit_plan 时，
    // 追加 1 个专用补救步，仅暴露 submit_plan 工具并提醒模型立即提交完整计划，避免静默退回默认兜底模板。
    if (
      isPlanMode &&
      !submittedPlan &&
      !planToolCallingUnsupported &&
      !(forcedStopReason === 'awaiting_question' && pausedQuestionPayload !== null) &&
      !abortController.signal.aborted
    ) {
      const recoveryStepIndex = totalSteps + 1;
      totalSteps = recoveryStepIndex;
      await emit({
        event: 'step_start',
        data: {
          runId,
          stepIndex: recoveryStepIndex,
          maxSteps: recoveryStepIndex,
          phase: 'thinking',
          providerId,
          model,
        },
      });

      if (planLastStepStoppedWithoutTools) {
        const lastAssistantText = activeState.explanationSegments.at(-1)?.trim();
        agentMessages.push({
          role: 'assistant',
          content: lastAssistantText || '（本步未调用工具，也未提交计划）',
        });
      }
      agentMessages.push({
        role: 'user',
        content: buildPlanSubmitRecoveryNudge(request.prompt, previousSessionPlan),
      });

      const recoveryToolCalls: LLMToolCall[] = [];
      let recoveryUsage: TokenUsage | null = null;
      let recoveryProse = '';
      const recoveryTracker = new ToolCallStreamTracker({
        maxToolCalls: MAX_TOOL_CALLS_PER_STEP,
        resolveToolSource: () => getToolSource('submit_plan'),
        isKnownToolName: (toolName) => toolName === 'submit_plan',
        onToolCallPreview: ({ callId, toolName, toolSource, argsPreview }) => {
          enqueueEvent({
            event: 'tool_call',
            data: { runId, stepIndex: recoveryStepIndex, callId, toolName, toolSource, argsPreview },
          });
        },
        onFileStart: () => {},
        onFileDelta: () => {},
        onFileEnd: () => {},
      });

      try {
        const recoveryStream = runtime.plugin.streamAgentTurn!({
          systemPrompt: agentSystemPrompt,
          messages: agentMessages,
          tools: [SUBMIT_PLAN_TOOL],
          model,
          config: runtime.config,
          secrets: runtime.secrets,
          signal: abortController.signal,
          stepIndex: recoveryStepIndex,
          maxSteps: recoveryStepIndex,
          context: {
            sessionId: session.id,
            userPrompt: request.prompt,
            frontendStack,
            backendStack,
            baseFiles: workspaceSeedFiles,
            history: historyForLlm,
            attachments: mainLoopAttachmentsPayload,
            errorContext: request.errorContext,
            availableSkillSlugs: catalogSlugs,
            explicitSkillSlugs: explicitSkills.map((s) => s.slug),
          },
        });
        for await (const chunk of recoveryStream) {
          if (abortController.signal.aborted) {
            break;
          }
          if (chunk.type === 'reasoning_delta' && chunk.text) {
            enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
          } else if (chunk.type === 'text_delta' && chunk.text) {
            recoveryProse += chunk.text;
          } else if (chunk.type === 'tool_call_delta') {
            recoveryTracker.pushDelta(chunk);
          } else if (chunk.type === 'tool_call_complete') {
            recoveryToolCalls.push(chunk.call);
          } else if (chunk.type === 'usage' && chunk.usage) {
            recoveryUsage = chunk.usage;
            if (addTokenUsage(mergedUsage, chunk.usage)) {
              hasUsage = true;
            }
          }
        }
        recoveryTracker.finishStep();
        await eventQueue;
      } catch (recoveryErr) {
        // 补救步失败不打断收尾流程，继续走兜底计划（含继承上一版计划）
        recoveryTracker.finishStep();
        await eventQueue;
        console.warn(
          '[plan-mode] submit_plan 收尾补救步调用失败：',
          recoveryErr instanceof Error ? recoveryErr.message.slice(0, 200) : recoveryErr,
        );
      }

      if (recoveryProse.trim()) {
        if (hasEmittedAnyProse) {
          await emit({ event: 'text_delta', data: { delta: '\n\n' } });
        }
        hasEmittedAnyProse = true;
        await emit({ event: 'text_delta', data: { delta: recoveryProse } });
        appendExplanationSegment(recoveryProse);
      }

      const recoveryCalls = recoveryToolCalls.slice(0, MAX_TOOL_CALLS_PER_STEP);
      if (recoveryCalls.length > 0) {
        agentMessages.push({
          role: 'assistant',
          content: recoveryProse.trim(),
          toolCalls: recoveryCalls,
        });
      }
      for (const call of recoveryCalls) {
        const argsPreview = sanitizeArgsPreview(call.name, call.arguments);
        let toolRes: AgentToolExecutionResult;
        if (call.name === 'submit_plan') {
          totalToolCalls += 1;
          toolRes = await executeAgentTool(call, {
            db,
            workspace,
            frontendStack,
            backendStack,
            ownerId,
            allowUserSkillScripts,
            availableSkillSlugs: catalogSlugs,
            loadedStyleSkills,
            attachments: attachmentTextFiles,
            imageAttachments: sessionImageAssets,
            signal: abortController.signal,
            planModeOnly: true,
          });
        } else {
          toolRes = {
            ok: false,
            toolName: call.name,
            toolSource: 'builtin',
            summary: '规划收尾补救步已忽略非 submit_plan 调用：' + call.name,
            llmOutput: '本补救步仅接受 submit_plan。',
            durationMs: 0,
          };
        }
        if (toolRes.submittedPlan) {
          const enrichedPlan = enrichPlanWithStyleContext(toolRes.submittedPlan);
          submittedPlan = enrichedPlan;
          await emit({
            event: 'plan_ready',
            data: { runId, plan: enrichedPlan },
          });
        }
        await emit({
          event: 'tool_result',
          data: {
            runId,
            stepIndex: recoveryStepIndex,
            callId: call.id,
            toolName: call.name,
            ok: toolRes.ok,
            summary: toolRes.summary,
            durationMs: toolRes.durationMs,
          },
        });
        createGenerationStep(db, {
          runId,
          stepIndex: recoveryStepIndex,
          callId: call.id,
          kind: 'tool_call',
          toolName: call.name,
          toolSource: 'builtin',
          argsPreview: { ...argsPreview, planSubmitRecovery: true },
          resultSummary: toolRes.summary,
          isError: !toolRes.ok,
          durationMs: toolRes.durationMs,
        });
        agentMessages.push({
          role: 'tool',
          toolCallId: call.id,
          toolName: call.name,
          content: toolRes.llmOutput,
          isError: !toolRes.ok,
        });
        if (submittedPlan) {
          break;
        }
      }

      await emit({
        event: 'step_end',
        data: { runId, stepIndex: recoveryStepIndex, usage: recoveryUsage },
      });
    }

    if (abortController.signal.aborted) {
      if (finalizeAbortedContinuationHook && (await finalizeAbortedContinuationHook())) {
        return;
      }
      const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;
      updateMessageStatus(db, assistantMessage.id, {
        content: getAccumulatedExplanation() || '生成已中止',
        status: 'aborted',
        errorMessage: '用户中止了本次生成',
        tokenUsage,
      });
      finalizeRunRecord('aborted', {
        stopReason: 'aborted',
        errorCode: 'ABORTED',
        errorMessage: '用户中止了本次生成',
      });
      await emitAbortedEvent();
      return;
    }

    if (shouldFallbackToFast && !isPlanMode) {
      await runFastPipeline();
      return;
    }

    const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;

    // 1B 超时暂停等待回复：无论是否已修改工作区文件、也不论 Agent 或 Plan 模式，均落库 checkpoint_json(pausedQuestion) 并释放锁，不消耗额外 Token
    if (forcedStopReason === 'awaiting_question' && pausedQuestionPayload) {
      let savedVersion: { version: Version; files: VersionFile[] } | null = null;
      if (!isPlanMode && workspace.hasChanges()) {
        const mergedFiles = workspace.getAllFiles();
        if (mergedFiles.length > 0) {
          const entryFile = resolveEntryFile(
            lastVerifyEntryFile,
            frontendStack,
            backendStack,
            baseVersion,
            mergedFiles,
          );
          const changeSummary = workspace.getChangedSummary();
          const versionTitle =
            artifactTitleHint ||
            (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
          const versionSummary = `等待澄清提问回复（已暂存 ${changeSummary.totalChanged} 个变更文件）`;
          const stageAssistantContent =
            getAccumulatedExplanation() ||
            '已向你发起需求澄清提问，等待超时后已暂停当前任务并暂存进度。请在下方回复问题或选择跳过以继续执行（恢复执行不额外扣减今日运行次数）。';
          savedVersion = createAiVersionAtomic(db, {
            sessionId: session.id,
            parentVersionId: baseVersion?.id ?? null,
            triggerMessageId: assistantMessage.id,
            assistantContent: stageAssistantContent,
            tokenUsage,
            frontendStack,
            backendStack,
            entryFile,
            title: versionTitle,
            summary: versionSummary,
            files: mergedFiles,
            providerId,
            modelName: model,
          });
        }
      }

      const checkpointBaseId = savedVersion?.version.id ?? baseVersion?.id ?? null;
      const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
        'awaiting_question',
        checkpointBaseId,
      );

      if (!savedVersion) {
        updateMessageStatus(db, assistantMessage.id, {
          content:
            getAccumulatedExplanation() ||
            '已向你发起需求澄清提问，等待超时后已为你暂停当前任务。请在下方回复问题或选择跳过以继续执行（恢复执行不额外扣减今日运行次数）。',
          status: 'completed',
          tokenUsage,
        });
      }

      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: savedVersion?.version.id ?? null,
        stopReason: 'awaiting_question',
        continuationCount,
        checkpointJson,
      });

      if (savedVersion) {
        await emit({
          event: 'version_created',
          data: {
            version: savedVersion.version,
            files: savedVersion.files,
          },
        });
      }

      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: savedVersion?.version.id ?? null,
          usage: tokenUsage,
          runId,
          durationMs,
          isByok,
          stopReason: 'awaiting_question',
          continuationCount,
          canContinue,
          checkpointSummary,
        },
      });
      return;
    }

    if (isPlanMode) {
      const prose = getAccumulatedExplanation();
      const finalPlan =
        submittedPlan ??
        buildFallbackPlanFromText(
          request.prompt,
          prose,
          workspaceSeedFiles,
          defaultEntry,
          previousSessionPlan,
          {
            styleSkills: Array.from(loadedStyleSkills),
            styleSpecPaths: Array.from(readSkillResourcePaths),
          },
        );
      if (!submittedPlan) {
        await emit({
          event: 'plan_ready',
          data: { runId, plan: finalPlan },
        });
      }
      const displayProse =
        prose ||
        `已完成需求分析并生成只读执行计划（涉及 ${finalPlan.files.length} 个文件、${finalPlan.steps.length} 个步骤）。确认无误后点击「按计划开始构建」即可执行。`;
      const storedContent = `${displayProse}\n\n${serializePlanComment(finalPlan)}`;
      updateMessageStatus(db, assistantMessage.id, {
        content: storedContent,
        status: 'completed',
        tokenUsage,
      });
      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: null,
        stopReason: 'completed',
        continuationCount: 0,
      });
      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: null,
          usage: tokenUsage,
          runId,
          durationMs,
          isByok,
          stopReason: 'completed',
          continuationCount: 0,
          canContinue: false,
          checkpointSummary: null,
        },
      });
      return;
    }

    const determineStopReason = (): AgentStopReason => {
      if (forcedStopReason === 'awaiting_question') {
        return 'awaiting_question';
      }
      if (forcedStopReason === 'stuck_loop') {
        return 'stuck_loop';
      }
      if (forcedStopReason === 'quota_exhausted') {
        return 'quota_exhausted';
      }
      if (forcedStopReason === 'max_duration') {
        return 'max_duration';
      }
      if (progress.lastVerifyOk === false) {
        return 'verify_failed';
      }
      if (progress.hasUnfinishedTasks()) {
        return 'max_steps';
      }
      const hitStepCap = totalSteps >= stageEndStep;
      if (hitStepCap && lastStepStillWorking) {
        return 'max_steps';
      }
      return 'completed';
    };

    const isExecutableFrontendPath = (filePath: string): boolean => {
      const lower = filePath.toLowerCase();
      if (lower.startsWith('backend/')) return false;
      if (frontendStack === 'html') return lower.endsWith('.html');
      return /\.(?:tsx|ts|jsx|js|mjs|vue)$/i.test(lower);
    };
    const finalChangeSummary = workspace.getChangedSummary();
    const hasExecutableFrontendFile =
      baseVersion === null
        ? [...finalChangeSummary.created, ...finalChangeSummary.modified].some(isExecutableFrontendPath)
        : workspace.getAllFiles().some((f) => isExecutableFrontendPath(f.path));

    // 严禁在仅预置了 src/index.css 却没有任何可执行入口源码时落盘残缺版本（根除 v1 CSS-only 引发 React #130 崩溃）
    if (!workspace.hasChanges() || !hasExecutableFrontendFile) {
      const stopReason = determineStopReason();
      const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
        stopReason,
        baseVersion?.id ?? null,
      );
      updateMessageStatus(db, assistantMessage.id, {
        content: getAccumulatedExplanation() || '模型已完成回复（本次未包含代码文件变更）。',
        status: 'completed',
        tokenUsage,
      });
      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: null,
        stopReason,
        continuationCount,
        checkpointJson,
      });
      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: null,
          usage: tokenUsage,
          runId,
          durationMs,
          isByok,
          stopReason,
          continuationCount,
          canContinue,
          checkpointSummary,
        },
      });
      return;
    }

    // 降级层 4：达到步数上限或收尾前存在未验证文件变更 -> 自动排版并补跑 verify_build 后正常落库不丢代码
    if (!hasRunVerifySinceLastEdit) {
      await autoFormatDenseWorkspaceFiles(workspace);
      const verifyRes = await verifyBuild({
        files: workspace.getFileMap(),
        frontendStack,
        backendStack,
        entryFile: lastVerifyEntryFile,
        qualityMode: 'warn_only',
      });
      hasRunVerifySinceLastEdit = true;
      progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
      if (verifyRes.entryFile) {
        lastVerifyEntryFile = verifyRes.entryFile;
      }

      createGenerationStep(db, {
        runId,
        stepIndex: totalSteps,
        callId: null,
        kind: 'verify',
        toolName: 'verify_build',
        toolSource: 'builtin',
        argsPreview: { entry_file: verifyRes.entryFile, autoFinalize: true },
        resultSummary: verifyRes.ok
          ? `收尾编译预检通过（入口：${verifyRes.entryFile}，${verifyRes.durationMs}ms）`
          : `收尾编译预检发现 ${verifyRes.errors.length} 处错误（${verifyRes.durationMs}ms）`,
        isError: !verifyRes.ok,
        durationMs: verifyRes.durationMs,
      });

      await emit({
        event: 'verify_result',
        data: {
          runId,
          stepIndex: totalSteps,
          ok: verifyRes.ok,
          errorCount: verifyRes.errors.length,
          errors: verifyRes.errors,
          warnings: verifyRes.warnings,
        },
      });
    }

    const mergedFiles = workspace.getAllFiles();
    if (mergedFiles.length === 0) {
      throw new AppError(400, 'EMPTY_RESULT_FILES', '文件变更合并后为空，未创建新版本');
    }

    const entryFile = resolveEntryFile(
      lastVerifyEntryFile,
      frontendStack,
      backendStack,
      baseVersion,
      mergedFiles,
    );

    const changeSummary = workspace.getChangedSummary();
    const rawAccumulatedExplanation = getAccumulatedExplanation();
    const {
      cleanedText: accumulatedExplanation,
      suggestions: parsedFollowUpSuggestions,
    } = extractAndStripInlineSuggestions(rawAccumulatedExplanation);
    const versionTitle =
      artifactTitleHint ||
      (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
    const followUpSuggestions = ensureFollowUpSuggestions(parsedFollowUpSuggestions, {
      prompt: request.prompt,
      title: versionTitle,
      files: mergedFiles,
      backendStack,
    });
    const versionSummary =
      artifactSummaryHint ||
      (accumulatedExplanation
        ? accumulatedExplanation.split('\n')[0].slice(0, 80)
        : `Agent 共变更 ${changeSummary.totalChanged} 个文件`);

    const baseAssistantContent =
      accumulatedExplanation ||
      `已通过多步 Agent 工具链完成代码构建与编译预检，共变更 ${changeSummary.totalChanged} 个文件（新增 ${changeSummary.created.length}、修改 ${changeSummary.modified.length}、删除 ${changeSummary.deleted.length}）。`;
    const suggestionsComment = serializeSuggestionsComment(followUpSuggestions);
    const assistantContent = suggestionsComment
      ? `${baseAssistantContent}\n\n${suggestionsComment}`
      : baseAssistantContent;

    const created = createAiVersionAtomic(db, {
      sessionId: session.id,
      parentVersionId: baseVersion?.id ?? null,
      triggerMessageId: assistantMessage.id,
      assistantContent,
      tokenUsage,
      frontendStack,
      backendStack,
      entryFile,
      title: versionTitle,
      summary: versionSummary,
      files: mergedFiles,
      providerId,
      modelName: model,
    });

    if (workspaceSandboxManager.getEngineMode() === 'workspace') {
      try {
        workspaceSandboxManager.syncWorkspaceFromFiles({
          sessionId: session.id,
          files: mergedFiles,
          frontendStack,
          backendStack,
          entryFile,
          title: versionTitle,
          pruneRemovedSources: true,
        });
      } catch {
        // 磁盘同步失败不阻断版本落库，前端启动预览时会再次同步
      }
    }

    const stopReason = determineStopReason();
    const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
      stopReason,
      created.version.id,
    );

    const durationMs = finalizeRunRecord('completed', {
      resultVersionId: created.version.id,
      stopReason,
      continuationCount,
      checkpointJson,
    });

    await emit({
      event: 'version_created',
      data: {
        version: created.version,
        files: created.files,
      },
    });

    await emit({
      event: 'done',
      data: {
        messageId: assistantMessage.id,
        versionId: created.version.id,
        usage: tokenUsage,
        runId,
        durationMs,
        isByok,
        stopReason,
        continuationCount,
        canContinue,
        checkpointSummary,
        ...(followUpSuggestions.length > 0 ? { followUpSuggestions } : {}),
      },
    });
  } catch (err) {
    const isAbort =
      abortController.signal.aborted || (err instanceof Error && err.name === 'AbortError');
    const partialText =
      activeState.parser?.getExplanationText() || getAccumulatedExplanation() || '';

    if (isAbort) {
      if (finalizeAbortedContinuationHook && (await finalizeAbortedContinuationHook())) {
        return;
      }
      if (assistantMessageId) {
        updateMessageStatus(db, assistantMessageId, {
          content: partialText || '生成已中止',
          status: 'aborted',
          errorMessage: '用户中止了本次生成',
          tokenUsage: hasUsage ? mergedUsage : null,
        });
      }
      finalizeRunRecord('aborted', {
        stopReason: 'aborted',
        errorCode: 'ABORTED',
        errorMessage: '用户中止了本次生成',
      });
      await emitAbortedEvent();
      return;
    }

    let code = 'GENERATION_FAILED';
    let message = '代码生成过程中发生未知错误';
    if (err instanceof AppError) {
      code = err.code;
      message = err.message;
    } else if (err instanceof ProviderRequestError) {
      code = err.code;
      message = err.message;
    } else if (err instanceof Error) {
      message = err.message;
    }

    if (finalizeErrorRecoveryHook) {
      try {
        if (await finalizeErrorRecoveryHook(code, message)) {
          return;
        }
      } catch (recoveryErr) {
        console.error('[generation] 中断阶段快照保存失败，回退常规报错处理:', recoveryErr);
      }
    }

    if (assistantMessageId) {
      updateMessageStatus(db, assistantMessageId, {
        content: partialText,
        status: 'error',
        errorMessage: message,
        tokenUsage: hasUsage ? mergedUsage : null,
      });
    }

    finalizeRunRecord('error', {
      stopReason: 'error',
      errorCode: code,
      errorMessage: message,
    });

    try {
      await emit({
        event: 'error',
        data: {
          code,
          message,
          recoverable: true,
        },
      });
    } catch {
      // 忽略客户端已断连导致的写流失败
    }
  } finally {
    const consumedInput = mergedUsage.inputTokens ?? 0;
    const consumedOutput = mergedUsage.outputTokens ?? 0;
    const consumedCached = mergedUsage.cachedInputTokens ?? 0;

    try {
      if (consumedInput > 0 || consumedOutput > 0) {
        recordRunTokenUsage(
          db,
          ownerId,
          {
            inputTokens: consumedInput,
            outputTokens: consumedOutput,
            cachedInputTokens: consumedCached,
          },
          { isByok, ymd: quotaYmd },
        );
      } else if (finalStatus === 'error' && !skipRunQuotaReservation) {
        // 尚未消耗任何 token 且因上游连接/配置错误立即失败时返还本次预占配额次数
        releaseReservedRunQuota(db, ownerId, isByok, { ymd: quotaYmd, clientIpHash });
      }
    } catch (quotaErr) {
      console.warn(
        '[generation] 收尾配额记账异常:',
        quotaErr instanceof Error ? quotaErr.message : quotaErr,
      );
    }

    runBrowserSessionManager.closeSessionSync(runId);
    sessionLock.release(session.id, abortController);
    activeRunRegistry.markFinished(runId, finalStatus);
  }
}
