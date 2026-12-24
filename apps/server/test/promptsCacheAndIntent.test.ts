import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SkillItem } from '@snapbuild/shared';
import { createApp } from '../src/app.ts';
import {
  buildAgentSystemPrompt,
  buildPlanSystemPrompt,
  buildSystemPrompt,
  splitPromptForCache,
} from '../src/llm/prompts.ts';
import {
  appendAskUserQuestionGuidance,
  injectInheritedStyleSpecIntoAgentMessages,
  isLikelyConversationalOnlyPrompt,
} from '../src/services/generation/promptHelpers.ts';

function makeSkill(slug: string, name: string, contentMd: string): SkillItem {
  return {
    id: `id-${slug}`,
    slug,
    name,
    description: `${name} 描述`,
    triggerHint: `${name} 触发条件`,
    contentMd,
    stacks: ['react-ts'],
    tags: ['test'],
    source: 'builtin',
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
  };
}

test('Prompt Cache static prefix remains byte-for-byte identical when switching explicit skills', () => {
  const catalog = [makeSkill('dashboard-recharts', '看板', '# 看板')];
  const styleA = makeSkill('ui-style-editorial', '杂志编辑风', '# 暖色编辑部规范');
  const styleB = makeSkill('ui-style-neon', '赛博霓虹风', '# 霓虹规范');

  // Agent prompt + ask_user_question guidance
  const agentNoExplicit = appendAskUserQuestionGuidance(
    buildAgentSystemPrompt('react-ts', 'none', { explicitSkills: [], catalogSkills: catalog }),
    { isPlanMode: false },
  );
  const agentStyleA = appendAskUserQuestionGuidance(
    buildAgentSystemPrompt('react-ts', 'none', { explicitSkills: [styleA], catalogSkills: catalog }),
    { isPlanMode: false },
  );
  const agentStyleB = appendAskUserQuestionGuidance(
    buildAgentSystemPrompt('react-ts', 'none', { explicitSkills: [styleB], catalogSkills: catalog }),
    { isPlanMode: false },
  );

  const splitNone = splitPromptForCache(agentNoExplicit);
  const splitA = splitPromptForCache(agentStyleA);
  const splitB = splitPromptForCache(agentStyleB);

  assert.equal(splitNone.staticPrefix, splitA.staticPrefix);
  assert.equal(splitA.staticPrefix, splitB.staticPrefix);
  assert.match(splitNone.staticPrefix, /@\/components\/ui\//);
  assert.match(splitNone.staticPrefix, /generate_image/);
  assert.match(splitNone.staticPrefix, /search_stock_image/);
  assert.equal(splitNone.dynamicSuffix, '');
  assert.match(splitA.dynamicSuffix, /ui-style-editorial/);
  assert.match(splitA.dynamicSuffix, /风格包生效提示/);
  assert.match(splitB.dynamicSuffix, /ui-style-neon/);

  // Fast prompt & Plan prompt cache stability
  const fastNone = splitPromptForCache(buildSystemPrompt('react-ts', 'python-fastapi', []));
  const fastA = splitPromptForCache(buildSystemPrompt('react-ts', 'python-fastapi', [styleA]));
  assert.equal(fastNone.staticPrefix, fastA.staticPrefix);
  assert.match(fastNone.staticPrefix, /\/api\/\*/);
  assert.ok(!fastNone.staticPrefix.includes('IS_OFFLINE_SANDBOX'));

  const planNone = splitPromptForCache(
    buildPlanSystemPrompt('react-ts', 'none', { explicitSkills: [], catalogSkills: catalog }),
  );
  const planA = splitPromptForCache(
    buildPlanSystemPrompt('react-ts', 'none', { explicitSkills: [styleA], catalogSkills: catalog }),
  );
  assert.equal(planNone.staticPrefix, planA.staticPrefix);
});

test('isLikelyConversationalOnlyPrompt catches greetings/meta questions with zero false positives on build intents', () => {
  for (const okPrompt of ['你好', '你好呀！', '免费?', '免费吗？', '怎么收费', '你是谁', 'hello', '在吗']) {
    assert.equal(isLikelyConversationalOnlyPrompt(okPrompt), true, `should match: ${okPrompt}`);
  }
  for (const buildPrompt of [
    '帮我做一个拉面馆点餐网站',
    '做一个免费图床应用',
    '把标题改成暖橙色',
    '你好，帮我创建一个 SaaS 看板',
    'https://example.com 参考这个做官网',
    '设计一个复古咖啡店菜单',
  ]) {
    assert.equal(
      isLikelyConversationalOnlyPrompt(buildPrompt),
      false,
      `should NOT match: ${buildPrompt}`,
    );
  }
});

test('injectInheritedStyleSpecIntoAgentMessages injects bounded spec before current turn prompt', () => {
  const base = [{ role: 'user' as const, content: '工作区为空\n\n【本轮用户需求】\n按计划实现' }];
  const hugeSpec = '色板规范：'.repeat(3000);
  const injected = injectInheritedStyleSpecIntoAgentMessages(base, {
    visualDirection: '暖米色杂志排版',
    styleSkills: ['ui-style-editorial'],
    specExcerpts: [{ refPath: 'ui-style-editorial/references/warm.md', content: hugeSpec }],
  });
  const content = injected[0]?.content ?? '';
  assert.match(content, /已继承的规划阶段视觉与风格规范/);
  assert.match(content, /INHERITED STYLE SPEC: ui-style-editorial\/references\/warm\.md/);
  assert.ok(content.indexOf('已继承的规划阶段视觉与风格规范') < content.indexOf('【本轮用户需求】'));
  assert.ok(content.length < 7200, `expected bounded content, got ${content.length}`);
});

test('ORB-safe headers on /api/public/assets/* and /sandbox/* error responses prevent ERR_BLOCKED_BY_ORB', async () => {
  const app = createApp();

  // Chromium ORB v0.2 blocks text/plain or application/json + nosniff on cross-origin no-cors subresources,
  // and @hono/node-server auto-fills text/plain when Content-Type is omitted.
  // Explicit application/octet-stream + empty body + nosniff + CORP: cross-origin passes ORB cleanly on wire.
  const invalidAssetRes = await app.request(
    '/api/public/assets/nonexistent-id/00000000000000000000000000000000.png',
  );
  assert.equal(invalidAssetRes.status, 403);
  assert.equal(invalidAssetRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(invalidAssetRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(invalidAssetRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(invalidAssetRes.headers.get('content-type'), 'application/octet-stream');
  assert.equal(await invalidAssetRes.text(), '');

  const missingAssetRes = await app.request('/api/public/assets/missing');
  assert.ok(missingAssetRes.status === 401 || missingAssetRes.status === 404);
  assert.equal(missingAssetRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(missingAssetRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(missingAssetRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(missingAssetRes.headers.get('content-type'), 'application/octet-stream');
  assert.equal(await missingAssetRes.text(), '');

  const missingSandboxRes = await app.request('/sandbox/definitely-missing-file.js');
  assert.equal(missingSandboxRes.status, 404);
  assert.equal(missingSandboxRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(missingSandboxRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(missingSandboxRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(missingSandboxRes.headers.get('content-type'), 'application/octet-stream');
  assert.equal(await missingSandboxRes.text(), '');
});
