import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { getDb } from '../src/db/index.js';
import { createSession, saveManualVersionAtomic } from '../src/db/repositories.js';
import { getBuiltinAgentTools, AGENT_TOOLS } from '../src/agent/tools.js';
import {
  foldMiddleToolOutputsInPlace,
  shouldRunArchitectBriefTurn,
} from '../src/services/generation/promptHelpers.js';
import {
  buildStaticBundleForShare,
  getShareStaticPreviewUrl,
  removeShareStaticBundle,
} from '../src/services/sandbox/shareStaticBuilder.js';
import {
  getWorkspacesDiskSummary,
  listWorkspaceSqliteDatabases,
  parseDotEnvContent,
  pruneStaleWorkspacesOnDisk,
  queryWorkspaceSqliteTable,
  readWorkspaceEnvRecord,
  readWorkspaceEnvVars,
  writeWorkspaceEnvVars,
} from '../src/services/sandbox/workspaceOpsService.js';
import {
  validateNpmPackageSpecifiers,
  workspaceSandboxManager,
} from '../src/services/sandbox/workspaceSandboxManager.js';
import { buildLivePreviewInspectBridgeScript } from '../src/services/sandbox/workspaceTemplates.js';
import {
  createShareForVersion,
  createShareUnlockToken,
  getShareUnlockCookieName,
  updateShareByOwner,
} from '../src/services/shareService.js';
import { augmentExportFilesWithScaffold } from '../src/services/zipScaffold.js';
import { getWorkspacesDir } from '../src/utils/paths.js';

function createTempDir(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

test('Wave 1: Vite 实时桥接脚本语法有效且包含 console / runtime_error / visual_health / nav 能力', () => {
  const script = buildLivePreviewInspectBridgeScript('abc123token', '/preview/s1/abc123token/');
  assert.ok(script.length > 500, '桥接脚本应非空');
  // 校验脚本在标准 JS 引擎中可无语法错误编译
  assert.doesNotThrow(() => new Function(script));
  for (const needle of [
    'snapbuild-sandbox',
    'snapbuild-host',
    'console',
    'runtime_error',
    'visual_health',
    'nav_state',
    'nav_back',
    'nav_forward',
    'nav_go',
    'toggle_inspect',
    'design_live_theme_tokens',
    '/preview/s1/abc123token',
  ]) {
    assert.ok(script.includes(needle), `桥接脚本缺少关键能力标识：${needle}`);
  }
});

test('Wave 1: install_packages 工具已注册且包名校验严格阻断命令注入', () => {
  const tools = getBuiltinAgentTools();
  assert.ok(
    tools.some((t) => t.name === 'install_packages'),
    'getBuiltinAgentTools() 应包含 install_packages',
  );
  assert.ok(
    AGENT_TOOLS.some((t) => t.name === 'install_packages'),
    'AGENT_TOOLS 应包含 install_packages',
  );

  const valid = validateNpmPackageSpecifiers(['three', '@types/three', 'clsx@^2.1.0', 'three']);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(valid.packages, ['three', '@types/three', 'clsx@^2.1.0']);
  }

  for (const bad of [
    [],
    ['three && whoami'],
    ['--registry=https://evil.example'],
    ['../local-escape'],
    ['three;rm -rf /'],
    ['$(id)'],
  ]) {
    const res = validateNpmPackageSpecifiers(bad);
    assert.equal(res.ok, false, `非法包名应被拦截：${JSON.stringify(bad)}`);
  }
});

test('Wave 2: 智能双阶段门控对单模型首版与双模型常规增量跳过前置简报，仅复杂双模型启用', () => {
  const base = {
    activeMode: 'agent' as const,
    effectiveEnableDualAgent: true,
    hasDistinctThinkingModel: true,
    thinkingModelConfigured: true,
    hasBaseVersion: false,
    stackChanged: false,
    prompt: '做一个简约待办管理应用',
    approvedPlanText: null,
    isPureConversationalTurn: false,
    isFastLocalEditTurn: false,
    isContinuation: false,
    hasParentRun: false,
    initialContinuationDepth: 0,
    isAutoHeal: false,
  };

  // 单模型首版：直接由执行模型推进，不额外浪费 40s+ 调用自身
  assert.equal(
    shouldRunArchitectBriefTurn({ ...base, hasDistinctThinkingModel: false }),
    false,
  );
  // 双模型首版：启用思考模型架构简报
  assert.equal(shouldRunArchitectBriefTurn(base), true);
  // 双模型常规增量修改：直接跳过
  assert.equal(
    shouldRunArchitectBriefTurn({
      ...base,
      hasBaseVersion: true,
      prompt: '在右侧抽屉里加一个筛选器并支持按状态排序',
    }),
    false,
  );
  // 双模型显式整站重做：启用思考模型
  assert.equal(
    shouldRunArchitectBriefTurn({
      ...base,
      hasBaseVersion: true,
      prompt: '全部重写成深色极简控制面板风格',
    }),
    true,
  );
  // 双模型长篇多模块需求：启用思考模型
  assert.equal(
    shouldRunArchitectBriefTurn({
      ...base,
      hasBaseVersion: true,
      prompt: '新增多租户权限管理与审计模块，'.repeat(25),
    }),
    true,
  );
});

test('Wave 2: foldMiddleToolOutputsInPlace 优先折叠已过期的 read_file 快照并保留首尾轮次', () => {
  const longCode = `export default function App() {\n${'  // sample line\n'.repeat(60)}}\n`;
  const messages: Parameters<typeof foldMiddleToolOutputsInPlace>[0] = [
    { role: 'user', content: 'turn 0' },
    { role: 'assistant', content: 'turn 1' },
    // 中间轮次：早期读取 src/App.tsx（后续将被 patch_file 修改）
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'src/App.tsx' } }],
    },
    { role: 'tool', toolCallId: 'c1', toolName: 'read_file', content: longCode },
    // 后续修改 src/App.tsx，使上面的 read_file 过期
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c2', name: 'patch_file', arguments: { path: 'src/App.tsx' } }],
    },
    { role: 'tool', toolCallId: 'c2', toolName: 'patch_file', content: 'patched ok' },
    // 尾部保留轮次
    { role: 'assistant', content: 't4' },
    { role: 'assistant', content: 't5' },
    { role: 'assistant', content: 't6' },
    { role: 'assistant', content: 't7' },
  ];

  const changed = foldMiddleToolOutputsInPlace(messages);
  assert.equal(changed, true);
  assert.match(messages[3].content, /已折叠过期 read_file\(src\/App\.tsx\)/);
  assert.ok(messages[3].content.length < 180);
  // 首尾消息未被篡改
  assert.equal(messages[0].content, 'turn 0');
  assert.equal(messages[messages.length - 1].content, 't7');
});

test('Wave 3: 会话 .env 读写、ZIP 导出隐私拦截、SQLite 只读表检视与磁盘过期清理', () => {
  const prevDataDir = process.env.SNAPBUILD_DATA_DIR;
  const tmpData = createTempDir('snapbuild-v028-ops-');
  process.env.SNAPBUILD_DATA_DIR = tmpData;

  try {
    const sid = 'sess-ops-test-01';
    const saved = writeWorkspaceEnvVars(sid, [
      { key: 'api_key', value: 'sk-test-secret-123' },
      { key: 'APP_TITLE', value: 'Hello World #1' },
    ]);
    assert.deepEqual(saved, [
      { key: 'API_KEY', value: 'sk-test-secret-123' },
      { key: 'APP_TITLE', value: 'Hello World #1' },
    ]);

    const readBack = readWorkspaceEnvVars(sid);
    assert.deepEqual(readBack, saved);

    const workDir = path.join(getWorkspacesDir(), sid);
    const envRec = readWorkspaceEnvRecord(workDir);
    assert.equal(envRec.API_KEY, 'sk-test-secret-123');
    assert.equal(envRec.APP_TITLE, 'Hello World #1');

    // 非法键名必须被拒绝
    assert.throws(() => writeWorkspaceEnvVars(sid, [{ key: 'BAD-KEY;rm', value: '1' }]));

    // parseDotEnvContent 兼容注释与引号
    const parsed = parseDotEnvContent('# comment\nFOO="bar baz"\nEMPTY=\n');
    assert.deepEqual(parsed, [
      { key: 'FOO', value: 'bar baz' },
      { key: 'EMPTY', value: '' },
    ]);

    // ZIP / GitHub 脚手架导出必须剥离 .env / .env.local，仅保留 .env.example
    const exported = augmentExportFilesWithScaffold({
      files: [
        { path: 'src/App.tsx', content: 'export default function App() { return <div />; }' },
        { path: '.env', content: 'SECRET=leak' },
        { path: 'backend/.env.local', content: 'DB_PASS=leak' },
        { path: '.env.example', content: 'SECRET=placeholder' },
      ],
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
      title: 'Env Guard Test',
    });
    const exportedPaths = new Set(exported.map((f) => f.path));
    assert.equal(exportedPaths.has('.env'), false);
    assert.equal(exportedPaths.has('backend/.env.local'), false);
    assert.equal(exportedPaths.has('.env.example'), true);

    // SQLite 只读检视：在工作区创建真实数据库并查询
    const dbFile = path.join(workDir, 'backend', 'app.db');
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    const sampleDb = new DatabaseSync(dbFile);
    try {
      sampleDb.exec(`
        CREATE TABLE todos (id INTEGER PRIMARY KEY, title TEXT NOT NULL, done INTEGER DEFAULT 0);
        INSERT INTO todos (title, done) VALUES ('Write tests', 1), ('Ship v0.28.0', 0);
      `);
    } finally {
      sampleDb.close();
    }

    const dbs = listWorkspaceSqliteDatabases(sid);
    assert.equal(dbs.length, 1);
    assert.equal(dbs[0].relativePath, 'backend/app.db');
    assert.deepEqual(dbs[0].tables, [{ name: 'todos', rowCount: 2 }]);

    const preview = queryWorkspaceSqliteTable(sid, 'backend/app.db', 'todos', 10);
    assert.deepEqual(preview.columns, ['id', 'title', 'done']);
    assert.equal(preview.totalRows, 2);
    assert.equal(preview.rows.length, 2);
    assert.equal(preview.rows[0].title, 'Write tests');

    // 磁盘统计与 TTL 清理：活跃工作区受保护，过期闲置工作区被清理
    const staleSid = 'sess-stale-old-02';
    const staleDir = path.join(getWorkspacesDir(), staleSid);
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, 'junk.txt'), 'x'.repeat(2048), 'utf8');
    const oldTime = new Date(Date.now() - 10 * 3600_000);
    fs.utimesSync(staleDir, oldTime, oldTime);

    const beforeSummary = getWorkspacesDiskSummary();
    assert.equal(beforeSummary.workspaceCount, 2);

    const pruned = pruneStaleWorkspacesOnDisk({
      activeSessionIds: new Set([sid]),
      ttlHours: 2,
      maxDiskMb: 512,
    });
    assert.equal(pruned.removedCount, 1);
    assert.ok(pruned.freedBytes >= 2048);
    assert.equal(fs.existsSync(staleDir), false);
    assert.equal(fs.existsSync(workDir), true);
  } finally {
    if (prevDataDir === undefined) delete process.env.SNAPBUILD_DATA_DIR;
    else process.env.SNAPBUILD_DATA_DIR = prevDataDir;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Wave 1 端到端: 公开分享真实 Vite 静态打包与 /share-assets/:slug/ 密码鉴权 + SPA 回退', async () => {
  const prevDataDir = process.env.SNAPBUILD_DATA_DIR;
  const tmpData = createTempDir('snapbuild-v028-share-');
  process.env.SNAPBUILD_DATA_DIR = tmpData;

  let createdSlug: string | null = null;
  let db: ReturnType<typeof getDb> | null = null;
  try {
    db = getDb();
    const ownerId = 'usr_share_tester';
    const session = createSession(db, {
      title: 'Vite Share E2E',
      frontendStack: 'react-ts',
      backendStack: 'none',
      ownerId,
    });
    const { version } = saveManualVersionAtomic(
      db,
      session.id,
      {
        parentVersionId: null,
        entryFile: 'src/App.tsx',
        title: 'Vite Share E2E',
        summary: 'Test static Vite share build',
        files: [
          {
            path: 'src/App.tsx',
            content: `export default function App() {
  return <main className="p-8"><h1>SnapBuild Static Vite Share</h1></main>;
}\n`,
          },
        ],
      },
      ownerId,
      true,
    );

    const share = createShareForVersion(db, {
      sessionId: session.id,
      versionId: version.id,
      ownerId,
      input: { title: 'Vite Share E2E', allowCodeView: true, allowFork: true },
    });
    createdSlug = share.slug;

    const built = await buildStaticBundleForShare({
      db,
      slug: share.slug,
      sessionId: session.id,
      files: [
        {
          path: 'src/App.tsx',
          content: `export default function App() {
  return <main className="p-8"><h1>SnapBuild Static Vite Share</h1></main>;
}\n`,
        },
      ],
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
      title: 'Vite Share E2E',
    });

    assert.equal(built.ok, true, `Vite 静态分享构建失败：${built.error ?? ''}`);
    assert.equal(built.staticPreviewUrl, `/share-assets/${share.slug}/`);
    assert.equal(getShareStaticPreviewUrl(share.slug), `/share-assets/${share.slug}/`);

    const app = createApp();
    // 1. 公开分享直接访问 index.html 与 SPA 子路由回退
    const rootRes = await app.request(`/share-assets/${share.slug}/`);
    assert.equal(rootRes.status, 200);
    const html = await rootRes.text();
    assert.ok(html.includes(`/share-assets/${share.slug}/assets/`), 'HTML 应引用带 share base 的静态资产');
    assert.ok(html.includes('data-snapbuild-base-shim'), 'HTML 应注入根路径兼容 shim');

    const spaRes = await app.request(`/share-assets/${share.slug}/subroute/detail`);
    assert.equal(spaRes.status, 200);
    assert.ok((await spaRes.text()).includes('data-snapbuild-base-shim'));

    // 2. 设置分享密码后，未解锁访客必须被 401 拒绝，携带有效解锁 Cookie 后放行
    updateShareByOwner(db, {
      shareId: share.id,
      ownerId,
      input: { password: 'secret-pass' },
    });
    const lockedRes = await app.request(`/share-assets/${share.slug}/`);
    assert.equal(lockedRes.status, 401);

    const recordRow = db
      .prepare('SELECT * FROM shared_artifacts WHERE slug = ?')
      .get(share.slug) as { password_hash: string };
    const { token } = createShareUnlockToken({
      slug: share.slug,
      passwordHash: recordRow.password_hash,
      expiresAt: null,
    } as Parameters<typeof createShareUnlockToken>[0]);
    const cookieName = getShareUnlockCookieName(share.slug);
    const unlockedRes = await app.request(`/share-assets/${share.slug}/`, {
      headers: { Cookie: `${cookieName}=${token}` },
    });
    assert.equal(unlockedRes.status, 200);

    // 3. 删除分享静态产物后 URL 回到 null
    removeShareStaticBundle(share.slug);
    assert.equal(getShareStaticPreviewUrl(share.slug), null);
    createdSlug = null;
  } finally {
    if (createdSlug) removeShareStaticBundle(createdSlug);
    await workspaceSandboxManager.stopAll();
    try {
      db?.close();
    } catch {
      // ignore
    }
    if (prevDataDir === undefined) delete process.env.SNAPBUILD_DATA_DIR;
    else process.env.SNAPBUILD_DATA_DIR = prevDataDir;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
