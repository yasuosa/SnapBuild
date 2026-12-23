import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { findHeadlessChromePath } from '../src/services/renderCriticService.ts';
import { compileSandboxHtml } from '../../web/src/components/preview/sandboxCompiler.ts';

async function launchChromeAndRunEval(url: string, evalExpr: string): Promise<unknown> {
  const chromePath = findHeadlessChromePath();
  assert.ok(chromePath, 'headless Chrome not found');

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-nav-chrome-'));
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => reject(new Error(`Chrome startup timeout: ${stderrBuf}`)), 12_000);
      proc.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited early (${code}): ${stderrBuf}`));
      });
    });

    // 获取默认 page target 的 WebSocket URL
    const parsedWs = new URL(wsUrl);
    const listRes = await fetch(`http://127.0.0.1:${parsedWs.port}/json/list`);
    const targets = (await listRes.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Chrome page target not found');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (e) => reject(e), { once: true });
    });

    let nextId = 1;
    const sendCdp = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = nextId++;
        const onMsg = (ev: MessageEvent) => {
          const msg = JSON.parse(String(ev.data)) as {
            id?: number;
            result?: Record<string, unknown>;
            error?: { message?: string };
          };
          if (msg.id !== id) return;
          ws.removeEventListener('message', onMsg);
          if (msg.error) {
            reject(new Error(msg.error.message || `CDP error in ${method}`));
          } else {
            resolve(msg.result ?? {});
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    try {
      await sendCdp('Page.enable');
      await sendCdp('Runtime.enable');
      await sendCdp('Page.navigate', { url });

      // 等待页面加载并执行完异步测试脚本
      await new Promise((r) => setTimeout(r, 400));
      const evalRes = await sendCdp('Runtime.evaluate', {
        expression: evalExpr,
        awaitPromise: true,
        returnByValue: true,
      });
      if (evalRes.exceptionDetails) {
        throw new Error(`Browser eval exception: ${JSON.stringify(evalRes.exceptionDetails)}`);
      }
      const resultObj = evalRes.result as { value?: unknown } | undefined;
      return resultObj?.value;
    } finally {
      ws.close();
    }
  } finally {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 150));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

test('sandbox virtual browser navigation supports pushState, hash anchors, nav_back, nav_forward, and nav_go in null-origin srcdoc iframe without SecurityError', async () => {
  const chromePath = findHeadlessChromePath();
  if (!chromePath) {
    return;
  }

  const renderToken = 'test-nav-token-001';
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const origin = `http://127.0.0.1:${addr.port}`;

  // 临时给 globalThis 注入 window.location.origin 供 compileSandboxHtml 读取
  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { location: { origin } };

  let compiledSrcdoc = '';
  try {
    const compiled = await compileSandboxHtml({
      frontendStack: 'html',
      backendStack: 'none',
      entryFile: 'index.html',
      renderToken,
      theme: 'dark',
      enableInspect: false,
      enableTelemetry: false,
      enableCjkFonts: false,
      files: [
        {
          path: 'index.html',
          content: `<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body style="min-height:1200px">
  <h1 id="title">Home</h1>
  <nav>
    <a id="link-story" href="#story">Story</a>
    <button id="btn-pricing" type="button">Go Pricing</button>
    <a id="link-rel" href="/about">About</a>
  </nav>
  <section id="story" style="margin-top:600px">Story Section</section>
  <script>
    window.__events = [];
    window.addEventListener('popstate', function(e) {
      window.__events.push({ type: 'popstate', path: window.__SNAP_VIRTUAL_PATH__, state: e.state });
      document.getElementById('title').textContent = window.__SNAP_VIRTUAL_PATH__ || '/';
    });
    window.addEventListener('hashchange', function() {
      window.__events.push({ type: 'hashchange', hash: window.location.hash, path: window.__SNAP_VIRTUAL_PATH__ });
    });
    document.getElementById('btn-pricing').addEventListener('click', function() {
      window.history.pushState({ view: 'pricing' }, '', '/pricing');
      document.getElementById('title').textContent = '/pricing';
    });
    window.addEventListener('message', function(ev) {
      if (!ev.data || ev.data.type !== 'test_driver') return;
      if (ev.data.action === 'click_pricing') {
        document.getElementById('btn-pricing').click();
      } else if (ev.data.action === 'click_story') {
        document.getElementById('link-story').click();
      } else if (ev.data.action === 'click_rel') {
        document.getElementById('link-rel').click();
      } else if (ev.data.action === 'dump_state') {
        window.parent.postMessage({
          source: 'test-probe',
          historyState: window.history.state,
          historyLength: window.history.length,
          virtualPath: window.__SNAP_VIRTUAL_PATH__,
          hash: window.location.hash,
          title: document.getElementById('title').textContent,
          events: window.__events
        }, '*');
      }
    });
  </script>
</body>
</html>`,
        },
      ],
    });
    compiledSrcdoc = compiled.srcdoc;
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }

  const hostHtml = `<!doctype html>
<html>
<body>
  <iframe id="sandbox" sandbox="allow-scripts allow-forms allow-modals"></iframe>
  <script>
    window.__navStates = [];
    window.__runtimeErrors = [];
    window.__ready = false;
    window.__lastProbe = null;
    window.addEventListener('message', function(ev) {
      var d = ev.data;
      if (!d || typeof d !== 'object') return;
      if (d.source === 'test-probe') {
        window.__lastProbe = d;
        return;
      }
      if (d.source !== 'snapbuild-sandbox' || d.renderToken !== ${JSON.stringify(renderToken)}) return;
      if (d.type === 'ready') window.__ready = true;
      if (d.type === 'nav_state') window.__navStates.push(d.payload);
      if (d.type === 'runtime_error') window.__runtimeErrors.push(d.payload);
    });
    var frame = document.getElementById('sandbox');
    frame.srcdoc = ${JSON.stringify(compiledSrcdoc).replace(/<\//g, '<\\/')};
    window.__sendHost = function(type, payload) {
      frame.contentWindow.postMessage({
        source: 'snapbuild-host',
        renderToken: ${JSON.stringify(renderToken)},
        type: type,
        payload: payload || {}
      }, '*');
    };
    window.__drive = function(action) {
      frame.contentWindow.postMessage({ type: 'test_driver', action: action }, '*');
    };
  </script>
</body>
</html>`;

  server.on('request', (req, res) => {
    if (req.url === '/host') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(hostHtml);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end('');
  });

  try {
    const result = (await launchChromeAndRunEval(
      `${origin}/host`,
      `(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 40 && !window.__ready; i++) await wait(50);
        const initialNav = window.__navStates[window.__navStates.length - 1];

        // 1) 调用 history.pushState('/pricing')，验证无 SecurityError 且 canGoBack 变为 true
        window.__drive('click_pricing');
        await wait(80);
        const afterPricing = window.__navStates[window.__navStates.length - 1];

        // 2) 点击 <a href="#story"> 锚点，验证 hashchange 推栈
        window.__drive('click_story');
        await wait(120);
        const afterStory = window.__navStates[window.__navStates.length - 1];

        // 3) 宿主发送 nav_back -> 退回 /pricing，触发 popstate 并恢复 state
        window.__sendHost('nav_back', {});
        await wait(100);
        const afterBack1 = window.__navStates[window.__navStates.length - 1];

        window.__drive('dump_state');
        await wait(80);
        const probeAtPricing = window.__lastProbe;

        // 4) 宿主再次发送 nav_back -> 退回 /
        window.__sendHost('nav_back', {});
        await wait(100);
        const afterBack2 = window.__navStates[window.__navStates.length - 1];

        // 5) 宿主发送 nav_forward -> 前进到 /pricing
        window.__sendHost('nav_forward', {});
        await wait(100);
        const afterForward = window.__navStates[window.__navStates.length - 1];

        // 6) 宿主通过地址栏 nav_go 跳转到 /contact，截断原前进栈
        window.__sendHost('nav_go', { path: '/contact' });
        await wait(100);
        const afterGo = window.__navStates[window.__navStates.length - 1];

        // 7) 站内相对链接 <a href="/about"> 被拦截不白屏且压栈
        window.__drive('click_rel');
        await wait(100);
        const afterRel = window.__navStates[window.__navStates.length - 1];

        return {
          ready: window.__ready,
          hostPathname: window.location.pathname,
          runtimeErrors: window.__runtimeErrors,
          initialNav,
          afterPricing,
          afterStory,
          afterBack1,
          probeAtPricing,
          afterBack2,
          afterForward,
          afterGo,
          afterRel,
        };
      })()`,
    )) as Record<string, any>;

    assert.equal(result.ready, true);
    assert.equal(result.hostPathname, '/host', '宿主页面路径不得被 iframe 历史操作污染');
    assert.deepEqual(result.runtimeErrors, [], '沙箱内 history.pushState 不得产生 SecurityError');

    assert.equal(result.initialNav.canGoBack, false);
    assert.equal(result.initialNav.canGoForward, false);
    assert.equal(result.initialNav.currentPath, '/');

    assert.equal(result.afterPricing.canGoBack, true);
    assert.equal(result.afterPricing.canGoForward, false);
    assert.equal(result.afterPricing.currentPath, '/pricing');

    assert.equal(result.afterStory.canGoBack, true);
    assert.equal(result.afterStory.canGoForward, false);
    assert.equal(result.afterStory.currentPath, '/#story');

    assert.equal(result.afterBack1.canGoBack, true);
    assert.equal(result.afterBack1.canGoForward, true);
    assert.equal(result.afterBack1.currentPath, '/pricing');
    assert.deepEqual(result.probeAtPricing.historyState, { view: 'pricing' });
    assert.equal(result.probeAtPricing.virtualPath, '/pricing');
    assert.equal(result.probeAtPricing.hash, '');

    assert.equal(result.afterBack2.canGoBack, false);
    assert.equal(result.afterBack2.canGoForward, true);
    assert.equal(result.afterBack2.currentPath, '/');

    assert.equal(result.afterForward.canGoBack, true);
    assert.equal(result.afterForward.canGoForward, true);
    assert.equal(result.afterForward.currentPath, '/pricing');

    assert.equal(result.afterGo.canGoBack, true);
    assert.equal(result.afterGo.canGoForward, false);
    assert.equal(result.afterGo.currentPath, '/contact');

    assert.equal(result.afterRel.canGoBack, true);
    assert.equal(result.afterRel.canGoForward, false);
    assert.equal(result.afterRel.currentPath, '/about');
  } finally {
    server.close();
  }
});
