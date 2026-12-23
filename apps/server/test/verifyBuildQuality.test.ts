import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VirtualWorkspace } from '../src/agent/virtualWorkspace.ts';
import { autoFormatDenseWorkspaceFiles } from '../src/services/codeFormatter.ts';
import { verifyBuild } from '../src/services/verifyBuild.ts';

test('Check 1: blocks minified single-line JSX in agent mode, warns in warn_only mode', async () => {
  const repeatedCards = Array.from(
    { length: 28 },
    (_, i) =>
      `<div key={${i}} className="p-4 rounded-xl bg-card"><h3 className="text-lg font-semibold">菜品${i}</h3><p className="text-sm text-muted-foreground">现点现做风味浓郁</p></div>`,
  ).join('');
  const minifiedApp = [
    `import React from 'react';`,
    `export default function App() { const items = [1,2,3]; const label = 'ok'; return <div className="min-h-screen bg-background text-foreground p-6">${repeatedCards}</div>; }`,
  ].join('\n');

  const agentRes = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: minifiedApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(agentRes.ok, false);
  assert.ok(agentRes.errors.some((e) => e.includes('[QUALITY:MINIFIED]') && /L2\(\d+字符\)/.test(e)));

  const warnRes = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: minifiedApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'warn_only',
  });
  assert.equal(warnRes.ok, true);
  assert.ok(warnRes.warnings.some((w) => w.includes('[QUALITY:MINIFIED]')));
});

test('Check 1 zero-false-positive: well-formatted component with long SVG path passes cleanly', async () => {
  const longSvgPath = `M 0 0 ${Array.from({ length: 120 }, (_, i) => `L ${i * 3} ${(i % 5) * 10}`).join(' ')} Z`;
  const cleanApp = `import React from 'react';

export default function App() {
  return (
    <main className="min-h-screen bg-background text-foreground p-8">
      <section className="max-w-3xl mx-auto space-y-6">
        <h1 className="font-display text-3xl font-semibold tracking-tight">山野咖啡馆</h1>
        <p className="leading-relaxed text-muted-foreground">
          精选云南保山小粒咖啡豆，采用浅中度烘焙工艺，保留明亮的柑橘酸质与焦糖尾韵。
        </p>
        <div className="aspect-[16/10] rounded-2xl overflow-hidden bg-card p-4">
          <svg viewBox="0 0 400 240" className="w-full h-full">
            <path d="${longSvgPath}" fill="#c97b4a" />
          </svg>
        </div>
      </section>
    </main>
  );
}
`;
  const res = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: cleanApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);
  assert.equal(res.warnings.length, 0, `unexpected warnings: ${res.warnings.join('; ')}`);
});

test('Check 1 zero-false-positive: normal multi-line Tailwind JSX with occasional ~580-char lines passes cleanly', async () => {
  const normalLines = Array.from(
    { length: 45 },
    (_, i) =>
      `        <div key={${i}} className="rounded-xl bg-[#faf6f0] p-4 text-sm text-[#1f1915]">单品风味描述 ${i}</div>`,
  );
  // 模拟 React + Tailwind 页面中偶发的 2 条 560+ 字符内联按钮/头部行（不应被误判为单行压缩文件）
  const longTailwindLine1 =
    '        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[#e8dfd2] bg-[#faf6f0]/95 px-6 py-4 backdrop-blur"><a href="#top" className="font-serif text-2xl tracking-tight text-[#1f1915]">山隅咖啡烘焙旗舰店</a><nav className="flex items-center gap-6 text-sm text-[#5c5047]"><a href="#beans" className="hover:text-[#c25934]">当季单品</a><a href="#story" className="hover:text-[#c25934]">烘焙理念</a><button type="button" className="rounded-full bg-[#1f1915] px-4 py-2 text-xs font-medium text-[#faf6f0]">购物袋</button></nav></header>';
  const longTailwindLine2 =
    '        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#e8dfd2] bg-[#f3ece2] px-6 py-5 shadow-xs"><span className="font-serif text-xl tracking-tight text-[#1f1915]">埃塞俄比亚耶加雪菲水洗 G1 · 2026 当季微批次</span><span className="rounded-full bg-[#efe4d5] px-3 py-1 text-xs tracking-widest text-[#c25934]">浅烘 · 柑橘与白桃尾韵</span><button type="button" className="rounded-full bg-[#c25934] px-5 py-2.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity cursor-pointer">查看风味雷达与冲煮参数</button></div>';

  const app = [
    `import React from 'react';`,
    `export default function App() {`,
    `  return (`,
    `    <main className="min-h-screen bg-[#faf6f0] text-[#1f1915] p-6">`,
    longTailwindLine1,
    longTailwindLine2,
    ...normalLines,
    `    </main>`,
    `  );`,
    `}`,
  ].join('\n');

  assert.ok(longTailwindLine1.length > 500 && longTailwindLine1.length < 700);
  assert.ok(longTailwindLine2.length > 500 && longTailwindLine2.length < 700);

  const res = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: app }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);
});

test('Prettier autoFormatDenseWorkspaceFiles expands minified TSX in place so verify_build passes without LLM rewrite', async () => {
  const repeatedCards = Array.from(
    { length: 28 },
    (_, i) =>
      `<div key={${i}} className="p-4 rounded-xl bg-card"><h3 className="text-lg font-semibold">菜品${i}</h3><p className="text-sm text-muted-foreground">现点现做风味浓郁</p></div>`,
  ).join('');
  const minifiedApp = [
    `import React from 'react';`,
    `export default function App() { const items = [1,2,3]; const label = 'ok'; void items; void label; return <div className="min-h-screen bg-background text-foreground p-6">${repeatedCards}</div>; }`,
  ].join('\n');

  const workspace = new VirtualWorkspace([{ path: 'src/App.tsx', content: minifiedApp }]);

  // 1. 格式化前直接 verifyBuild 会命中 [QUALITY:MINIFIED]
  const beforeRes = await verifyBuild({
    files: workspace.getFileMap(),
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(beforeRes.ok, false);

  // 2. 自动格式化在原文件上原地展开多行缩进，无需 LLM 重写
  const fmtRes = await autoFormatDenseWorkspaceFiles(workspace);
  assert.equal(fmtRes.formatted.length, 1);
  assert.equal(fmtRes.formatted[0].path, 'src/App.tsx');
  assert.equal(fmtRes.formatted[0].beforeLines, 2);
  assert.ok(fmtRes.formatted[0].afterLines > 80, `expected > 80 lines, got ${fmtRes.formatted[0].afterLines}`);

  // 3. 格式化后立刻通过 verifyBuild（0 错误 0 警告）
  const afterRes = await verifyBuild({
    files: workspace.getFileMap(),
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
    autoFormattedPaths: fmtRes.formattedPaths,
  });
  assert.equal(afterRes.ok, true, `unexpected errors: ${afterRes.errors.join('; ')}`);
  assert.equal(afterRes.errors.length, 0);
  assert.equal(afterRes.warnings.length, 0);

  // 4. 语法错误文件不会导致格式化器崩溃，安全留给 esbuild 报错
  const brokenWs = new VirtualWorkspace([
    { path: 'src/App.tsx', content: `export default function App() { return <div>${'<span>x</span>'.repeat(120)}` },
  ]);
  const brokenFmt = await autoFormatDenseWorkspaceFiles(brokenWs);
  assert.equal(brokenFmt.formatted.length, 0);
});

test('Check 2: blocks unguarded fullstack localhost fetch and passes when IS_OFFLINE_SANDBOX guard is present', async () => {
  const unguardedClient = `const API_BASE = 'http://127.0.0.1:8000';
export async function listOrders() {
  try {
    const res = await fetch(\`\${API_BASE}/api/orders\`);
    return await res.json();
  } catch {
    return [];
  }
}
`;
  const guardedClient = `const API_BASE = 'http://127.0.0.1:8000';
const IS_OFFLINE_SANDBOX =
  typeof window !== 'undefined' &&
  (window.location.origin === 'null' ||
    window.location.protocol === 'about:' ||
    Boolean((window as unknown as Record<string, unknown>).__SNAP_SANDBOX__));

export async function listOrders() {
  if (IS_OFFLINE_SANDBOX) {
    return [{ id: '1', title: '手冲耶加雪菲' }];
  }
  const res = await fetch(\`\${API_BASE}/api/orders\`);
  return await res.json();
}
`;
  const appSource = `import React from 'react';
import { listOrders } from './api/client';
export default function App() {
  void listOrders;
  return <div className="min-h-screen bg-background text-foreground p-6">订单管理</div>;
}
`;

  const failRes = await verifyBuild({
    files: [
      { path: 'frontend/src/App.tsx', content: appSource },
      { path: 'frontend/src/api/client.ts', content: unguardedClient },
    ],
    frontendStack: 'react-ts',
    backendStack: 'python-fastapi',
    qualityMode: 'agent',
  });
  assert.equal(failRes.ok, false);
  assert.ok(failRes.errors.some((e) => e.includes('[QUALITY:CSP_FETCH]')));

  const passRes = await verifyBuild({
    files: [
      { path: 'frontend/src/App.tsx', content: appSource },
      { path: 'frontend/src/api/client.ts', content: guardedClient },
    ],
    frontendStack: 'react-ts',
    backendStack: 'python-fastapi',
    qualityMode: 'agent',
  });
  assert.equal(passRes.ok, true, `unexpected errors: ${passRes.errors.join('; ')}`);
  assert.ok(!passRes.warnings.some((w) => w.includes('[QUALITY:CSP_FETCH]')));
});

test('Check 3: flags raw emojis used as large hero/dish visuals without flagging normal UI symbols', async () => {
  const emojiApp = `import React from 'react';
const dishes = [
  { name: '豚骨拉面', image: '🍜' },
  { name: '三文鱼寿司', image: '🍣' },
  { name: '天妇罗拼盘', image: '🍤' },
];
export default function App() {
  return (
    <div className="min-h-screen bg-background text-foreground p-6">
      <div className="text-5xl">🍜</div>
      {dishes.map((d) => <div key={d.name}>{d.image}</div>)}
    </div>
  );
}
`;
  const res = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: emojiApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.includes('[QUALITY:EMOJI_MEDIA]')));
});

test('Check 4: flags Recharts ResponsiveContainer without explicit height parent and passes with h-72 or numeric height', async () => {
  const badChart = `import React from 'react';
import { ResponsiveContainer, LineChart, Line } from 'recharts';
export default function App() {
  return (
    <div className="min-h-screen bg-background p-6">
      <div className="w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={[{ x: 1, y: 2 }]}><Line dataKey="y" /></LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
`;
  const goodChart = `import React from 'react';
import { ResponsiveContainer, LineChart, Line } from 'recharts';
export default function App() {
  return (
    <div className="min-h-screen bg-background p-6">
      <div className="h-72 w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={[{ x: 1, y: 2 }]}><Line dataKey="y" /></LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
`;
  const badRes = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: badChart }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(badRes.ok, true);
  assert.ok(badRes.warnings.some((w) => w.includes('[QUALITY:RECHARTS_HEIGHT]')));

  const goodRes = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: goodChart }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(goodRes.ok, true);
  assert.ok(!goodRes.warnings.some((w) => w.includes('[QUALITY:RECHARTS_HEIGHT]')));
});

test('Check 5: flags missing root background and excessive box-in-box border density', async () => {
  const boxedDivs = Array.from(
    { length: 20 },
    (_, i) => `<div key={${i}} className="border border-zinc-800 p-3">区块 ${i}</div>`,
  ).join('\n      ');
  const wireframeApp = `import React from 'react';
export default function App() {
  return (
    <main className="p-6">
      ${boxedDivs}
    </main>
  );
}
`;
  const res = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: wireframeApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.includes('[QUALITY:ROOT_BG]')));
  assert.ok(res.warnings.some((w) => w.includes('[QUALITY:BORDER_DENSITY]')));
});

test('Builtin UI Kit (@/components/ui/* & @/lib/utils) and extended M1 vendor packages resolve cleanly, with workspace override precedence', async () => {
  const uiKitApp = `import React from 'react';
import { cva } from 'class-variance-authority';
import { useReactTable, getCoreRowModel } from '@tanstack/react-table';
import confetti from 'canvas-confetti';
import useEmblaCarousel from 'embla-carousel-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectTrigger, SelectContent, SelectItem } from '@/components/ui/select';
import { Command, CommandInput, CommandList } from '@/components/ui/command';
import { Toaster, toast } from '@/components/ui/sonner';

const pill = cva('rounded-full px-2 py-0.5 text-xs');

export default function App() {
  void useReactTable;
  void getCoreRowModel;
  void confetti;
  void useEmblaCarousel;
  void toast;
  return (
    <main className={cn('min-h-screen bg-background text-foreground p-8')}>
      <span className={pill()}>Built-in UI Kit</span>
      <Dialog>
        <DialogTrigger asChild><Button>打开弹窗</Button></DialogTrigger>
        <DialogContent>
          <Select>
            <SelectTrigger>选择项</SelectTrigger>
            <SelectContent><SelectItem value="a">选项 A</SelectItem></SelectContent>
          </Select>
          <Command><CommandInput /><CommandList /></Command>
        </DialogContent>
      </Dialog>
      <Toaster />
    </main>
  );
}
`;

  const res = await verifyBuild({
    files: [{ path: 'src/App.tsx', content: uiKitApp }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);

  // 工作区覆盖同名 UI Kit 组件时优先使用工作区文件（若自定义导出缺失则应被 esbuild 捕获）
  const overrideRes = await verifyBuild({
    files: [
      {
        path: 'src/App.tsx',
        content: `import React from 'react';
import { CustomWorkspaceOnlyButton } from '@/components/ui/button';
export default function App() {
  return <div className="min-h-screen bg-background"><CustomWorkspaceOnlyButton /></div>;
}
`,
      },
      {
        path: 'src/components/ui/button.tsx',
        content: `import React from 'react';
export function CustomWorkspaceOnlyButton() {
  return <button type="button">OK</button>;
}
`,
      },
    ],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(overrideRes.ok, true, `workspace override failed: ${overrideRes.errors.join('; ')}`);

  // 不存在的组件名仍应明确报错
  const missingUiRes = await verifyBuild({
    files: [
      {
        path: 'src/App.tsx',
        content: `import React from 'react';
import { Foo } from '@/components/ui/nonexistent-widget';
export default function App() { return <div className="bg-background"><Foo /></div>; }
`,
      },
    ],
    frontendStack: 'react-ts',
    backendStack: 'none',
    qualityMode: 'agent',
  });
  assert.equal(missingUiRes.ok, false);
});
