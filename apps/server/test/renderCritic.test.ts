import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-render-critic-test-'));
process.env.SNAPBUILD_DATA_DIR = tempDataDir;

const { initDatabase } = await import('../src/db/index.ts');
const {
  findHeadlessChromePath,
  formatRenderCriticFeedbackMessage,
  runRenderCritic,
} = await import('../src/services/renderCriticService.ts');

let db: DatabaseSync;

before(() => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
});

after(() => {
  try {
    db?.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Render Critic passes a healthy dark React shadcn/ui page on Desktop + Mobile with axe-core 0 violations', async () => {
  const chrome = findHeadlessChromePath();
  if (!chrome) {
    return;
  }

  const healthyApp = `import React from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

export default function App() {
  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-6 sm:p-10">
      <div className="max-w-4xl mx-auto space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <Badge className="mb-2">生产就绪</Badge>
            <h1 className="font-display text-3xl font-semibold tracking-tight text-white">
              云脉实时观测工作台
            </h1>
            <p className="text-sm text-zinc-300 mt-1">
              覆盖多区域请求延迟、吞吐趋势与关键告警状态。
            </p>
          </div>
          <Button type="button">新建监控策略</Button>
        </header>
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Card className="bg-zinc-900 border-zinc-800">
            <CardHeader><CardTitle className="text-zinc-100">全球 P99 延迟</CardTitle></CardHeader>
            <CardContent className="text-3xl font-mono text-emerald-400">38.4 ms</CardContent>
          </Card>
          <Card className="bg-zinc-900 border-zinc-800">
            <CardHeader><CardTitle className="text-zinc-100">服务可用率</CardTitle></CardHeader>
            <CardContent className="text-3xl font-mono text-zinc-100">99.98%</CardContent>
          </Card>
        </section>
      </div>
    </main>
  );
}
`;

  const result = await runRenderCritic({
    db,
    files: new Map([['src/App.tsx', healthyApp]]),
    frontendStack: 'react-ts',
    backendStack: 'none',
    theme: 'dark',
    enableVisionCritique: false,
  });

  assert.equal(result.skipped, false, result.skipReason);
  assert.equal(result.passed, true, `unexpected p0Issues: ${result.p0Issues.join(' | ')}`);
  assert.ok(result.desktop && result.desktop.screenshotBase64.length > 500);
  assert.ok(result.mobile && result.mobile.screenshotBase64.length > 500);
  assert.equal(result.desktop.horizontalOverflowPx, 0);
  assert.equal(result.mobile.horizontalOverflowPx, 0);
  assert.equal(result.axeViolationCount, 0);
});

test('Render Critic catches broken images, horizontal overflow, and axe-core WCAG low-contrast violations and generates actionable fix feedback', async () => {
  const chrome = findHeadlessChromePath();
  if (!chrome) {
    return;
  }

  const brokenApp = `import React from 'react';

export default function App() {
  return (
    <main className="min-h-screen bg-white p-6">
      <div style={{ width: '1900px' }}>
        <h1 style={{ color: '#e5e5e5', backgroundColor: '#ffffff' }}>几乎看不见的低对比标题一</h1>
        <p style={{ color: '#e2e2e2', backgroundColor: '#ffffff' }}>几乎看不见的低对比正文二</p>
        <img src="/__snap_asset__/missing-id/00000000000000000000000000000000.png" alt="损坏配图" />
      </div>
    </main>
  );
}
`;

  const result = await runRenderCritic({
    db,
    files: new Map([['src/App.tsx', brokenApp]]),
    frontendStack: 'react-ts',
    backendStack: 'none',
    theme: 'light',
    enableVisionCritique: false,
  });

  assert.equal(result.skipped, false, result.skipReason);
  assert.equal(result.passed, false);
  assert.ok(
    result.p0Issues.some((i) => i.includes('横向溢出')),
    `expected overflow P0, got: ${result.p0Issues.join(' | ')}`,
  );
  assert.ok(
    result.p0Issues.some((i) => i.includes('破损图片')),
    `expected broken image P0, got: ${result.p0Issues.join(' | ')}`,
  );
  assert.ok(
    result.p0Issues.some((i) => i.includes('WCAG')),
    `expected axe-core WCAG contrast P0, got: ${result.p0Issues.join(' | ')}`,
  );

  const feedback = formatRenderCriticFeedbackMessage(result);
  assert.match(feedback, /multi_patch_file/);
  assert.match(feedback, /横向溢出/);
});
