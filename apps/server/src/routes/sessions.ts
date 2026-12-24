import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type {
  ActiveRunStatusResponse,
  CancelRunResponse,
  CompactSessionResponse,
  ContinueRunRequest,
  CreateSessionResponse,
  RestoreVersionResponse,
  RewindSessionResponse,
  RunStepsResponse,
  SaveManualVersionResponse,
  SessionDetailResponse,
  SessionListResponse,
  SessionRunsResponse,
  SubmitApprovalResponse,
  SubmitQuestionAnswerResponse,
  UpdateSessionResponse,
  VersionDetailResponse,
} from '@snapbuild/shared';
import { approvalCoordinator } from '../agent/approvalCoordinator.js';
import { questionCoordinator } from '../agent/questionCoordinator.js';
import { getDb } from '../db/index.js';
import {
  createSession,
  deleteSession,
  getGenerationRun,
  getSession,
  getVersion,
  getVersionFiles,
  listGenerationRuns,
  listGenerationSteps,
  listMessages,
  listSessions,
  listVersions,
  restoreVersionAtomic,
  rewindSessionToMessageAtomic,
  saveManualVersionAtomic,
  updateSession,
} from '../db/repositories.js';
import { fullstackRuntimeManager } from '../services/runtime/runtimeManager.js';
import { providerRegistry } from '../llm/registry.js';
import {
  getCurrentUser,
  getEffectiveOwnerId,
  requireAuthenticatedUser,
} from '../security/userAuth.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import { MAX_FILES_PER_VERSION } from '../security/pathSanitizer.js';
import { sessionLock } from '../security/sessionLock.js';
import { activeRunRegistry } from '../services/activeRunRegistry.js';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  VIRTUAL_ASSET_URL_RE,
  getSessionAttachmentStoragePaths,
  readSignedPublicImageAsset,
  removeDiskAttachmentFiles,
} from '../services/attachmentService.js';
import {
  executeGenerationStream,
  prepareContinueGeneration,
  prepareGeneration,
  type PreparedGenerationContext,
} from '../services/generationService.js';
import {
  compactSessionContext,
  computeSessionContextStatus,
} from '../services/contextCompactionService.js';
import { releaseReservedRunQuota } from '../services/quotaService.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { MAX_EXPLICIT_SKILLS } from '../services/skillService.js';
import { verifyBuild } from '../services/verifyBuild.js';
import { createZipArchive } from '../services/zipExport.js';
import { workspaceSandboxManager } from '../services/sandbox/workspaceSandboxManager.js';
import {
  inspectRecoverableWorkspace,
  recoverWorkspaceSnapshotAtomic,
} from '../services/sandbox/workspaceRecoveryService.js';
import { augmentExportFilesWithScaffold } from '../services/zipScaffold.js';
import { AppError } from '../utils/httpError.js';

const frontendStackSchema = z.enum(['react-ts', 'react-js', 'vue-ts', 'html']);
const backendStackSchema = z.enum(['none', 'node-ts', 'python-fastapi', 'go-gin']);
const agentModeSchema = z.enum(['agent', 'fast', 'plan']);

const createSessionSchema = z.object({
  title: z.string().max(120).optional(),
  frontendStack: frontendStackSchema.optional().default('react-ts'),
  backendStack: backendStackSchema.optional().default('none'),
  providerId: z.string().min(1).max(80).optional(),
  modelName: z.string().min(1).max(160).optional(),
});

const updateSessionSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  frontendStack: frontendStackSchema.optional(),
  backendStack: backendStackSchema.optional(),
  providerId: z.string().min(1).max(80).nullable().optional(),
  modelName: z.string().min(1).max(160).nullable().optional(),
});

const DEFAULT_ATTACHMENT_ONLY_PROMPT =
  '请结合我上传的参考图片与附件文件，生成对应的可交互应用界面与完整代码。';

const generateRequestSchema = z
  .object({
    prompt: z.string().trim().max(20_000, '单次需求描述过长').optional().default(''),
    baseVersionId: z.string().min(1).nullable().optional(),
    providerId: z.string().min(1).max(80).optional(),
    model: z.string().min(1).max(160).optional(),
    frontendStack: frontendStackSchema.optional(),
    backendStack: backendStackSchema.optional(),
    mode: agentModeSchema.optional().default('agent'),
    skillSlugs: z
      .array(z.string().trim().min(1).max(60))
      .max(MAX_EXPLICIT_SKILLS, `单次最多挂载 ${MAX_EXPLICIT_SKILLS} 个 Skill`)
      .optional(),
    enabledMcpSlugs: z
      .array(z.string().trim().min(1).max(60))
      .max(20, '单次最多选择 20 个 MCP 服务')
      .optional(),
    attachmentIds: z
      .array(z.string().trim().min(1).max(80))
      .max(MAX_ATTACHMENTS_PER_MESSAGE, `单次最多附带 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`)
      .optional(),
    inspectAnchors: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          tagName: z.string().min(1).max(32),
          sourceLoc: z.string().max(260).nullable().optional(),
          textPreview: z.string().max(160).optional(),
          selectorHint: z.string().max(200).optional(),
          classPreview: z.string().max(160).optional(),
        }),
      )
      .max(3, '单次最多附带 3 个画布点选锚点')
      .optional(),
    mentionedFiles: z
      .array(z.string().trim().min(1).max(260))
      .max(10, '单次最多 @ 引用 10 个文件')
      .optional(),
    approvedPlanText: z.string().max(4000).optional(),
    skipStylePreview: z.boolean().optional(),
    routingOverride: z
      .object({
        thinkingProviderId: z.string().trim().max(80).nullable().optional(),
        thinkingModel: z.string().trim().max(160).nullable().optional(),
        executionProviderId: z.string().trim().max(80).nullable().optional(),
        executionModel: z.string().trim().max(160).nullable().optional(),
        visionProviderId: z.string().trim().max(80).nullable().optional(),
        visionModel: z.string().trim().max(160).nullable().optional(),
        enableDualAgent: z.boolean().optional(),
        enableVisionBridge: z.boolean().optional(),
      })
      .optional(),
    errorContext: z
      .object({
        message: z.string().min(1).max(4000),
        stack: z.string().max(8000).optional(),
        consoleLogs: z.array(z.string().max(400)).max(20).optional(),
        autoHeal: z.boolean().optional(),
      })
      .optional(),
  })
  .refine(
    (val) =>
      val.prompt.length > 0 ||
      (Array.isArray(val.attachmentIds) && val.attachmentIds.length > 0),
    {
      message: '请输入需求描述或上传至少一个附件',
      path: ['prompt'],
    },
  );

const submitApprovalSchema = z.object({
  decision: z.enum(['approve_once', 'approve_session', 'reject']),
  reason: z.string().trim().max(500).optional(),
});

const questionAnswerItemSchema = z.object({
  questionId: z.string().trim().min(1).max(64),
  selectedLabels: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  customText: z.string().trim().max(1000).optional(),
});

const submitQuestionAnswerSchema = z.object({
  action: z.enum(['submit', 'skip']),
  answers: z.array(questionAnswerItemSchema).max(10).optional(),
  freeformReply: z.string().trim().max(1500).optional(),
});

const continueRunSchema = z.object({
  userHint: z.string().trim().max(2000, '补充指示不能超过 2000 字符').optional(),
  questionAction: z.enum(['submit', 'skip']).optional(),
  questionAnswers: z.array(questionAnswerItemSchema).max(10).optional(),
});

const rewindSessionSchema = z.object({
  messageId: z.string().trim().min(1, '请指定要撤回或回溯的对话节点').max(80),
  mode: z.enum(['before', 'after']).optional(),
});

const saveManualVersionSchema = z.object({
  parentVersionId: z.string().min(1).nullable(),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(260),
        content: z.string(),
      }),
    )
    .min(1, '至少需要提交一个文件')
    .max(MAX_FILES_PER_VERSION, `单版本最多包含 ${MAX_FILES_PER_VERSION} 个文件`),
  entryFile: z.string().min(1).max(260).optional(),
  title: z.string().max(120).optional(),
  summary: z.string().max(300).optional(),
  verifyBuild: z.boolean().optional(),
});

async function parseBody<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
  }
  return schema.parse(raw);
}

/**
 * 订阅指定后台 Run 的事件总线并推送带 id:<seq> 的 SSE 帧；
 * 客户端断连时仅调用 unsubscribe 释放本次 HTTP 订阅，严禁 abort 后台生成任务。
 */
function streamRunEventsOverSSE(
  c: Context,
  runId: string,
  ownerId: string,
  afterSeq: number,
) {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let unsubscribe: () => void = () => {};
    // 串行写流队列，避免 15 秒心跳写与事件帧交错破坏 SSE 帧边界
    let writeChain: Promise<void> = Promise.resolve();

    let resolveDone: (() => void) | null = null;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const closeSubscription = () => {
      if (closed) {
        return;
      }
      closed = true;
      unsubscribe();
      resolveDone?.();
    };

    const enqueueWrite = (fn: () => Promise<void>): void => {
      writeChain = writeChain
        .then(async () => {
          if (closed) {
            return;
          }
          await fn();
        })
        .catch(() => {
          closeSubscription();
        });
    };

    const onClientDisconnect = () => {
      closeSubscription();
    };
    if (c.req.raw.signal.aborted) {
      closeSubscription();
      return;
    }
    c.req.raw.signal.addEventListener('abort', onClientDisconnect, { once: true });
    stream.onAbort(onClientDisconnect);

    const keepaliveTimer = setInterval(() => {
      if (!closed) {
        enqueueWrite(async () => {
          await stream.write(': keepalive\n\n');
        });
      }
    }, 15_000);

    try {
      const sub = activeRunRegistry.subscribe(
        runId,
        ownerId,
        afterSeq,
        ({ seq, event }) => {
          if (closed) {
            return;
          }
          enqueueWrite(async () => {
            await stream.writeSSE({
              id: String(seq),
              event: event.event,
              data: JSON.stringify(event.data),
            });
          });
          if (event.event === 'done' || event.event === 'error') {
            void writeChain.finally(() => {
              closeSubscription();
            });
          }
        },
        () => {
          // 后台任务已标记终态时排空已入队事件后关闭本次 HTTP 流
          void writeChain.finally(() => {
            closeSubscription();
          });
        },
      );
      unsubscribe = sub.unsubscribe;

      if (sub.alreadyFinished) {
        await writeChain;
        closeSubscription();
      } else {
        await donePromise;
        await writeChain;
      }
    } finally {
      clearInterval(keepaliveTimer);
      closed = true;
      unsubscribe();
      c.req.raw.signal.removeEventListener('abort', onClientDisconnect);
    }
  });
}

export function createSessionRoutes(): Hono {
  const router = new Hono();

  router.get('/sessions', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const sessions = listSessions(db, ownerId, strictOwner);
    const body: SessionListResponse = { sessions };
    return c.json(body);
  });

  router.post('/sessions', async (c) => {
    const input = await parseBody(c, createSessionSchema);
    if (input.providerId && !providerRegistry.getPlugin(input.providerId)) {
      throw new AppError(400, 'PROVIDER_NOT_FOUND', `指定的模型插件不存在：${input.providerId}`);
    }

    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const session = createSession(db, {
      title: input.title,
      frontendStack: input.frontendStack,
      backendStack: input.backendStack,
      providerId: input.providerId ?? null,
      modelName: input.modelName ?? null,
      ownerId,
    });

    const body: CreateSessionResponse = { session };
    return c.json(body, 201);
  });

  router.get('/sessions/:id', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const session = getSession(db, sessionId, ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    const messages = listMessages(db, sessionId);
    const versions = listVersions(db, sessionId);
    const activeVersionFiles = session.activeVersionId
      ? getVersionFiles(db, session.activeVersionId)
      : [];
    const runs = listGenerationRuns(db, sessionId, 30, true);
    const contextStatus = computeSessionContextStatus(db, sessionId);
    const recoverableWorkspace = sessionLock.isLocked(sessionId)
      ? {
          hasRecoverableWorkspace: false,
          fileCount: 0,
          changedFileCount: 0,
          sampleFiles: [],
          updatedAt: null,
        }
      : inspectRecoverableWorkspace(db, session);

    const body: SessionDetailResponse = {
      session,
      messages,
      versions,
      activeVersionFiles,
      runs,
      contextStatus,
      recoverableWorkspace,
    };
    return c.json(body);
  });

  router.post('/sessions/:id/recover-workspace', (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;

    if (sessionLock.isLocked(sessionId)) {
      throw new AppError(409, 'SESSION_BUSY', '当前会话正在生成中，无法执行工作区快照恢复');
    }

    const result = recoverWorkspaceSnapshotAtomic(db, {
      sessionId,
      ownerId,
      strictOwnerMatch: strictOwner,
    });
    return c.json(result, 201);
  });

  router.post('/sessions/:id/compact', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;

    if (sessionLock.isLocked(sessionId)) {
      throw new AppError(409, 'SESSION_BUSY', '当前会话正在生成中，请待结束后再压缩上下文');
    }

    const res = compactSessionContext(db, sessionId, ownerId, {
      force: true,
      strictOwnerMatch: strictOwner,
      insertSystemRecord: true,
    });
    const body: CompactSessionResponse = {
      ok: true,
      sessionId: res.sessionId,
      summary: res.summary,
      compactedMessageCount: res.compactedMessageCount,
      usagePercent: res.usagePercent,
    };
    return c.json(body);
  });

  router.patch('/sessions/:id', async (c) => {
    const input = await parseBody(c, updateSessionSchema);
    if (input.providerId && !providerRegistry.getPlugin(input.providerId)) {
      throw new AppError(400, 'PROVIDER_NOT_FOUND', `指定的模型插件不存在：${input.providerId}`);
    }

    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const updated = updateSession(db, c.req.param('id'), input, ownerId, strictOwner);
    if (!updated) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }

    const body: UpdateSessionResponse = { session: updated };
    return c.json(body);
  });

  router.delete('/sessions/:id', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const existing = getSession(db, sessionId, ownerId, strictOwner);
    if (!existing) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }
    const attachmentPaths = getSessionAttachmentStoragePaths(db, sessionId);
    activeRunRegistry.cancelActiveRunForSession(sessionId, 'session_deleted');
    sessionLock.abort(sessionId, 'session_deleted');
    approvalCoordinator.clearSessionTrust(sessionId);
    questionCoordinator.clearSessionPending(sessionId);
    deleteSession(db, sessionId, ownerId, strictOwner);
    removeDiskAttachmentFiles(attachmentPaths);
    return c.json({ ok: true });
  });

  router.get('/sessions/:id/active-run', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const session = getSession(db, sessionId, ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }
    const activeRun = activeRunRegistry.getActiveRunForSession(sessionId, ownerId);
    const body: ActiveRunStatusResponse = { activeRun };
    return c.json(body);
  });

  // 会话级兜底取消接口：支持客户端在未收到 run_started(runId) 前即可显式中止当前会话后台生成任务
  router.post('/sessions/:id/active-run/cancel', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const session = getSession(db, sessionId, ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }
    const activeRun = activeRunRegistry.getActiveRunForSession(sessionId, ownerId);
    const cancelledByRegistry = activeRunRegistry.cancelActiveRunForSession(
      sessionId,
      'user_cancelled',
      ownerId,
    );
    const cancelledByLock = sessionLock.abort(sessionId, 'user_cancelled');
    const body: CancelRunResponse = {
      ok: true,
      runId: activeRun?.runId ?? '',
      cancelled: cancelledByRegistry || cancelledByLock,
    };
    return c.json(body);
  });

  router.get('/runs/:runId/stream', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const runId = c.req.param('runId');

    const managed = activeRunRegistry.getRun(runId);
    if (!managed) {
      throw new AppError(404, 'RUN_NOT_FOUND', '后台运行任务不存在或已过期');
    }
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const ownedSession = getSession(db, managed.sessionId, ownerId, strictOwner);
    if (!ownedSession || managed.ownerId !== ownerId) {
      throw new AppError(403, 'RUN_FORBIDDEN', '无权访问其他用户的运行任务');
    }

    const rawAfterSeq = c.req.query('afterSeq') ?? c.req.header('last-event-id') ?? '0';
    const parsedAfterSeq = Number.parseInt(rawAfterSeq.trim(), 10);
    const afterSeq = Number.isFinite(parsedAfterSeq) && parsedAfterSeq > 0 ? parsedAfterSeq : 0;

    return streamRunEventsOverSSE(c, runId, ownerId, afterSeq);
  });

  router.post('/runs/:runId/cancel', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const runId = c.req.param('runId');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;

    const managed = activeRunRegistry.getRun(runId);
    if (managed) {
      const ownedSession = getSession(db, managed.sessionId, ownerId, strictOwner);
      if (!ownedSession || managed.ownerId !== ownerId) {
        throw new AppError(403, 'RUN_FORBIDDEN', '无权取消其他用户的运行任务');
      }
      const cancelled = activeRunRegistry.cancelRun(runId, ownerId);
      const body: CancelRunResponse = { ok: true, runId, cancelled };
      return c.json(body);
    }

    const run = getGenerationRun(db, runId);
    if (!run) {
      throw new AppError(404, 'RUN_NOT_FOUND', '生成运行记录不存在');
    }
    const ownedSession = getSession(db, run.sessionId, ownerId, strictOwner);
    if (!ownedSession) {
      throw new AppError(403, 'RUN_FORBIDDEN', '无权取消其他用户的运行任务');
    }

    const body: CancelRunResponse = { ok: true, runId, cancelled: false };
    return c.json(body);
  });

  router.get('/sessions/:id/runs', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const session = getSession(db, sessionId, ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }
    const runs = listGenerationRuns(db, sessionId, 30, true);
    const body: SessionRunsResponse = { runs };
    return c.json(body);
  });

  router.get('/runs/:runId/steps', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const runId = c.req.param('runId');
    const run = getGenerationRun(db, runId);
    if (!run) {
      throw new AppError(404, 'RUN_NOT_FOUND', '生成运行记录不存在');
    }
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const session = getSession(db, run.sessionId, ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'RUN_NOT_FOUND', '生成运行记录不存在');
    }
    const steps = listGenerationSteps(db, runId);
    const body: RunStepsResponse = { run, steps };
    return c.json(body);
  });

  router.post('/runs/:runId/approvals/:approvalId', async (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const runId = c.req.param('runId');
    const approvalId = c.req.param('approvalId');
    const input = await parseBody(c, submitApprovalSchema);

    const run = getGenerationRun(db, runId);
    if (!run) {
      throw new AppError(404, 'APPROVAL_NOT_FOUND', '审批请求不存在或关联任务已结束');
    }

    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const ownedSession = getSession(db, run.sessionId, ownerId, strictOwner);
    if (!ownedSession) {
      throw new AppError(403, 'APPROVAL_FORBIDDEN', '无权审批其他用户的生成任务');
    }

    const outcome = approvalCoordinator.submitDecision(
      runId,
      approvalId,
      input.decision,
      input.reason,
    );
    if (outcome === 'not_found') {
      throw new AppError(404, 'APPROVAL_NOT_FOUND', '审批请求不存在、已处理或已超时');
    }

    const body: SubmitApprovalResponse = {
      ok: true,
      approvalId,
      decision: input.decision,
    };
    return c.json(body);
  });

  router.post('/runs/:runId/questions/:questionId', async (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const runId = c.req.param('runId');
    const questionId = c.req.param('questionId');
    const input = await parseBody(c, submitQuestionAnswerSchema);

    const run = getGenerationRun(db, runId);
    if (!run) {
      throw new AppError(404, 'QUESTION_NOT_FOUND', '澄清提问不存在或关联任务已结束');
    }

    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const ownedSession = getSession(db, run.sessionId, ownerId, strictOwner);
    if (!ownedSession) {
      throw new AppError(403, 'QUESTION_FORBIDDEN', '无权回复其他用户的生成任务提问');
    }

    const outcome = questionCoordinator.submitAnswer(runId, questionId, input);
    if (outcome === 'not_found') {
      throw new AppError(404, 'QUESTION_NOT_FOUND', '澄清提问不存在、已回复或已超时');
    }

    const body: SubmitQuestionAnswerResponse = {
      ok: true,
      questionId,
      action: input.action,
    };
    return c.json(body);
  });

  const launchPreparedRunOverSSE = (
    c: Context,
    db: ReturnType<typeof getDb>,
    prepared: PreparedGenerationContext,
  ) => {
    const sessionId = prepared.session.id;
    try {
      activeRunRegistry.registerRun({
        runId: prepared.runId,
        sessionId,
        ownerId: prepared.ownerId,
        messageId: '',
        mode: prepared.mode,
        providerId: prepared.providerId,
        model: prepared.model,
        isByok: prepared.isByok,
        abortController: prepared.abortController,
      });
    } catch (err) {
      if (!prepared.skipRunQuotaReservation) {
        try {
          releaseReservedRunQuota(db, prepared.ownerId, prepared.isByok, {
            ymd: prepared.quotaYmd,
            clientIpHash: prepared.clientIpHash,
          });
        } catch {
          // 忽略回滚配额异常
        }
      }
      sessionLock.release(sessionId, prepared.abortController);
      throw err;
    }

    // 后台异步启动生成任务，与当前 HTTP 连接生命周期彻底解耦；终极 catch 防止未捕获拒绝导致进程崩溃
    void executeGenerationStream(db, prepared, (event) => {
      activeRunRegistry.publish(prepared.runId, event);
    }).catch((err) => {
      const message = err instanceof Error ? err.message : '后台生成任务发生未预期错误';
      activeRunRegistry.publish(prepared.runId, {
        event: 'error',
        data: {
          code: 'BACKGROUND_RUN_FAILED',
          message,
          recoverable: true,
        },
      });
      activeRunRegistry.markFinished(prepared.runId, 'error');
      sessionLock.release(sessionId, prepared.abortController);
    });

    return streamRunEventsOverSSE(c, prepared.runId, prepared.ownerId, 0);
  };

  router.post('/sessions/:id/generate', async (c) => {
    const sessionId = c.req.param('id');
    const rawInput = await parseBody(c, generateRequestSchema);
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    // 限流、BYOK 解析、配额预扣与加锁必须在开启 SSE 响应前完成，确保 400/403/404/409/429 返回标准 JSON 错误
    const clientIp = getClientIp(c);
    const clientIpHash = hashIp(clientIp);
    siteConfigService.checkGenerateRateLimit(clientIp, db, ownerId);

    const normalizedInput = {
      ...rawInput,
      prompt: rawInput.prompt || DEFAULT_ATTACHMENT_ONLY_PROMPT,
    };

    const prepared = prepareGeneration(
      db,
      sessionId,
      normalizedInput,
      ownerId,
      getCurrentUser(c),
      clientIpHash,
    );

    return launchPreparedRunOverSSE(c, db, prepared);
  });

  router.post('/sessions/:id/runs/:runId/continue', async (c) => {
    const sessionId = c.req.param('id');
    const prevRunId = c.req.param('runId');
    let rawInput: ContinueRunRequest = {};
    const rawBodyText = await c.req.text();
    if (rawBodyText.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBodyText);
      } catch {
        throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
      }
      rawInput = continueRunSchema.parse(parsedJson);
    }

    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);

    const clientIp = getClientIp(c);
    const clientIpHash = hashIp(clientIp);
    siteConfigService.checkGenerateRateLimit(clientIp, db, ownerId);

    const prepared = prepareContinueGeneration(
      db,
      sessionId,
      prevRunId,
      rawInput,
      ownerId,
      getCurrentUser(c),
      clientIpHash,
    );

    return launchPreparedRunOverSSE(c, db, prepared);
  });

  router.get('/sessions/:id/versions/:versionId', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const versionId = c.req.param('versionId');

    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const session = getSession(db, sessionId, ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }
    const version = getVersion(db, sessionId, versionId);
    if (!version) {
      throw new AppError(404, 'VERSION_NOT_FOUND', '版本不存在');
    }
    const files = getVersionFiles(db, version.id);
    const body: VersionDetailResponse = { version, files };
    return c.json(body);
  });

  router.post('/sessions/:id/versions/:versionId/restore', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const versionId = c.req.param('versionId');

    if (sessionLock.isLocked(sessionId)) {
      throw new AppError(409, 'SESSION_BUSY', '当前会话正在生成中，请待生成结束后再恢复版本');
    }

    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const restored = restoreVersionAtomic(db, sessionId, versionId, ownerId, strictOwner);
    const body: RestoreVersionResponse = restored;
    return c.json(body, 201);
  });

  router.post('/sessions/:id/rewind', async (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const input = await parseBody(c, rewindSessionSchema);

    if (sessionLock.isLocked(sessionId)) {
      throw new AppError(409, 'SESSION_BUSY', '当前会话正在生成中，请先停止生成后再撤回或回溯');
    }

    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const rewound = rewindSessionToMessageAtomic(db, sessionId, input, ownerId, strictOwner);
    if (rewound.removableAttachmentPaths.length > 0) {
      removeDiskAttachmentFiles(rewound.removableAttachmentPaths);
    }
    questionCoordinator.clearSessionPending(sessionId);
    // 若该会话启动过 L2 后端实例且版本已回溯，顺带停掉旧版本实例防止运行代码与当前快照错位
    if (rewound.removedVersionCount > 0) {
      void fullstackRuntimeManager.stopInstance(sessionId, ownerId).catch(() => {});
    }

    const runs = listGenerationRuns(db, sessionId, 30, true);
    const contextStatus = computeSessionContextStatus(db, sessionId);
    const body: RewindSessionResponse = {
      session: rewound.session,
      messages: rewound.messages,
      versions: rewound.versions,
      activeVersionFiles: rewound.activeVersionFiles,
      runs,
      contextStatus,
      restoredPrompt: rewound.restoredPrompt,
      removedMessageCount: rewound.removedMessageCount,
      removedVersionCount: rewound.removedVersionCount,
    };
    return c.json(body);
  });

  router.post('/sessions/:id/versions', async (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const input = await parseBody(c, saveManualVersionSchema);

    if (sessionLock.isLocked(sessionId)) {
      throw new AppError(409, 'SESSION_BUSY', '当前会话正在生成中，请待生成结束后再保存版本');
    }

    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    let verifyWarnings: string[] | undefined;
    if (input.verifyBuild) {
      const session = getSession(db, sessionId, ownerId, strictOwner);
      if (!session) {
        throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
      }
      const parentVer = input.parentVersionId
        ? getVersion(db, sessionId, input.parentVersionId)
        : null;
      const check = await verifyBuild({
        files: input.files,
        frontendStack: parentVer?.frontendStack ?? session.frontendStack,
        backendStack: parentVer?.backendStack ?? session.backendStack,
        entryFile: input.entryFile ?? parentVer?.entryFile,
      });
      if (!check.ok) {
        throw new AppError(
          400,
          'MANUAL_BUILD_ERROR',
          `编译预检未通过：${check.errors.slice(0, 3).join('；')}`,
        );
      }
      if (check.warnings.length > 0) {
        verifyWarnings = check.warnings;
      }
    }

    // verifyBuild 异步窗口期间可能已有新的生成任务加锁，落库前二次核验防止版本并发交叉
    if (sessionLock.isLocked(sessionId)) {
      throw new AppError(409, 'SESSION_BUSY', '当前会话正在生成中，请待生成结束后再保存版本');
    }

    const saved = saveManualVersionAtomic(db, sessionId, input, ownerId, strictOwner);
    const body: SaveManualVersionResponse = {
      ...saved,
      ...(verifyWarnings ? { verifyWarnings } : {}),
    };
    return c.json(body, 201);
  });

  router.get('/sessions/:id/versions/:versionId/export', (c) => {
    const db = getDb();
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('id');
    const versionId = c.req.param('versionId');

    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    const session = getSession(db, sessionId, ownerId, strictOwner);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
    }
    const version = getVersion(db, sessionId, versionId);
    if (!version) {
      throw new AppError(404, 'VERSION_NOT_FOUND', '版本不存在');
    }
    const files = getVersionFiles(db, version.id);
    if (files.length === 0) {
      throw new AppError(400, 'EMPTY_VERSION_FILES', '当前版本没有可导出的文件');
    }

    // 扫描源码中引用的 /__snap_asset__/... 签名图片，自动将真实图片打进 ZIP 并改写为本地相对静态路径，确保导出包离线可显示原图
    const isHtmlStack = version.frontendStack === 'html';
    const hasFrontendPrefix = files.some((f) => f.path.startsWith('frontend/'));
    const zipEntries: Array<{ path: string; content: string | Uint8Array }> = [];
    const assetReplacements = new Map<string, string>();
    const usedExportNames = new Set<string>();
    const binaryAssetEntries: Array<{ path: string; content: Uint8Array }> = [];

    const makeUniqueAssetName = (rawName: string, fallbackExt: string): string => {
      const cleanedBase = rawName
        .replace(/[^\w.\u4e00-\u9fa5-]/g, '_')
        .replace(/^\.+/, '')
        .slice(0, 64);
      const baseWithExt = cleanedBase || `asset.${fallbackExt}`;
      const dot = baseWithExt.lastIndexOf('.');
      const stem = dot > 0 ? baseWithExt.slice(0, dot) : baseWithExt;
      const ext = dot > 0 ? baseWithExt.slice(dot) : `.${fallbackExt}`;
      let candidate = `${stem}${ext}`;
      let idx = 2;
      while (usedExportNames.has(candidate.toLowerCase())) {
        candidate = `${stem}-${idx}${ext}`;
        idx += 1;
      }
      usedExportNames.add(candidate.toLowerCase());
      return candidate;
    };

    for (const f of files) {
      let match: RegExpExecArray | null;
      VIRTUAL_ASSET_URL_RE.lastIndex = 0;
      while ((match = VIRTUAL_ASSET_URL_RE.exec(f.content)) !== null) {
        const fullToken = match[0];
        if (assetReplacements.has(fullToken)) continue;
        const attId = match[1];
        const tokenExt = match[2];
        try {
          const asset = readSignedPublicImageAsset(db, attId, tokenExt);
          const fileName = makeUniqueAssetName(asset.name, asset.ext);
          const zipAssetPath = isHtmlStack
            ? hasFrontendPrefix
              ? `frontend/assets/${fileName}`
              : `assets/${fileName}`
            : hasFrontendPrefix
              ? `frontend/public/assets/${fileName}`
              : `public/assets/${fileName}`;
          const codeRefUrl = isHtmlStack ? `./assets/${fileName}` : `/assets/${fileName}`;
          assetReplacements.set(fullToken, codeRefUrl);
          binaryAssetEntries.push({ path: zipAssetPath, content: asset.buffer });
        } catch {
          // 若图片已被清理则跳过，不阻断源码导出
        }
      }
    }

    const textExportEntries: Array<{ path: string; content: string }> = [];
    for (const f of files) {
      let content = f.content;
      for (const [virtualUrl, localUrl] of assetReplacements.entries()) {
        content = content.split(virtualUrl).join(localUrl);
      }
      textExportEntries.push({ path: f.path, content });
    }
    const scaffoldedEntries = augmentExportFilesWithScaffold({
      files: textExportEntries,
      frontendStack: version.frontendStack,
      backendStack: version.backendStack,
      entryFile: version.entryFile,
      title: version.title || session.title,
    });
    const existingZipPaths = new Set<string>();
    for (const item of scaffoldedEntries) {
      zipEntries.push(item);
      existingZipPaths.add(item.path.toLowerCase());
    }
    for (const bin of binaryAssetEntries) {
      if (!existingZipPaths.has(bin.path.toLowerCase())) {
        zipEntries.push(bin);
        existingZipPaths.add(bin.path.toLowerCase());
      }
    }
    // 自动附带真实工作区 public/ 目录下通过 run_command 或媒体工具落盘的静态/二进制素材
    for (const pubFile of workspaceSandboxManager.collectWorkspacePublicFiles(session.id)) {
      if (!existingZipPaths.has(pubFile.path.toLowerCase())) {
        zipEntries.push(pubFile);
        existingZipPaths.add(pubFile.path.toLowerCase());
      }
    }

    const zipBytes = createZipArchive(zipEntries);
    const safeFileName = `snapbuild-v${version.versionNumber}.zip`;

    return new Response(Buffer.from(zipBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${safeFileName}"`,
        'Content-Length': String(zipBytes.byteLength),
        'Cache-Control': 'no-store',
      },
    });
  });

  return router;
}
