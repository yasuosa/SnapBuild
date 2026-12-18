import type { DatabaseSync } from 'node:sqlite';
import type {
  AnnouncementType,
  PublicSiteConfigResponse,
  SiteOpsConfig,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories.js';
import { mcpManager } from '../mcp/mcpManager.js';
import { AppError } from '../utils/httpError.js';

export const SITE_OPS_CONFIG_KEY = 'site_ops_config';
export const MIN_AGENT_STEPS = 4;
export const MAX_AGENT_STEPS_LIMIT = 20;
export const MAX_GENERATE_RATE_LIMIT_PER_MIN = 120;
export const MAX_ANNOUNCEMENT_TEXT_LEN = 300;
const RATE_LIMIT_WINDOW_MS = 60_000;

export const DEFAULT_SITE_OPS_CONFIG: SiteOpsConfig = {
  announcement: {
    enabled: false,
    text: '',
    type: 'info',
  },
  allowPublicShares: true,
  allowStdioMcp: true,
  maxAgentSteps: 12,
  generateRateLimitPerMin: 0,
  requireLogin: true,
  allowUserRegistration: true,
  requireEmailVerification: true,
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
    generateRateLimitPerMin: cfg.generateRateLimitPerMin,
    requireLogin: cfg.requireLogin,
    allowUserRegistration: cfg.allowUserRegistration,
    requireEmailVerification: cfg.requireEmailVerification,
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
  generateRateLimitPerMin?: number;
  requireLogin?: boolean;
  allowUserRegistration?: boolean;
  requireEmailVerification?: boolean;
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
   * 60 秒滑动窗口 IP 生成限流（0 表示不限流）。
   */
  checkGenerateRateLimit(clientIp: string, db: DatabaseSync = getDb()): void {
    const limit = this.getConfig(db).generateRateLimitPerMin;
    if (limit <= 0) {
      return;
    }

    const now = Date.now();
    this.pruneRateBuckets(now);

    const key = clientIp.trim() || '127.0.0.1';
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

    existing.push(now);
    this.generateRateBuckets.set(key, existing);
  }
}

export const siteConfigService = new SiteConfigService();
