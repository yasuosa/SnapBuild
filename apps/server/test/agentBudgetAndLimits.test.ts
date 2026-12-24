import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDatabase } from '../src/db/index.js';
import {
  AGENT_SOFT_TOKEN_BUDGET,
  STAGE_WRAPUP_REMAINING_SEC,
  computeEffectiveBillableTokens,
  resolveInitialAgentStageBudget,
  shouldInjectStageWrapUpNudge,
} from '../src/services/generation/promptHelpers.js';
import { getBrowserInspectGuardConfig } from '../src/services/sandbox/browserResourceGuard.js';
import {
  DEFAULT_SITE_OPS_CONFIG,
  MAX_AGENT_DURATION_SEC,
  MAX_AGENT_STEPS_LIMIT,
  MAX_AUTO_CONTINUATIONS,
  MAX_TOTAL_AGENT_STEPS_LIMIT,
  siteConfigService,
} from '../src/services/siteConfigService.js';

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-budget-'));
  const dbPath = path.join(dir, 'test.db');
  const db = initDatabase(dbPath);
  return {
    db,
    cleanup() {
      try {
        db.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('siteConfigService 新默认值与上下界放开至 35 步 / 60 总步 / 900 秒', async () => {
  const { db, cleanup } = createTempDb();
  try {
    const initial = siteConfigService.getConfig(db);
    assert.equal(initial.maxAgentSteps, 20);
    assert.equal(initial.maxAutoContinuations, 1);
    assert.equal(initial.maxTotalAgentSteps, 40);
    assert.equal(initial.maxAgentDurationSec, 540);
    assert.equal(DEFAULT_SITE_OPS_CONFIG.maxAgentSteps, 20);
    assert.equal(MAX_AGENT_STEPS_LIMIT, 35);
    assert.equal(MAX_AUTO_CONTINUATIONS, 3);
    assert.equal(MAX_TOTAL_AGENT_STEPS_LIMIT, 60);
    assert.equal(MAX_AGENT_DURATION_SEC, 900);

    const updated = await siteConfigService.updateConfig(db, {
      maxAgentSteps: 35,
      maxAutoContinuations: 2,
      maxTotalAgentSteps: 60,
      maxAgentDurationSec: 900,
    });
    assert.equal(updated.maxAgentSteps, 35);
    assert.equal(updated.maxTotalAgentSteps, 60);
    assert.equal(updated.maxAgentDurationSec, 900);

    await assert.rejects(
      () => siteConfigService.updateConfig(db, { maxAgentSteps: 36 }),
      /INVALID_SITE_CONFIG|4~35/,
    );
    await assert.rejects(
      () => siteConfigService.updateConfig(db, { maxTotalAgentSteps: 61 }),
      /INVALID_SITE_CONFIG|4~60/,
    );
    await assert.rejects(
      () => siteConfigService.updateConfig(db, { maxAgentDurationSec: 901 }),
      /INVALID_SITE_CONFIG|120~900/,
    );
  } finally {
    cleanup();
  }
});

test('computeEffectiveBillableTokens 扣除 Prompt Cache 命中前缀，避免高缓存命中率误触发软上限', () => {
  assert.equal(AGENT_SOFT_TOKEN_BUDGET, 180_000);
  assert.equal(computeEffectiveBillableTokens(null), 0);

  // 真实 12 步运行样本：总输入 398k，缓存命中 366k（92%），输出 14k -> 有效新增仅 46k（远低于 180k）
  const cachedRunEffective = computeEffectiveBillableTokens({
    inputTokens: 398_000,
    cachedInputTokens: 366_000,
    outputTokens: 14_000,
  });
  assert.equal(cachedRunEffective, 46_000);
  assert.equal(cachedRunEffective >= AGENT_SOFT_TOKEN_BUDGET, false);

  // 高消耗未缓存场景：总输入 200k，缓存 30k，输出 18k -> 有效新增 188k，触发软上限
  const heavyRunEffective = computeEffectiveBillableTokens({
    inputTokens: 200_000,
    cachedInputTokens: 30_000,
    outputTokens: 18_000,
  });
  assert.equal(heavyRunEffective, 188_000);
  assert.equal(heavyRunEffective >= AGENT_SOFT_TOKEN_BUDGET, true);

  // 异常上游上报 cached > input 时不产生负数
  const clamped = computeEffectiveBillableTokens({
    inputTokens: 10_000,
    cachedInputTokens: 15_000,
    outputTokens: 2_500,
  });
  assert.equal(clamped, 2_500);
});

test('resolveInitialAgentStageBudget 按规划、局部微调与复杂构建精准分级', () => {
  const plan = resolveInitialAgentStageBudget({
    isPlanMode: true,
    isFastLocalEditTurn: false,
    maxAgentSteps: 20,
    maxTotalAgentSteps: 40,
    maxAutoContinuations: 1,
  });
  assert.deepEqual(plan, {
    stageStepSpan: 6,
    stageEndStep: 6,
    effectiveMaxTotalSteps: 6,
    effectiveMaxAutoContinuations: 0,
  });

  const localEdit = resolveInitialAgentStageBudget({
    isPlanMode: false,
    isFastLocalEditTurn: true,
    maxAgentSteps: 20,
    maxTotalAgentSteps: 40,
    maxAutoContinuations: 2,
  });
  assert.deepEqual(localEdit, {
    stageStepSpan: 12,
    stageEndStep: 12,
    effectiveMaxTotalSteps: 20,
    effectiveMaxAutoContinuations: 1,
  });

  const complexBuild = resolveInitialAgentStageBudget({
    isPlanMode: false,
    isFastLocalEditTurn: false,
    maxAgentSteps: 20,
    maxTotalAgentSteps: 40,
    maxAutoContinuations: 1,
  });
  assert.deepEqual(complexBuild, {
    stageStepSpan: 20,
    stageEndStep: 20,
    effectiveMaxTotalSteps: 40,
    effectiveMaxAutoContinuations: 1,
  });

  // 管理员调低站点配额时遵循站点更小上限
  const tightAdmin = resolveInitialAgentStageBudget({
    isPlanMode: false,
    isFastLocalEditTurn: true,
    maxAgentSteps: 8,
    maxTotalAgentSteps: 12,
    maxAutoContinuations: 0,
  });
  assert.deepEqual(tightAdmin, {
    stageStepSpan: 8,
    stageEndStep: 8,
    effectiveMaxTotalSteps: 12,
    effectiveMaxAutoContinuations: 0,
  });
});

test('shouldInjectStageWrapUpNudge 仅在逼近耗时硬帽或最终步数硬顶时触发，不与自动续跑打架', () => {
  assert.equal(STAGE_WRAPUP_REMAINING_SEC, 60);

  // 第一阶段第 18/20 步，仍有 1 次自动续跑额度（总上限 40）且耗时充足 -> 不提前催停
  assert.equal(
    shouldInjectStageWrapUpNudge({
      stepIndex: 18,
      stageEndStep: 20,
      maxTotalAgentSteps: 40,
      continuationCount: 0,
      effectiveMaxAutoContinuations: 1,
      remainingDurationMs: 240_000,
    }),
    false,
  );

  // 即使在第一阶段，只要总耗时剩余 <= 60 秒 -> 立即触发收尾预警
  assert.equal(
    shouldInjectStageWrapUpNudge({
      stepIndex: 12,
      stageEndStep: 20,
      maxTotalAgentSteps: 40,
      continuationCount: 0,
      effectiveMaxAutoContinuations: 1,
      remainingDurationMs: 58_000,
    }),
    true,
  );

  // 第二阶段（已用完续跑额度）第 38/40 步 -> 触发最终步数收尾预警
  assert.equal(
    shouldInjectStageWrapUpNudge({
      stepIndex: 38,
      stageEndStep: 40,
      maxTotalAgentSteps: 40,
      continuationCount: 1,
      effectiveMaxAutoContinuations: 1,
      remainingDurationMs: 180_000,
    }),
    true,
  );

  // 关闭自动续跑时，第 18/20 步直接触发收尾预警
  assert.equal(
    shouldInjectStageWrapUpNudge({
      stepIndex: 18,
      stageEndStep: 20,
      maxTotalAgentSteps: 40,
      continuationCount: 0,
      effectiveMaxAutoContinuations: 0,
      remainingDurationMs: 300_000,
    }),
    true,
  );

  // 第 1 步永不触发
  assert.equal(
    shouldInjectStageWrapUpNudge({
      stepIndex: 1,
      stageEndStep: 4,
      maxTotalAgentSteps: 4,
      continuationCount: 0,
      effectiveMaxAutoContinuations: 0,
      remainingDurationMs: 10_000,
    }),
    false,
  );
});

test('SNAPBUILD_INSPECT_MAX_CALLS 默认 8 且支持 1~24 范围配置', () => {
  const prev = process.env.SNAPBUILD_INSPECT_MAX_CALLS;
  try {
    delete process.env.SNAPBUILD_INSPECT_MAX_CALLS;
    assert.equal(getBrowserInspectGuardConfig().maxInspectCalls, 8);

    process.env.SNAPBUILD_INSPECT_MAX_CALLS = '12';
    assert.equal(getBrowserInspectGuardConfig().maxInspectCalls, 12);

    process.env.SNAPBUILD_INSPECT_MAX_CALLS = '0';
    assert.equal(getBrowserInspectGuardConfig().maxInspectCalls, 1);

    process.env.SNAPBUILD_INSPECT_MAX_CALLS = '99';
    assert.equal(getBrowserInspectGuardConfig().maxInspectCalls, 24);

    process.env.SNAPBUILD_INSPECT_MAX_CALLS = 'invalid';
    assert.equal(getBrowserInspectGuardConfig().maxInspectCalls, 8);
  } finally {
    if (prev === undefined) {
      delete process.env.SNAPBUILD_INSPECT_MAX_CALLS;
    } else {
      process.env.SNAPBUILD_INSPECT_MAX_CALLS = prev;
    }
  }
});
