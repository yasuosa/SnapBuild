import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-m4-test-'));
process.env.SNAPBUILD_DATA_DIR = tempDataDir;
process.env.SNAPBUILD_RUNTIME_PROVIDER = 'local';

const { initDatabase } = await import('../src/db/index.ts');
const { createSession, saveManualVersionAtomic } = await import('../src/db/repositories.ts');
const { augmentExportFilesWithScaffold } = await import('../src/services/zipScaffold.ts');
const { fullstackRuntimeManager } = await import('../src/services/runtime/runtimeManager.ts');
const { exportVersionToGitHub } = await import('../src/services/githubExportService.ts');

let db: DatabaseSync;

before(() => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
});

after(async () => {
  await fullstackRuntimeManager.stopAll();
  try {
    db.close();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

test('zipScaffold auto-generates Docker, Compose, and secondary visualization package dependencies', () => {
  const frontendExport = augmentExportFilesWithScaffold({
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    title: '3D Viz App',
    files: [
      {
        path: 'src/App.tsx',
        content: `import * as echarts from 'echarts';\nimport * as THREE from 'three';\nimport { Button } from '@/components/ui/button';\nexport default function App() { return <Button>{String(Boolean(echarts && THREE))}</Button>; }`,
      },
    ],
  });

  const feMap = new Map(frontendExport.map((f) => [f.path, String(f.content)]));
  assert.ok(feMap.has('.dockerignore'));
  assert.ok(feMap.has('Dockerfile'));
  assert.ok(feMap.has('src/components/ui/button.tsx'));
  assert.ok(feMap.has('package.json'));

  const pkg = JSON.parse(feMap.get('package.json')!) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.ok(pkg.dependencies.echarts);
  assert.ok(pkg.dependencies.three);
  assert.ok(pkg.devDependencies['@types/three']);

  // 全栈工程自动生成 frontend/Dockerfile, backend/Dockerfile, docker-compose.yml 且不覆盖自定义文件
  const customDockerfile = '# custom frontend dockerfile\nFROM node:22-alpine\n';
  const fullstackExport = augmentExportFilesWithScaffold({
    frontendStack: 'react-ts',
    backendStack: 'node-ts',
    entryFile: 'frontend/src/App.tsx',
    title: 'Fullstack CRM',
    files: [
      { path: 'frontend/src/App.tsx', content: 'export default function App() { return <div />; }' },
      { path: 'frontend/Dockerfile', content: customDockerfile },
      { path: 'backend/src/index.ts', content: 'console.log("hi");' },
    ],
  });
  const fsMap = new Map(fullstackExport.map((f) => [f.path, String(f.content)]));
  assert.equal(fsMap.get('frontend/Dockerfile'), customDockerfile);
  assert.ok(fsMap.has('backend/Dockerfile'));
  assert.ok(fsMap.has('docker-compose.yml'));
  assert.match(fsMap.get('docker-compose.yml')!, /services:\s*\n\s*backend:/);
});

test('FullstackRuntimeManager launches real Node backend, proxies GET/POST with capability token, records traces, and stops cleanly', async () => {
  const ownerId = 'user:m4-runtime-owner';
  const session = createSession(db, {
    title: 'Live Backend E2E',
    frontendStack: 'react-ts',
    backendStack: 'node-ts',
    ownerId,
  });

  const saved = saveManualVersionAtomic(
    db,
    session.id,
    {
      parentVersionId: null,
      entryFile: 'frontend/src/App.tsx',
      files: [
        {
          path: 'frontend/src/App.tsx',
          content: 'export default function App() { return <div>Live</div>; }',
        },
        {
          path: 'backend/src/index.mjs',
          content: `import http from 'node:http';
const port = Number(process.env.PORT || 3001);
const server = http.createServer((req, res) => {
  if (req.url === '/api/ping' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, pong: true }));
    return;
  }
  if (req.url === '/api/echo' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ received: JSON.parse(body || '{}') }));
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});
server.listen(port, '127.0.0.1', () => {
  console.log('TEST_BACKEND_READY:' + port);
});
`,
        },
      ],
    },
    ownerId,
  );

  const started = await fullstackRuntimeManager.startForSession(db, {
    sessionId: session.id,
    ownerId,
    versionId: saved.version.id,
  });

  assert.equal(started.status, 'running', `Expected running, got ${started.status}: ${started.errorMessage}`);
  assert.equal(started.providerKind, 'local');
  assert.ok(started.proxyBasePath);
  const tokenMatch = started.proxyBasePath!.match(/^\/api\/runtime\/[^/]+\/proxy\/([0-9a-f]{32})$/);
  assert.ok(tokenMatch, `proxyBasePath should carry 32-hex capability token, got ${started.proxyBasePath}`);
  const proxyToken = tokenMatch![1];

  // 错误令牌必须被隔离拒绝
  await assert.rejects(
    () =>
      fullstackRuntimeManager.proxyRequest({
        sessionId: session.id,
        proxyToken: '0'.repeat(32),
        subPath: '/api/ping',
        method: 'GET',
        headers: new Headers(),
      }),
    (err: unknown) => err instanceof Error && err.message.includes('未启动全栈后端运行态或无访问权限'),
  );

  // 使用能力令牌发起真实 GET 与 POST 代理请求
  const pingRes = await fullstackRuntimeManager.proxyRequest({
    sessionId: session.id,
    proxyToken,
    subPath: '/api/ping',
    method: 'GET',
    headers: new Headers(),
  });
  assert.equal(pingRes.status, 200);
  assert.equal(pingRes.headers['Access-Control-Allow-Origin'], '*');
  assert.deepEqual(JSON.parse(Buffer.from(pingRes.body).toString('utf8')), { ok: true, pong: true });

  const postPayload = new TextEncoder().encode(JSON.stringify({ hello: 'snapbuild-2.0' }));
  const echoRes = await fullstackRuntimeManager.proxyRequest({
    sessionId: session.id,
    proxyToken,
    subPath: '/api/echo',
    method: 'POST',
    headers: new Headers({ 'Content-Type': 'application/json' }),
    body: postPayload.buffer.slice(postPayload.byteOffset, postPayload.byteOffset + postPayload.byteLength),
  });
  assert.equal(echoRes.status, 201);
  assert.deepEqual(JSON.parse(Buffer.from(echoRes.body).toString('utf8')), {
    received: { hello: 'snapbuild-2.0' },
  });

  const statusAfter = fullstackRuntimeManager.getStatus(db, session.id, ownerId);
  assert.equal(statusAfter.traces.length, 2);
  assert.equal(statusAfter.traces[0].path, '/api/ping');
  assert.equal(statusAfter.traces[1].method, 'POST');
  assert.equal(statusAfter.traces[1].status, 201);
  assert.ok(statusAfter.logs.some((l) => l.text.includes('TEST_BACKEND_READY')));

  await fullstackRuntimeManager.stopInstance(session.id, ownerId);
  const stopped = fullstackRuntimeManager.getStatus(db, session.id, ownerId);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.proxyBasePath, null);
});

test('exportVersionToGitHub creates repo and pushes atomic scaffolded tree via Git Data API', async () => {
  const createdBlobs: Array<{ content: string; encoding: string }> = [];
  let createdTreePaths: string[] = [];
  let updatedRefSha = '';
  let capturedAuth = '';

  const mockGitHub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      capturedAuth = req.headers.authorization ?? '';
      if (capturedAuth !== 'Bearer ghp_valid_test_token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Bad credentials' }));
        return;
      }

      const urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (req.method === 'POST' && urlPath === '/user/repos') {
        const parsed = JSON.parse(body) as { name: string };
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            full_name: `tester/${parsed.name}`,
            html_url: `https://github.com/tester/${parsed.name}`,
            default_branch: 'main',
          }),
        );
        return;
      }
      if (req.method === 'GET' && urlPath === '/repos/tester/snap-demo/git/ref/heads/main') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: { sha: 'base-commit-sha' } }));
        return;
      }
      if (req.method === 'GET' && urlPath === '/repos/tester/snap-demo/git/commits/base-commit-sha') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ tree: { sha: 'base-tree-sha' } }));
        return;
      }
      if (req.method === 'POST' && urlPath === '/repos/tester/snap-demo/git/blobs') {
        const parsed = JSON.parse(body) as { content: string; encoding: string };
        createdBlobs.push(parsed);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sha: `blob-sha-${createdBlobs.length}` }));
        return;
      }
      if (req.method === 'POST' && urlPath === '/repos/tester/snap-demo/git/trees') {
        const parsed = JSON.parse(body) as { tree: Array<{ path: string }> };
        createdTreePaths = parsed.tree.map((t) => t.path);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sha: 'new-tree-sha' }));
        return;
      }
      if (req.method === 'POST' && urlPath === '/repos/tester/snap-demo/git/commits') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sha: 'new-commit-sha-999' }));
        return;
      }
      if (req.method === 'PATCH' && urlPath === '/repos/tester/snap-demo/git/refs/heads/main') {
        const parsed = JSON.parse(body) as { sha: string };
        updatedRefSha = parsed.sha;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ref: 'refs/heads/main', object: { sha: updatedRefSha } }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: `Unexpected ${req.method} ${urlPath}` }));
    });
  });

  await new Promise<void>((resolve) => mockGitHub.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockGitHub.address();
  const baseUrl = `http://127.0.0.1:${addr && typeof addr === 'object' ? addr.port : 0}`;

  try {
    const result = await exportVersionToGitHub({
      token: 'ghp_valid_test_token',
      repoName: 'snap-demo',
      description: 'Export test',
      isPrivate: true,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
      files: [
        {
          path: 'src/App.tsx',
          content: `import { Badge } from '@/components/ui/badge';\nexport default function App() { return <Badge>OK</Badge>; }`,
        },
      ],
      testOverrides: { apiBaseUrl: baseUrl },
    });

    assert.equal(result.ok, true);
    assert.equal(result.fullName, 'tester/snap-demo');
    assert.equal(result.repoUrl, 'https://github.com/tester/snap-demo');
    assert.equal(result.commitSha, 'new-commit-sha-999');
    assert.equal(updatedRefSha, 'new-commit-sha-999');
    assert.ok(createdTreePaths.includes('src/App.tsx'));
    assert.ok(createdTreePaths.includes('src/components/ui/badge.tsx'));
    assert.ok(createdTreePaths.includes('Dockerfile'));
    assert.ok(createdTreePaths.includes('package.json'));
    assert.equal(result.filesCount, createdTreePaths.length);

    // 校验错误 Token 抛出 401 GITHUB_AUTH_FAILED
    await assert.rejects(
      () =>
        exportVersionToGitHub({
          token: 'ghp_wrong',
          repoName: 'snap-demo',
          frontendStack: 'react-ts',
          backendStack: 'none',
          entryFile: 'src/App.tsx',
          files: [{ path: 'src/App.tsx', content: 'export default function App(){return null;}' }],
          testOverrides: { apiBaseUrl: baseUrl },
        }),
      (err: unknown) => err instanceof Error && err.message.includes('GitHub Token 无效'),
    );
  } finally {
    await new Promise<void>((resolve) => mockGitHub.close(() => resolve()));
  }
});
