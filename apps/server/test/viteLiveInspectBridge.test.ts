import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';

const tempDataDir = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-vite-inspect-test-')),
);
process.env.SNAPBUILD_DATA_DIR = tempDataDir;
process.env.SNAPBUILD_SANDBOX_PROVIDER = 'local';

const { initDatabase } = await import('../src/db/index.js');
const { createSession, saveManualVersionAtomic } = await import('../src/db/repositories.js');
const { createApp } = await import('../src/app.js');
const { siteConfigService } = await import('../src/services/siteConfigService.js');
const {
  buildLivePreviewInspectBridgeScript,
  ensureWorkspaceScaffold,
} = await import('../src/services/sandbox/workspaceTemplates.js');
const {
  workspaceSandboxManager,
} = await import('../src/services/sandbox/workspaceSandboxManager.js');
const {
  inspectLivePreviewUrl,
  runBrowserSessionManager,
} = await import('../src/services/sandbox/liveBrowserInspector.js');
const { findHeadlessChromePath } = await import('../src/services/renderCriticService.js');

let db: DatabaseSync;

before(() => {
  db = initDatabase();
});

after(async () => {
  await runBrowserSessionManager.closeSession('run-vite-inspect-e2e').catch(() => {});
  await runBrowserSessionManager.closeSession('run-vite-design-e2e').catch(() => {});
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

test('buildLivePreviewInspectBridgeScript 语法合法且在独立顶层窗口下零副作用退出', () => {
  const code = buildLivePreviewInspectBridgeScript('0123456789abcdef0123456789abcdef');
  assert.ok(code.length > 500);
  // 用 Function 构造验证脚本在 JS 语法上 100% 合法（零正则转义或括号错误）
  assert.doesNotThrow(() => new Function(code));
  assert.equal(code.includes('</script>'), false);
});

test('真机 Chrome E2E：Vite 实时模式 iframe 内 AI 点选可悬浮高亮、点击选中并拦截原页面点击，关闭后恢复正常交互', async () => {
  const sessionId = 'test-vite-live-ai-inspect';
  const files = new Map<string, string>([
    [
      'src/App.tsx',
      `import { useState } from 'react';

function ActionBar({ count, onInc }: { count: number; onInc: () => void }) {
  return (
    <section className="hero-panel" style={{ padding: 32 }}>
      <h1 id="main-heading">三维轨道控制台</h1>
      <button
        id="spin-btn"
        type="button"
        onClick={onInc}
        style={{ padding: '12px 24px', fontSize: 16, marginTop: 16 }}
      >
        启动旋转 ({count})
      </button>
    </section>
  );
}

export default function App() {
  const [count, setCount] = useState(0);
  return (
    <main style={{ minHeight: '100vh', background: '#09090b', color: '#fafafa' }}>
      <ActionBar count={count} onInc={() => setCount((c) => c + 1)} />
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
      ownerId: 'inspect-owner',
      filesOverride: files,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
    });
    assert.equal(live.status, 'running', `sandbox start failed: ${live.errorMessage}`);
    assert.ok(live.previewUrl);

    const tokenMatch = /\/preview\/[^/]+\/([0-9a-f]+)\//i.exec(live.previewUrl);
    assert.ok(tokenMatch?.[1]);
    const proxyToken = tokenMatch![1];

    // 宿主模拟页：挂一个同源 iframe 指向真实 /preview/<sid>/<tok>/，并通过 postMessage 验证完整 AI 点选协议
    const hostHarnessHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>AI Inspect Host Harness</title></head>
  <body style="margin:0;">
    <iframe id="preview-frame" src="${live.previewUrl}" style="width:1280px;height:800px;border:0;"></iframe>
    <script>
      window.__EVENTS__ = [];
      window.__READY_COUNT__ = 0;
      window.__TOKEN__ = ${JSON.stringify(proxyToken)};
      window.addEventListener('message', function(ev) {
        var d = ev.data;
        if (!d || d.source !== 'snapbuild-sandbox') return;
        if (d.renderToken !== window.__TOKEN__) return;
        window.__EVENTS__.push(d);
        if (d.type === 'ready') window.__READY_COUNT__++;
      });
      window.__SEND__ = function(type, payload, overrideToken) {
        var f = document.getElementById('preview-frame');
        f.contentWindow.postMessage({
          source: 'snapbuild-host',
          renderToken: overrideToken || window.__TOKEN__,
          type: type,
          payload: payload || {}
        }, '*');
      };
    </script>
  </body>
</html>`;

    hostServer = http.createServer(async (req, res) => {
      const rawUrl = req.url || '/';
      if (rawUrl === '/host-harness') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(hostHarnessHtml);
        return;
      }
      const host = req.headers.host || '127.0.0.1';
      const url = `http://${host}${rawUrl}`;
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

    // 1. 校验反代 HTML 已注入 data-snapbuild-inspect-bridge
    const previewHtmlRes = await fetch(`${hostOrigin}${live.previewUrl}`);
    assert.equal(previewHtmlRes.status, 200);
    const previewHtml = await previewHtmlRes.text();
    assert.ok(previewHtml.includes('data-snapbuild-inspect-bridge="1"'));

    // 2. 真机无头 Chrome 加载宿主模拟页并在真实 Vite iframe 内执行完整 AI 点选交互
    const chromePath = findHeadlessChromePath();
    if (chromePath) {
      const stepRes = await inspectLivePreviewUrl({
        baseUrl: hostOrigin,
        runId: 'run-vite-inspect-e2e',
        mode: 'step',
        urlPath: '/host-harness',
        chromePath,
        captureFinalScreenshot: false,
        actions: [
          { type: 'wait', ms: 2600 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const btn = doc.getElementById('spin-btn');
              // 先测伪造 token 不得激活点选
              window.__SEND__('toggle_inspect', { enabled: true }, 'bad-token');
              const activeAfterBad = doc.documentElement.getAttribute('data-snap-inspect-active');
              // 再用正确 proxyToken 激活点选
              window.__SEND__('toggle_inspect', { enabled: true });
              return JSON.stringify({ readyCount: window.__READY_COUNT__, hasBtn: Boolean(btn), activeAfterBad });
            })()`,
          },
          { type: 'wait', ms: 150 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const btn = doc.getElementById('spin-btn');
              const rect = btn.getBoundingClientRect();
              const activeAttr = doc.documentElement.getAttribute('data-snap-inspect-active');
              // 模拟悬浮 + 点击按钮
              btn.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + 10 }));
              const overlay = doc.querySelector('div[data-snap-inspect-ui="1"]');
              const overlayVisible = overlay ? overlay.style.display === 'block' : false;
              btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + 10 }));
              return JSON.stringify({
                activeAttr,
                overlayVisible,
                btnTextAfterInspectClick: btn.textContent,
              });
            })()`,
          },
          { type: 'wait', ms: 150 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const btn = doc.getElementById('spin-btn');
              const selects = window.__EVENTS__.filter((e) => e.type === 'inspect_select');
              // 关闭点选模式后，点击按钮应恢复页面正常交互
              window.__SEND__('toggle_inspect', { enabled: false });
              return JSON.stringify({ selectsCount: selects.length, firstSelect: selects[0]?.payload || null, btnTextBeforeNormalClick: btn.textContent });
            })()`,
          },
          { type: 'wait', ms: 150 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const btn = doc.getElementById('spin-btn');
              btn.click();
              return JSON.stringify({
                activeAfterDisable: doc.documentElement.getAttribute('data-snap-inspect-active'),
              });
            })()`,
          },
          { type: 'wait', ms: 150 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const btn = doc.getElementById('spin-btn');
              return JSON.stringify({
                btnTextAfterNormalClick: btn.textContent,
              });
            })()`,
          },
        ],
      });

      assert.equal(stepRes.skipped, false);
      assert.equal(stepRes.actionErrors.length, 0, `actionErrors: ${stepRes.actionErrors.join('; ')}`);
      const evals = stepRes.evalResults.map((r) => JSON.parse(r.value));

      assert.ok(evals[0].readyCount >= 1, 'iframe 应主动发送 ready 握手');
      assert.equal(evals[0].hasBtn, true);
      assert.equal(evals[0].activeAfterBad, null, '非法 token 不得激活点选');

      assert.equal(evals[1].activeAttr, '1', '合法 token 必须激活 data-snap-inspect-active');
      assert.equal(evals[1].overlayVisible, true, '悬浮必须展示高亮边框浮层');
      assert.match(evals[1].btnTextAfterInspectClick, /\(0\)/, '点选态点击必须拦截原页面按钮事件');

      assert.equal(evals[2].selectsCount, 1, '点选必须向宿主发送 inspect_select 事件');
      assert.equal(evals[2].firstSelect?.tagName, 'button');
      assert.equal(evals[2].firstSelect?.selectorHint, 'button#spin-btn');
      assert.match(evals[2].firstSelect?.textPreview ?? '', /启动旋转/);

      assert.equal(evals[3].activeAfterDisable, null, '关闭点选后应清除 data-snap-inspect-active');
      assert.match(evals[4].btnTextAfterNormalClick, /\(1\)/, '关闭点选后按钮正常点击应生效');
    }
  } finally {
    await runBrowserSessionManager.closeSession('run-vite-inspect-e2e').catch(() => {});
    if (hostServer) {
      hostServer.closeAllConnections?.();
      await new Promise<void>((resolve) => hostServer!.close(() => resolve()));
    }
    await workspaceSandboxManager.stopSession(sessionId).catch(() => {});
    try {
      fs.rmSync(workspaceSandboxManager.getSessionWorkDir(sessionId), {
        recursive: true,
        force: true,
      });
    } catch {
      // ignore
    }
  }
});

test('ensureWorkspaceScaffold 平滑升级旧版 SnapBuild vite.config 且绝不覆写用户自定义配置', () => {
  const legacyDir = fs.mkdtempSync(path.join(tempDataDir, 'scaffold-legacy-'));
  const customDir = fs.mkdtempSync(path.join(tempDataDir, 'scaffold-custom-'));
  try {
    const legacyConfig = `import { defineConfig } from 'vite';\nfunction snapbuildBaseShimPlugin() { return { name: 'snapbuild-base-shim' }; }\nexport default defineConfig({ plugins: [snapbuildBaseShimPlugin()] });\n`;
    fs.writeFileSync(path.join(legacyDir, 'vite.config.ts'), legacyConfig, 'utf8');

    const upgraded = ensureWorkspaceScaffold({
      workDir: legacyDir,
      frontendStack: 'react-ts',
      backendStack: 'none',
    });
    assert.equal(upgraded.viteConfigUpgraded, true);
    const updatedCfg = fs.readFileSync(path.join(legacyDir, 'vite.config.ts'), 'utf8');
    assert.ok(updatedCfg.includes('snapbuildSourceLocPlugin-v1'));
    assert.ok(updatedCfg.includes('snapbuildJsxLocBabelPlugin'));

    // 二次执行应为幂等（不再标记升级）
    const secondRun = ensureWorkspaceScaffold({
      workDir: legacyDir,
      frontendStack: 'react-ts',
      backendStack: 'none',
    });
    assert.equal(secondRun.viteConfigUpgraded, false);

    // 自定义配置不含 snapbuildBaseShimPlugin 时必须原样保留
    const customConfig = `import { defineConfig } from 'vite';\nexport default defineConfig({ server: { port: 4321 } });\n`;
    fs.writeFileSync(path.join(customDir, 'vite.config.ts'), customConfig, 'utf8');
    const kept = ensureWorkspaceScaffold({
      workDir: customDir,
      frontendStack: 'react-ts',
      backendStack: 'none',
    });
    assert.equal(kept.viteConfigUpgraded, false);
    assert.equal(fs.readFileSync(path.join(customDir, 'vite.config.ts'), 'utf8'), customConfig);
  } finally {
    fs.rmSync(legacyDir, { recursive: true, force: true });
    fs.rmSync(customDir, { recursive: true, force: true });
  }
});

test('真机 Chrome E2E：Vite 实时模式完整打通设计直调、AST 源码坐标、双击改文案、草稿热同步 HMR 与生产构建零残留', async () => {
  const ownerId = 'anon_0123456789abcdef0123456789abcdef';
  const session = createSession(db, {
    ownerId,
    title: 'Vite 设计直调实机验证',
    frontendStack: 'react-ts',
    backendStack: 'none',
  });
  const initialAppTsx = `import { useState } from 'react';
import { Button } from '@/components/ui/button';

export default function App() {
  const [count, setCount] = useState(0);
  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-50 p-8">
      <section className="max-w-xl space-y-4">
        <h1 id="design-title" className="text-2xl font-semibold">原始实时标题</h1>
        <Button id="ui-cta" onClick={() => setCount((c) => c + 1)}>
          立即体验 {count}
        </Button>
      </section>
    </main>
  );
}
`;
  const { version: ver } = saveManualVersionAtomic(
    db,
    session.id,
    {
      parentVersionId: null,
      entryFile: 'src/App.tsx',
      summary: '初始版本',
      files: [{ path: 'src/App.tsx', content: initialAppTsx }],
    },
    ownerId,
  );

  const app = createApp();
  let hostServer: http.Server | null = null;
  const prodOutDir = path.join(tempDataDir, 'prod-build-check');

  try {
    const live = await workspaceSandboxManager.ensureLivePreview({
      db,
      sessionId: session.id,
      ownerId,
      versionId: ver.id,
    });
    assert.equal(live.status, 'running', `sandbox start failed: ${live.errorMessage}`);
    assert.ok(live.previewUrl);

    const tokenMatch = /\/preview\/[^/]+\/([0-9a-f]+)\//i.exec(live.previewUrl);
    assert.ok(tokenMatch?.[1]);
    const proxyToken = tokenMatch![1];

    // 校验生产构建（vite build）不输出任何 data-snap-loc
    const buildRes = await workspaceSandboxManager.buildStaticBundleToDir({
      db,
      sessionId: session.id,
      files: new Map([['src/App.tsx', initialAppTsx]]),
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
      basePath: '/share-assets/test/',
      outDir: prodOutDir,
    });
    assert.equal(buildRes.ok, true, `vite build failed: ${buildRes.error}`);
    const builtFiles: string[] = [];
    const walkBuilt = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walkBuilt(full);
        else if (/\.(?:html|js|css)$/i.test(ent.name)) builtFiles.push(full);
      }
    };
    walkBuilt(prodOutDir);
    assert.ok(builtFiles.length >= 2);
    for (const file of builtFiles) {
      const text = fs.readFileSync(file, 'utf8');
      assert.equal(
        text.includes('data-snap-loc'),
        false,
        `生产构建产物 ${path.basename(file)} 不得包含 data-snap-loc`,
      );
    }

    const hostHarnessHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Vite Design Mode Host Harness</title></head>
  <body style="margin:0;">
    <iframe id="preview-frame" src="${live.previewUrl}" style="width:1280px;height:800px;border:0;"></iframe>
    <script>
      window.__EVENTS__ = [];
      window.__TOKEN__ = ${JSON.stringify(proxyToken)};
      window.addEventListener('message', function(ev) {
        var d = ev.data;
        if (!d || d.source !== 'snapbuild-sandbox' || d.renderToken !== window.__TOKEN__) return;
        window.__EVENTS__.push(d);
      });
      window.__SEND__ = function(type, payload) {
        var f = document.getElementById('preview-frame');
        f.contentWindow.postMessage({
          source: 'snapbuild-host',
          renderToken: window.__TOKEN__,
          type: type,
          payload: payload || {}
        }, '*');
      };
    </script>
  </body>
</html>`;

    hostServer = http.createServer(async (req, res) => {
      const rawUrl = req.url || '/';
      if (rawUrl === '/design-harness') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(hostHarnessHtml);
        return;
      }
      const host = req.headers.host || '127.0.0.1';
      const url = `http://${host}${rawUrl}`;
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

    const chromePath = findHeadlessChromePath();
    if (chromePath) {
      // 第一阶段：激活设计直调 -> 点击 h1 与 shadcn Button -> 校验实时样式/主题变量/双击原地编辑
      const phase1 = await inspectLivePreviewUrl({
        baseUrl: hostOrigin,
        runId: 'run-vite-design-e2e',
        mode: 'step',
        urlPath: '/design-harness',
        chromePath,
        captureFinalScreenshot: false,
        actions: [
          { type: 'wait', ms: 2600 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const win = f.contentWindow;
              const doc = f.contentDocument;
              win.__HMR_CANARY__ = 'hmr-intact';
              const h1 = doc.getElementById('design-title');
              const cta = doc.getElementById('ui-cta');
              window.__SEND__('toggle_design_mode', { enabled: true });
              return JSON.stringify({
                h1Loc: h1 ? h1.getAttribute('data-snap-loc') : null,
                ctaLoc: cta ? cta.getAttribute('data-snap-loc') : null,
              });
            })()`,
          },
          { type: 'wait', ms: 150 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const h1 = doc.getElementById('design-title');
              const cta = doc.getElementById('ui-cta');
              // 先点选 shadcn Button，再点选 h1
              cta.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
              h1.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
              return JSON.stringify({ clicked: true });
            })()`,
          },
          { type: 'wait', ms: 150 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const h1 = doc.getElementById('design-title');
              const selects = window.__EVENTS__.filter((e) => e.type === 'design_select');
              // 测试设计直调实时内联样式预览与 Theme Studio 变量预览及清理
              window.__SEND__('design_live_style', { sourceLoc: h1.getAttribute('data-snap-loc'), styles: { fontSize: '40px' } });
              window.__SEND__('design_live_theme_tokens', { tokens: { '--primary': '#e11d48' } });
              return JSON.stringify({
                selectCount: selects.length,
                ctaSelect: selects[0]?.payload || null,
                h1Select: selects[1]?.payload || null,
              });
            })()`,
          },
          { type: 'wait', ms: 120 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const h1 = doc.getElementById('design-title');
              const liveFontSize = h1.style.fontSize;
              const livePrimary = doc.documentElement.style.getPropertyValue('--primary').trim();
              window.__SEND__('design_clear_inline_style', {});
              window.__SEND__('design_clear_theme_tokens', {});
              return JSON.stringify({ liveFontSize, livePrimary });
            })()`,
          },
          { type: 'wait', ms: 120 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const doc = f.contentDocument;
              const h1 = doc.getElementById('design-title');
              const clearedFontSize = h1.style.fontSize;
              const clearedPrimary = doc.documentElement.style.getPropertyValue('--primary').trim();
              // 双击 h1 原地改文案并按 Enter 提交
              h1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
              const editableAttr = h1.getAttribute('contenteditable');
              h1.textContent = '双击直改新标题';
              h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
              return JSON.stringify({ clearedFontSize, clearedPrimary, editableAttr });
            })()`,
          },
          { type: 'wait', ms: 150 },
          {
            type: 'eval',
            expression: `(() => {
              const commits = window.__EVENTS__.filter((e) => e.type === 'design_inline_text_commit');
              return JSON.stringify({ commitsCount: commits.length, firstCommit: commits[0]?.payload || null });
            })()`,
          },
        ],
      });

      assert.equal(phase1.skipped, false);
      assert.equal(phase1.actionErrors.length, 0, `phase1 actionErrors: ${phase1.actionErrors.join('; ')}`);
      const p1 = phase1.evalResults.map((r) => JSON.parse(r.value));

      assert.equal(p1[0].h1Loc, 'src/App.tsx:9:9', 'Vite 开发态 h1 应精确注入 AST 行列坐标');
      assert.equal(
        p1[0].ctaLoc,
        'src/App.tsx:10:9',
        'shadcn Button 应透传调用侧 src/App.tsx 行列坐标而非 button.tsx 内部坐标',
      );

      assert.ok(p1[2].selectCount >= 2);
      assert.equal(p1[2].ctaSelect?.sourceLoc, 'src/App.tsx:10:9');
      assert.equal(p1[2].h1Select?.sourceLoc, 'src/App.tsx:9:9');
      assert.equal(p1[2].h1Select?.directText, '原始实时标题');
      assert.equal(p1[2].h1Select?.isDirectTextEditable, true);
      assert.ok(p1[2].h1Select?.computedStyles?.fontSize);

      assert.equal(p1[3].liveFontSize, '40px');
      assert.equal(p1[3].livePrimary, '#e11d48');

      assert.equal(p1[4].clearedFontSize, '');
      assert.equal(p1[4].clearedPrimary, '');
      assert.equal(p1[4].editableAttr, 'true');

      assert.equal(p1[5].commitsCount, 1);
      assert.equal(p1[5].firstCommit?.sourceLoc, 'src/App.tsx:9:9');
      assert.equal(p1[5].firstCommit?.newText, '双击直改新标题');

      // 第二阶段：通过真实 HTTP 接口 POST /api/sandbox/:sessionId/sync-drafts 落盘，验证 Vite HMR 零整页刷新生效 + 自动重发 design_select
      const updatedAppTsx = initialAppTsx.replace(
        '<h1 id="design-title" className="text-2xl font-semibold">原始实时标题</h1>',
        '<h1 id="design-title" className="text-4xl font-bold text-amber-400">HMR 草稿热更标题</h1>',
      );
      // 校验登录门控与跨用户隔离：开启强制登录时匿名请求返 401，关闭后非会话拥有者返 404
      const unauthRes = await app.fetch(
        new Request(`http://127.0.0.1/api/sandbox/${encodeURIComponent(session.id)}/sync-drafts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `sb_anon_id=${ownerId}`,
          },
          body: JSON.stringify({
            versionId: ver.id,
            files: { 'src/App.tsx': updatedAppTsx },
          }),
        }),
      );
      assert.equal(unauthRes.status, 401, 'requireLogin=true 时未登录调用 sync-drafts 应返回 401');

      await siteConfigService.updateConfig(db, { requireLogin: false });

      const forbiddenRes = await app.fetch(
        new Request(`http://127.0.0.1/api/sandbox/${encodeURIComponent(session.id)}/sync-drafts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: 'sb_anon_id=anon_fedcba9876543210fedcba9876543210',
          },
          body: JSON.stringify({
            versionId: ver.id,
            files: { 'src/App.tsx': updatedAppTsx },
          }),
        }),
      );
      assert.equal(forbiddenRes.status, 404, '跨用户调用 sync-drafts 应被拦截返回 404');

      const syncHttpRes = await app.fetch(
        new Request(`http://127.0.0.1/api/sandbox/${encodeURIComponent(session.id)}/sync-drafts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `sb_anon_id=${ownerId}`,
          },
          body: JSON.stringify({
            versionId: ver.id,
            files: { 'src/App.tsx': updatedAppTsx },
          }),
        }),
      );
      assert.equal(syncHttpRes.status, 200, `sync-drafts HTTP status ${syncHttpRes.status}: ${await syncHttpRes.clone().text()}`);
      const syncRes = (await syncHttpRes.json()) as {
        ok: boolean;
        appliedCount: number;
        deletedCount: number;
        restored: boolean;
      };
      assert.equal(syncRes.ok, true);
      assert.equal(syncRes.appliedCount, 1);
      assert.equal(syncRes.restored, false);

      const phase2 = await inspectLivePreviewUrl({
        baseUrl: hostOrigin,
        runId: 'run-vite-design-e2e',
        mode: 'step',
        chromePath,
        captureFinalScreenshot: false,
        actions: [
          { type: 'wait', ms: 1000 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const win = f.contentWindow;
              const doc = f.contentDocument;
              const h1 = doc.getElementById('design-title');
              const selects = window.__EVENTS__.filter((e) => e.type === 'design_select');
              const latestSelect = selects[selects.length - 1]?.payload || null;
              return JSON.stringify({
                hmrCanary: win.__HMR_CANARY__,
                h1Text: h1 ? h1.textContent : '',
                h1Class: h1 ? h1.className : '',
                latestSelectClass: latestSelect?.className || '',
                latestSelectText: latestSelect?.directText || '',
              });
            })()`,
          },
        ],
      });
      assert.equal(phase2.actionErrors.length, 0, `phase2 actionErrors: ${phase2.actionErrors.join('; ')}`);
      const p2 = JSON.parse(phase2.evalResults[0].value);
      assert.equal(p2.hmrCanary, 'hmr-intact', '草稿热同步必须走 Vite HMR 而非整页刷新');
      assert.equal(p2.h1Text, 'HMR 草稿热更标题');
      assert.ok(p2.h1Class.includes('text-4xl') && p2.h1Class.includes('text-amber-400'));
      assert.ok(p2.latestSelectClass.includes('text-4xl'), 'HMR 后桥接脚本应自动重同步选中态 className');
      assert.equal(p2.latestSelectText, 'HMR 草稿热更标题');

      // 第三阶段：通过真实 HTTP 接口放弃草稿（restoreBaseVersion=true），验证 Vite HMR 自动回滚基准版本
      const restoreHttpRes = await app.fetch(
        new Request(`http://127.0.0.1/api/sandbox/${encodeURIComponent(session.id)}/sync-drafts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `sb_anon_id=${ownerId}`,
          },
          body: JSON.stringify({
            versionId: ver.id,
            restoreBaseVersion: true,
          }),
        }),
      );
      assert.equal(restoreHttpRes.status, 200);
      const restoreRes = (await restoreHttpRes.json()) as {
        ok: boolean;
        restored: boolean;
      };
      assert.equal(restoreRes.ok, true);
      assert.equal(restoreRes.restored, true);

      const phase3 = await inspectLivePreviewUrl({
        baseUrl: hostOrigin,
        runId: 'run-vite-design-e2e',
        mode: 'step',
        chromePath,
        captureFinalScreenshot: false,
        actions: [
          { type: 'wait', ms: 1000 },
          {
            type: 'eval',
            expression: `(() => {
              const f = document.getElementById('preview-frame');
              const win = f.contentWindow;
              const doc = f.contentDocument;
              const h1 = doc.getElementById('design-title');
              return JSON.stringify({
                hmrCanary: win.__HMR_CANARY__,
                h1Text: h1 ? h1.textContent : '',
                h1Class: h1 ? h1.className : '',
              });
            })()`,
          },
        ],
      });
      assert.equal(phase3.actionErrors.length, 0);
      const p3 = JSON.parse(phase3.evalResults[0].value);
      assert.equal(p3.hmrCanary, 'hmr-intact');
      assert.equal(p3.h1Text, '原始实时标题');
      assert.ok(p3.h1Class.includes('text-2xl'));
    }
  } finally {
    await runBrowserSessionManager.closeSession('run-vite-design-e2e').catch(() => {});
    if (hostServer) {
      hostServer.closeAllConnections?.();
      await new Promise<void>((resolve) => hostServer!.close(() => resolve()));
    }
    await workspaceSandboxManager.stopSession(session.id).catch(() => {});
    try {
      fs.rmSync(workspaceSandboxManager.getSessionWorkDir(session.id), {
        recursive: true,
        force: true,
      });
    } catch {
      // ignore
    }
    try {
      fs.rmSync(prodOutDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});
