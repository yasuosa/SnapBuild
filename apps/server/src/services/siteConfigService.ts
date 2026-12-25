import type { DatabaseSync } from 'node:sqlite';
import type {
  AnnouncementType,
  PublicSiteConfigResponse,
  QuestionTimeoutAction,
  SiteOpsConfig,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories.js';
import { mcpManager } from '../mcp/mcpManager.js';
import { AppError } from '../utils/httpError.js';

export const SITE_OPS_CONFIG_KEY = 'site_ops_config';
export const MIN_AGENT_STEPS = 4;
export const MAX_AGENT_STEPS_LIMIT = 35;
export const MIN_AUTO_CONTINUATIONS = 0;
export const MAX_AUTO_CONTINUATIONS = 3;
export const MAX_TOTAL_AGENT_STEPS_LIMIT = 60;
export const MIN_AGENT_DURATION_SEC = 120;
export const MAX_AGENT_DURATION_SEC = 900;
export const MAX_GENERATE_RATE_LIMIT_PER_MIN = 120;
export const MAX_ANNOUNCEMENT_TEXT_LEN = 300;
export const MAX_DAILY_RUN_LIMIT = 10_000;
export const MAX_DAILY_TOKEN_LIMIT = 100_000_000;
export const MAX_GUEST_TRIAL_RUNS = 5;
export const MIN_AUTO_BACKUP_INTERVAL_HOURS = 1;
export const MAX_AUTO_BACKUP_INTERVAL_HOURS = 168;
export const MIN_AUTO_BACKUP_RETENTION_COUNT = 1;
export const MAX_AUTO_BACKUP_RETENTION_COUNT = 30;
export const MIN_QUESTION_TIMEOUT_SEC = 60;
export const MAX_QUESTION_TIMEOUT_SEC = 600;
const RATE_LIMIT_WINDOW_MS = 60_000;

export const DEFAULT_SITE_OPS_CONFIG: SiteOpsConfig = {
  announcement: {
    enabled: false,
    text: '',
    type: 'info',
  },
  allowPublicShares: true,
  allowStdioMcp: true,
  maxAgentSteps: 20,
  maxAutoContinuations: 1,
  maxTotalAgentSteps: 40,
  maxAgentDurationSec: 540,
  generateRateLimitPerMin: 0,
  requireLogin: true,
  allowUserRegistration: true,
  requireEmailVerification: true,
  defaultDailyRunLimit: 30,
  defaultDailyTokenLimit: 500_000,
  allowUserByok: true,
  allowGuestTrialRuns: 0,
  autoBackupEnabled: true,
  autoBackupIntervalHours: 24,
  autoBackupRetentionCount: 7,
  questionTimeoutSec: 300,
  questionTimeoutAction: 'auto_proceed',
  allowUserCustomSkills: true,
  allowUserCustomMcp: true,
  allowUserSkillScripts: false,
  enableSandboxCjkFonts: true,
  enableRenderCritic: true,
  enableRenderCriticVision: true,
  enableFullstackRuntime: true,
  enableNewPortal: true,
  enableChristmasEffects: true,
};

function cloneConfig(cfg: SiteOpsConfig): SiteOpsConfig {
  return {
    announcement: {
      enabled: cfg.announcement.enabled,
      text: cfg.announcement.text,
      type: cfg.announcement.type,
    },
    allowPublicShares: cfg.allowPublicShares,
    allowStdioMcp: cfg.allowStdioMcp,
    maxAgentSteps: cfg.maxAgentSteps,
    maxAutoContinuations: cfg.maxAutoContinuations,
    maxTotalAgentSteps: cfg.maxTotalAgentSteps,
    maxAgentDurationSec: cfg.maxAgentDurationSec,
    generateRateLimitPerMin: cfg.generateRateLimitPerMin,
    requireLogin: cfg.requireLogin,
    allowUserRegistration: cfg.allowUserRegistration,
    requireEmailVerification: cfg.requireEmailVerification,
    defaultDailyRunLimit: cfg.defaultDailyRunLimit,
    defaultDailyTokenLimit: cfg.defaultDailyTokenLimit,
    allowUserByok: cfg.allowUserByok,
    allowGuestTrialRuns: cfg.allowGuestTrialRuns,
    autoBackupEnabled: cfg.autoBackupEnabled,
    autoBackupIntervalHours: cfg.autoBackupIntervalHours,
    autoBackupRetentionCount: cfg.autoBackupRetentionCount,
    questionTimeoutSec: cfg.questionTimeoutSec,
    questionTimeoutAction: cfg.questionTimeoutAction,
    allowUserCustomSkills: cfg.allowUserCustomSkills,
    allowUserCustomMcp: cfg.allowUserCustomMcp,
    allowUserSkillScripts: cfg.allowUserSkillScripts,
    enableSandboxCjkFonts: cfg.enableSandboxCjkFonts,
    enableRenderCritic: cfg.enableRenderCritic,
    enableRenderCriticVision: cfg.enableRenderCriticVision,
    enableFullstackRuntime: cfg.enableFullstackRuntime,
    enableNewPortal: cfg.enableNewPortal,
    enableChristmasEffects: cfg.enableChristmasEffects,
  };
}

function normalizeStoredConfig(raw: unknown): SiteOpsConfig {
  const base = cloneConfig(DEFAULT_SITE_OPS_CONFIG);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;

  if (obj.announcement && typeof obj.announcement === 'object' && !Array.isArray(obj.announcement)) {
    const ann = obj.announcement as Record<string, unknown>;
    if (typeof ann.enabled === 'boolean') {
      base.announcement.enabled = ann.enabled;
    }
    if (typeof ann.text === 'string') {
      base.announcement.text = ann.text.trim().slice(0, MAX_ANNOUNCEMENT_TEXT_LEN);
    }
    if (ann.type === 'info' || ann.type === 'warning') {
      base.announcement.type = ann.type;
    }
  }

  if (typeof obj.allowPublicShares === 'boolean') {
    base.allowPublicShares = obj.allowPublicShares;
  }
  if (typeof obj.allowStdioMcp === 'boolean') {
    base.allowStdioMcp = obj.allowStdioMcp;
  }
  if (
    typeof obj.maxAgentSteps === 'number' &&
    Number.isInteger(obj.maxAgentSteps) &&
    obj.maxAgentSteps >= MIN_AGENT_STEPS &&
    obj.maxAgentSteps <= MAX_AGENT_STEPS_LIMIT
  ) {
    base.maxAgentSteps = obj.maxAgentSteps;
  }
  if (
    typeof obj.maxAutoContinuations === 'number' &&
    Number.isInteger(obj.maxAutoContinuations) &&
    obj.maxAutoContinuations >= MIN_AUTO_CONTINUATIONS &&
    obj.maxAutoContinuations <= MAX_AUTO_CONTINUATIONS
  ) {
    base.maxAutoContinuations = obj.maxAutoContinuations;
  }
  if (
    typeof obj.maxTotalAgentSteps === 'number' &&
    Number.isInteger(obj.maxTotalAgentSteps) &&
    obj.maxTotalAgentSteps >= MIN_AGENT_STEPS &&
    obj.maxTotalAgentSteps <= MAX_TOTAL_AGENT_STEPS_LIMIT
  ) {
    base.maxTotalAgentSteps = obj.maxTotalAgentSteps;
  }
  // 归一化保证总步数硬顶不低于单阶段步数上限
  if (base.maxTotalAgentSteps < base.maxAgentSteps) {
    base.maxTotalAgentSteps = base.maxAgentSteps;
  }
  if (
    typeof obj.maxAgentDurationSec === 'number' &&
    Number.isInteger(obj.maxAgentDurationSec) &&
    obj.maxAgentDurationSec >= MIN_AGENT_DURATION_SEC &&
    obj.maxAgentDurationSec <= MAX_AGENT_DURATION_SEC
  ) {
    base.maxAgentDurationSec = obj.maxAgentDurationSec;
  }
  if (
    typeof obj.generateRateLimitPerMin === 'number' &&
    Number.isInteger(obj.generateRateLimitPerMin) &&
    obj.generateRateLimitPerMin >= 0 &&
    obj.generateRateLimitPerMin <= MAX_GENERATE_RATE_LIMIT_PER_MIN
  ) {
    base.generateRateLimitPerMin = obj.generateRateLimitPerMin;
  }
  if (typeof obj.requireLogin === 'boolean') {
    base.requireLogin = obj.requireLogin;
  }
  if (typeof obj.allowUserRegistration === 'boolean') {
    base.allowUserRegistration = obj.allowUserRegistration;
  }
  if (typeof obj.requireEmailVerification === 'boolean') {
    base.requireEmailVerification = obj.requireEmailVerification;
  }
  if (
    typeof obj.defaultDailyRunLimit === 'number' &&
    Number.isInteger(obj.defaultDailyRunLimit) &&
    obj.defaultDailyRunLimit >= 0 &&
    obj.defaultDailyRunLimit <= MAX_DAILY_RUN_LIMIT
  ) {
    base.defaultDailyRunLimit = obj.defaultDailyRunLimit;
  }
  if (
    typeof obj.defaultDailyTokenLimit === 'number' &&
    Number.isInteger(obj.defaultDailyTokenLimit) &&
    obj.defaultDailyTokenLimit >= 0 &&
    obj.defaultDailyTokenLimit <= MAX_DAILY_TOKEN_LIMIT
  ) {
    base.defaultDailyTokenLimit = obj.defaultDailyTokenLimit;
  }
  if (typeof obj.allowUserByok === 'boolean') {
    base.allowUserByok = obj.allowUserByok;
  }
  if (
    typeof obj.allowGuestTrialRuns === 'number' &&
    Number.isInteger(obj.allowGuestTrialRuns) &&
    obj.allowGuestTrialRuns >= 0 &&
    obj.allowGuestTrialRuns <= MAX_GUEST_TRIAL_RUNS
  ) {
    base.allowGuestTrialRuns = obj.allowGuestTrialRuns;
  }
  if (typeof obj.autoBackupEnabled === 'boolean') {
    base.autoBackupEnabled = obj.autoBackupEnabled;
  }
  if (
    typeof obj.autoBackupIntervalHours === 'number' &&
    Number.isInteger(obj.autoBackupIntervalHours) &&
    obj.autoBackupIntervalHours >= MIN_AUTO_BACKUP_INTERVAL_HOURS &&
    obj.autoBackupIntervalHours <= MAX_AUTO_BACKUP_INTERVAL_HOURS
  ) {
    base.autoBackupIntervalHours = obj.autoBackupIntervalHours;
  }
  if (
    typeof obj.autoBackupRetentionCount === 'number' &&
    Number.isInteger(obj.autoBackupRetentionCount) &&
    obj.autoBackupRetentionCount >= MIN_AUTO_BACKUP_RETENTION_COUNT &&
    obj.autoBackupRetentionCount <= MAX_AUTO_BACKUP_RETENTION_COUNT
  ) {
    base.autoBackupRetentionCount = obj.autoBackupRetentionCount;
  }
  if (
    typeof obj.questionTimeoutSec === 'number' &&
    Number.isInteger(obj.questionTimeoutSec) &&
    obj.questionTimeoutSec >= MIN_QUESTION_TIMEOUT_SEC &&
    obj.questionTimeoutSec <= MAX_QUESTION_TIMEOUT_SEC
  ) {
    base.questionTimeoutSec = obj.questionTimeoutSec;
  }
  if (obj.questionTimeoutAction === 'auto_proceed' || obj.questionTimeoutAction === 'pause_wait') {
    base.questionTimeoutAction = obj.questionTimeoutAction;
  }
  if (typeof obj.allowUserCustomSkills === 'boolean') {
    base.allowUserCustomSkills = obj.allowUserCustomSkills;
  }
  if (typeof obj.allowUserCustomMcp === 'boolean') {
    base.allowUserCustomMcp = obj.allowUserCustomMcp;
  }
  if (typeof obj.allowUserSkillScripts === 'boolean') {
    base.allowUserSkillScripts = obj.allowUserSkillScripts;
  }
  if (typeof obj.enableSandboxCjkFonts === 'boolean') {
    base.enableSandboxCjkFonts = obj.enableSandboxCjkFonts;
  }
  if (typeof obj.enableRenderCritic === 'boolean') {
    base.enableRenderCritic = obj.enableRenderCritic;
  }
  if (typeof obj.enableRenderCriticVision === 'boolean') {
    base.enableRenderCriticVision = obj.enableRenderCriticVision;
  }
  if (typeof obj.enableFullstackRuntime === 'boolean') {
    base.enableFullstackRuntime = obj.enableFullstackRuntime;
  }
  if (typeof obj.enableNewPortal === 'boolean') {
    base.enableNewPortal = obj.enableNewPortal;
  }
  if (typeof obj.enableChristmasEffects === 'boolean') {
    base.enableChristmasEffects = obj.enableChristmasEffects;
  }

  return base;
}

export interface SiteOpsConfigPatch {
  announcement?: {
    enabled?: boolean;
    text?: string;
    type?: AnnouncementType;
  };
  allowPublicShares?: boolean;
  allowStdioMcp?: boolean;
  maxAgentSteps?: number;
  maxAutoContinuations?: number;
  maxTotalAgentSteps?: number;
  maxAgentDurationSec?: number;
  generateRateLimitPerMin?: number;
  requireLogin?: boolean;
  allowUserRegistration?: boolean;
  requireEmailVerification?: boolean;
  defaultDailyRunLimit?: number;
  defaultDailyTokenLimit?: number;
  allowUserByok?: boolean;
  allowGuestTrialRuns?: number;
  autoBackupEnabled?: boolean;
  autoBackupIntervalHours?: number;
  autoBackupRetentionCount?: number;
  questionTimeoutSec?: number;
  questionTimeoutAction?: QuestionTimeoutAction;
  allowUserCustomSkills?: boolean;
  allowUserCustomMcp?: boolean;
  allowUserSkillScripts?: boolean;
  enableSandboxCjkFonts?: boolean;
  enableRenderCritic?: boolean;
  enableRenderCriticVision?: boolean;
  enableFullstackRuntime?: boolean;
  enableNewPortal?: boolean;
  enableChristmasEffects?: boolean;
}

class SiteConfigService {
  // 按 DatabaseSync 实例隔离写穿内存缓存，兼顾生产单库零 IO 与多库隔离测试
  private readonly cacheByDb = new WeakMap<DatabaseSync, SiteOpsConfig>();
  private readonly generateRateBuckets = new Map<string, number[]>();

  getConfig(db: DatabaseSync = getDb()): SiteOpsConfig {
    const cached = this.cacheByDb.get(db);
    if (cached) {
      return cloneConfig(cached);
    }
    const raw = getAppSetting<unknown>(db, SITE_OPS_CONFIG_KEY, null);
    const normalized = normalizeStoredConfig(raw);
    this.cacheByDb.set(db, normalized);
    return cloneConfig(normalized);
  }

  getPublicConfig(db: DatabaseSync = getDb()): PublicSiteConfigResponse {
    const cfg = this.getConfig(db);
    return {
      announcement: cfg.announcement,
      allowPublicShares: cfg.allowPublicShares,
      requireLogin: cfg.requireLogin,
      allowUserRegistration: cfg.allowUserRegistration,
      requireEmailVerification: cfg.requireEmailVerification,
      allowUserByok: cfg.allowUserByok,
      allowGuestTrialRuns: cfg.allowGuestTrialRuns,
      allowUserCustomSkills: cfg.allowUserCustomSkills,
      allowUserCustomMcp: cfg.allowUserCustomMcp,
      allowUserSkillScripts: cfg.allowUserSkillScripts,
      enableSandboxCjkFonts: cfg.enableSandboxCjkFonts,
      enableRenderCritic: cfg.enableRenderCritic,
      enableFullstackRuntime: cfg.enableFullstackRuntime,
      enableNewPortal: cfg.enableNewPortal,
      enableChristmasEffects: cfg.enableChristmasEffects,
    };
  }

  async updateConfig(db: DatabaseSync, patch: SiteOpsConfigPatch): Promise<SiteOpsConfig> {
    const prev = this.getConfig(db);
    const next = cloneConfig(prev);

    if (patch.announcement !== undefined) {
      if (patch.announcement.enabled !== undefined) {
        next.announcement.enabled = Boolean(patch.announcement.enabled);
      }
      if (patch.announcement.text !== undefined) {
        const trimmed = patch.announcement.text.trim();
        if (trimmed.length > MAX_ANNOUNCEMENT_TEXT_LEN) {
          throw new AppError(
            400,
            'INVALID_SITE_CONFIG',
            `站点公告内容不能超过 ${MAX_ANNOUNCEMENT_TEXT_LEN} 字符`,
          );
        }
        next.announcement.text = trimmed;
      }
      if (patch.announcement.type !== undefined) {
        if (patch.announcement.type !== 'info' && patch.announcement.type !== 'warning') {
          throw new AppError(400, 'INVALID_SITE_CONFIG', '站点公告类型仅支持 info 或 warning');
        }
        next.announcement.type = patch.announcement.type;
      }
    }

    if (patch.allowPublicShares !== undefined) {
      next.allowPublicShares = Boolean(patch.allowPublicShares);
    }
    if (patch.allowStdioMcp !== undefined) {
      next.allowStdioMcp = Boolean(patch.allowStdioMcp);
    }
    if (patch.maxAgentSteps !== undefined) {
      if (
        typeof patch.maxAgentSteps !== 'number' ||
        !Number.isInteger(patch.maxAgentSteps) ||
        patch.maxAgentSteps < MIN_AGENT_STEPS ||
        patch.maxAgentSteps > MAX_AGENT_STEPS_LIMIT
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `maxAgentSteps 必须为 ${MIN_AGENT_STEPS}~${MAX_AGENT_STEPS_LIMIT} 之间的整数`,
        );
      }
      next.maxAgentSteps = patch.maxAgentSteps;
    }
    if (patch.maxAutoContinuations !== undefined) {
      if (
        typeof patch.maxAutoContinuations !== 'number' ||
        !Number.isInteger(patch.maxAutoContinuations) ||
        patch.maxAutoContinuations < MIN_AUTO_CONTINUATIONS ||
        patch.maxAutoContinuations > MAX_AUTO_CONTINUATIONS
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `maxAutoContinuations 必须为 ${MIN_AUTO_CONTINUATIONS}~${MAX_AUTO_CONTINUATIONS} 之间的整数`,
        );
      }
      next.maxAutoContinuations = patch.maxAutoContinuations;
    }
    if (patch.maxTotalAgentSteps !== undefined) {
      if (
        typeof patch.maxTotalAgentSteps !== 'number' ||
        !Number.isInteger(patch.maxTotalAgentSteps) ||
        patch.maxTotalAgentSteps < MIN_AGENT_STEPS ||
        patch.maxTotalAgentSteps > MAX_TOTAL_AGENT_STEPS_LIMIT
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `maxTotalAgentSteps 必须为 ${MIN_AGENT_STEPS}~${MAX_TOTAL_AGENT_STEPS_LIMIT} 之间的整数`,
        );
      }
      next.maxTotalAgentSteps = patch.maxTotalAgentSteps;
    }
    if (next.maxTotalAgentSteps < next.maxAgentSteps) {
      if (patch.maxTotalAgentSteps !== undefined) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `maxTotalAgentSteps（${next.maxTotalAgentSteps}）不能小于单阶段 maxAgentSteps（${next.maxAgentSteps}）`,
        );
      }
      next.maxTotalAgentSteps = next.maxAgentSteps;
    }
    if (patch.maxAgentDurationSec !== undefined) {
      if (
        typeof patch.maxAgentDurationSec !== 'number' ||
        !Number.isInteger(patch.maxAgentDurationSec) ||
        patch.maxAgentDurationSec < MIN_AGENT_DURATION_SEC ||
        patch.maxAgentDurationSec > MAX_AGENT_DURATION_SEC
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `maxAgentDurationSec 必须为 ${MIN_AGENT_DURATION_SEC}~${MAX_AGENT_DURATION_SEC} 之间的整数`,
        );
      }
      next.maxAgentDurationSec = patch.maxAgentDurationSec;
    }
    if (patch.generateRateLimitPerMin !== undefined) {
      if (
        typeof patch.generateRateLimitPerMin !== 'number' ||
        !Number.isInteger(patch.generateRateLimitPerMin) ||
        patch.generateRateLimitPerMin < 0 ||
        patch.generateRateLimitPerMin > MAX_GENERATE_RATE_LIMIT_PER_MIN
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `generateRateLimitPerMin 必须为 0~${MAX_GENERATE_RATE_LIMIT_PER_MIN} 之间的整数`,
        );
      }
      next.generateRateLimitPerMin = patch.generateRateLimitPerMin;
    }
    if (patch.requireLogin !== undefined) {
      next.requireLogin = Boolean(patch.requireLogin);
    }
    if (patch.allowUserRegistration !== undefined) {
      next.allowUserRegistration = Boolean(patch.allowUserRegistration);
    }
    if (patch.requireEmailVerification !== undefined) {
      next.requireEmailVerification = Boolean(patch.requireEmailVerification);
    }
    if (patch.defaultDailyRunLimit !== undefined) {
      if (
        typeof patch.defaultDailyRunLimit !== 'number' ||
        !Number.isInteger(patch.defaultDailyRunLimit) ||
        patch.defaultDailyRunLimit < 0 ||
        patch.defaultDailyRunLimit > MAX_DAILY_RUN_LIMIT
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `defaultDailyRunLimit 必须为 0~${MAX_DAILY_RUN_LIMIT} 之间的整数`,
        );
      }
      next.defaultDailyRunLimit = patch.defaultDailyRunLimit;
    }
    if (patch.defaultDailyTokenLimit !== undefined) {
      if (
        typeof patch.defaultDailyTokenLimit !== 'number' ||
        !Number.isInteger(patch.defaultDailyTokenLimit) ||
        patch.defaultDailyTokenLimit < 0 ||
        patch.defaultDailyTokenLimit > MAX_DAILY_TOKEN_LIMIT
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `defaultDailyTokenLimit 必须为 0~${MAX_DAILY_TOKEN_LIMIT} 之间的整数`,
        );
      }
      next.defaultDailyTokenLimit = patch.defaultDailyTokenLimit;
    }
    if (patch.allowUserByok !== undefined) {
      next.allowUserByok = Boolean(patch.allowUserByok);
    }
    if (patch.allowGuestTrialRuns !== undefined) {
      if (
        typeof patch.allowGuestTrialRuns !== 'number' ||
        !Number.isInteger(patch.allowGuestTrialRuns) ||
        patch.allowGuestTrialRuns < 0 ||
        patch.allowGuestTrialRuns > MAX_GUEST_TRIAL_RUNS
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `allowGuestTrialRuns 必须为 0~${MAX_GUEST_TRIAL_RUNS} 之间的整数`,
        );
      }
      next.allowGuestTrialRuns = patch.allowGuestTrialRuns;
    }
    if (patch.autoBackupEnabled !== undefined) {
      next.autoBackupEnabled = Boolean(patch.autoBackupEnabled);
    }
    if (patch.autoBackupIntervalHours !== undefined) {
      if (
        typeof patch.autoBackupIntervalHours !== 'number' ||
        !Number.isInteger(patch.autoBackupIntervalHours) ||
        patch.autoBackupIntervalHours < MIN_AUTO_BACKUP_INTERVAL_HOURS ||
        patch.autoBackupIntervalHours > MAX_AUTO_BACKUP_INTERVAL_HOURS
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `autoBackupIntervalHours 必须为 ${MIN_AUTO_BACKUP_INTERVAL_HOURS}~${MAX_AUTO_BACKUP_INTERVAL_HOURS} 之间的整数`,
        );
      }
      next.autoBackupIntervalHours = patch.autoBackupIntervalHours;
    }
    if (patch.autoBackupRetentionCount !== undefined) {
      if (
        typeof patch.autoBackupRetentionCount !== 'number' ||
        !Number.isInteger(patch.autoBackupRetentionCount) ||
        patch.autoBackupRetentionCount < MIN_AUTO_BACKUP_RETENTION_COUNT ||
        patch.autoBackupRetentionCount > MAX_AUTO_BACKUP_RETENTION_COUNT
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `autoBackupRetentionCount 必须为 ${MIN_AUTO_BACKUP_RETENTION_COUNT}~${MAX_AUTO_BACKUP_RETENTION_COUNT} 之间的整数`,
        );
      }
      next.autoBackupRetentionCount = patch.autoBackupRetentionCount;
    }
    if (patch.questionTimeoutSec !== undefined) {
      if (
        typeof patch.questionTimeoutSec !== 'number' ||
        !Number.isInteger(patch.questionTimeoutSec) ||
        patch.questionTimeoutSec < MIN_QUESTION_TIMEOUT_SEC ||
        patch.questionTimeoutSec > MAX_QUESTION_TIMEOUT_SEC
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          `questionTimeoutSec 必须为 ${MIN_QUESTION_TIMEOUT_SEC}~${MAX_QUESTION_TIMEOUT_SEC} 之间的整数`,
        );
      }
      next.questionTimeoutSec = patch.questionTimeoutSec;
    }
    if (patch.questionTimeoutAction !== undefined) {
      if (
        patch.questionTimeoutAction !== 'auto_proceed' &&
        patch.questionTimeoutAction !== 'pause_wait'
      ) {
        throw new AppError(
          400,
          'INVALID_SITE_CONFIG',
          'questionTimeoutAction 仅支持 auto_proceed 或 pause_wait',
        );
      }
      next.questionTimeoutAction = patch.questionTimeoutAction;
    }
    if (patch.allowUserCustomSkills !== undefined) {
      next.allowUserCustomSkills = Boolean(patch.allowUserCustomSkills);
    }
    if (patch.allowUserCustomMcp !== undefined) {
      next.allowUserCustomMcp = Boolean(patch.allowUserCustomMcp);
    }
    if (patch.allowUserSkillScripts !== undefined) {
      next.allowUserSkillScripts = Boolean(patch.allowUserSkillScripts);
    }
    if (patch.enableSandboxCjkFonts !== undefined) {
      next.enableSandboxCjkFonts = Boolean(patch.enableSandboxCjkFonts);
    }
    if (patch.enableRenderCritic !== undefined) {
      next.enableRenderCritic = Boolean(patch.enableRenderCritic);
    }
    if (patch.enableRenderCriticVision !== undefined) {
      next.enableRenderCriticVision = Boolean(patch.enableRenderCriticVision);
    }
    if (patch.enableFullstackRuntime !== undefined) {
      next.enableFullstackRuntime = Boolean(patch.enableFullstackRuntime);
    }
    if (patch.enableNewPortal !== undefined) {
      next.enableNewPortal = Boolean(patch.enableNewPortal);
    }
    if (patch.enableChristmasEffects !== undefined) {
      next.enableChristmasEffects = Boolean(patch.enableChristmasEffects);
    }

    setAppSetting(db, SITE_OPS_CONFIG_KEY, next);
    this.cacheByDb.set(db, cloneConfig(next));

    if (!next.allowStdioMcp) {
      await mcpManager.disconnectAllStdio();
    }

    return cloneConfig(next);
  }

  private pruneRateBuckets(now: number): void {
    if (this.generateRateBuckets.size <= 1000) {
      return;
    }
    for (const [ip, timestamps] of this.generateRateBuckets.entries()) {
      const valid = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
      if (valid.length === 0) {
        this.generateRateBuckets.delete(ip);
      } else {
        this.generateRateBuckets.set(ip, valid);
      }
    }
  }

  /**
   * 60 秒滑动窗口 IP + 账号（ownerId）双维生成限流（0 表示不限流）。
   */
  checkGenerateRateLimit(
    clientIp: string,
    db: DatabaseSync = getDb(),
    ownerId?: string,
  ): void {
    const limit = this.getConfig(db).generateRateLimitPerMin;
    if (limit <= 0) {
      return;
    }

    const now = Date.now();
    this.pruneRateBuckets(now);

    const ipKey = `ip:${clientIp.trim() || '127.0.0.1'}`;
    const keys = [ipKey];
    const trimmedOwner = ownerId?.trim();
    if (trimmedOwner) {
      keys.push(`owner:${trimmedOwner}`);
    }

    // 先校验全部维度，任一维度超限则直接拒绝且不污染另一维度的计数桶
    const buckets: Array<{ key: string; list: number[] }> = [];
    for (const key of keys) {
      const existing = (this.generateRateBuckets.get(key) ?? []).filter(
        (ts) => now - ts < RATE_LIMIT_WINDOW_MS,
      );
      if (existing.length >= limit) {
        this.generateRateBuckets.set(key, existing);
        throw new AppError(
          429,
          'GENERATE_RATE_LIMITED',
          `请求过于频繁：当前站点限制每分钟最多发起 ${limit} 次代码生成，请稍后再试`,
        );
      }
      buckets.push({ key, list: existing });
    }

    for (const bucket of buckets) {
      bucket.list.push(now);
      this.generateRateBuckets.set(bucket.key, bucket.list);
    }
  }
}

export const siteConfigService = new SiteConfigService();
