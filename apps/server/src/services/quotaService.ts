import type { DatabaseSync } from 'node:sqlite';
import type { UserQuotaSummary } from '@snapbuild/shared';
import { withTransaction } from '../db/index.js';
import {
  addDailyTokenUsage,
  decrementDailyRunAtomic,
  formatUtcYmd,
  getDailyUsage,
  getUserById,
  getUserQuotaOverride,
  incrementDailyRunAtomic,
  isUserOwnerId,
  type UserRecord,
} from '../db/repositories.js';
import { AppError } from '../utils/httpError.js';
import { hasActiveUserByok } from './byokService.js';
import { siteConfigService } from './siteConfigService.js';

export function getTodayYmd(now = Date.now()): string {
  return formatUtcYmd(now);
}

function resolveUserForOwner(
  db: DatabaseSync,
  ownerId: string,
  user?: UserRecord | null,
): UserRecord | null {
  if (user !== undefined) {
    return user;
  }
  if (isUserOwnerId(ownerId)) {
    return getUserById(db, ownerId.slice(4));
  }
  return null;
}

function buildGuestIpOwnerId(clientIpHash?: string | null): string | null {
  const trimmed = clientIpHash?.trim();
  return trimmed ? `guest_ip:${trimmed}` : null;
}

export function getGuestTrialRemaining(
  db: DatabaseSync,
  ownerId: string,
  clientIpHash?: string,
): number | null {
  const siteConfig = siteConfigService.getConfig(db);
  if (!siteConfig.requireLogin || siteConfig.allowGuestTrialRuns <= 0) {
    return null;
  }
  const ymd = getTodayYmd();
  const anonUsage = getDailyUsage(db, ownerId, ymd);
  const anonRemaining = Math.max(0, siteConfig.allowGuestTrialRuns - (anonUsage?.runCount ?? 0));
  const guestIpOwnerId = buildGuestIpOwnerId(clientIpHash);
  if (!guestIpOwnerId) {
    return anonRemaining;
  }
  const ipUsage = getDailyUsage(db, guestIpOwnerId, ymd);
  const ipRemaining = Math.max(0, siteConfig.allowGuestTrialRuns - (ipUsage?.runCount ?? 0));
  return Math.min(anonRemaining, ipRemaining);
}

export function getUserQuotaSummary(
  db: DatabaseSync,
  ownerId: string,
  user?: UserRecord | null,
): UserQuotaSummary {
  const ymd = getTodayYmd();
  const siteConfig = siteConfigService.getConfig(db);
  const resolvedUser = resolveUserForOwner(db, ownerId, user);
  const usage = getDailyUsage(db, ownerId, ymd);

  const usedRuns = usage?.runCount ?? 0;
  const byokRuns = usage?.byokRunCount ?? 0;
  const usedTokens = (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
  const cachedTokens = usage?.cachedTokens ?? 0;
  const isByokActive = hasActiveUserByok(db, ownerId);

  if (resolvedUser?.role === 'admin') {
    return {
      ymd,
      dailyRunLimit: 0,
      usedRuns,
      byokRuns,
      remainingRuns: null,
      dailyTokenLimit: 0,
      usedTokens,
      cachedTokens,
      remainingTokens: null,
      isByokActive,
      allowUserByok: siteConfig.allowUserByok,
      unlimited: true,
    };
  }

  const override = resolvedUser ? getUserQuotaOverride(db, resolvedUser.id) : null;
  const dailyRunLimit =
    !resolvedUser && siteConfig.requireLogin && siteConfig.allowGuestTrialRuns > 0
      ? siteConfig.allowGuestTrialRuns
      : (override?.dailyRunLimit ?? siteConfig.defaultDailyRunLimit);
  const dailyTokenLimit = override?.dailyTokenLimit ?? siteConfig.defaultDailyTokenLimit;

  const remainingRuns = dailyRunLimit > 0 ? Math.max(0, dailyRunLimit - usedRuns) : null;
  const remainingTokens = dailyTokenLimit > 0 ? Math.max(0, dailyTokenLimit - usedTokens) : null;
  const unlimited = dailyRunLimit <= 0 && dailyTokenLimit <= 0;

  return {
    ymd,
    dailyRunLimit,
    usedRuns,
    byokRuns,
    remainingRuns,
    dailyTokenLimit,
    usedTokens,
    cachedTokens,
    remainingTokens,
    isByokActive,
    allowUserByok: siteConfig.allowUserByok,
    unlimited,
  };
}

/**
 * 在单个 BEGIN IMMEDIATE 事务内校验并原子预占当日生成配额，防止并发请求穿透配额上限。
 * 返回本次预占绑定的 UTC 日期（quotaYmd），供收尾记账或失败回滚跨零点保持一致。
 */
export function assertAndReserveDailyQuota(
  db: DatabaseSync,
  ownerId: string,
  opts: { isByok: boolean; user?: UserRecord | null; clientIpHash?: string },
): { quotaYmd: string } {
  const ymd = getTodayYmd();

  withTransaction(db, () => {
    if (opts.isByok) {
      incrementDailyRunAtomic(db, ownerId, ymd, true);
      return;
    }

    const resolvedUser = resolveUserForOwner(db, ownerId, opts.user);
    if (resolvedUser?.role === 'admin') {
      incrementDailyRunAtomic(db, ownerId, ymd, false);
      return;
    }

    const siteConfig = siteConfigService.getConfig(db);
    const usage = getDailyUsage(db, ownerId, ymd);
    const usedRuns = usage?.runCount ?? 0;
    const usedTokens = (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);

    if (!resolvedUser && siteConfig.requireLogin) {
      if (siteConfig.allowGuestTrialRuns <= 0) {
        throw new AppError(401, 'AUTH_REQUIRED', '当前站点已开启强制登录，请先登录账号');
      }

      const guestIpOwnerId = buildGuestIpOwnerId(opts.clientIpHash);
      const ipUsage = guestIpOwnerId ? getDailyUsage(db, guestIpOwnerId, ymd) : null;
      const ipUsedRuns = ipUsage?.runCount ?? 0;
      const remaining = Math.max(
        0,
        siteConfig.allowGuestTrialRuns - Math.max(usedRuns, ipUsedRuns),
      );
      if (remaining <= 0) {
        throw new AppError(401, 'GUEST_TRIAL_EXCEEDED', '免费体验次数已用完，请登录后继续创作');
      }

      // 游客试跑在同一事务内同时记账 anonId 与 guest_ip:<ipHash>，杜绝清 Cookie 无限白嫖
      incrementDailyRunAtomic(db, ownerId, ymd, false);
      if (guestIpOwnerId) {
        incrementDailyRunAtomic(db, guestIpOwnerId, ymd, false);
      }
      return;
    }

    const override = resolvedUser ? getUserQuotaOverride(db, resolvedUser.id) : null;
    const dailyRunLimit = override?.dailyRunLimit ?? siteConfig.defaultDailyRunLimit;
    const dailyTokenLimit = override?.dailyTokenLimit ?? siteConfig.defaultDailyTokenLimit;

    if (dailyRunLimit > 0 && usedRuns >= dailyRunLimit) {
      throw new AppError(
        429,
        'DAILY_RUN_QUOTA_EXCEEDED',
        `今日免费生成次数已达上限（${usedRuns}/${dailyRunLimit} 次），请明日再试或在模型设置中切换为个人 API Key（BYOK）`,
      );
    }

    if (dailyTokenLimit > 0 && usedTokens >= dailyTokenLimit) {
      throw new AppError(
        429,
        'DAILY_TOKEN_QUOTA_EXCEEDED',
        `今日 Token 配额已达上限（${usedTokens.toLocaleString()}/${dailyTokenLimit.toLocaleString()}），请明日再试或在模型设置中切换为个人 API Key（BYOK）`,
      );
    }

    incrementDailyRunAtomic(db, ownerId, ymd, false);
  });

  return { quotaYmd: ymd };
}

/**
 * 同 Run 自动续跑前复检当日剩余 Token 额度，防止单次长任务穿透每日平台配额上限。
 */
export function checkMidRunTokenBudget(
  db: DatabaseSync,
  ownerId: string,
  opts: {
    isByok: boolean;
    user?: UserRecord | null;
    quotaYmd: string;
    inRunTokens: number;
  },
): { ok: boolean; remainingTokens: number | null } {
  if (opts.isByok) {
    return { ok: true, remainingTokens: null };
  }

  const resolvedUser = resolveUserForOwner(db, ownerId, opts.user);
  if (resolvedUser?.role === 'admin') {
    return { ok: true, remainingTokens: null };
  }

  const siteConfig = siteConfigService.getConfig(db);
  const override = resolvedUser ? getUserQuotaOverride(db, resolvedUser.id) : null;
  const dailyTokenLimit = override?.dailyTokenLimit ?? siteConfig.defaultDailyTokenLimit;
  if (dailyTokenLimit <= 0) {
    return { ok: true, remainingTokens: null };
  }

  const usage = getDailyUsage(db, ownerId, opts.quotaYmd || getTodayYmd());
  const settledTokens = (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
  const inRunTokens = Math.max(0, Math.round(Number(opts.inRunTokens) || 0));
  const projectedTotal = settledTokens + inRunTokens;
  if (projectedTotal >= dailyTokenLimit) {
    return { ok: false, remainingTokens: 0 };
  }

  return {
    ok: true,
    remainingTokens: dailyTokenLimit - projectedTotal,
  };
}

export function recordRunTokenUsage(
  db: DatabaseSync,
  ownerId: string,
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
  },
  opts?: { isByok?: boolean; ymd?: string },
): void {
  // BYOK 仅消耗个人自备 Key 额度，严禁计入平台日配额 Token 账本（generation_runs 仍保留完整审计数据）
  if (opts?.isByok) {
    return;
  }
  const inputTokens = Math.max(0, Math.round(Number(usage.inputTokens) || 0));
  const outputTokens = Math.max(0, Math.round(Number(usage.outputTokens) || 0));
  const cachedTokens = Math.max(0, Math.round(Number(usage.cachedInputTokens) || 0));
  if (inputTokens === 0 && outputTokens === 0 && cachedTokens === 0) {
    return;
  }
  addDailyTokenUsage(db, ownerId, opts?.ymd || getTodayYmd(), {
    inputTokens,
    outputTokens,
    cachedTokens,
  });
}

export function releaseReservedRunQuota(
  db: DatabaseSync,
  ownerId: string,
  isByok: boolean,
  opts?: { ymd?: string; clientIpHash?: string },
): void {
  const ymd = opts?.ymd || getTodayYmd();
  const guestIpOwnerId =
    !isByok && !isUserOwnerId(ownerId) ? buildGuestIpOwnerId(opts?.clientIpHash) : null;

  withTransaction(db, () => {
    decrementDailyRunAtomic(db, ownerId, ymd, isByok);
    if (guestIpOwnerId) {
      decrementDailyRunAtomic(db, guestIpOwnerId, ymd, false);
    }
  });
}
