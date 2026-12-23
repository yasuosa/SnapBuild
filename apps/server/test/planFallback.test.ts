import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentPlanSummary } from '@snapbuild/shared';
import {
  buildFallbackPlanFromText,
  buildPlanSubmitRecoveryNudge,
  buildPreviousPlanContextMessage,
  findLatestSessionPlan,
  mergeInheritedPlanSkills,
  serializePlanComment,
} from '../src/services/generation/promptHelpers.ts';

const previousPlan: AgentPlanSummary = {
  title: '暖色生活风个人主页',
  goal: '构建一个暖色生活方式风格的个人主页',
  files: [
    { path: 'src/App.tsx', action: 'create', description: '页面入口与布局' },
    { path: 'src/components/Hero.tsx', action: 'create', description: '首屏介绍' },
    { path: 'src/components/Gallery.tsx', action: 'create', description: '作品展示' },
    { path: 'src/components/Contact.tsx', action: 'create', description: '联系方式' },
    { path: 'src/styles/theme.css', action: 'create', description: '暖色主题变量' },
    { path: 'src/data/profile.ts', action: 'create', description: '个人资料数据' },
    { path: 'index.html', action: 'modify', description: '页面标题' },
  ],
  steps: ['搭建页面骨架', '实现首屏', '实现作品展示', '实现联系区', '编译预检'],
  risks: ['沙箱可能禁止部分依赖'],
};

test('fresh session without previous plan keeps default fallback template', () => {
  const plan = buildFallbackPlanFromText('做一个主页', '', [], 'src/App.tsx');
  assert.equal(plan.title, '做一个主页');
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0]?.path, 'src/App.tsx');
  assert.equal(plan.steps.length, 3);
});

test('fallback inherits previous session plan title, files and steps', () => {
  const plan = buildFallbackPlanFromText(
    '沙箱禁止的话，就留实现口子',
    '',
    [],
    'src/App.tsx',
    previousPlan,
  );
  assert.equal(plan.title, previousPlan.title);
  assert.equal(plan.goal, previousPlan.goal);
  assert.deepEqual(plan.files, previousPlan.files);
  assert.deepEqual(plan.steps.slice(0, previousPlan.steps.length), previousPlan.steps);
  assert.equal(plan.steps.length, previousPlan.steps.length + 1);
  assert.match(plan.steps.at(-1) ?? '', /沙箱禁止的话，就留实现口子/);
  assert.deepEqual(plan.risks, previousPlan.risks);
});

test('explicit null previous plan behaves like fresh session', () => {
  const plan = buildFallbackPlanFromText('沙箱禁止的话，就留实现口子', '', [], 'src/App.tsx', null);
  assert.equal(plan.files.length, 1);
  assert.equal(plan.steps.length, 3);
});

test('findLatestSessionPlan returns the newest completed assistant plan', () => {
  const older: AgentPlanSummary = { ...previousPlan, title: '旧计划' };
  const messages = [
    { role: 'user', status: 'completed', content: '做个主页' },
    { role: 'assistant', status: 'completed', content: 'ok\n\n' + serializePlanComment(older) },
    { role: 'user', status: 'completed', content: '调整一下' },
    {
      role: 'assistant',
      status: 'completed',
      content: '已更新\n\n' + serializePlanComment(previousPlan),
    },
    { role: 'user', status: 'completed', content: '沙箱禁止的话，就留实现口子' },
    { role: 'assistant', status: 'streaming', content: '' },
  ];
  const found = findLatestSessionPlan(messages);
  assert.equal(found?.title, previousPlan.title);
  assert.equal(found?.files.length, 7);
});

test('findLatestSessionPlan ignores escaped angle brackets round trip and returns null when absent', () => {
  const withAngles: AgentPlanSummary = { ...previousPlan, goal: '使用 <Hero> 组件 --> 结束' };
  const found = findLatestSessionPlan([
    { role: 'assistant', status: 'completed', content: serializePlanComment(withAngles) },
  ]);
  assert.equal(found?.goal, withAngles.goal);
  assert.equal(
    findLatestSessionPlan([{ role: 'assistant', status: 'completed', content: '普通回复' }]),
    null,
  );
});

test('recovery nudge and previous plan context mention submit_plan and latest requirement', () => {
  const nudge = buildPlanSubmitRecoveryNudge('沙箱禁止的话，就留实现口子', previousPlan);
  assert.match(nudge, /submit_plan/);
  assert.match(nudge, /沙箱禁止的话，就留实现口子/);
  assert.match(nudge, /上一版计划/);
  const ctx = buildPreviousPlanContextMessage(previousPlan);
  assert.match(ctx, /src\/components\/Gallery\.tsx/);
  assert.match(ctx, /不要重复加载/);
  assert.match(ctx, /submit_plan/);
});

test('plan serialization, recovery, and fallback preserve visualDirection, styleSkills, and styleSpecPaths', () => {
  const styledPlan: AgentPlanSummary = {
    ...previousPlan,
    visualDirection: '暖米色纸感底色 + 焦糖橙强调 + Playfair Display 衬线标题',
    styleSkills: ['ui-style-editorial'],
    styleSpecPaths: ['ui-style-editorial/references/warm-magazine.md'],
  };
  const roundTripped = findLatestSessionPlan([
    { role: 'assistant', status: 'completed', content: `方案如下\n\n${serializePlanComment(styledPlan)}` },
  ]);
  assert.equal(roundTripped?.visualDirection, styledPlan.visualDirection);
  assert.deepEqual(roundTripped?.styleSkills, ['ui-style-editorial']);
  assert.deepEqual(roundTripped?.styleSpecPaths, ['ui-style-editorial/references/warm-magazine.md']);

  const ctx = buildPreviousPlanContextMessage(styledPlan);
  assert.match(ctx, /视觉方向：暖米色纸感底色/);
  assert.match(ctx, /ui-style-editorial\/references\/warm-magazine\.md/);

  const fallback = buildFallbackPlanFromText('加个联系表单', '', [], 'src/App.tsx', styledPlan, {
    styleSpecPaths: ['ui-style-editorial/references/warm-magazine.md'],
  });
  assert.equal(fallback.visualDirection, styledPlan.visualDirection);
  assert.deepEqual(fallback.styleSkills, ['ui-style-editorial']);
  assert.deepEqual(fallback.styleSpecPaths, ['ui-style-editorial/references/warm-magazine.md']);
});

test('mergeInheritedPlanSkills inherits Plan ui-style-* without mixing conflicting style packs', () => {
  // 1. User passed no skills -> inherits Plan's ui-style-* and companion skill
  const inherited = mergeInheritedPlanSkills({
    requestedSlugs: [],
    planStyleSkills: ['ui-style-editorial'],
    planRunActiveSkills: ['ui-style-editorial', 'a11y-responsive-polish'],
    maxTotal: 3,
  });
  assert.deepEqual(inherited.mergedSlugs, ['ui-style-editorial', 'a11y-responsive-polish']);
  assert.deepEqual(inherited.inheritedStyleSlugs, ['ui-style-editorial']);

  // 2. User explicitly picked a DIFFERENT ui-style-* -> user choice wins, zero mixing
  const overridden = mergeInheritedPlanSkills({
    requestedSlugs: ['ui-style-cyber'],
    planStyleSkills: ['ui-style-editorial'],
    planRunActiveSkills: ['ui-style-editorial', 'dashboard-recharts'],
    maxTotal: 3,
  });
  assert.deepEqual(overridden.mergedSlugs, ['ui-style-cyber', 'dashboard-recharts']);
  assert.deepEqual(overridden.inheritedStyleSlugs, []);
});
