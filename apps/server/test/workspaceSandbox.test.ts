import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildSafeSandboxEnv,
  resolveSafeWorkspaceCwd,
  validateSandboxCommand,
} from '../src/services/sandbox/commandGuard.js';
import { inspectLivePreviewUrl } from '../src/services/sandbox/liveBrowserInspector.js';
import { WorkspaceSandboxManager } from '../src/services/sandbox/workspaceSandboxManager.js';
import { findHeadlessChromePath } from '../src/services/renderCriticService.js';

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

    // 4. Real Vite Dev Server serves `/` and `/assets/hello.txt` cleanly
    const live = await manager.ensureLivePreview({
      sessionId,
      ownerId: 'test-owner',
      filesOverride: goodFiles,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
    });
    assert.equal(live.status, 'running', `sandbox failed: ${live.errorMessage}`);
    assert.ok(live.previewUrl && live.vitePort);

    const htmlResp = await fetch(live.previewUrl);
    assert.equal(htmlResp.status, 200);
    assert.match(await htmlResp.text(), /<div id="root"><\/div>/);

    const assetResp = await fetch(`${live.previewUrl}assets/hello.txt`);
    assert.equal(assetResp.status, 200);
    assert.equal((await assetResp.text()).trim(), 'snapbuild-public-asset-ok');

    // 5. Real Headless Chrome Live Browser Inspector tests @e1/@e2 interactive refs + fill + click!
    const chromePath = findHeadlessChromePath();
    if (chromePath) {
      const inspected = await inspectLivePreviewUrl({
        baseUrl: live.previewUrl,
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
    res.end(JSON.stringify({ ok: true, auth: req.headers['authorization'] || null }));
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
    assert.ok(liveFs.previewUrl);

    const apiResp = await fetch(`${liveFs.previewUrl}api/ping`, {
      headers: { Authorization: 'Bearer real-jwt-token' },
    });
    assert.equal(apiResp.status, 200);
    const body = (await apiResp.json()) as { ok: boolean; auth: string | null };
    assert.equal(body.ok, true);
    assert.equal(body.auth, 'Bearer real-jwt-token');
  } finally {
    await manager.stopAll();
    fs.rmSync(manager.getSessionWorkDir(vueSessionId), { recursive: true, force: true });
    fs.rmSync(manager.getSessionWorkDir(fullstackSessionId), { recursive: true, force: true });
  }
});
