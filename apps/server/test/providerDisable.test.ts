import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-provider-disable-test-'));
process.env.SNAPBUILD_DATA_DIR = tempDataDir;

const { initDatabase } = await import('../src/db/index.ts');
const { providerRegistry } = await import('../src/llm/registry.ts');
const { modelRoutingService } = await import('../src/services/modelRoutingService.ts');
const { getUserByokSettings } = await import('../src/services/byokService.ts');

let db: DatabaseSync;

before(async () => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
  await providerRegistry.init(db, path.join(tempDataDir, 'empty-plugins'));
});

after(() => {
  try {
    db?.close();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

test('disabling active provider shifts default, preserves secrets, falls back in routing, and hides custom channels from BYOK', () => {
  // 1) 配置内置 OpenAI 兼容渠道
  providerRegistry.updateProviderConfig('openai-compatible', {
    config: {
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1',
      supportsVision: true,
    },
    secrets: { apiKey: 'sk-openai-builtin-test' },
    setActive: true,
  });

  // 2) 创建自定义渠道并设为全站默认
  const created = providerRegistry.createCustomProvider({
    id: 'custom-gpt-6-luna',
    name: 'gpt-6-luna',
    apiFormat: 'openai',
    config: {
      baseUrl: 'https://relay.example.com/v1',
      model: 'gpt-6-luna',
      supportsVision: true,
    },
    secrets: { apiKey: 'sk-custom-luna-secret' },
    setActive: true,
  });

  assert.equal(created.provider.enabled, true);
  assert.equal(created.activeProviderId, 'custom-gpt-6-luna');

  // 个人 BYOK 列表不得泄露管理员创建的自定义平台渠道名
  const byokView = getUserByokSettings(db, 'user-1');
  assert.equal(
    byokView.providers.some((p) => p.providerId === 'custom-gpt-6-luna'),
    false,
    '个人 BYOK 清单不应包含管理员自定义平台渠道',
  );
  assert.equal(
    byokView.providers.some((p) => p.providerId === 'openai-compatible'),
    true,
  );

  // 将自定义渠道指派为思考模型
  modelRoutingService.updateConfig(db, {
    thinking: { providerId: 'custom-gpt-6-luna', model: null },
  });

  // 3) 停用当前默认渠道 -> 自动回退到下一个已启用且已配置的渠道，并保留原密钥
  const disabledRes = providerRegistry.updateProviderConfig('custom-gpt-6-luna', {
    enabled: false,
  });
  assert.equal(disabledRes.provider.enabled, false);
  assert.equal(disabledRes.provider.isActive, false);
  assert.equal(disabledRes.activeProviderId, 'openai-compatible');
  assert.equal(providerRegistry.isProviderEnabled('custom-gpt-6-luna'), false);

  // 停用状态下密钥和配置均完好保留
  const runtimeDisabled = providerRegistry.getResolvedRuntimeConfig('custom-gpt-6-luna');
  assert.equal(runtimeDisabled.enabled, false);
  assert.equal(runtimeDisabled.isConfigured, true);
  assert.equal(runtimeDisabled.secrets.apiKey, 'sk-custom-luna-secret');

  // 停用状态下禁止直接设为默认或新指派到路由槽位
  assert.throws(
    () => providerRegistry.updateProviderConfig('custom-gpt-6-luna', { setActive: true }),
    /已停用/,
  );
  assert.throws(
    () =>
      modelRoutingService.updateConfig(db, {
        execution: { providerId: 'custom-gpt-6-luna', model: null },
      }),
    /已停用/,
  );

  // 既有路由槽位与 C 端历史会话覆盖指向已停用渠道时，平滑降级到当前已启用的全站默认渠道
  const resolvedThinking = modelRoutingService.resolveRoleTarget(db, 'user-1', 'thinking');
  assert.equal(resolvedThinking.providerId, 'openai-compatible');
  assert.equal(resolvedThinking.isFallback, true);

  const resolvedOverride = modelRoutingService.resolveRoleTarget(db, 'user-1', 'execution', {
    overrideProviderId: 'custom-gpt-6-luna',
  });
  assert.equal(resolvedOverride.providerId, 'openai-compatible');
  assert.equal(resolvedOverride.isFallback, true);

  // 4) 停用内置渠道同样生效
  const disableClaude = providerRegistry.updateProviderConfig('claude', { enabled: false });
  assert.equal(disableClaude.provider.enabled, false);
  assert.equal(providerRegistry.isProviderEnabled('claude'), false);

  // 5) 重新启用自定义渠道 -> 无需重填密钥即可立即可用
  const reenabled = providerRegistry.updateProviderConfig('custom-gpt-6-luna', {
    enabled: true,
  });
  assert.equal(reenabled.provider.enabled, true);
  assert.equal(reenabled.provider.isConfigured, true);
  const resolvedAfterReenable = modelRoutingService.resolveRoleTarget(db, 'user-1', 'thinking');
  assert.equal(resolvedAfterReenable.providerId, 'custom-gpt-6-luna');
  assert.equal(resolvedAfterReenable.isFallback, false);
});
