import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import vm from 'node:vm';

const tempDataDir = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-vite-asset-test-')),
);
process.env.SNAPBUILD_DATA_DIR = tempDataDir;
process.env.SNAPBUILD_SANDBOX_PROVIDER = 'local';

const { initDatabase } = await import('../src/db/index.js');
const {
  createGenerationMessagesAtomic,
  createSession,
  listAttachmentsByMessageIds,
} = await import('../src/db/repositories.js');
const { createApp } = await import('../src/app.js');
const { executeAgentTool } = await import('../src/agent/tools.js');
const { VirtualWorkspace } = await import('../src/agent/virtualWorkspace.js');
const {
  buildAttachmentVirtualAssetUrl,
  collectSessionAttachmentContext,
  uploadAttachmentsBatch,
} = await import('../src/services/attachmentService.js');
const {
  buildPreviewBasePathShimScript,
} = await import('../src/services/sandbox/workspaceTemplates.js');
const {
  workspaceSandboxManager,
} = await import('../src/services/sandbox/workspaceSandboxManager.js');
const {
  inspectLivePreviewUrl,
  runBrowserSessionManager,
} = await import('../src/services/sandbox/liveBrowserInspector.js');
const {
  findHeadlessChromePath,
} = await import('../src/services/renderCriticService.js');

// 合法 1x1 红色 PNG 二进制（用于真机 Chrome naturalWidth > 0 校验）
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let db: DatabaseSync;

before(() => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
});

after(async () => {
  await runBrowserSessionManager.closeSession('run-inspect-media-preview').catch(() => {});
  await workspaceSandboxManager.stopAll().catch(() => {});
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

test('buildPreviewBasePathShimScript 将 /__snap_asset__/ 直接改写为 /api/public/assets/ 而不拼接预览前缀', () => {
  const basePath = '/preview/sess-123/abcdef0123456789/';
  const script = buildPreviewBasePathShimScript(basePath);
  assert.ok(script.length > 0);

  const fetchedUrls: string[] = [];
  const imgSrcs: string[] = [];

  class FakeImage {
    private _src = '';
    get src() {
      return this._src;
    }
    set src(val: string) {
      this._src = val;
      imgSrcs.push(val);
    }
  }
  class FakeElement {
    tagName = 'IMG';
    attrs: Record<string, string> = {};
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    }
  }
  class FakeXhr {
    openedUrl = '';
    open(_m: string, u: string) {
      this.openedUrl = u;
    }
  }

  const sandboxWindow: Record<string, unknown> = {
    location: { origin: 'https://snapbuild.rpy99.top', href: `https://snapbuild.rpy99.top${basePath}` },
    fetch: (input: string) => {
      fetchedUrls.push(input);
      return Promise.resolve(null);
    },
    HTMLImageElement: FakeImage,
    HTMLAudioElement: class {},
    HTMLVideoElement: class {},
    HTMLSourceElement: class {},
    Audio: class {
      constructor(public src: string) {}
    },
    EventSource: class {
      constructor(public url: string) {}
    },
  };
  sandboxWindow.window = sandboxWindow;
  const ctx = vm.createContext({
    ...sandboxWindow,
    Element: FakeElement,
    XMLHttpRequest: FakeXhr,
    URL,
  });

  vm.runInContext(script, ctx);

  const img = new FakeImage();
  img.src = '/__snap_asset__/fa5db9de-1111/d04adb630123456789abcdef01234567.jpg';
  img.src = '/preview/sess-123/abcdef0123456789/__snap_asset__/fa5db9de-1111/d04adb630123456789abcdef01234567.jpg';
  img.src = '/assets/hero.jpg';

  const el = new FakeElement();
  el.setAttribute('src', '/__snap_asset__/fa5db9de-2222/a04adb630123456789abcdef01234567.png');

  (sandboxWindow.fetch as (u: string) => void)('/__snap_asset__/fa5db9de-3333/b04adb630123456789abcdef01234567.webp');
  (sandboxWindow.fetch as (u: string) => void)('/api/spin');

  assert.deepEqual(imgSrcs, [
    '/api/public/assets/fa5db9de-1111/d04adb630123456789abcdef01234567.jpg',
    '/api/public/assets/fa5db9de-1111/d04adb630123456789abcdef01234567.jpg',
    '/preview/sess-123/abcdef0123456789/assets/hero.jpg',
  ]);
  assert.equal(
    el.attrs.src,
    '/api/public/assets/fa5db9de-2222/a04adb630123456789abcdef01234567.png',
  );
  assert.deepEqual(fetchedUrls, [
    '/api/public/assets/fa5db9de-3333/b04adb630123456789abcdef01234567.webp',
    '/preview/sess-123/abcdef0123456789/api/spin',
  ]);
});

test('Vite 实时模式全链路：/__snap_asset__/ 在反代、根路径、旧缓存前缀、占位图与无头 Chrome 直连下全部 200 返回真实图片', async () => {
  const uploaded = uploadAttachmentsBatch(db, {
    ownerId: 'slot-owner',
    files: [
      {
        name: 'gold-seven.png',
        mimeType: 'image/png',
        buffer: VALID_1X1_PNG,
      },
    ],
  });
  assert.equal(uploaded.attachments.length, 1);
  const att = uploaded.attachments[0];
  const virtualUrl = buildAttachmentVirtualAssetUrl({ id: att.id, mimeType: 'image/png' });
  const publicApiUrl = virtualUrl.replace('/__snap_asset__/', '/api/public/assets/');
  assert.match(virtualUrl, /^\/__snap_asset__\/[^/]+\/[0-9a-f]{32}\.png$/);

  const sessionId = 'test-slot-snap-asset-e2e';
  const files = new Map<string, string>([
    [
      'src/App.tsx',
      `export default function App() {
  return (
    <main style={{ minHeight: '100vh', background: '#0b0c10', color: '#f5f0e1', padding: 32 }}>
      <h1>黑金转轴</h1>
      <img id="snap-img" src="${virtualUrl}" alt="金七" width={64} height={64} />
      <img id="placeholder-img" src="/placeholder.svg?width=320&height=180&query=gold-reel" alt="占位图" width={320} height={180} />
      <div id="css-bg" style={{ width: 64, height: 64, backgroundImage: "url('${virtualUrl}')" }} />
    </main>
  );
}
`,
    ],
  ]);

  const app = createApp();
  let hostServer: http.Server | null = null;

  try {
    const live = await workspaceSandboxManager.ensureLivePreview({
      db,
      sessionId,
      ownerId: 'slot-owner',
      filesOverride: files,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
    });
    assert.equal(live.status, 'running', `sandbox start failed: ${live.errorMessage}`);
    assert.ok(live.previewUrl && live.internalPreviewUrl);

    // 1. 确认 syncWorkspaceFromFiles 已将引用到的 /__snap_asset__/ 物化至 public/__snap_asset__/
    const relAfterPrefix = virtualUrl.slice('/__snap_asset__/'.length);
    const materializedPath = path.join(
      workspaceSandboxManager.getSessionWorkDir(sessionId),
      'public',
      '__snap_asset__',
      ...relAfterPrefix.split('/'),
    );
    assert.equal(fs.existsSync(materializedPath), true, '应物化图片到工作区 public/__snap_asset__/');
    assert.deepEqual(fs.readFileSync(materializedPath), VALID_1X1_PNG);

    // 启动真实 Hono 宿主 HTTP 服务（模拟完整生产路由：/api/public/assets/*、/__snap_asset__/*、/placeholder.svg、/preview/*）
    hostServer = http.createServer(async (req, res) => {
      const host = req.headers.host || '127.0.0.1';
      const url = `http://${host}${req.url || '/'}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
      }
      const honoRes = await app.fetch(new Request(url, { method: req.method || 'GET', headers }));
      res.statusCode = honoRes.status;
      honoRes.headers.forEach((v, k) => res.setHeader(k, v));
      res.end(Buffer.from(await honoRes.arrayBuffer()));
    });
    await new Promise<void>((resolve) => hostServer!.listen(0, '127.0.0.1', resolve));
    const hostPort = (hostServer.address() as net.AddressInfo).port;
    const hostOrigin = `http://127.0.0.1:${hostPort}`;
    const basePrefix = live.previewUrl.replace(/\/+$/, '');

    const previewPageRes = await fetch(`${hostOrigin}${live.previewUrl}`);
    const previewPageBody = await previewPageRes.text();
    assert.equal(
      previewPageRes.status,
      200,
      `preview page returned ${previewPageRes.status}: ${previewPageBody.slice(0, 400)}`,
    );

    // 2. 验证 4 条直接 HTTP 路径全部返回真实二进制图片 / SVG，绝不返回 HTML
    const apiRes = await fetch(`${hostOrigin}${publicApiUrl}`);
    assert.equal(apiRes.status, 200);
    assert.equal(apiRes.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await apiRes.arrayBuffer()), VALID_1X1_PNG);

    const rootVirtualRes = await fetch(`${hostOrigin}${virtualUrl}`);
    assert.equal(rootVirtualRes.status, 200);
    assert.equal(rootVirtualRes.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await rootVirtualRes.arrayBuffer()), VALID_1X1_PNG);

    // 模拟旧工作区缓存 vite.config.ts 拼出 /preview/<sid>/<tok>/__snap_asset__/... 的请求
    const prefixedVirtualRes = await fetch(`${hostOrigin}${basePrefix}${virtualUrl}`);
    assert.equal(prefixedVirtualRes.status, 200);
    assert.equal(prefixedVirtualRes.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await prefixedVirtualRes.arrayBuffer()), VALID_1X1_PNG);

    // 非法签名不得返回 200 SPA index.html
    const badPrefixedRes = await fetch(`${hostOrigin}${basePrefix}/__snap_asset__/${att.id}/00000000000000000000000000000000.png`);
    assert.equal(badPrefixedRes.status, 403);
    assert.notEqual(badPrefixedRes.headers.get('content-type'), 'text/html; charset=utf-8');

    // /placeholder.svg 在根路径和 /preview/ 前缀下均返回合法 SVG
    for (const phUrl of [
      `${hostOrigin}/placeholder.svg?width=320&height=180&query=gold`,
      `${hostOrigin}${basePrefix}/placeholder.svg?width=320&height=180&query=gold`,
    ]) {
      const phRes = await fetch(phUrl);
      assert.equal(phRes.status, 200);
      assert.match(phRes.headers.get('content-type') ?? '', /image\/svg\+xml/);
      assert.match(await phRes.text(), /<svg /);
    }

    // 3. 真机无头 Chrome 双向验证：
    //    (A) 通过生产同源反代 URL（用户浏览器真实路径）
    //    (B) 通过直连 Vite 端口 internalPreviewUrl（Agent inspect_preview 真实路径）
    const chromePath = findHeadlessChromePath();
    if (chromePath) {
      const viaProxy = await inspectLivePreviewUrl({
        baseUrl: `${hostOrigin}${live.previewUrl}`,
        includeTablet: false,
        includeMobile: false,
        chromePath,
      });
      assert.equal(viaProxy.skipped, false);
      assert.equal(viaProxy.desktop?.brokenImages.length, 0, `反代预览仍存在破图: ${JSON.stringify(viaProxy.desktop?.brokenImages)}`);
      assert.equal(viaProxy.desktop?.networkErrors.length, 0, `反代预览存在网络错误: ${JSON.stringify(viaProxy.desktop?.networkErrors)}`);
      assert.equal(viaProxy.desktop?.consoleErrors.length, 0);

      const viaDirectVite = await inspectLivePreviewUrl({
        baseUrl: live.internalPreviewUrl,
        includeTablet: false,
        includeMobile: false,
        chromePath,
      });
      assert.equal(viaDirectVite.skipped, false);
      assert.equal(
        viaDirectVite.desktop?.brokenImages.filter((b) => b.src.includes('snap_asset') || b.src.includes('public/assets')).length,
        0,
        `直连 Vite 预览（inspect_preview）仍存在 __snap_asset__ 破图: ${JSON.stringify(viaDirectVite.desktop?.brokenImages)}`,
      );

      // 4. 验证 inspect_preview 工具将实拍截图持久化为 stepMediaPreviews（供对话轨迹直展），
      //    且同时隔离于用户素材池与消息附件托盘，不会误注入模型素材列表
      const inspectSession = createSession(db, {
        title: 'Inspect 截图直展测试',
        frontendStack: 'react-ts',
        backendStack: 'none',
        ownerId: 'slot-owner',
      });
      const { assistantMessage } = createGenerationMessagesAtomic(db, {
        sessionId: inspectSession.id,
        userPrompt: '检查预览画面',
        baseVersionId: null,
        frontendStack: 'react-ts',
        backendStack: 'none',
        providerId: 'openai-compatible',
        modelName: 'test-model',
        runId: 'run-inspect-media-preview',
        mode: 'agent',
        activeSkills: [],
        attachmentIds: [],
        ownerId: 'slot-owner',
      });
      const ws = new VirtualWorkspace(
        Array.from(files.entries()).map(([p, content]) => ({ path: p, content })),
      );
      const inspectRes = await executeAgentTool(
        {
          id: 'call_inspect_audit_1',
          name: 'inspect_preview',
          arguments: { mode: 'audit', include_tablet: true, include_mobile: true },
        },
        {
          db,
          workspace: ws,
          frontendStack: 'react-ts',
          backendStack: 'none',
          runId: 'run-inspect-media-preview',
          sessionId: inspectSession.id,
          messageId: assistantMessage.id,
          ownerId: 'slot-owner',
          executionSupportsVision: true,
        },
      );
      assert.equal(inspectRes.ok, true);
      assert.equal(
        inspectRes.stepMediaPreviews?.length,
        3,
        `inspect_preview 应持久化 3 张多视口实拍截图到 stepMediaPreviews（实际：${inspectRes.stepMediaPreviews?.length}）`,
      );
      assert.deepEqual(
        [...(inspectRes.stepMediaPreviews?.map((m) => m.alt) ?? [])].sort(),
        ['平板端', '桌面端', '移动端'],
      );
      for (const shot of inspectRes.stepMediaPreviews ?? []) {
        assert.match(shot.url, /^\/api\/public\/assets\/[^/]+\/[0-9a-f]{32}\.jpg$/);
        const shotHttpRes = await fetch(`${hostOrigin}${shot.url}`);
        assert.equal(shotHttpRes.status, 200, `截图 URL ${shot.url} 应返回 200`);
        assert.equal(shotHttpRes.headers.get('content-type'), 'image/jpeg');
        const bytes = Buffer.from(await shotHttpRes.arrayBuffer());
        assert.ok(bytes.byteLength > 500, '截图二进制应为真实 JPEG');
      }

      const attachedByMsg = listAttachmentsByMessageIds(db, [assistantMessage.id]);
      assert.equal(
        attachedByMsg.get(assistantMessage.id)?.length ?? 0,
        0,
        'inspect_preview 调试截图不得重复出现在消息附件托盘中',
      );
      const sessionCtx = collectSessionAttachmentContext(db, inspectSession.id, {
        attachmentIds: [],
        records: [],
        images: [],
        textFiles: [],
      });
      assert.equal(
        sessionCtx.imageAssets.length,
        0,
        'inspect_preview 调试截图不得混入会话业务图片素材池',
      );
      await runBrowserSessionManager.closeSession('run-inspect-media-preview').catch(() => {});
      await workspaceSandboxManager.stopSession(inspectSession.id);
      fs.rmSync(workspaceSandboxManager.getSessionWorkDir(inspectSession.id), {
        recursive: true,
        force: true,
      });
    }
  } finally {
    await runBrowserSessionManager.closeSession('run-inspect-media-preview').catch(() => {});
    if (hostServer) {
      hostServer.closeAllConnections?.();
      await new Promise<void>((resolve) => hostServer!.close(() => resolve()));
    }
    await workspaceSandboxManager.stopAll().catch(() => {});
    try {
      fs.rmSync(workspaceSandboxManager.getSessionWorkDir(sessionId), { recursive: true, force: true });
    } catch {
      // ignore Windows transient handle
    }
  }
});
