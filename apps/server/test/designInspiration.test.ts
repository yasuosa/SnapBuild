import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-design-brief-test-'));
process.env.SNAPBUILD_DATA_DIR = tempDataDir;

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=',
  'base64',
);

const { initDatabase } = await import('../src/db/index.ts');
const { createSession } = await import('../src/db/repositories.ts');
const { imageConfigService } = await import('../src/services/imageConfigService.ts');
const { MAX_MEDIA_IMAGES_PER_RUN, MediaRunBudget } = await import(
  '../src/services/mediaAssetService.ts'
);
const {
  formatPreFetchedMediaAssetsBlock,
  parseDesignInspirationBrief,
  preExecuteDesignMediaPlan,
} = await import('../src/services/generation/designInspiration.ts');

let db: DatabaseSync;
let sessionId: string;
let mockServer: http.Server;
let mockBaseUrl = '';

before(async () => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
  const session = createSession(db, {
    title: 'Design Inspiration Test',
    frontendStack: 'react-ts',
    backendStack: 'none',
    ownerId: 'design-tester',
  });
  sessionId = session.id;

  mockServer = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname === '/v1/images/generations' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: VALID_PNG_BYTES.toString('base64') }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    mockServer.listen(0, '127.0.0.1', () => {
      const addr = mockServer.address();
      if (addr && typeof addr === 'object') {
        mockBaseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  if (mockServer) {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
  try {
    db?.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('parseDesignInspirationBrief extracts structured blueprint and gracefully falls back on plain markdown', () => {
  const plain = parseDesignInspirationBrief('## 一、目标\n做一个简洁待办工具');
  assert.equal(plain.brief, null);
  assert.match(plain.markdownText, /简洁待办工具/);

  const structuredText = [
    '## 一、核心目标',
    '打造精品手冲咖啡品牌官网',
    '',
    '```snap-design-brief',
    JSON.stringify({
      archetype: 'editorial',
      themeMode: 'light',
      visualDirection: '暖米色编辑部杂志排版',
      tokens: { '--background': '#f8f5ef', '--primary': '#2d241e' },
      typography: { display: 'Playfair Display', body: 'Plus Jakarta Sans', mono: 'JetBrains Mono' },
      uiKitComponents: ['button', '@/components/ui/card', 'tabs'],
      componentTree: ['src/data/menu.ts', 'src/App.tsx'],
      mediaPlan: [
        { slot: 'hero', mode: 'generate', promptOrQuery: 'Pour over coffee bar daylight', aspectRatio: '16:9' },
        { slot: 'beans', mode: 'stock', promptOrQuery: 'roasted coffee beans macro', aspectRatio: '4:3' },
        { slot: 'cup', mode: 'generate', promptOrQuery: 'ceramic cup espresso', aspectRatio: '1:1' },
        { slot: 'extra_should_cap', mode: 'generate', promptOrQuery: 'extra 4th image', aspectRatio: '1:1' },
      ],
    }),
    '```',
  ].join('\n');

  const parsed = parseDesignInspirationBrief(structuredText);
  assert.ok(parsed.brief);
  assert.equal(parsed.brief.archetype, 'editorial');
  assert.equal(parsed.brief.themeMode, 'light');
  assert.deepEqual(parsed.brief.uiKitComponents, ['button', 'card', 'tabs']);
  assert.equal(parsed.brief.mediaPlan.length, 3);
  assert.equal(parsed.brief.mediaPlan[0].slot, 'hero');
});

test('preExecuteDesignMediaPlan skips instantly when unconfigured and parallel-persists assets when configured', async () => {
  const budget = new MediaRunBudget(MAX_MEDIA_IMAGES_PER_RUN);
  const plan = [
    { slot: 'hero', mode: 'generate' as const, promptOrQuery: 'Kyoto wooden tea house', aspectRatio: '16:9' as const },
    { slot: 'detail', mode: 'generate' as const, promptOrQuery: 'Handmade ceramic bowl', aspectRatio: '1:1' as const },
  ];

  // 未配置服务时零延迟返回空数组且不扣配额
  const empty = await preExecuteDesignMediaPlan(db, {
    sessionId,
    ownerId: 'design-tester',
    mediaPlan: plan,
    budget,
  });
  assert.equal(empty.length, 0);
  assert.equal(budget.getUsed(), 0);

  // 配置本地 mock 生图后并发落盘为 /__snap_asset__/...
  imageConfigService.updateConfig(db, {
    enabled: true,
    preset: 'custom',
    providerName: 'Mock Flux',
    baseUrl: `${mockBaseUrl}/v1`,
    model: 'mock-flux',
  });

  const fetched = await preExecuteDesignMediaPlan(db, {
    sessionId,
    ownerId: 'design-tester',
    mediaPlan: plan,
    budget,
  });
  assert.equal(fetched.length, 2);
  assert.equal(budget.getUsed(), 2);
  for (const item of fetched) {
    assert.match(item.virtualUrl, /^\/__snap_asset__\/[a-zA-Z0-9_-]+\/[0-9a-f]{32}\.png$/);
  }
  const block = formatPreFetchedMediaAssetsBlock(fetched);
  assert.match(block, /hero/);
  assert.match(block, /\/__snap_asset__\//);
});
