import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  AdminBackupListResponse,
  AgentMode,
  ExploreReviewStatus,
  GenerationRunStatus,
  ShareStatus,
  UserRole,
  UserStatus,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  ADMIN_PASSWORD_MAX_LEN,
  ADMIN_PASSWORD_MIN_LEN,
  adminAuthMiddleware,
  changeAdminPassword,
  getAdminAuthStatus,
  loginAdmin,
  logoutAdmin,
  setupAdminPassword,
} from '../security/adminAuth.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import {
  createAdminHotBackup,
  deleteAdminShare,
  getAdminAuthIntegrations,
  getAdminOverview,
  getAdminPluginsHealth,
  getAdminRunSteps,
  getAdminSettings,
  getAdminSharePreview,
  kickAdminUser,
  listAdminAuditLogs,
  listAdminBackups,
  listAdminRuns,
  listAdminShares,
  listAdminUsers,
  prepareAdminBackupForDownload,
  restartAdminPlugin,
  testAdminMcpServer,
  testAdminSmtp,
  updateAdminAuthIntegrations,
  updateAdminSettings,
  updateAdminShare,
  updateAdminUser,
} from '../services/adminService.js';
import { opsScheduler } from '../services/opsScheduler.js';
import { workspaceSandboxManager } from '../services/sandbox/workspaceSandboxManager.js';
import {
  getWorkspacesDiskSummary,
  pruneStaleWorkspacesOnDisk,
} from '../services/sandbox/workspaceOpsService.js';
import { cleanupOrphanShareStaticBundles } from '../utils/sharePaths.js';
import { createAuditLog } from '../db/repositories.js';
import {
  MAX_AGENT_DURATION_SEC,
  MAX_AGENT_STEPS_LIMIT,
  MAX_ANNOUNCEMENT_TEXT_LEN,
  MAX_AUTO_BACKUP_INTERVAL_HOURS,
  MAX_AUTO_BACKUP_RETENTION_COUNT,
  MAX_AUTO_CONTINUATIONS,
  MAX_DAILY_RUN_LIMIT,
  MAX_DAILY_TOKEN_LIMIT,
  MAX_GENERATE_RATE_LIMIT_PER_MIN,
  MAX_GUEST_TRIAL_RUNS,
  MAX_QUESTION_TIMEOUT_SEC,
  MAX_TOTAL_AGENT_STEPS_LIMIT,
  MIN_AGENT_DURATION_SEC,
  MIN_AGENT_STEPS,
  MIN_AUTO_BACKUP_INTERVAL_HOURS,
  MIN_AUTO_BACKUP_RETENTION_COUNT,
  MIN_AUTO_CONTINUATIONS,
  MIN_QUESTION_TIMEOUT_SEC,
} from '../services/siteConfigService.js';
import { createSafeFileWebStream } from '../utils/fileStream.js';
import { AppError } from '../utils/httpError.js';

const setupPasswordSchema = z.object({
  password: z
    .string()
    .min(ADMIN_PASSWORD_MIN_LEN, `密码长度需为 ${ADMIN_PASSWORD_MIN_LEN}~${ADMIN_PASSWORD_MAX_LEN} 位`)
    .max(ADMIN_PASSWORD_MAX_LEN, `密码长度需为 ${ADMIN_PASSWORD_MIN_LEN}~${ADMIN_PASSWORD_MAX_LEN} 位`),
});

const loginSchema = z.object({
  password: z.string().min(1, '请输入管理员密码').max(ADMIN_PASSWORD_MAX_LEN),
});

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(ADMIN_PASSWORD_MAX_LEN).optional(),
    oldPassword: z.string().min(1).max(ADMIN_PASSWORD_MAX_LEN).optional(),
    newPassword: z
      .string()
      .min(ADMIN_PASSWORD_MIN_LEN, `新密码长度需为 ${ADMIN_PASSWORD_MIN_LEN}~${ADMIN_PASSWORD_MAX_LEN} 位`)
      .max(ADMIN_PASSWORD_MAX_LEN, `新密码长度需为 ${ADMIN_PASSWORD_MIN_LEN}~${ADMIN_PASSWORD_MAX_LEN} 位`),
  })
  .refine((v) => Boolean(v.currentPassword || v.oldPassword), {
    message: '请输入当前密码',
    path: ['currentPassword'],
  });

const updateShareSchema = z.object({
  status: z.enum(['active', 'disabled', 'reported', 'deleted']).optional(),
  disableReason: z.string().max(300, '下架原因不能超过 300 字符').nullable().optional(),
  featured: z.boolean().optional(),
  exploreStatus: z.enum(['none', 'pending', 'approved', 'rejected']).optional(),
  exploreCategory: z
    .enum(['landing', 'dashboard', 'saas', 'tool', 'ai', 'ecommerce', 'other'])
    .optional(),
  exploreRejectReason: z.string().max(300, '驳回原因不能超过 300 字符').nullable().optional(),
});

const siteOpsPatchSchema = z.object({
  announcement: z
    .object({
      enabled: z.boolean().optional(),
      text: z.string().max(MAX_ANNOUNCEMENT_TEXT_LEN, `公告内容不能超过 ${MAX_ANNOUNCEMENT_TEXT_LEN} 字符`).optional(),
      type: z.enum(['info', 'warning']).optional(),
    })
    .optional(),
  allowPublicShares: z.boolean().optional(),
  allowStdioMcp: z.boolean().optional(),
  maxAgentSteps: z
    .number()
    .int('Agent 最大步数必须为整数')
    .min(MIN_AGENT_STEPS, `Agent 最大步数不能小于 ${MIN_AGENT_STEPS}`)
    .max(MAX_AGENT_STEPS_LIMIT, `Agent 最大步数不能超过 ${MAX_AGENT_STEPS_LIMIT}`)
    .optional(),
  maxAutoContinuations: z
    .number()
    .int('单次任务自动续跑次数必须为整数')
    .min(MIN_AUTO_CONTINUATIONS, `自动续跑次数不能小于 ${MIN_AUTO_CONTINUATIONS}`)
    .max(MAX_AUTO_CONTINUATIONS, `自动续跑次数不能超过 ${MAX_AUTO_CONTINUATIONS}`)
    .optional(),
  maxTotalAgentSteps: z
    .number()
    .int('Agent 总步数上限必须为整数')
    .min(MIN_AGENT_STEPS, `Agent 总步数上限不能小于 ${MIN_AGENT_STEPS}`)
    .max(MAX_TOTAL_AGENT_STEPS_LIMIT, `Agent 总步数上限不能超过 ${MAX_TOTAL_AGENT_STEPS_LIMIT}`)
    .optional(),
  maxAgentDurationSec: z
    .number()
    .int('Agent 最长运行秒数必须为整数')
    .min(MIN_AGENT_DURATION_SEC, `Agent 最长运行秒数不能小于 ${MIN_AGENT_DURATION_SEC}`)
    .max(MAX_AGENT_DURATION_SEC, `Agent 最长运行秒数不能超过 ${MAX_AGENT_DURATION_SEC}`)
    .optional(),
  generateRateLimitPerMin: z
    .number()
    .int('限流阈值必须为整数')
    .min(0, '限流阈值不能小于 0')
    .max(MAX_GENERATE_RATE_LIMIT_PER_MIN, `限流阈值不能超过 ${MAX_GENERATE_RATE_LIMIT_PER_MIN}`)
    .optional(),
  requireLogin: z.boolean().optional(),
  allowUserRegistration: z.boolean().optional(),
  requireEmailVerification: z.boolean().optional(),
  defaultDailyRunLimit: z
    .number()
    .int('每日默认生成次数上限必须为整数')
    .min(0, '每日默认生成次数上限不能小于 0')
    .max(MAX_DAILY_RUN_LIMIT, `每日默认生成次数上限不能超过 ${MAX_DAILY_RUN_LIMIT}`)
    .optional(),
  defaultDailyTokenLimit: z
    .number()
    .int('每日默认 Token 上限必须为整数')
    .min(0, '每日默认 Token 上限不能小于 0')
    .max(MAX_DAILY_TOKEN_LIMIT, `每日默认 Token 上限不能超过 ${MAX_DAILY_TOKEN_LIMIT}`)
    .optional(),
  allowUserByok: z.boolean().optional(),
  allowGuestTrialRuns: z
    .number()
    .int('游客免登录体验次数必须为整数')
    .min(0, '游客免登录体验次数不能小于 0')
    .max(MAX_GUEST_TRIAL_RUNS, `游客免登录体验次数不能超过 ${MAX_GUEST_TRIAL_RUNS}`)
    .optional(),
  autoBackupEnabled: z.boolean().optional(),
  autoBackupIntervalHours: z
    .number()
    .int('自动备份间隔小时数必须为整数')
    .min(MIN_AUTO_BACKUP_INTERVAL_HOURS, `自动备份间隔不能小于 ${MIN_AUTO_BACKUP_INTERVAL_HOURS} 小时`)
    .max(MAX_AUTO_BACKUP_INTERVAL_HOURS, `自动备份间隔不能超过 ${MAX_AUTO_BACKUP_INTERVAL_HOURS} 小时`)
    .optional(),
  autoBackupRetentionCount: z
    .number()
    .int('自动备份保留份数必须为整数')
    .min(MIN_AUTO_BACKUP_RETENTION_COUNT, `自动备份保留份数不能小于 ${MIN_AUTO_BACKUP_RETENTION_COUNT}`)
    .max(MAX_AUTO_BACKUP_RETENTION_COUNT, `自动备份保留份数不能超过 ${MAX_AUTO_BACKUP_RETENTION_COUNT}`)
    .optional(),
  questionTimeoutSec: z
    .number()
    .int('反问等待超时秒数必须为整数')
    .min(MIN_QUESTION_TIMEOUT_SEC, `反问等待超时不能小于 ${MIN_QUESTION_TIMEOUT_SEC} 秒`)
    .max(MAX_QUESTION_TIMEOUT_SEC, `反问等待超时不能超过 ${MAX_QUESTION_TIMEOUT_SEC} 秒`)
    .optional(),
  questionTimeoutAction: z.enum(['auto_proceed', 'pause_wait']).optional(),
  allowUserCustomSkills: z.boolean().optional(),
  allowUserCustomMcp: z.boolean().optional(),
  allowUserSkillScripts: z.boolean().optional(),
  enableSandboxCjkFonts: z.boolean().optional(),
  enableRenderCritic: z.boolean().optional(),
  enableRenderCriticVision: z.boolean().optional(),
  enableFullstackRuntime: z.boolean().optional(),
  enableNewPortal: z.boolean().optional(),
  enableChristmasEffects: z.boolean().optional(),
});

const updateAdminUserSchema = z.object({
  status: z.enum(['active', 'banned']).optional(),
  banReason: z.string().max(300, '封禁原因不能超过 300 字符').nullable().optional(),
  role: z.enum(['user', 'admin']).optional(),
  emailVerified: z.boolean().optional(),
  dailyRunLimitOverride: z
    .number()
    .int('每日生成次数覆盖上限必须为整数')
    .min(0, '每日生成次数覆盖上限不能小于 0')
    .max(MAX_DAILY_RUN_LIMIT, `每日生成次数覆盖上限不能超过 ${MAX_DAILY_RUN_LIMIT}`)
    .nullable()
    .optional(),
  dailyTokenLimitOverride: z
    .number()
    .int('每日 Token 覆盖上限必须为整数')
    .min(0, '每日 Token 覆盖上限不能小于 0')
    .max(MAX_DAILY_TOKEN_LIMIT, `每日 Token 覆盖上限不能超过 ${MAX_DAILY_TOKEN_LIMIT}`)
    .nullable()
    .optional(),
});

const smtpPatchSchema = z.object({
  enabled: z.boolean().optional(),
  host: z.string().max(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  secure: z.boolean().optional(),
  username: z.string().max(200).optional(),
  password: z.string().max(500).optional(),
  clearPassword: z.boolean().optional(),
  fromEmail: z.string().max(254).optional(),
  fromName: z.string().max(100).optional(),
});

const oauthProviderPatchSchema = z.object({
  enabled: z.boolean().optional(),
  clientId: z.string().max(300).optional(),
  clientSecret: z.string().max(500).optional(),
  clearClientSecret: z.boolean().optional(),
});

const updateAuthIntegrationsSchema = z.object({
  publicBaseUrl: z.string().max(500).optional(),
  smtp: smtpPatchSchema.optional(),
  oauth: z
    .object({
      github: oauthProviderPatchSchema.optional(),
      google: oauthProviderPatchSchema.optional(),
    })
    .optional(),
});

const testSmtpSchema = z.object({
  toEmail: z.string().trim().min(1, '请输入测试收件邮箱').max(254),
  overrides: smtpPatchSchema.optional(),
});

const VALID_SHARE_STATUS = new Set<ShareStatus>(['active', 'disabled', 'reported', 'deleted']);
const VALID_RUN_STATUS = new Set<GenerationRunStatus>(['running', 'completed', 'aborted', 'error']);
const VALID_RUN_MODE = new Set<AgentMode>(['agent', 'fast', 'plan']);
const VALID_ACTOR_TYPE = new Set<'admin' | 'system' | 'user'>(['admin', 'system', 'user']);
const VALID_USER_STATUS = new Set<UserStatus>(['active', 'banned']);
const VALID_USER_ROLE = new Set<UserRole>(['user', 'admin']);

async function parseBody<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
  }
  return schema.parse(raw);
}

function parsePagination(c: Context, defaultPageSize = 20): { page: number; pageSize: number } {
  const rawPage = Number(c.req.query('page') ?? 1);
  const rawPageSize = Number(c.req.query('pageSize') ?? defaultPageSize);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const pageSize =
    Number.isFinite(rawPageSize) && rawPageSize >= 1
      ? Math.min(100, Math.floor(rawPageSize))
      : defaultPageSize;
  return { page, pageSize };
}

function getAdminActor(c: Context): { actorId: string; ipHash: string } {
  const session = c.get('adminSession');
  return {
    actorId: session?.id ?? 'admin',
    ipHash: hashIp(getClientIp(c)),
  };
}

export function createAdminRoutes(): Hono {
  const router = new Hono();

  // 管理员路由统一挂载 CSRF Origin 校验 + Cookie 会话鉴权中间件
  router.use('/admin/*', adminAuthMiddleware);

  // ==================== 管理员鉴权 ====================

  router.get('/admin/auth/status', (c) => {
    const db = getDb();
    return c.json(getAdminAuthStatus(db, c));
  });

  router.post('/admin/auth/setup', async (c) => {
    const input = await parseBody(c, setupPasswordSchema);
    const db = getDb();
    const status = setupAdminPassword(db, c, input.password);
    return c.json(status, 201);
  });

  router.post('/admin/auth/login', async (c) => {
    const input = await parseBody(c, loginSchema);
    const db = getDb();
    const status = loginAdmin(db, c, input.password);
    return c.json(status);
  });

  router.post('/admin/auth/logout', (c) => {
    const db = getDb();
    logoutAdmin(db, c);
    return c.json({ ok: true });
  });

  router.post('/admin/auth/change-password', async (c) => {
    const input = await parseBody(c, changePasswordSchema);
    const db = getDb();
    const currentPwd = input.currentPassword ?? input.oldPassword ?? '';
    const status = changeAdminPassword(db, c, currentPwd, input.newPassword);
    return c.json({ ok: true, ...status });
  });

  // ==================== 1. 运营概览大盘 ====================

  router.get('/admin/overview', (c) => {
    const db = getDb();
    return c.json(getAdminOverview(db));
  });

  // ==================== 2. 分享审核与治理 ====================

  router.get('/admin/shares', (c) => {
    const db = getDb();
    const { page, pageSize } = parsePagination(c, 20);
    const rawStatus = (c.req.query('status') ?? '').trim() as ShareStatus;
    const status = VALID_SHARE_STATUS.has(rawStatus) ? rawStatus : undefined;
    const rawExploreStatus = (c.req.query('exploreStatus') ?? '').trim() as ExploreReviewStatus;
    const exploreStatus = (['none', 'pending', 'approved', 'rejected'] as string[]).includes(
      rawExploreStatus,
    )
      ? rawExploreStatus
      : undefined;
    const q = (c.req.query('q') ?? '').trim() || undefined;
    return c.json(listAdminShares(db, { status, exploreStatus, q, page, pageSize }));
  });

  router.get('/admin/shares/:id/files', (c) => {
    const db = getDb();
    const shareId = c.req.param('id');
    return c.json(getAdminSharePreview(db, shareId));
  });

  router.patch('/admin/shares/:id', async (c) => {
    const shareId = c.req.param('id');
    const input = await parseBody(c, updateShareSchema);
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const share = updateAdminShare(db, { shareId, input, actorId, ipHash });
    return c.json({ share });
  });

  router.delete('/admin/shares/:id', (c) => {
    const shareId = c.req.param('id');
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    deleteAdminShare(db, { shareId, actorId, ipHash });
    return c.json({ ok: true });
  });

  // ==================== 3. 插件与 MCP 健康运维 ====================

  router.get('/admin/plugins/health', (c) => {
    const db = getDb();
    return c.json(getAdminPluginsHealth(db));
  });

  router.post('/admin/plugins/:pluginId/restart', async (c) => {
    const pluginId = c.req.param('pluginId');
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = await restartAdminPlugin(db, { pluginId, actorId, ipHash });
    return c.json(result);
  });

  router.post('/admin/mcp/:serverId/test', async (c) => {
    const serverId = c.req.param('serverId');
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = await testAdminMcpServer(db, {
      serverId,
      actorId,
      ipHash,
      signal: c.req.raw.signal,
    });
    return c.json(result);
  });

  // ==================== 4. 生成日志与轨迹回放 ====================

  router.get('/admin/runs', (c) => {
    const db = getDb();
    const { page, pageSize } = parsePagination(c, 20);
    const rawStatus = (c.req.query('status') ?? '').trim() as GenerationRunStatus;
    const status = VALID_RUN_STATUS.has(rawStatus) ? rawStatus : undefined;
    const rawMode = (c.req.query('mode') ?? '').trim() as AgentMode;
    const mode = VALID_RUN_MODE.has(rawMode) ? rawMode : undefined;
    return c.json(listAdminRuns(db, { status, mode, page, pageSize }));
  });

  router.get('/admin/runs/:runId/steps', (c) => {
    const db = getDb();
    const runId = c.req.param('runId');
    return c.json(getAdminRunSteps(db, runId));
  });

  // ==================== 审计日志 ====================

  router.get('/admin/audit-logs', (c) => {
    const db = getDb();
    const { page, pageSize } = parsePagination(c, 30);
    const action = (c.req.query('action') ?? '').trim() || undefined;
    const rawActorType = (c.req.query('actorType') ?? '').trim() as 'admin' | 'system' | 'user';
    const actorType = VALID_ACTOR_TYPE.has(rawActorType) ? rawActorType : undefined;
    return c.json(listAdminAuditLogs(db, { action, actorType, page, pageSize }));
  });

  // ==================== 5. 站点配置与 SQLite 热备份 ====================

  router.get('/admin/settings', (c) => {
    const db = getDb();
    return c.json(getAdminSettings(db));
  });

  const handleUpdateSettings = async (c: Context) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    // 兼容直接提交 SiteOpsConfig 或包裹在 { config: SiteOpsConfig } 两种负载格式
    const unwrapped =
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      'config' in raw &&
      typeof (raw as { config?: unknown }).config === 'object' &&
      (raw as { config?: unknown }).config !== null
        ? (raw as { config: unknown }).config
        : raw;

    const patch = siteOpsPatchSchema.parse(unwrapped);
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = await updateAdminSettings(db, { patch, actorId, ipHash });
    opsScheduler.reschedule(db);
    return c.json(result);
  };

  router.put('/admin/settings', handleUpdateSettings);
  router.patch('/admin/settings', handleUpdateSettings);

  router.get('/admin/ops/backups', (c) => {
    const body: AdminBackupListResponse = {
      backups: listAdminBackups(),
    };
    return c.json(body);
  });

  router.post('/admin/ops/backup', (c) => {
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = createAdminHotBackup(db, { actorId, ipHash });
    return c.json(result, 201);
  });

  router.get('/admin/ops/backups/:filename', (c) => {
    const filename = c.req.param('filename');
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const prepared = prepareAdminBackupForDownload(db, { filename, actorId, ipHash });
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${prepared.filename}"`,
      'Content-Length': String(prepared.sizeBytes),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
    if (c.req.method.toUpperCase() === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }

    const webStream = createSafeFileWebStream(prepared.filePath, c.req.raw.signal);
    return new Response(webStream, { status: 200, headers });
  });

  // ==================== 6. C 端用户管理 ====================

  router.get('/admin/users', (c) => {
    const db = getDb();
    const { page, pageSize } = parsePagination(c, 20);
    const rawStatus = (c.req.query('status') ?? '').trim() as UserStatus;
    const status = VALID_USER_STATUS.has(rawStatus) ? rawStatus : undefined;
    const rawRole = (c.req.query('role') ?? '').trim() as UserRole;
    const role = VALID_USER_ROLE.has(rawRole) ? rawRole : undefined;
    const q = (c.req.query('q') ?? '').trim() || undefined;
    return c.json(listAdminUsers(db, { status, role, q, page, pageSize }));
  });

  router.patch('/admin/users/:id', async (c) => {
    const userId = c.req.param('id');
    const input = await parseBody(c, updateAdminUserSchema);
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = updateAdminUser(db, { userId, input, actorId, ipHash });
    return c.json(result);
  });

  router.post('/admin/users/:id/kick', (c) => {
    const userId = c.req.param('id');
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = kickAdminUser(db, { userId, actorId, ipHash });
    return c.json(result);
  });

  // ==================== 7. 认证集成配置（SMTP / OAuth） ====================

  router.get('/admin/auth-integrations', (c) => {
    const db = getDb();
    return c.json(getAdminAuthIntegrations(db));
  });

  router.put('/admin/auth-integrations', async (c) => {
    const input = await parseBody(c, updateAuthIntegrationsSchema);
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = updateAdminAuthIntegrations(db, { input, actorId, ipHash });
    return c.json(result);
  });

  router.post('/admin/auth-integrations/smtp/test', async (c) => {
    const input = await parseBody(c, testSmtpSchema);
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const result = await testAdminSmtp(db, { input, actorId, ipHash });
    return c.json(result);
  });

  // ==================== 8. 工作区沙箱监控与磁盘配额清理 ====================

  router.get('/admin/sandboxes', (c) => {
    return c.json({
      capabilities: workspaceSandboxManager.getCapabilities(),
      activeSandboxes: workspaceSandboxManager.listActiveSandboxes(),
      diskSummary: getWorkspacesDiskSummary(),
    });
  });

  router.post('/admin/sandboxes/:sessionId/stop', async (c) => {
    const sessionId = c.req.param('sessionId');
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    await workspaceSandboxManager.stopSession(sessionId);
    createAuditLog(db, {
      actorType: 'admin',
      actorId,
      action: 'sandbox.stop',
      targetType: 'sandbox',
      targetId: sessionId,
      detail: {},
      ipHash,
    });
    return c.json({ ok: true, sessionId });
  });

  router.post('/admin/sandboxes/prune', (c) => {
    const db = getDb();
    const { actorId, ipHash } = getAdminActor(c);
    const wsPrune = pruneStaleWorkspacesOnDisk({
      activeSessionIds: workspaceSandboxManager.getActiveSessionIdSet(),
    });
    const activeShareRows = db
      .prepare("SELECT slug FROM shared_artifacts WHERE status != 'deleted'")
      .all() as Array<{ slug?: string }>;
    const activeSlugs = new Set(
      activeShareRows
        .map((r) => (typeof r.slug === 'string' ? r.slug.trim().toLowerCase() : ''))
        .filter(Boolean),
    );
    const removedShareBundles = cleanupOrphanShareStaticBundles(activeSlugs);
    createAuditLog(db, {
      actorType: 'admin',
      actorId,
      action: 'sandbox.prune',
      targetType: 'sandbox',
      targetId: 'workspaces',
      detail: {
        removedWorkspaces: wsPrune.removedCount,
        freedBytes: wsPrune.freedBytes,
        removedShareBundles,
      },
      ipHash,
    });
    return c.json({
      ok: true,
      removedWorkspaces: wsPrune.removedCount,
      freedBytes: wsPrune.freedBytes,
      removedShareBundles,
      remainingWorkspaces: wsPrune.remainingCount,
      remainingTotalBytes: wsPrune.remainingTotalBytes,
    });
  });

  return router;
}
