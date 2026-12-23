import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

// 在导入 db / attachmentService 之前隔离数据目录，避免污染本地工作区 data/
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-media-test-'));
process.env.SNAPBUILD_DATA_DIR = tempDataDir;

// 合法 1x1 PNG 字节序列（通过魔数与尺寸解析）
const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=',
  'base64',
);

const { initDatabase } = await import('../src/db/index.ts');
const { createSession } = await import('../src/db/repositories.ts');
const { imageConfigService } = await import('../src/services/imageConfigService.ts');
const {
  MAX_MEDIA_IMAGES_PER_RUN,
  MediaRunBudget,
  generateImageAsset,
  searchStockImages,
  testMediaServiceConnection,
} = await import('../src/services/mediaAssetService.ts');
const { executeAgentTool } = await import('../src/agent/tools.ts');
const { VirtualWorkspace } = await import('../src/agent/virtualWorkspace.ts');

let db: DatabaseSync;
let sessionId: string;
let mockServer: http.Server;
let mockBaseUrl = '';
const capturedImageRequests: Array<{ model?: string; response_format?: string; prompt?: string }> = [];

before(async () => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
  const session = createSession(db, {
    title: 'Media Asset Test Session',
    frontendStack: 'react-ts',
    backendStack: 'none',
    ownerId: 'test-owner',
  });
  sessionId = session.id;

  mockServer = http.createServer((req, res) => {
    const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (pathname === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-flux' }] }));
      return;
    }

    if (pathname === '/v1/images/generations' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as {
          prompt?: string;
          model?: string;
          response_format?: string;
        };
        capturedImageRequests.push({
          model: parsed.model,
          response_format: parsed.response_format,
          prompt: parsed.prompt,
        });
        const prompt = parsed.prompt ?? '';
        if (prompt.includes('REJECT_RESPONSE_FORMAT') && parsed.response_format) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: { message: "Unknown parameter: 'response_format'." },
            }),
          );
          return;
        }
        if (prompt.includes('RETURN_BROKEN_URL')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ url: `${mockBaseUrl}/assets/broken.png` }] }));
          return;
        }
        if (prompt.includes('RETURN_URL')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ url: `${mockBaseUrl}/assets/good.png` }] }));
          return;
        }
        if (prompt.includes('RETURN_BAD_BYTES')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [{ b64_json: Buffer.from('<html>not-an-image</html>').toString('base64') }],
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ b64_json: VALID_PNG_BYTES.toString('base64') }] }));
      });
      return;
    }

    if (pathname === '/assets/broken.png' && req.method === 'GET') {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('bad gateway');
      return;
    }

    if (pathname === '/assets/good.png' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(VALID_PNG_BYTES);
      return;
    }

    if (pathname === '/unsplash/search/photos' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          results: [
            {
              urls: { regular: `${mockBaseUrl}/assets/good.png` },
              alt_description: 'Minimal studio desk',
              user: { name: 'Snap Tester' },
            },
            {
              urls: { regular: `${mockBaseUrl}/assets/good.png` },
              alt_description: 'Warm espresso cup',
              user: { name: 'Barista Studio' },
            },
          ],
        }),
      );
      return;
    }

    if (pathname === '/pexels/v1/search' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          photos: [
            {
              src: { large: `${mockBaseUrl}/assets/good.png` },
              alt: 'Architecture concrete wall',
              photographer: 'Pexels Photographer',
            },
          ],
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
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

test('unconfigured image and stock services degrade gracefully with placeholder fallback', async () => {
  const genRes = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'Minimalist Kyoto coffee bar interior',
    aspectRatio: '16:9',
  });
  assert.equal(genRes.ok, false);
  assert.equal(genRes.configured, false);
  assert.ok(genRes.fallbackUrl?.startsWith('/placeholder.svg?height=720&width=1280'));
  assert.ok(genRes.hint && genRes.hint.length > 10);

  const stockRes = await searchStockImages(db, {
    sessionId,
    ownerId: 'test-owner',
    query: 'artisan bakery',
    orientation: 'landscape',
    count: 2,
  });
  assert.equal(stockRes.ok, false);
  assert.equal(stockRes.configured, false);
  assert.deepEqual(stockRes.items, []);
  assert.ok(stockRes.fallbackUrl?.startsWith('/placeholder.svg?'));
});

test('imageConfigService encrypts keys and redacts secrets & baseUrl for non-admins', () => {
  const saved = imageConfigService.updateConfig(db, {
    enabled: true,
    preset: 'custom',
    providerName: 'Mock Local Flux',
    baseUrl: `${mockBaseUrl}/v1`,
    model: 'mock-flux',
    defaultSize: '1536x1024',
    apiKey: 'sk-secret-image-key-123456',
    stockProvider: 'unsplash',
    stockApiKey: 'unsplash-secret-access-key-987654',
  });

  assert.equal(saved.enabled, true);
  assert.equal(saved.isConfigured, true);
  assert.equal(saved.isStockConfigured, true);
  assert.equal(saved.baseUrl, `${mockBaseUrl}/v1`);
  assert.ok(saved.maskedApiKey.length > 0 && !saved.maskedApiKey.includes('123456'));
  assert.ok(saved.maskedStockApiKey.length > 0 && !saved.maskedStockApiKey.includes('987654'));

  const nonAdminView = imageConfigService.getConfigView(db, false);
  assert.equal(nonAdminView.baseUrl, '');
  assert.equal(nonAdminView.maskedApiKey, '');
  assert.equal(nonAdminView.maskedStockApiKey, '');
  assert.equal(nonAdminView.hasApiKey, true);
  assert.equal(nonAdminView.hasStockApiKey, true);
});

test('generateImageAsset persists b64_json & URL images as /__snap_asset__/..., blocks bad magic bytes, and enforces 6-image budget', async () => {
  const budget = new MediaRunBudget(MAX_MEDIA_IMAGES_PER_RUN);

  // 1. b64_json 生成落盘
  const b64Res = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'Editorial studio hero shot',
    aspectRatio: '16:9',
    budget,
  });
  assert.equal(b64Res.ok, true, b64Res.error);
  assert.match(b64Res.virtualUrl ?? '', /^\/__snap_asset__\/[a-zA-Z0-9_-]+\/[0-9a-f]{32}\.png$/);
  assert.equal(b64Res.mimeType, 'image/png');
  assert.equal(budget.getUsed(), 1);

  // 2. URL 返回并安全下载落盘
  const urlRes = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'RETURN_URL ceramic teapot product photo',
    aspectRatio: '1:1',
    budget,
  });
  assert.equal(urlRes.ok, true, urlRes.error);
  assert.match(urlRes.virtualUrl ?? '', /^\/__snap_asset__\/[a-zA-Z0-9_-]+\/[0-9a-f]{32}\.png$/);
  assert.equal(budget.getUsed(), 2);

  // 3. 魔数校验拦截伪装成图片的 HTML 负载，且自动归还预算配额
  const badRes = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'RETURN_BAD_BYTES payload',
    budget,
  });
  assert.equal(badRes.ok, false);
  assert.equal(budget.getUsed(), 2);

  // 4. 填满剩余 4 张配额后，第 7 张触发 budgetExceeded 限流
  for (let i = 0; i < 4; i++) {
    const r = await generateImageAsset(db, {
      sessionId,
      ownerId: 'test-owner',
      prompt: `Card visual ${i + 1}`,
      budget,
    });
    assert.equal(r.ok, true, r.error);
  }
  assert.equal(budget.getUsed(), MAX_MEDIA_IMAGES_PER_RUN);

  const overCap = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'Seventh image should hit budget cap',
    budget,
  });
  assert.equal(overCap.ok, false);
  assert.equal(overCap.budgetExceeded, true);
  assert.ok(overCap.fallbackUrl?.startsWith('/placeholder.svg?'));
});

test('searchStockImages persists Unsplash & Pexels photos and testMediaServiceConnection succeeds on both targets', async () => {
  const budget = new MediaRunBudget(MAX_MEDIA_IMAGES_PER_RUN);

  const unsplashRes = await searchStockImages(db, {
    sessionId,
    ownerId: 'test-owner',
    query: 'minimal workspace',
    orientation: 'landscape',
    count: 2,
    budget,
    testOverrides: {
      unsplashBaseUrl: `${mockBaseUrl}/unsplash`,
      allowLoopbackDownload: true,
    },
  });
  assert.equal(unsplashRes.ok, true, unsplashRes.error);
  assert.equal(unsplashRes.provider, 'unsplash');
  assert.equal(unsplashRes.items.length, 2);
  for (const item of unsplashRes.items) {
    assert.match(item.virtualUrl, /^\/__snap_asset__\/[a-zA-Z0-9_-]+\/[0-9a-f]{32}\.png$/);
  }

  // 切换 Pexels
  imageConfigService.updateConfig(db, {
    stockProvider: 'pexels',
    stockApiKey: 'pexels-secret-key-5555',
  });
  const pexelsRes = await searchStockImages(db, {
    sessionId,
    ownerId: 'test-owner',
    query: 'architecture',
    orientation: 'portrait',
    count: 1,
    budget,
    testOverrides: {
      pexelsBaseUrl: `${mockBaseUrl}/pexels`,
      allowLoopbackDownload: true,
    },
  });
  assert.equal(pexelsRes.ok, true, pexelsRes.error);
  assert.equal(pexelsRes.provider, 'pexels');
  assert.equal(pexelsRes.items.length, 1);

  const testImg = await testMediaServiceConnection(db, { target: 'image' });
  assert.equal(testImg.ok, true, testImg.message);

  const testStock = await testMediaServiceConnection(
    db,
    { target: 'stock' },
    undefined,
    { pexelsBaseUrl: `${mockBaseUrl}/pexels`, allowLoopback: true },
  );
  assert.equal(testStock.ok, true, testStock.message);
});

test('generateImageAsset prefers b64_json, auto-retries on 400 parameter rejection, skips for gpt-image-1, and records failure summary in agent tool', async () => {
  // 1) 自定义中转模型默认发送 response_format: 'b64_json'
  capturedImageRequests.length = 0;
  imageConfigService.updateConfig(db, {
    enabled: true,
    preset: 'custom',
    baseUrl: `${mockBaseUrl}/v1`,
    model: 'grok-imagine-image-2.0',
    apiKey: 'sk-secret-image-key-123456',
  });
  const okRes = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'Festival stage lights dusk photo',
    aspectRatio: '4:3',
  });
  assert.equal(okRes.ok, true, okRes.error);
  assert.equal(capturedImageRequests.length, 1);
  assert.equal(capturedImageRequests[0]?.response_format, 'b64_json');

  // 2) 若上游返回 HTTP 400 拒绝 response_format，自动去掉该参数重试一次并成功
  capturedImageRequests.length = 0;
  const retryRes = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'REJECT_RESPONSE_FORMAT fallback check',
    aspectRatio: '1:1',
  });
  assert.equal(retryRes.ok, true, retryRes.error);
  assert.equal(capturedImageRequests.length, 2);
  assert.equal(capturedImageRequests[0]?.response_format, 'b64_json');
  assert.equal(capturedImageRequests[1]?.response_format, undefined);

  // 3) gpt-image-1 直接跳过 response_format（单次请求即成功）
  capturedImageRequests.length = 0;
  imageConfigService.updateConfig(db, {
    preset: 'openai',
    baseUrl: `${mockBaseUrl}/v1`,
    model: 'gpt-image-1',
  });
  const gptImgRes = await generateImageAsset(db, {
    sessionId,
    ownerId: 'test-owner',
    prompt: 'Minimal ceramic mug on warm oak desk',
  });
  assert.equal(gptImgRes.ok, true, gptImgRes.error);
  assert.equal(capturedImageRequests.length, 1);
  assert.equal(capturedImageRequests[0]?.response_format, undefined);

  // 4) 第二步下载图片失败时，Agent 工具 summary 明确记录失败阶段与主机名，不再丢失根因
  const workspace = new VirtualWorkspace();
  const toolRes = await executeAgentTool(
    {
      id: 'call-broken-img',
      name: 'generate_image',
      arguments: {
        prompt: 'RETURN_BROKEN_URL stage download error check',
        aspect_ratio: '16:9',
      },
    },
    {
      db,
      workspace,
      frontendStack: 'react-ts',
      backendStack: 'none',
      sessionId,
      ownerId: 'test-owner',
      mediaBudget: new MediaRunBudget(MAX_MEDIA_IMAGES_PER_RUN),
    },
  );
  assert.equal(toolRes.ok, true);
  assert.match(toolRes.summary, /下载结果图片失败/);
  assert.match(toolRes.summary, /127\.0\.0\.1/);
  assert.match(toolRes.summary, /502/);
});
