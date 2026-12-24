import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { initDatabase } from '../src/db/index.js';
import {
  createSession,
  getGenerationRun,
  getGenerationRunCheckpoint,
  getSession,
  getVersionFiles,
  reconcileInterruptedRunsOnStartup,
} from '../src/db/repositories.js';
import {
  acquireBrowserInspectSlot,
  buildHeadlessChromeArgs,
  checkBrowserInspectPreconditions,
  getActiveBrowserInspectConcurrency,
  getBrowserInspectGuardConfig,
  parseMemAvailableMbFromProcMeminfo,
} from '../src/services/sandbox/browserResourceGuard.js';
import { inspectLivePreviewUrl } from '../src/services/sandbox/liveBrowserInspector.js';
import { runRenderCritic } from '../src/services/renderCriticService.js';
import { ensureWorkspaceScaffold } from '../src/services/sandbox/workspaceTemplates.js';
import {
  collectRecoverableWorkspaceFiles,
  inspectRecoverableWorkspace,
  recoverWorkspaceSnapshotAtomic,
} from '../src/services/sandbox/workspaceRecoveryService.js';
import { getWorkspacesDir } from '../src/utils/paths.js';

function createTempDir(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

test('启动自愈：reconcileInterruptedRunsOnStartup 原子清理僵尸 running/streaming 状态且不触碰已完成记录', () => {
  const tmpDir = createTempDir('snapbuild-reconcile-');
  const dbPath = path.join(tmpDir, 'reconcile.db');
  const db = initDatabase(dbPath);
  try {
    const ownerId = 'usr_reconcile_1';
    const session = createSession(db, {
      title: '重启中断会话',
      frontendStack: 'react-ts',
      backendStack: 'none',
      ownerId,
    });

    const now = Date.now();
    const msgStreamingId = crypto.randomUUID();
    const msgCompletedId = crypto.randomUUID();
    const runRunningId = crypto.randomUUID();
    const runCompletedId = crypto.randomUUID();

    db.prepare(
      `INSERT INTO messages (id, session_id, role, content, base_version_id, result_version_id, run_id, status, error_message, token_usage, created_at)
       VALUES (?, ?, 'assistant', '正在写入代码...', NULL, NULL, ?, 'streaming', NULL, NULL, ?)`,
    ).run(msgStreamingId, session.id, runRunningId, now - 15_000);

    db.prepare(
      `INSERT INTO messages (id, session_id, role, content, base_version_id, result_version_id, run_id, status, error_message, token_usage, created_at)
       VALUES (?, ?, 'assistant', '已完成版本', NULL, NULL, ?, 'completed', NULL, NULL, ?)`,
    ).run(msgCompletedId, session.id, runCompletedId, now - 60_000);

    db.prepare(
      `INSERT INTO generation_runs (
        id, session_id, message_id, base_version_id, result_version_id,
        mode, provider_id, model_name, active_skills_json, status,
        step_count, tool_call_count, input_tokens, output_tokens,
        cached_input_tokens, is_byok, duration_ms, stop_reason,
        continuation_count, parent_run_id, checkpoint_json,
        error_code, error_message, created_at, finished_at
      ) VALUES (?, ?, ?, NULL, NULL, 'agent', 'openai-compatible', 'gpt-test', '[]', 'running', 3, 5, 1000, 500, 0, 0, 0, NULL, 0, NULL, NULL, NULL, NULL, ?, NULL)`,
    ).run(runRunningId, session.id, msgStreamingId, now - 15_000);

    db.prepare(
      `INSERT INTO generation_runs (
        id, session_id, message_id, base_version_id, result_version_id,
        mode, provider_id, model_name, active_skills_json, status,
        step_count, tool_call_count, input_tokens, output_tokens,
        cached_input_tokens, is_byok, duration_ms, stop_reason,
        continuation_count, parent_run_id, checkpoint_json,
        error_code, error_message, created_at, finished_at
      ) VALUES (?, ?, ?, NULL, NULL, 'agent', 'openai-compatible', 'gpt-test', '[]', 'completed', 2, 3, 500, 200, 0, 0, 3200, 'completed', 0, NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(runCompletedId, session.id, msgCompletedId, now - 60_000, now - 56_800);

    const res = reconcileInterruptedRunsOnStartup(db, now);
    assert.equal(res.reconciledRuns, 1);
    assert.equal(res.reconciledMessages, 1);
    assert.deepEqual(res.runIds, [runRunningId]);
    assert.deepEqual(res.sessionIds, [session.id]);

    const updatedRun = getGenerationRun(db, runRunningId)!;
    assert.equal(updatedRun.status, 'aborted');
    assert.equal(updatedRun.stopReason, 'server_restarted');
    assert.equal(updatedRun.errorCode, 'SERVER_RESTARTED');
    assert.equal(updatedRun.finishedAt, now);
    assert.ok(updatedRun.durationMs >= 15_000);

    const untouchedRun = getGenerationRun(db, runCompletedId)!;
    assert.equal(untouchedRun.status, 'completed');
    assert.equal(untouchedRun.stopReason, 'completed');

    const msgRow = db
      .prepare('SELECT status, error_message FROM messages WHERE id = ?')
      .get(msgStreamingId) as { status: string; error_message: string | null };
    assert.equal(msgRow.status, 'aborted');
    assert.ok(msgRow.error_message && msgRow.error_message.includes('重启'));

    const doneMsgRow = db
      .prepare('SELECT status FROM messages WHERE id = ?')
      .get(msgCompletedId) as { status: string };
    assert.equal(doneMsgRow.status, 'completed');

    // 幂等性：再次执行应清理 0 条
    const second = reconcileInterruptedRunsOnStartup(db, now + 1000);
    assert.equal(second.reconciledRuns, 0);
    assert.equal(second.reconciledMessages, 0);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('工作区快照恢复：严格过滤噪音/二进制/敏感文件、不误报空脚手架、单事务 file_blobs 去重入库并回填中断 run', () => {
  const prevDataDir = process.env.SNAPBUILD_DATA_DIR;
  const tmpData = createTempDir('snapbuild-ws-recover-');
  process.env.SNAPBUILD_DATA_DIR = tmpData;
  const db = initDatabase(path.join(tmpData, 'snapbuild.db'));

  try {
    const ownerId = 'usr_recover_tester';
    const session = createSession(db, {
      title: '中断前已落盘工程',
      frontendStack: 'react-ts',
      backendStack: 'none',
      ownerId,
    });

    const workDir = path.join(getWorkspacesDir(), session.id);
    // 1. 仅存在默认初始化脚手架时，严禁误报存在可恢复代码
    ensureWorkspaceScaffold({
      workDir,
      frontendStack: 'react-ts',
      backendStack: 'none',
      title: session.title,
    });
    const emptyInspect = inspectRecoverableWorkspace(db, session);
    assert.equal(emptyInspect.hasRecoverableWorkspace, false);

    // 2. 写入真实业务源码 + 各类应被排除的目录/文件 + 需保留的 public/assets 媒体
    fs.writeFileSync(
      path.join(workDir, 'src', 'App.tsx'),
      `import { Hero } from './components/Hero';\nexport default function App() { return <Hero />; }\n`,
      'utf8',
    );
    fs.mkdirSync(path.join(workDir, 'src', 'components'), { recursive: true });
    fs.writeFileSync(
      path.join(workDir, 'src', 'components', 'Hero.tsx'),
      `export function Hero() { return <section className="p-8"><h1>Recovered App</h1></section>; }\n`,
      'utf8',
    );
    // 噪音/禁止采集目录与文件
    fs.mkdirSync(path.join(workDir, 'node_modules', 'fake-pkg'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'node_modules', 'fake-pkg', 'index.js'), 'module.exports=1', 'utf8');
    fs.mkdirSync(path.join(workDir, '.vite'), { recursive: true });
    fs.writeFileSync(path.join(workDir, '.vite', 'cache.json'), '{}', 'utf8');
    fs.mkdirSync(path.join(workDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'dist', 'bundle.js'), 'console.log(1)', 'utf8');
    fs.mkdirSync(path.join(workDir, '.snapbuild'), { recursive: true });
    fs.writeFileSync(path.join(workDir, '.snapbuild', 'dev.log'), 'vite ready', 'utf8');
    fs.writeFileSync(path.join(workDir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8');
    fs.writeFileSync(path.join(workDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9', 'utf8');
    fs.writeFileSync(path.join(workDir, 'yarn.lock'), '# yarn lock', 'utf8');
    fs.writeFileSync(path.join(workDir, '.env'), 'SECRET_KEY=must-not-recover\n', 'utf8');
    fs.writeFileSync(path.join(workDir, 'src', 'binary.txt'), Buffer.from([0x89, 0x50, 0x00, 0x47]));
    // 需完整保留在磁盘的静态媒体资源
    const mediaPath = path.join(workDir, 'public', 'assets', 'hero.png');
    fs.mkdirSync(path.dirname(mediaPath), { recursive: true });
    fs.writeFileSync(mediaPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

    // 模拟一次启动自愈后的中断 run + message
    const now = Date.now();
    const userMsgId = crypto.randomUUID();
    const assistantMsgId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO messages (id, session_id, role, content, status, created_at)
       VALUES (?, ?, 'user', '做一个极简产品发布页', 'completed', ?)`,
    ).run(userMsgId, session.id, now - 5000);
    db.prepare(
      `INSERT INTO messages (id, session_id, role, content, run_id, status, error_message, created_at)
       VALUES (?, ?, 'assistant', '已写入部分文件...', ?, 'aborted', '服务端重启中断', ?)`,
    ).run(assistantMsgId, session.id, runId, now - 4000);
    db.prepare(
      `INSERT INTO generation_runs (
        id, session_id, message_id, base_version_id, result_version_id,
        mode, provider_id, model_name, active_skills_json, status,
        step_count, tool_call_count, input_tokens, output_tokens,
        cached_input_tokens, is_byok, duration_ms, stop_reason,
        continuation_count, parent_run_id, checkpoint_json,
        error_code, error_message, created_at, finished_at
      ) VALUES (?, ?, ?, NULL, NULL, 'agent', 'openai-compatible', 'gpt-test', '[]', 'aborted', 2, 4, 800, 400, 0, 0, 4000, 'server_restarted', 0, NULL, NULL, 'SERVER_RESTARTED', '服务重启中断', ?, ?)`,
    ).run(runId, session.id, assistantMsgId, now - 4000, now);

    // 校验文件过滤规则
    const collected = collectRecoverableWorkspaceFiles(session.id);
    assert.ok(collected.files.has('src/App.tsx'));
    assert.ok(collected.files.has('src/components/Hero.tsx'));
    for (const excluded of [
      'node_modules/fake-pkg/index.js',
      '.vite/cache.json',
      'dist/bundle.js',
      '.snapbuild/dev.log',
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      '.env',
      'src/binary.txt',
      'public/assets/hero.png',
    ]) {
      assert.equal(collected.files.has(excluded), false, `不应采集被排除的文件：${excluded}`);
    }

    const preInspect = inspectRecoverableWorkspace(db, session);
    assert.equal(preInspect.hasRecoverableWorkspace, true);
    assert.ok(preInspect.changedFileCount >= 2);
    assert.ok(preInspect.sampleFiles.includes('src/components/Hero.tsx'));

    // 3. 执行单事务快照恢复
    const recovered = recoverWorkspaceSnapshotAtomic(db, {
      sessionId: session.id,
      ownerId,
      strictOwnerMatch: true,
    });
    assert.equal(recovered.version.versionNumber, 1);
    assert.equal(recovered.version.source, 'restore');
    assert.equal(recovered.version.entryFile, 'src/App.tsx');
    assert.equal(recovered.session.activeVersionId, recovered.version.id);
    assert.equal(recovered.session.latestVersionNumber, 1);
    assert.equal(recovered.recoveredRunId, runId);
    assert.equal(recovered.recoverableWorkspace.hasRecoverableWorkspace, false);

    // 校验 file_blobs 去重入库与 version_files 一致性
    const dbFiles = getVersionFiles(db, recovered.version.id);
    assert.ok(dbFiles.some((f) => f.path === 'src/components/Hero.tsx'));
    const blobCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM file_blobs')
      .get() as { cnt: number };
    assert.ok(blobCountRow.cnt >= dbFiles.length);

    // 校验中断 run、助手消息与续跑断点已回填 result_version_id
    const backfilledRun = getGenerationRun(db, runId)!;
    assert.equal(backfilledRun.resultVersionId, recovered.version.id);
    const backfilledCkpt = getGenerationRunCheckpoint(db, runId)!;
    assert.equal(backfilledCkpt.baseVersionId, recovered.version.id);
    assert.equal(backfilledCkpt.originalPrompt, '做一个极简产品发布页');

    const backfilledMsg = db
      .prepare('SELECT result_version_id FROM messages WHERE id = ?')
      .get(assistantMsgId) as { result_version_id: string | null };
    assert.equal(backfilledMsg.result_version_id, recovered.version.id);

    // 校验磁盘 public/assets 静态媒体完好保留
    assert.equal(fs.existsSync(mediaPath), true);

    // 4. 重复恢复无新改动时返回 WORKSPACE_NOTHING_TO_RECOVER，绝不制造空版本
    const freshSession = getSession(db, session.id)!;
    assert.equal(inspectRecoverableWorkspace(db, freshSession).hasRecoverableWorkspace, false);
    assert.throws(
      () =>
        recoverWorkspaceSnapshotAtomic(db, {
          sessionId: session.id,
          ownerId,
          strictOwnerMatch: true,
        }),
      (err: unknown) =>
        Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'WORKSPACE_NOTHING_TO_RECOVER'),
    );
  } finally {
    db.close();
    if (prevDataDir === undefined) delete process.env.SNAPBUILD_DATA_DIR;
    else process.env.SNAPBUILD_DATA_DIR = prevDataDir;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('无头浏览器资源防护：开关关闭、低内存优雅降级、/proc/meminfo 解析、并发信号量与启动参数', async () => {
  const prevEnabled = process.env.SNAPBUILD_VISUAL_INSPECT_ENABLED;
  const prevConc = process.env.SNAPBUILD_INSPECT_MAX_CONCURRENCY;
  const prevMinFree = process.env.SNAPBUILD_INSPECT_MIN_FREE_MB;

  try {
    // 1. /proc/meminfo 解析（kB -> MB）
    const meminfoSample = [
      'MemTotal:        1677720 kB',
      'MemFree:          112000 kB',
      'MemAvailable:     524288 kB',
      'Buffers:           45000 kB',
    ].join('\n');
    assert.equal(parseMemAvailableMbFromProcMeminfo(meminfoSample), 512);
    assert.equal(parseMemAvailableMbFromProcMeminfo('MemTotal: 1000 kB'), null);

    // 2. 启动参数必含 --disable-dev-shm-usage 与减内存参数
    const args = buildHeadlessChromeArgs('/tmp/profile-1');
    assert.ok(args.includes('--disable-dev-shm-usage'));
    assert.ok(args.includes('--disable-gpu-shader-disk-cache'));
    assert.ok(args.includes('--no-sandbox'));

    // 3. 总开关 SNAPBUILD_VISUAL_INSPECT_ENABLED=false -> skipped_disabled，不启动 Chrome
    process.env.SNAPBUILD_VISUAL_INSPECT_ENABLED = 'false';
    process.env.SNAPBUILD_INSPECT_MIN_FREE_MB = '0';
    const disabledCheck = checkBrowserInspectPreconditions();
    assert.equal(disabledCheck.ok, false);
    if (!disabledCheck.ok) {
      assert.equal(disabledCheck.skipReason, 'skipped_disabled');
    }

    const liveDisabled = await inspectLivePreviewUrl({
      baseUrl: 'http://127.0.0.1:59999/',
    });
    assert.equal(liveDisabled.skipped, true);
    assert.equal(liveDisabled.passed, true);
    assert.equal(liveDisabled.skipReason, 'skipped_disabled');

    const tmpDir = createTempDir('snapbuild-guard-critic-');
    const db = initDatabase(path.join(tmpDir, 'critic.db'));
    try {
      const criticDisabled = await runRenderCritic({
        db,
        files: new Map([['src/App.tsx', 'export default function App(){return null}']]),
        frontendStack: 'react-ts',
        backendStack: 'none',
      });
      assert.equal(criticDisabled.skipped, true);
      assert.equal(criticDisabled.passed, true);
      assert.equal(criticDisabled.skipReason, 'skipped_disabled');

      // 4. 低内存拦截 SNAPBUILD_INSPECT_MIN_FREE_MB=512，当前仅 256MB -> skipped_low_memory
      process.env.SNAPBUILD_VISUAL_INSPECT_ENABLED = 'true';
      process.env.SNAPBUILD_INSPECT_MIN_FREE_MB = '512';
      const lowMemCheck = checkBrowserInspectPreconditions({ getFreeMb: () => 256 });
      assert.equal(lowMemCheck.ok, false);
      if (!lowMemCheck.ok) {
        assert.equal(lowMemCheck.skipReason, 'skipped_low_memory');
      }

      const liveLowMem = await inspectLivePreviewUrl({
        baseUrl: 'http://127.0.0.1:59999/',
        getFreeMemoryMb: () => 256,
      });
      assert.equal(liveLowMem.skipped, true);
      assert.equal(liveLowMem.passed, true);
      assert.equal(liveLowMem.skipReason, 'skipped_low_memory');

      const criticLowMem = await runRenderCritic({
        db,
        files: new Map([['src/App.tsx', 'export default function App(){return null}']]),
        frontendStack: 'react-ts',
        backendStack: 'none',
        getFreeMemoryMb: () => 256,
      });
      assert.equal(criticLowMem.skipped, true);
      assert.equal(criticLowMem.passed, true);
      assert.equal(criticLowMem.skipReason, 'skipped_low_memory');

      // 内存充足时放行前置检查
      const okMemCheck = checkBrowserInspectPreconditions({ getFreeMb: () => 1024 });
      assert.equal(okMemCheck.ok, true);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 5. 全局并发信号量：SNAPBUILD_INSPECT_MAX_CONCURRENCY=1 严格串行，支持 AbortSignal 退出队列
    process.env.SNAPBUILD_INSPECT_MAX_CONCURRENCY = '1';
    assert.equal(getBrowserInspectGuardConfig().maxConcurrency, 1);

    const release1 = await acquireBrowserInspectSlot();
    assert.equal(getActiveBrowserInspectConcurrency(), 1);

    const ac = new AbortController();
    const cancelledWait = acquireBrowserInspectSlot(ac.signal);
    ac.abort();
    await assert.rejects(cancelledWait, /取消/);

    let secondAcquired = false;
    const secondPromise = acquireBrowserInspectSlot().then((rel) => {
      secondAcquired = true;
      return rel;
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(secondAcquired, false, '并发上限为 1 时第二个调用必须排队等待');

    release1();
    const release2 = await secondPromise;
    assert.equal(secondAcquired, true);
    assert.equal(getActiveBrowserInspectConcurrency(), 1);
    release2();
    assert.equal(getActiveBrowserInspectConcurrency(), 0);
  } finally {
    if (prevEnabled === undefined) delete process.env.SNAPBUILD_VISUAL_INSPECT_ENABLED;
    else process.env.SNAPBUILD_VISUAL_INSPECT_ENABLED = prevEnabled;
    if (prevConc === undefined) delete process.env.SNAPBUILD_INSPECT_MAX_CONCURRENCY;
    else process.env.SNAPBUILD_INSPECT_MAX_CONCURRENCY = prevConc;
    if (prevMinFree === undefined) delete process.env.SNAPBUILD_INSPECT_MIN_FREE_MB;
    else process.env.SNAPBUILD_INSPECT_MIN_FREE_MB = prevMinFree;
  }
});
