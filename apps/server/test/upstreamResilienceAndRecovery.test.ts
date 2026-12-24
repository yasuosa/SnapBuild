import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import type { GenerateSSEEvent } from '@snapbuild/shared';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-resilience-test-'));
process.env.SNAPBUILD_DATA_DIR = tempDataDir;
process.env.SNAPBUILD_SANDBOX_ENGINE = 'legacy';
process.env.SNAPBUILD_LLM_MAX_RETRIES = '2';

const { initDatabase } = await import('../src/db/index.ts');
const {
  createSession,
  createUser,
  getGenerationRun,
  getGenerationRunCheckpoint,
  getSession,
  getVersionFiles,
  listMessages,
} = await import('../src/db/repositories.ts');
const { providerRegistry } = await import('../src/llm/registry.ts');
const { modelRoutingService } = await import('../src/services/modelRoutingService.ts');
const { siteConfigService } = await import('../src/services/siteConfigService.ts');
const {
  ProviderRequestError,
  extractNetworkErrorDetail,
  fetchWithStreamTimeouts,
  iterateSSELines,
  resolveProxyUrlForTarget,
  sanitizeUrlForLog,
  upstreamHttpFetch,
} = await import('../src/llm/providers/streamHelpers.ts');
const { getBuiltinAgentTools } = await import('../src/agent/tools.ts');
const { formatRunCommandShellHint } = await import(
  '../src/services/sandbox/workspaceSandboxManager.ts'
);
const {
  executeGenerationStream,
  prepareContinueGeneration,
  prepareGeneration,
} = await import('../src/services/generationService.ts');
const { stopVerifyBuildService } = await import('../src/services/verifyBuild.ts');

let db: DatabaseSync;
let testUser: ReturnType<typeof createUser>;

before(async () => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
  await providerRegistry.init(db, path.join(tempDataDir, 'empty-plugins'));
  modelRoutingService.updateConfig(db, { enableDualAgent: false });
  siteConfigService.updateConfig(db, { enableRenderCritic: false });
  testUser = createUser(db, {
    email: 'resilience-test@example.com',
    emailVerified: true,
    displayName: 'ResilienceTester',
  });
});

after(async () => {
  await stopVerifyBuildService().catch(() => {});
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

async function startTempServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    server,
    baseUrl,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test('extractNetworkErrorDetail 透出嵌套 cause 错误码、区分可重试与证书不可重试错误，并脱敏日志 URL', () => {
  const timeoutErr = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    }),
  });
  const timeoutDetail = extractNetworkErrorDetail(timeoutErr);
  assert.equal(timeoutDetail.code, 'UND_ERR_CONNECT_TIMEOUT');
  assert.equal(timeoutDetail.retryable, true);
  assert.match(timeoutDetail.summary, /建连超时.*UND_ERR_CONNECT_TIMEOUT/);

  const resetErr = new TypeError('fetch failed', {
    cause: Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET',
      syscall: 'read',
    }),
  });
  const resetDetail = extractNetworkErrorDetail(resetErr);
  assert.equal(resetDetail.code, 'ECONNRESET');
  assert.equal(resetDetail.retryable, true);
  assert.match(resetDetail.summary, /提前关闭或重置.*ECONNRESET/);

  const certErr = new Error('unable to verify leaf signature', {
    cause: Object.assign(new Error('certificate has expired'), {
      code: 'CERT_HAS_EXPIRED',
    }),
  });
  const certDetail = extractNetworkErrorDetail(certErr);
  assert.equal(certDetail.code, 'CERT_HAS_EXPIRED');
  assert.equal(certDetail.retryable, false);
  assert.match(certDetail.summary, /TLS 证书/);

  assert.equal(
    sanitizeUrlForLog('https://user:secret@ai.example.com/v1/chat/completions?key=sk-12345'),
    'https://ai.example.com/v1/chat/completions',
  );
});

test('resolveProxyUrlForTarget 正确解析 SNAPBUILD_LLM_PROXY / HTTPS_PROXY / NO_PROXY 与回环豁免', () => {
  const httpsTarget = new URL('https://ai.rpy99.top/v1/chat/completions');
  const localTarget = new URL('http://127.0.0.1:11434/v1/chat/completions');

  assert.equal(
    resolveProxyUrlForTarget(httpsTarget, {
      HTTPS_PROXY: 'http://127.0.0.1:7897',
    })?.href,
    'http://127.0.0.1:7897/',
  );
  assert.equal(
    resolveProxyUrlForTarget(httpsTarget, {
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      SNAPBUILD_LLM_PROXY: 'http://127.0.0.1:8888',
    })?.href,
    'http://127.0.0.1:8888/',
  );
  assert.equal(
    resolveProxyUrlForTarget(httpsTarget, {
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      NO_PROXY: 'localhost,.rpy99.top',
    }),
    null,
  );
  assert.equal(
    resolveProxyUrlForTarget(localTarget, {
      HTTP_PROXY: 'http://127.0.0.1:7897',
    }),
    null,
  );
});

test('fetchWithStreamTimeouts 对首包前断连与 502/504 自动重试，且不重试 401 与 302 重定向拦截', async () => {
  let resetAttempts = 0;
  const resetSrv = await startTempServer((req, res) => {
    resetAttempts += 1;
    if (resetAttempts <= 2) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"ok":true}\n\n');
  });

  try {
    const controller = new AbortController();
    const { response, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      `${resetSrv.baseUrl}/v1/chat/completions`,
      { method: 'POST', body: '{}' },
      controller.signal,
      { maxRetries: 2, retryDelayBaseMs: 10 },
    );
    try {
      assert.equal(response.status, 200);
      assert.equal(resetAttempts, 3, '前两次 socket 断连应自动重试并在第 3 次成功');
      const text = await response.text();
      assert.match(text, /"ok":true/);
    } finally {
      cleanupTotalTimer();
    }
  } finally {
    await resetSrv.close();
  }

  let gatewayAttempts = 0;
  const gatewaySrv = await startTempServer((_req, res) => {
    gatewayAttempts += 1;
    if (gatewayAttempts === 1) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('bad gateway');
      return;
    }
    if (gatewayAttempts === 2) {
      res.writeHead(504, { 'content-type': 'text/plain' });
      res.end('gateway timeout');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"recovered":true}');
  });

  try {
    const controller = new AbortController();
    const { response, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      `${gatewaySrv.baseUrl}/v1/chat/completions`,
      { method: 'POST', body: '{}' },
      controller.signal,
      { maxRetries: 2, retryDelayBaseMs: 10 },
    );
    try {
      assert.equal(response.status, 200);
      assert.equal(gatewayAttempts, 3);
      assert.equal(await response.text(), '{"recovered":true}');
    } finally {
      cleanupTotalTimer();
    }
  } finally {
    await gatewaySrv.close();
  }

  let authAttempts = 0;
  const authSrv = await startTempServer((_req, res) => {
    authAttempts += 1;
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":{"message":"invalid key"}}');
  });

  try {
    const controller = new AbortController();
    const { response, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      `${authSrv.baseUrl}/v1/chat/completions`,
      { method: 'POST', body: '{}' },
      controller.signal,
      { maxRetries: 2, retryDelayBaseMs: 10 },
    );
    try {
      assert.equal(response.status, 401);
      assert.equal(authAttempts, 1, '401 鉴权失败不得无意义重试');
    } finally {
      cleanupTotalTimer();
    }
  } finally {
    await authSrv.close();
  }

  let redirectAttempts = 0;
  const redirectSrv = await startTempServer((_req, res) => {
    redirectAttempts += 1;
    res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
    res.end();
  });

  try {
    const controller = new AbortController();
    await assert.rejects(
      () =>
        fetchWithStreamTimeouts(
          `${redirectSrv.baseUrl}/v1/chat/completions`,
          { method: 'POST', body: '{}' },
          controller.signal,
          { maxRetries: 2, retryDelayBaseMs: 10 },
        ),
      (err: unknown) =>
        err instanceof ProviderRequestError && err.code === 'PROVIDER_REDIRECT_BLOCKED',
    );
    assert.equal(redirectAttempts, 1, '302 重定向必须立刻拦截且不重试');
  } finally {
    await redirectSrv.close();
  }
});

test('upstreamHttpFetch 支持 gzip 透明解压、HTTP 代理转发与 iterateSSELines 流中途断连归类', async () => {
  const gzipSrv = await startTempServer((_req, res) => {
    const payload = zlib.gzipSync(Buffer.from('data: {"hello":"gzip"}\n\ndata: [DONE]\n\n', 'utf8'));
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'content-encoding': 'gzip',
    });
    res.end(payload);
  });

  try {
    const res = await upstreamHttpFetch(`${gzipSrv.baseUrl}/sse`, { method: 'GET' });
    assert.equal(res.status, 200);
    const lines: string[] = [];
    for await (const line of iterateSSELines(res.body!, new AbortController().signal, 5_000)) {
      if (line.trim()) lines.push(line.trim());
    }
    assert.deepEqual(lines, ['data: {"hello":"gzip"}', 'data: [DONE]']);
  } finally {
    await gzipSrv.close();
  }

  let seenProxyUrl = '';
  let seenProxyAuth = '';
  const proxySrv = await startTempServer((req, res) => {
    seenProxyUrl = req.url ?? '';
    seenProxyAuth = String(req.headers['proxy-authorization'] ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"via":"proxy"}');
  });

  try {
    const proxyParsed = new URL(proxySrv.baseUrl);
    const proxyWithAuth = `http://alice:pass123@${proxyParsed.host}`;
    const res = await upstreamHttpFetch(
      'http://upstream.example.test/v1/models',
      { method: 'GET' },
      { env: { SNAPBUILD_LLM_PROXY: proxyWithAuth } },
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '{"via":"proxy"}');
    assert.equal(seenProxyUrl, 'http://upstream.example.test/v1/models');
    assert.ok(seenProxyAuth.startsWith('Basic '));
  } finally {
    await proxySrv.close();
  }

  const dropStreamSrv = await startTempServer((_req, res) => {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'transfer-encoding': 'chunked',
    });
    res.write('data: {"chunk":1}\n\n');
    setTimeout(() => {
      res.socket?.destroy();
    }, 30);
  });

  try {
    const controller = new AbortController();
    const { response, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      `${dropStreamSrv.baseUrl}/stream`,
      { method: 'POST', body: '{}' },
      controller.signal,
      { maxRetries: 0 },
    );
    const received: string[] = [];
    try {
      await assert.rejects(async () => {
        for await (const line of iterateSSELines(response.body!, controller.signal, 5_000)) {
          if (line.trim()) received.push(line.trim());
        }
      }, (err: unknown) => err instanceof ProviderRequestError && err.code === 'PROVIDER_STREAM_INTERRUPTED');
      assert.deepEqual(received, ['data: {"chunk":1}']);
    } finally {
      cleanupTotalTimer();
    }
  } finally {
    await dropStreamSrv.close();
  }
});

test('run_command 工具描述准确注入当前运行环境 Shell 提示（Windows cmd.exe / Docker Linux / POSIX）', () => {
  const winHint = formatRunCommandShellHint('local', 'win32');
  assert.match(winHint, /cmd\.exe/);
  assert.match(winHint, /list_files/);

  const dockerHint = formatRunCommandShellHint('docker', 'win32');
  assert.match(dockerHint, /Linux Docker/);
  assert.match(dockerHint, /\/bin\/sh/);

  const linuxHint = formatRunCommandShellHint('local', 'linux');
  assert.match(linuxHint, /POSIX Shell/);

  const tools = getBuiltinAgentTools({ allowAskUserQuestion: true, runCommandShellHint: winHint });
  const runCmdTool = tools.find((t) => t.name === 'run_command');
  const readTool = tools.find((t) => t.name === 'read_file');
  assert.ok(runCmdTool && runCmdTool.description.includes('cmd.exe'));
  assert.ok(readTool && !readTool.description.includes('cmd.exe'));
});

test('端到端：Agent 中途遭遇网络失败自动保存阶段版本与断点，续跑锁定阶段版本不回滚', async () => {
  let agentReqCount = 0;
  const mockLlmSrv = await startTempServer((req, res) => {
    let rawBody = '';
    req.on('data', (chunk) => {
      rawBody += chunk.toString('utf8');
    });
    req.on('end', () => {
      let isAgentTurn = false;
      try {
        const parsed = JSON.parse(rawBody) as { tools?: unknown[] };
        isAgentTurn = Array.isArray(parsed.tools) && parsed.tools.length > 0;
      } catch {
        isAgentTurn = false;
      }
      if (!isAgentTurn) {
        // 架构简报等非工具调用请求直接返回极简规划文本，聚焦验证 Agent 多步工具循环
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '架构简报：单页 Three.js 地球仪展示页。' }, finish_reason: 'stop' }],
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }

      agentReqCount += 1;
      if (agentReqCount === 1) {
        // 第 1 步：写入可运行的 src/App.tsx
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const appCode =
          'export default function App() {\n  return <main className="p-6"><h1>Earth Stage v1</h1></main>;\n}\n';
        const argsJson = JSON.stringify({ path: 'src/App.tsx', content: appCode });
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: '先写入 3D 地球仪主组件。',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_write_app_1',
                      type: 'function',
                      function: { name: 'write_file', arguments: argsJson },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 1200, completion_tokens: 180 },
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }

      // 第 2 步及所有自动重试全部断开连接，模拟真实线上 fetch failed
      req.socket.destroy();
    });
  });

  const prevRetries = process.env.SNAPBUILD_LLM_MAX_RETRIES;
  process.env.SNAPBUILD_LLM_MAX_RETRIES = '1';

  try {
    providerRegistry.updateProviderConfig('openai-compatible', {
      config: {
        preset: 'custom',
        baseUrl: `${mockLlmSrv.baseUrl}/v1`,
        model: 'mock-grok-4.7',
        supportsVision: true,
      },
      secrets: { apiKey: 'sk-test-local-mock' },
      setActive: true,
    });

    const session = createSession(db, {
      title: '3D 地球断点保全测试',
      frontendStack: 'react-ts',
      backendStack: 'none',
      ownerId: testUser.id,
    });

    const prepared = prepareGeneration(
      db,
      session.id,
      {
        prompt: '实现一个交互式 3D 地球仪页面',
        mode: 'agent',
        skipStylePreview: true,
      },
      testUser.id,
      testUser,
    );

    const events: GenerateSSEEvent[] = [];
    await executeGenerationStream(db, prepared, (evt) => {
      events.push(evt);
    });

    assert.ok(agentReqCount >= 3, `第 2 步应至少包含 1 次初始请求与 1 次自动重试（实际 Agent 请求总数 ${agentReqCount}）`);

    const versionCreatedEvt = events.find((e) => e.event === 'version_created');
    const errorEvt = events.find((e) => e.event === 'error');
    assert.ok(versionCreatedEvt && versionCreatedEvt.event === 'version_created', '中途中断前已写入的阶段代码必须落库并广播 version_created');
    assert.ok(errorEvt && errorEvt.event === 'error', '必须发射包含恢复元信息的 error 事件');

    const savedVersionId = versionCreatedEvt.data.version.id;
    assert.equal(errorEvt.data.savedVersionId, savedVersionId);
    assert.equal(errorEvt.data.stopReason, 'error');
    assert.equal(errorEvt.data.canContinue, true);
    assert.ok(errorEvt.data.checkpointSummary, 'error 事件应附带 checkpointSummary 供前端直接展示续跑卡');
    assert.match(errorEvt.data.message, /已自动保存中断前的阶段版本/);

    const updatedSession = getSession(db, session.id);
    assert.equal(updatedSession?.activeVersionId, savedVersionId, '会话 activeVersionId 必须指向保全的阶段版本');

    const savedFiles = getVersionFiles(db, savedVersionId);
    const savedApp = savedFiles.find((f) => f.path === 'src/App.tsx');
    assert.ok(savedApp && savedApp.content.includes('Earth Stage v1'));

    const run = getGenerationRun(db, prepared.runId);
    assert.equal(run?.status, 'error');
    assert.equal(run?.resultVersionId, savedVersionId);
    assert.equal(run?.canContinue, true);

    const checkpoint = getGenerationRunCheckpoint(db, prepared.runId);
    assert.equal(checkpoint?.baseVersionId, savedVersionId);

    const msgs = listMessages(db, session.id);
    const assistantMsg = msgs.find((m) => m.role === 'assistant');
    assert.equal(assistantMsg?.status, 'error');
    assert.equal(assistantMsg?.resultVersionId, savedVersionId);

    // 验证断点续跑 API 锁定保全后的阶段版本，绝不回滚丢失改动
    const continuePrepared = prepareContinueGeneration(
      db,
      session.id,
      prepared.runId,
      {
        userHint: '继续补齐城市列表和光照滑块',
      },
      testUser.id,
      testUser,
    );
    assert.equal(
      continuePrepared.baseVersion?.id,
      savedVersionId,
      '断点续跑必须以中断前自动保存的阶段版本为基线',
    );
  } finally {
    if (prevRetries === undefined) {
      delete process.env.SNAPBUILD_LLM_MAX_RETRIES;
    } else {
      process.env.SNAPBUILD_LLM_MAX_RETRIES = prevRetries;
    }
    await mockLlmSrv.close();
  }
});

test('端到端：上游返回 200 后在首包前中断空 SSE 流（0 chunk）时，Agent 单步自动无感重试并成功完成', async () => {
  let agentReqCount = 0;
  const mockLlmSrv = await startTempServer((req, res) => {
    let rawBody = '';
    req.on('data', (chunk) => {
      rawBody += chunk.toString('utf8');
    });
    req.on('end', () => {
      let isAgentTurn = false;
      try {
        const parsed = JSON.parse(rawBody) as { tools?: unknown[] };
        isAgentTurn = Array.isArray(parsed.tools) && parsed.tools.length > 0;
      } catch {
        isAgentTurn = false;
      }
      if (!isAgentTurn) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '架构简报：极简展示页。' }, finish_reason: 'stop' }],
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }

      agentReqCount += 1;
      if (agentReqCount === 1) {
        // 模拟 Nginx 先返回 200 SSE 头，随后 0 chunk 直接断开 socket
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'transfer-encoding': 'chunked',
        });
        res.flushHeaders();
        setTimeout(() => {
          res.socket?.destroy();
        }, 25);
        return;
      }

      if (agentReqCount === 2) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const appCode = 'export default function App() { return <div>Recovered Stream</div>; }\n';
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_write_recovered',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: 'src/App.tsx', content: appCode }),
                      },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'tool_calls' }],
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: '已完成构建。' }, finish_reason: 'stop' }],
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
    });
  });

  try {
    providerRegistry.updateProviderConfig('openai-compatible', {
      config: {
        preset: 'custom',
        baseUrl: `${mockLlmSrv.baseUrl}/v1`,
        model: 'mock-empty-stream',
        supportsVision: false,
      },
      secrets: { apiKey: 'sk-test-empty-stream' },
      setActive: true,
    });

    const session = createSession(db, {
      title: '空流中断自动重试测试',
      frontendStack: 'react-ts',
      backendStack: 'none',
      ownerId: testUser.id,
    });

    const prepared = prepareGeneration(
      db,
      session.id,
      {
        prompt: '生成一个简单展示页',
        mode: 'agent',
        skipStylePreview: true,
      },
      testUser.id,
      testUser,
    );

    const events: GenerateSSEEvent[] = [];
    await executeGenerationStream(db, prepared, (evt) => {
      events.push(evt);
    });

    assert.equal(
      events.some((e) => e.event === 'error'),
      false,
      '首包前空流中断自动重试后应无感完成，不应报 error',
    );
    const doneEvt = events.find((e) => e.event === 'done');
    assert.ok(doneEvt && doneEvt.event === 'done');
    assert.ok(doneEvt.data.versionId, '应成功产出新版本');
    assert.ok(agentReqCount >= 3, `应包含第 1 步空流失败、第 1 步重试成功、第 2 步收尾回复（实际 ${agentReqCount}）`);
  } finally {
    await mockLlmSrv.close();
  }
});
