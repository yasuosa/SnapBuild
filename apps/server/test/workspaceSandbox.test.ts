import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildSafeSandboxEnv,
  resolveSafeWorkspaceCwd,
  validateSandboxCommand,
} from '../src/services/sandbox/commandGuard.js';
import { inspectLivePreviewUrl } from '../src/services/sandbox/liveBrowserInspector.js';
import {
  buildDockerUserAndEnvArgs,
  DEFAULT_SANDBOX_DOCKER_IMAGE,
  waitForHttpReady,
  WorkspaceSandboxManager,
} from '../src/services/sandbox/workspaceSandboxManager.js';
import { findHeadlessChromePath } from '../src/services/renderCriticService.js';

test('Docker sandbox defaults to glibc node:22-slim, injects POSIX --user + HOME=/tmp, and waitForHttpReady rejects docker-proxy TCP-only stubs', async () => {
  assert.equal(DEFAULT_SANDBOX_DOCKER_IMAGE, 'node:22-slim');

  const posixArgs = buildDockerUserAndEnvArgs({
    uid: 999,
    gid: 987,
    npmRegistry: 'https://registry.npmmirror.com',
  });
  assert.deepEqual(posixArgs, [
    '--user',
    '999:987',
    '-e',
    'HOME=/tmp',
    '-e',
    'npm_config_cache=/tmp/.npm',
    '-e',
    'XDG_CACHE_HOME=/tmp/.cache',
    '-e',
    'npm_config_registry=https://registry.npmmirror.com',
  ]);

  const winArgs = buildDockerUserAndEnvArgs({ uid: null, gid: null });
  assert.equal(winArgs.includes('--user'), false);
  assert.ok(winArgs.includes('HOME=/tmp'));
  assert.ok(winArgs.includes('npm_config_cache=/tmp/.npm'));

  // 1. Simulate docker-proxy accepting TCP and closing socket immediately (no HTTP server inside container yet)
  const fakeProxy = net.createServer((sock) => {
    sock.destroy();
  });
  await new Promise<void>((resolve) => fakeProxy.listen(0, '127.0.0.1', resolve));
  const fakePort = (fakeProxy.address() as net.AddressInfo).port;
  try {
    let containerAlive = true;
    setTimeout(() => {
      containerAlive = false;
    }, 280);
    const t0 = Date.now();
    const res = await waitForHttpReady({
      port: fakePort,
      basePath: '/preview/s1/tok/',
      timeoutMs: 5000,
      intervalMs: 100,
      isAlive: () => containerAlive,
      getFailureDetail: () => 'exit=1: Error: EACCES: permission denied',
    });
    const elapsed = Date.now() - t0;
    assert.equal(res.ok, false, 'TCP-only docker-proxy reset must NOT be treated as ready');
    assert.equal(res.exitedEarly, true, 'must fail fast once container exits');
    assert.ok(elapsed < 2500, `expected fast fail-fast (<2500ms), got ${elapsed}ms`);
    assert.match(res.reason ?? '', /EACCES/);
  } finally {
    await new Promise<void>((resolve) => fakeProxy.close(() => resolve()));
  }

  // 2. Real HTTP server speaking HTTP/1.1 succeeds immediately
  const realHttp = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>ok</body></html>');
  });
  await new Promise<void>((resolve) => realHttp.listen(0, '127.0.0.1', resolve));
  const httpPort = (realHttp.address() as net.AddressInfo).port;
  try {
    const okRes = await waitForHttpReady({
      port: httpPort,
      basePath: '/preview/s1/tok/',
      timeoutMs: 3000,
      isAlive: () => true,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.statusCode, 200);
  } finally {
    await new Promise<void>((resolve) => realHttp.close(() => resolve()));
  }

  // 3. proxyHttpRequest returns clean 502/503 instead of throwing uncaught 500 INTERNAL_ERROR when upstream is unreachable
  const manager = new WorkspaceSandboxManager();
  const deadSrv = net.createServer();
  await new Promise<void>((resolve) => deadSrv.listen(0, '127.0.0.1', resolve));
  const closedPort = (deadSrv.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => deadSrv.close(() => resolve()));

  const sid = `test-dead-upstream-${Date.now()}`;
  const tok = '0123456789abcdef0123456789abcdef';
  const workDir = manager.getSessionWorkDir(sid);
  try {
    // Inject a running instance pointing to a closed loopback port to test proxy resilience
    (
      manager as unknown as { instances: Map<string, Record<string, unknown>> }
    ).instances.set(sid, {
      sessionId: sid,
      ownerId: 'owner',
      versionId: null,
      proxyToken: tok,
      basePath: `/preview/${sid}/${tok}/`,
      workDir,
      frontendDir: workDir,
      backendDir: null,
      frontendPrefix: '',
      frontendStack: 'react-ts',
      backendStack: 'none',
      providerKind: 'docker',
      status: 'running',
      vitePort: closedPort,
      backendPort: null,
      startedAt: Date.now(),
      lastAccessAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      errorMessage: null,
      logs: [],
      stopHandles: null,
      isBackendAlive: () => false,
      isViteAlive: () => true,
    });

    const htmlErrResp = await manager.proxyHttpRequest({
      sessionId: sid,
      proxyToken: tok,
      subPath: '/',
      method: 'GET',
      headers: new Headers({ accept: 'text/html,application/xhtml+xml' }),
    });
    assert.equal(htmlErrResp.status, 502);
    assert.match(htmlErrResp.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await htmlErrResp.text(), /HTTP 502/);

    const jsErrResp = await manager.proxyHttpRequest({
      sessionId: sid,
      proxyToken: tok,
      subPath: '/src/main.tsx',
      method: 'GET',
      headers: new Headers({ accept: '*/*' }),
    });
    assert.equal(jsErrResp.status, 502);
    assert.match(jsErrResp.headers.get('content-type') ?? '', /text\/plain/);

    // When container/process already exited, proxy returns 503 and transitions instance status to error
    const instRef = (
      manager as unknown as { instances: Map<string, Record<string, unknown>> }
    ).instances.get(sid)!;
    instRef.isViteAlive = () => false;
    const deadResp = await manager.proxyHttpRequest({
      sessionId: sid,
      proxyToken: tok,
      subPath: '/',
      method: 'GET',
      headers: new Headers({ accept: 'text/html' }),
    });
    assert.equal(deadResp.status, 503);
    assert.equal(instRef.status, 'error');
  } finally {
    await manager.stopAll();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('commandGuard blocks host escape commands and strips server secrets from sandbox env', () => {
  assert.equal(validateSandboxCommand('npm install three').ok, true);
  assert.equal(validateSandboxCommand('npx tsc --noEmit').ok, true);
  assert.equal(validateSandboxCommand('rm -rf /').ok, false);
  assert.equal(validateSandboxCommand('cat /etc/passwd').ok, false);
  assert.equal(validateSandboxCommand('type .secret.key').ok, false);
  assert.equal(validateSandboxCommand('sqlite3 snapbuild.db .dump').ok, false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-guard-'));
  try {
    assert.throws(() => resolveSafeWorkspaceCwd(tmpRoot, '../../etc'));
    assert.equal(resolveSafeWorkspaceCwd(tmpRoot, 'frontend'), path.join(tmpRoot, 'frontend'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const prevKey = process.env.OPENAI_API_KEY;
  const prevSecret = process.env.SNAPBUILD_ADMIN_SECRET;
  process.env.OPENAI_API_KEY = 'sk-should-not-leak';
  process.env.SNAPBUILD_ADMIN_SECRET = 'top-secret';
  try {
    const safeEnv = buildSafeSandboxEnv({ CUSTOM_SANDBOX_FLAG: '1' });
    assert.equal(safeEnv.OPENAI_API_KEY, undefined);
    assert.equal(safeEnv.SNAPBUILD_ADMIN_SECRET, undefined);
    assert.equal(safeEnv.CUSTOM_SANDBOX_FLAG, '1');
  } finally {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
    if (prevSecret === undefined) delete process.env.SNAPBUILD_ADMIN_SECRET;
    else process.env.SNAPBUILD_ADMIN_SECRET = prevSecret;
  }
});

test('WorkspaceSandbox runs real tsc --noEmit (catches type errors!), real vite build, live Vite dev server, public/ assets, and live Chrome interactive inspect', async () => {
  const manager = new WorkspaceSandboxManager();
  const sessionId = `test-ws-react-${Date.now()}`;

  try {
    // 1. Real TypeScript error MUST be caught by real tsc --noEmit!
    const brokenTsFiles = new Map<string, string>([
      [
        'src/App.tsx',
        `export default function App() {
  const count: number = "not-a-number";
  return <div>{count}</div>;
}
`,
      ],
    ]);
    const badCheck = await manager.verifyRealBuild({
      sessionId,
      files: brokenTsFiles,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
    });
    assert.equal(badCheck.ok, false, 'real tsc --noEmit should catch TS2322 type mismatch');
    assert.ok(
      badCheck.errors.some((e) => e.includes('TypeScript') || e.includes('TS2322')),
      `expected TypeScript error, got: ${badCheck.errors.join('; ')}`,
    );

    // 2. Valid React TS app + custom SVG + form + public/ asset passes real tsc + real vite build
    const writtenAsset = manager.writePublicAssetFile({
      sessionId,
      fileName: 'hello.txt',
      buffer: Buffer.from('snapbuild-public-asset-ok', 'utf8'),
    });
    assert.equal(writtenAsset.publicUrl, '/assets/hello.txt');

    const goodFiles = new Map<string, string>([
      [
        'src/App.tsx',
        `import { useState } from 'react';

export default function App() {
  const [name, setName] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [count, setCount] = useState(0);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-50 p-8 space-y-6">
      <h1 className="text-3xl font-bold">Real Vite Workspace Demo</h1>
      <svg viewBox="0 0 240 120" className="w-60 h-30" aria-label="Architecture diagram">
        <rect x="4" y="4" width="232" height="112" rx="12" fill="#0f172a" stroke="#38bdf8" />
        <circle cx="60" cy="60" r="24" fill="#38bdf8" />
        <circle cx="180" cy="60" r="24" fill="#a855f7" />
        <line x1="84" y1="60" x2="156" y2="60" stroke="#94a3b8" strokeWidth="3" />
        <rect x="106" y="46" width="28" height="28" fill="#10b981" />
        <polygon points="120,16 130,34 110,34" fill="#f59e0b" />
        <ellipse cx="120" cy="100" rx="28" ry="8" fill="#64748b" />
      </svg>
      <div className="flex items-center gap-3">
        <input
          type="text"
          placeholder="输入项目名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="rounded border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
        />
        <button
          type="button"
          onClick={() => setSubmitted(name || 'Untitled')}
          className="rounded bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950"
        >
          提交保存
        </button>
        <button
          type="button"
          onClick={() => setCount((c) => c + 1)}
          className="rounded bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950"
        >
          计数: {count}
        </button>
      </div>
      {submitted && <p data-testid="saved">已保存: {submitted}</p>}
    </main>
  );
}
`,
      ],
    ]);

    const goodCheck = await manager.verifyRealBuild({
      sessionId,
      files: goodFiles,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
    });
    assert.equal(goodCheck.ok, true, `real build failed: ${goodCheck.errors.join('\n')}`);

    // 3. Real bash execution in workspace + public asset collection
    const execRes = await manager.execCommand(sessionId, 'node -e "console.log(1 + 41)"');
    assert.equal(execRes.exitCode, 0);
    assert.match(execRes.stdout, /42/);
    const pubFiles = manager.collectWorkspacePublicFiles(sessionId);
    assert.ok(pubFiles.some((f) => f.path === 'public/assets/hello.txt'));

    // 4. Real Vite Dev Server returns public-safe same-origin /preview/<sid>/<tok>/ URL (never bare 127.0.0.1!)
    //    and serves HTML + public/assets/hello.txt through both internal loopback & /preview proxy!
    const live = await manager.ensureLivePreview({
      sessionId,
      ownerId: 'test-owner',
      filesOverride: goodFiles,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
    });
    assert.equal(live.status, 'running', `sandbox failed: ${live.errorMessage}`);
    assert.ok(live.previewUrl && live.proxyPreviewUrl && live.internalPreviewUrl && live.vitePort);
    assert.equal(live.previewUrl, live.proxyPreviewUrl);
    assert.match(live.previewUrl, new RegExp(`^/preview/${sessionId}/[0-9a-f]+/$`));
    assert.ok(!live.previewUrl.includes('127.0.0.1'), 'previewUrl must never expose server loopback 127.0.0.1');

    const tokenMatch = /\/preview\/[^/]+\/([0-9a-f]+)\//.exec(live.previewUrl);
    assert.ok(tokenMatch?.[1]);
    const proxyToken = tokenMatch![1];

    // Direct internal loopback URL (used by headless Chrome & run_command)
    const htmlResp = await fetch(live.internalPreviewUrl);
    assert.equal(htmlResp.status, 200);
    const htmlBody = await htmlResp.text();
    assert.match(htmlBody, /<div id="root"><\/div>/);
    assert.match(htmlBody, /data-snapbuild-base-shim/);

    const assetResp = await fetch(`${live.internalPreviewUrl}assets/hello.txt`);
    assert.equal(assetResp.status, 200);
    assert.equal((await assetResp.text()).trim(), 'snapbuild-public-asset-ok');

    // Public HTTPS reverse proxy path (/preview/<sid>/<tok>/ & /preview/<sid>/<tok>/assets/hello.txt)
    const proxiedHtml = await manager.proxyHttpRequest({
      sessionId,
      proxyToken,
      subPath: '/',
      method: 'GET',
      headers: new Headers({ host: 'snapbuild.rpy99.top' }),
    });
    assert.equal(proxiedHtml.status, 200);
    assert.match(await proxiedHtml.text(), /<div id="root"><\/div>/);

    const proxiedAsset = await manager.proxyHttpRequest({
      sessionId,
      proxyToken,
      subPath: '/assets/hello.txt',
      method: 'GET',
      headers: new Headers({ host: 'snapbuild.rpy99.top' }),
    });
    assert.equal(proxiedAsset.status, 200);
    assert.equal((await proxiedAsset.text()).trim(), 'snapbuild-public-asset-ok');

    // 5. Real Headless Chrome Live Browser Inspector tests @e1/@e2 interactive refs + fill + click!
    const chromePath = findHeadlessChromePath();
    if (chromePath) {
      const inspected = await inspectLivePreviewUrl({
        baseUrl: live.internalPreviewUrl,
        includeTablet: true,
        includeMobile: true,
        actions: [
          { type: 'fill', selector: 'input[type="text"]', value: 'Apollo' },
          { type: 'click', text: '提交保存' },
          { type: 'click', text: '计数' },
        ],
        chromePath,
      });
      assert.equal(inspected.skipped, false);
      assert.equal(inspected.passed, true, `live inspect failed: ${inspected.p0Issues.join('; ')}`);
      assert.ok((inspected.desktop?.interactiveRefs.length ?? 0) >= 3, 'expected @eN interactive refs');
      assert.equal(inspected.actionErrors.length, 0, `action errors: ${inspected.actionErrors.join('; ')}`);
      assert.equal(inspected.desktop?.consoleErrors.length, 0);
      assert.equal(inspected.desktop?.networkErrors.length, 0);
    }
  } finally {
    await manager.stopAll();
    const wsDir = manager.getSessionWorkDir(sessionId);
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('WorkspaceSandbox builds real Vue 3 .vue SFC with @vitejs/plugin-vue and proxies fullstack /api with Authorization header', async () => {
  const manager = new WorkspaceSandboxManager();
  const vueSessionId = `test-ws-vue-${Date.now()}`;
  const fullstackSessionId = `test-ws-fs-${Date.now()}`;

  try {
    // 1. Real Vue 3 .vue SFC (<script setup lang="ts"> + <style scoped>)
    const vueFiles = new Map<string, string>([
      [
        'src/App.vue',
        `<script setup lang="ts">
import { ref } from 'vue';
const count = ref(1);
</script>

<template>
  <main class="min-h-screen bg-zinc-950 text-white p-8">
    <h1 class="title text-3xl font-bold">Real Vue SFC {{ count }}</h1>
    <button type="button" @click="count++">Increment</button>
  </main>
</template>

<style scoped>
.title { letter-spacing: -0.02em; }
</style>
`,
      ],
    ]);
    const vueBuild = await manager.verifyRealBuild({
      sessionId: vueSessionId,
      files: vueFiles,
      frontendStack: 'vue-ts',
      backendStack: 'none',
      entryFile: 'src/App.vue',
    });
    assert.equal(vueBuild.ok, true, `real Vue SFC build failed: ${vueBuild.errors.join('\n')}`);

    // 2. Real Fullstack React + Node backend behind native Vite /api proxy (preserves Authorization header!)
    const fsFiles = new Map<string, string>([
      [
        'frontend/src/App.tsx',
        `export default function App() {
  return <main className="p-6">Fullstack Live</main>;
}
`,
      ],
      [
        'backend/src/index.js',
        `import http from 'node:http';
const port = Number(process.env.PORT || 4000);
const server = http.createServer((req, res) => {
  if (req.url === '/api/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      auth: req.headers['authorization'] || null,
      cookie: req.headers['cookie'] || null,
    }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
server.listen(port, '127.0.0.1');
`,
      ],
    ]);
    const liveFs = await manager.ensureLivePreview({
      sessionId: fullstackSessionId,
      ownerId: 'test-owner',
      filesOverride: fsFiles,
      frontendStack: 'react-ts',
      backendStack: 'node-ts',
      entryFile: 'frontend/src/App.tsx',
    });
    assert.equal(liveFs.status, 'running', `fullstack sandbox failed: ${liveFs.errorMessage}`);
    assert.equal(liveFs.backendRunning, true);
    assert.ok(liveFs.previewUrl && liveFs.internalPreviewUrl);
    assert.ok(!liveFs.previewUrl.includes('127.0.0.1'));

    const apiResp = await fetch(`${liveFs.internalPreviewUrl}api/ping`, {
      headers: { Authorization: 'Bearer real-jwt-token' },
    });
    assert.equal(apiResp.status, 200);
    const body = (await apiResp.json()) as { ok: boolean; auth: string | null };
    assert.equal(body.ok, true);
    assert.equal(body.auth, 'Bearer real-jwt-token');

    // Verify public /preview/<sid>/<tok>/api/ping proxy forwards Authorization & business cookie while stripping host auth cookies
    const fsTok = /\/preview\/[^/]+\/([0-9a-f]+)\//.exec(liveFs.previewUrl)?.[1] ?? '';
    assert.ok(fsTok);
    const proxiedApi = await manager.proxyHttpRequest({
      sessionId: fullstackSessionId,
      proxyToken: fsTok,
      subPath: '/api/ping',
      method: 'GET',
      headers: new Headers({
        host: 'snapbuild.rpy99.top',
        authorization: 'Bearer public-https-token',
        cookie: 'sb_user_session=HOST_SECRET; sb_admin_session=ADMIN_SECRET; app_pref=dark',
      }),
    });
    assert.equal(proxiedApi.status, 200);
    const proxiedBody = (await proxiedApi.json()) as {
      ok: boolean;
      auth: string | null;
      cookie: string | null;
    };
    assert.equal(proxiedBody.ok, true);
    assert.equal(proxiedBody.auth, 'Bearer public-https-token');
    assert.equal(proxiedBody.cookie, 'app_pref=dark', 'Host auth cookies must be stripped from preview proxy');
  } finally {
    await manager.stopAll();
    fs.rmSync(manager.getSessionWorkDir(vueSessionId), { recursive: true, force: true });
    fs.rmSync(manager.getSessionWorkDir(fullstackSessionId), { recursive: true, force: true });
  }
});

test('Custom AI-written vite.config.ts without base still loads @vite/client, @react-refresh & main.tsx via /preview proxy with zero MIME errors', async () => {
  const manager = new WorkspaceSandboxManager();
  const sessionId = `test-custom-vitecfg-${Date.now()}`;
  let proxyServer: http.Server | null = null;

  try {
    // 精确复现线上白屏场景：模型覆写了不含 base 的极简 vite.config.ts
    const files = new Map<string, string>([
      [
        'vite.config.ts',
        `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
});
`,
      ],
      [
        'src/App.tsx',
        `export default function App() {
  return (
    <main className="min-h-screen bg-zinc-950 text-amber-200 p-8 flex items-center justify-center">
      <h1 className="text-3xl font-bold">Custom Vite Config Works</h1>
    </main>
  );
}
`,
      ],
    ]);

    const live = await manager.ensureLivePreview({
      sessionId,
      ownerId: 'test-owner',
      filesOverride: files,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
    });
    assert.equal(live.status, 'running', `sandbox failed: ${live.errorMessage}`);
    assert.ok(live.previewUrl);
    const tokenMatch = /\/preview\/[^/]+\/([0-9a-f]+)\//.exec(live.previewUrl);
    assert.ok(tokenMatch?.[1]);
    const proxyToken = tokenMatch![1];
    const basePrefix = `/preview/${sessionId}/${proxyToken}`;

    // 启动真实本地 HTTP 代理服务器（模拟生产主机同时挂 /preview/ 反代与根路径 SPA HTML 回退）
    proxyServer = http.createServer(async (req, res) => {
      const rawUrl = req.url || '/';
      if (rawUrl.startsWith(`${basePrefix}/`)) {
        const subPath = rawUrl.slice(basePrefix.length) || '/';
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string') headers.set(k, v);
        }
        const proxied = await manager.proxyHttpRequest({
          sessionId,
          proxyToken,
          subPath,
          method: req.method || 'GET',
          headers,
        });
        res.statusCode = proxied.status;
        proxied.headers.forEach((v, k) => res.setHeader(k, v));
        const buf = Buffer.from(await proxied.arrayBuffer());
        res.end(buf);
        return;
      }
      // 模拟 SnapBuild 主站 SPA fallback（若模块错误请求到根路径 /@react-refresh 会拿到 text/html 导致复现 MIME 报错）
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>SnapBuild Host SPA</body></html>');
    });
    await new Promise<void>((resolve) => proxyServer!.listen(0, '127.0.0.1', resolve));
    const hostPort = (proxyServer.address() as net.AddressInfo).port;
    const proxiedOriginUrl = `http://127.0.0.1:${hostPort}${basePrefix}/`;

    // 1. 验证 HTML 中 @vite/client、@react-refresh 与 main.tsx 全部带 /preview/<sid>/<tok>/ 前缀
    const htmlResp = await fetch(proxiedOriginUrl);
    assert.equal(htmlResp.status, 200);
    const html = await htmlResp.text();
    assert.ok(html.includes(`${basePrefix}/@vite/client`), 'HTML 必须带预览前缀加载 @vite/client');
    assert.ok(html.includes(`${basePrefix}/@react-refresh`), 'HTML 必须带预览前缀加载 @react-refresh');
    assert.ok(html.includes(`${basePrefix}/src/main.tsx`), 'HTML 必须带预览前缀加载 main.tsx');
    assert.ok(html.includes('data-snapbuild-base-shim'));
    assert.ok(html.includes('data-snapbuild-scrollbar-base'));

    // 2. 验证每个脚本模块均返回 JS MIME 而非主站 SPA text/html
    for (const modPath of ['/@vite/client', '/@react-refresh', '/src/main.tsx']) {
      const modResp = await fetch(`http://127.0.0.1:${hostPort}${basePrefix}${modPath}`);
      assert.equal(modResp.status, 200, `${modPath} 应返回 200`);
      const ct = modResp.headers.get('content-type') ?? '';
      assert.match(ct, /javascript/i, `${modPath} MIME 应为 JavaScript，实际为 ${ct}`);
    }

    // 3. 真机无头 Chrome 通过主站反代 URL 打开预览，确认零白屏、零 MIME 报错
    const chromePath = findHeadlessChromePath();
    if (chromePath) {
      const inspected = await inspectLivePreviewUrl({
        baseUrl: proxiedOriginUrl,
        includeTablet: false,
        includeMobile: false,
        chromePath,
      });
      assert.equal(inspected.skipped, false);
      assert.equal(inspected.passed, true, `proxied Chrome render failed: ${inspected.p0Issues.join('; ')}`);
      assert.equal(inspected.desktop?.consoleErrors.length, 0);
      assert.equal(inspected.desktop?.networkErrors.length, 0);
      assert.ok((inspected.desktop?.textLength ?? 0) > 10);
    }
  } finally {
    if (proxyServer) {
      await new Promise<void>((resolve) => proxyServer!.close(() => resolve()));
    }
    await manager.stopAll();
    fs.rmSync(manager.getSessionWorkDir(sessionId), { recursive: true, force: true });
  }
});
