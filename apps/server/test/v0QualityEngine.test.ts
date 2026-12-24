import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../src/db/index.ts';
import { syncBuiltinSkills } from '../src/services/skillService.ts';
import { getSkillBySlug } from '../src/db/repositories.ts';
import { verifyBuild } from '../src/services/verifyBuild.ts';
import { compileCriticSrcdoc } from '../src/services/renderCriticCompiler.ts';
import {
  RENDER_CRITIC_VISION_PASS_THRESHOLD,
  findHeadlessChromePath,
  runRenderCritic,
} from '../src/services/renderCriticService.ts';
import { buildSeedIndexCssFromDesignBrief } from '../src/services/generation/designInspiration.ts';
import { parseStyleDirections } from '../src/services/generation/styleDirections.ts';

test('v0.22.0 Layer 1: Chinese /placeholder.svg compiles without esbuild \\uXXXX corruption and renders 0 broken images in Chrome', async () => {
  const files = new Map<string, string>([
    [
      'src/App.tsx',
      `import React from 'react';
const HERO_IMG = '/placeholder.svg?width=1600&height=900&label=山隅%20当季咖啡&tone=warm';
const CARD_IMG = '/placeholder.svg?width=800&height=600&label=云南保山蜜处理&tone=editorial';
export default function App() {
  return (
    <main className="min-h-screen bg-[#faf6f0] text-[#1f1915] p-8 space-y-6">
      <h1 className="text-3xl font-bold">山隅咖啡烘焙</h1>
      <img src={HERO_IMG} alt="山隅当季咖啡" className="w-full h-64 object-cover rounded-xl" />
      <img src={CARD_IMG} alt="云南保山蜜处理" className="w-96 h-60 object-cover rounded-xl" />
    </main>
  );
}
`,
    ],
  ]);

  const compiled = await compileCriticSrcdoc({
    files,
    frontendStack: 'react-ts',
    backendStack: 'none',
    origin: 'http://127.0.0.1:3001',
  });

  // 确认没有残留原始 /placeholder.svg 且 SVG Data URI 末尾未被 \uXXXX 截断破坏
  assert.equal(compiled.srcdoc.includes('/placeholder.svg'), false);
  assert.equal(compiled.srcdoc.includes('%3C%2Fsvg%3E\\u'), false);
  assert.match(compiled.srcdoc, /data:image\/svg\+xml;charset=utf-8,/);

  // 若本机存在 Chrome/Edge，做真实无头渲染校验：0 破图且同时验证高页中段截屏能力
  const chromePath = findHeadlessChromePath();
  if (chromePath) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-v022-critic-'));
    const db = initDatabase(path.join(tmpDir, 'test.sqlite'));
    try {
      const tallFiles = new Map<string, string>([
        [
          'src/App.tsx',
          `import React from 'react';
const HERO_IMG = '/placeholder.svg?width=1600&height=900&label=山隅%20当季咖啡&tone=warm';
export default function App() {
  return (
    <main className="min-h-[2200px] bg-[#faf6f0] text-[#1f1915] p-8 space-y-12">
      <section className="h-[800px] space-y-4">
        <h1 className="text-4xl font-bold">山隅咖啡烘焙旗舰店</h1>
        <p className="text-base text-[#4a3f35]">小批量直火浅中烘焙，呈现干净透明的高海拔产区风味。</p>
        <img src={HERO_IMG} alt="山隅当季咖啡" className="w-full h-72 object-cover rounded-2xl" />
      </section>
      <section className="h-[900px] rounded-2xl bg-white p-8">
        <h2 className="text-2xl font-semibold">当季微批次豆单</h2>
        <p className="mt-2 text-[#4a3f35]">埃塞俄比亚耶加雪菲沃卡、云南保山蜜处理与哥伦比亚粉红波旁。</p>
      </section>
    </main>
  );
}
`,
        ],
      ]);
      const critic = await runRenderCritic({
        db,
        files: tallFiles,
        frontendStack: 'react-ts',
        backendStack: 'none',
        enableVisionCritique: false,
        chromePath,
      });
      assert.equal(critic.skipped, false, `unexpected skip: ${critic.skipReason}`);
      assert.equal(critic.desktop?.brokenImages.length, 0);
      assert.equal(critic.mobile?.brokenImages.length, 0);
      assert.ok(
        (critic.desktop?.midPageScreenshotBase64?.length ?? 0) > 1000,
        'tall desktop page should capture midPageScreenshotBase64',
      );
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('v0.22.0 Layer 1b: Sandbox storage shim prevents localStorage SecurityError crash in null-origin srcdoc iframe', async () => {
  const chromePath = findHeadlessChromePath();
  if (!chromePath) return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-v022-storage-'));
  const db = initDatabase(path.join(tmpDir, 'test.sqlite'));
  try {
    const storageApp = new Map<string, string>([
      [
        'src/App.tsx',
        `import React, { useState } from 'react';
export default function App() {
  const [count] = useState<number>(() => {
    window.localStorage.setItem('snap_demo_key', '42');
    return Number(window.localStorage.getItem('snap_demo_key') || '0');
  });
  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-50 p-6">
      <h1 className="text-3xl font-bold">存档读数：{count}</h1>
      <p className="mt-2 text-zinc-300">在隔离沙箱中直接读写 localStorage 零报错。</p>
    </main>
  );
}
`,
      ],
    ]);
    const critic = await runRenderCritic({
      db,
      files: storageApp,
      frontendStack: 'react-ts',
      backendStack: 'none',
      enableVisionCritique: false,
      chromePath,
    });
    assert.equal(critic.skipped, false, `unexpected skip: ${critic.skipReason}`);
    assert.equal(critic.desktop?.runtimeErrors.length, 0);
    assert.equal(critic.mobile?.runtimeErrors.length, 0);
    assert.equal(critic.desktop?.isEmptyRoot, false);
    assert.equal(critic.p0Issues.length, 0, `unexpected p0Issues: ${critic.p0Issues.join('; ')}`);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.26.0 Phase 0: Style directions parser & CSS brief builder work without hardcoded domain blueprint routing', () => {
  const cards = parseStyleDirections(`\`\`\`snap-style-directions
{
  "options": [
    {
      "id": "style-a",
      "name": "暮色现场",
      "tagline": "暗夜霓虹舞台摄影与锐利排版",
      "recommended": true,
      "themeMode": "dark",
      "layoutVariant": "dark_bento",
      "surfaceStyle": "glass_glow",
      "tokens": { "background": "#0a0a0f", "foreground": "#fafafa", "card": "#14141d", "primary": "#f97316", "primaryForeground": "#ffffff", "muted": "#1e1e2b", "mutedForeground": "#a1a1aa", "border": "#272736", "radius": "0.75rem" },
      "typography": { "display": "display", "body": "sans" },
      "preview": { "brandName": "回声现场", "navItems": ["阵容", "票务"], "badge": "2026", "headline": "三天两夜声浪现场", "subheadline": "独立乐队集结", "ctaPrimary": "立即购票", "cards": [{ "title": "主舞台", "subtitle": "压轴演出" }] }
    },
    {
      "id": "style-b",
      "name": "午后草坪",
      "tagline": "暖白纸感与复古胶片色调",
      "themeMode": "light",
      "layoutVariant": "editorial_split",
      "surfaceStyle": "soft_shadow",
      "tokens": { "background": "#faf6f0", "foreground": "#1c1917", "card": "#ffffff", "primary": "#c25934", "primaryForeground": "#ffffff", "muted": "#f2ece4", "mutedForeground": "#57534e", "border": "#e5ddd1", "radius": "0.5rem" },
      "typography": { "display": "serif", "body": "sans" },
      "preview": { "brandName": "野地声波", "navItems": ["阵容", "攻略"], "badge": "AUTUMN", "headline": "在秋日草坪听见独立之声", "subheadline": "三舞台全景体验", "ctaPrimary": "挑选门票", "cards": [{ "title": "森林舞台", "subtitle": "民谣专场" }] }
    }
  ]
}
\`\`\``);
  assert.ok(cards);
  assert.equal(cards.length, 2);

  const seededCss = buildSeedIndexCssFromDesignBrief({
    archetype: 'consumer_lifestyle',
    themeMode: 'light',
    tokens: { '--background': '#faf6f0', '--primary': '#c25934' },
    uiKitComponents: ['button', 'card'],
    componentTree: ['src/App.tsx'],
    mediaPlan: [],
  });
  assert.ok(seededCss);
  assert.match(seededCss, /--background:\s*#faf6f0/);
  assert.match(seededCss, /--primary:\s*#c25934/);
});

test('v0.26.0 Phase 0: VerifyBuild does NOT false-positive on legitimate SVG diagrams, Todo apps, or styled typography', async () => {
  // 1. Legitimate custom SVG architecture/clock diagram must PASS
  const svgDiagramApp = `import React from 'react';
export default function App() {
  return (
    <main className="min-h-screen bg-zinc-950 text-white p-8">
      <h1>System Architecture Diagram</h1>
      <svg viewBox="0 0 400 300" className="w-full h-64">
        <rect x="0" y="0" width="400" height="300" fill="#111" />
        <circle cx="80" cy="80" r="30" fill="#f90" />
        <circle cx="160" cy="90" r="24" fill="#0cf" />
        <line x1="80" y1="110" x2="80" y2="210" stroke="#fff" />
        <line x1="80" y1="140" x2="40" y2="170" stroke="#fff" />
        <line x1="80" y1="140" x2="120" y2="170" stroke="#fff" />
        <polygon points="200,260 240,180 280,260" fill="#f0f" />
      </svg>
    </main>
  );
}
`;
  const svgRes = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: svgDiagramApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(svgRes.ok, true, `legitimate SVG diagram should pass, got: ${svgRes.errors.join('; ')}`);

  // 2. Legitimate Todo app mentioning "TODO:" or Coming Soon launch page must PASS
  const todoApp = `import React, { useState } from 'react';
export default function App() {
  const [items] = useState(['TODO: Finish Q3 roadmap', 'Coming Soon: Export PDF']);
  return (
    <main className="min-h-screen bg-white text-black p-8">
      <h1>个人待办清单</h1>
      <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>
    </main>
  );
}
`;
  const todoRes = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: todoApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(todoRes.ok, true, `legitimate Todo app should pass, got: ${todoRes.errors.join('; ')}`);

  // 3. Real syntax error is still blocked!
  const brokenApp = `export default function App() { return <div>unclosed; }`;
  const brokenRes = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: brokenApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(brokenRes.ok, false);
});

test('v0.22.0 Layer 4 & 5: Render Critic threshold raised to 4.2 and narrative/section-craft skills enabled by default', () => {
  assert.equal(RENDER_CRITIC_VISION_PASS_THRESHOLD, 4.2);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-v022-skills-'));
  const db = initDatabase(path.join(tmpDir, 'test.sqlite'));
  try {
    syncBuiltinSkills(db);
    const narrative = getSkillBySlug(db, 'landing-narrative-blueprints');
    const sectionCraft = getSkillBySlug(db, 'section-craft-patterns');
    assert.ok(narrative, 'landing-narrative-blueprints should exist');
    assert.ok(sectionCraft, 'section-craft-patterns should exist');
    assert.equal(narrative.enabled, true);
    assert.equal(sectionCraft.enabled, true);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
