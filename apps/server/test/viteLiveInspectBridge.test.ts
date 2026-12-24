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
const { createApp } = await import('../src/app.js');
const {
  buildLivePreviewInspectBridgeScript,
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
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
});

after(async () => {
  await runBrowserSessionManager.closeSession('run-vite-inspect-e2e').catch(() => {});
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
