import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';

const tempDataDir = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-live-draft-undo-')),
);
process.env.SNAPBUILD_DATA_DIR = tempDataDir;
process.env.SNAPBUILD_SANDBOX_PROVIDER = 'local';

const { initDatabase } = await import('../src/db/index.js');
const { createSession, saveManualVersionAtomic } = await import('../src/db/repositories.js');
const { workspaceSandboxManager } = await import('../src/services/sandbox/workspaceSandboxManager.js');

let db: DatabaseSync;
const ownerId = 'anon_0123456789abcdef0123456789abcdef';

const baseA = 'export const a = "A0";\n';
const baseB = 'export const b = "B0";\n';
const baseC = 'export const c = "C0";\n';

before(() => {
  db = initDatabase();
});

after(async () => {
  await workspaceSandboxManager.stopAll().catch(() => {});
  try {
    db?.close();
  } catch {
    // ignore
  }
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

function makeSession(files: Array<{ path: string; content: string }>) {
  const session = createSession(db, { title: 'draft undo', ownerId, frontendStack: 'react-ts', backendStack: 'none' });
  const { version } = saveManualVersionAtomic(
    db,
    session.id,
    { parentVersionId: null, entryFile: 'src/A.ts', summary: 'base', files },
    ownerId,
  );
  const workDir = workspaceSandboxManager.getSessionWorkDir(session.id);
  for (const f of files) {
    const dest = path.join(workDir, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.content, 'utf8');
  }
  return { session, version, workDir };
}

function read(workDir: string, rel: string): string | null {
  const dest = path.join(workDir, rel);
  return fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
}

test('只撤销部分草稿时，消失的草稿路径恢复为基准内容，其余草稿保留', () => {
  const { session, version, workDir } = makeSession([
    { path: 'src/A.ts', content: baseA },
    { path: 'src/B.ts', content: baseB },
  ]);
  const sync = (body: Record<string, unknown>) =>
    workspaceSandboxManager.syncDraftFilesToLiveWorkspace({
      db,
      sessionId: session.id,
      ownerId,
      versionId: version.id,
      ...body,
    });

  sync({ files: { 'src/A.ts': 'A1', 'src/B.ts': 'B1' } });
  assert.equal(read(workDir, 'src/A.ts'), 'A1');
  assert.equal(read(workDir, 'src/B.ts'), 'B1');

  // A 恢复为基准内容后会从 draftFiles 移除，前端只发送剩余草稿 B
  sync({ files: { 'src/B.ts': 'B1' } });
  assert.equal(read(workDir, 'src/A.ts'), baseA, '撤销 A 后实时工作区的 A 应恢复基准内容');
  assert.equal(read(workDir, 'src/B.ts'), 'B1', 'B 应保持草稿内容');
});

test('存在其他草稿时，删除新建草稿文件会从实时工作区移除；撤销原有文件删除会恢复该文件', () => {
  const { session, version, workDir } = makeSession([
    { path: 'src/A.ts', content: baseA },
    { path: 'src/B.ts', content: baseB },
    { path: 'src/C.ts', content: baseC },
  ]);
  const sync = (body: Record<string, unknown>) =>
    workspaceSandboxManager.syncDraftFilesToLiveWorkspace({
      db,
      sessionId: session.id,
      ownerId,
      versionId: version.id,
      ...body,
    });

  // 新建 src/New.ts，同时修改 B
  sync({ files: { 'src/New.ts': 'new', 'src/B.ts': 'B1' } });
  assert.equal(read(workDir, 'src/New.ts'), 'new');

  // 删除新建文件，B 仍是草稿
  sync({ files: { 'src/B.ts': 'B1' } });
  assert.equal(read(workDir, 'src/New.ts'), null, '删除新建草稿文件后应从实时工作区移除');
  assert.equal(read(workDir, 'src/B.ts'), 'B1');

  // 删除原有文件 C，同时 B 仍是草稿
  sync({ files: { 'src/B.ts': 'B1' }, deletedPaths: ['src/C.ts'] });
  assert.equal(read(workDir, 'src/C.ts'), null);

  // 撤销对 C 的删除（C 不再出现在 deletedPaths），B 仍是草稿
  sync({ files: { 'src/B.ts': 'B1' }, deletedPaths: [] });
  assert.equal(read(workDir, 'src/C.ts'), baseC, '撤销删除后原有文件应重新出现');
  assert.equal(read(workDir, 'src/B.ts'), 'B1');

  // 重命名 A -> src/Renamed.ts，再撤销重命名
  sync({ files: { 'src/B.ts': 'B1', 'src/Renamed.ts': baseA }, deletedPaths: ['src/A.ts'] });
  assert.equal(read(workDir, 'src/A.ts'), null);
  assert.equal(read(workDir, 'src/Renamed.ts'), baseA);
  sync({ files: { 'src/B.ts': 'B1' } });
  assert.equal(read(workDir, 'src/A.ts'), baseA, '撤销重命名后原路径应恢复');
  assert.equal(read(workDir, 'src/Renamed.ts'), null, '撤销重命名后新路径应移除');
});

test('放弃全部草稿恢复基准版本，且过期序号与过期工作区代数的写入被丢弃', () => {
  const { session, version, workDir } = makeSession([
    { path: 'src/A.ts', content: baseA },
    { path: 'src/B.ts', content: baseB },
  ]);
  const sync = (body: Record<string, unknown>) =>
    workspaceSandboxManager.syncDraftFilesToLiveWorkspace({
      db,
      sessionId: session.id,
      ownerId,
      versionId: version.id,
      syncClientId: 'client-1',
      ...body,
    });

  const epoch = workspaceSandboxManager.getWorkspaceEpoch(session.id);
  sync({ files: { 'src/A.ts': 'A1', 'src/B.ts': 'B1' }, syncSeq: 1, workspaceEpoch: epoch });
  const restored = sync({ restoreBaseVersion: true, syncSeq: 2, workspaceEpoch: epoch });
  assert.equal(restored.restored, true);
  assert.equal(read(workDir, 'src/A.ts'), baseA);
  assert.equal(read(workDir, 'src/B.ts'), baseB);

  // 序号更小的旧同步晚到，必须被丢弃
  const late = sync({ files: { 'src/A.ts': 'A-late' }, syncSeq: 1, workspaceEpoch: epoch });
  assert.equal(late.skipped, true);
  assert.equal(read(workDir, 'src/A.ts'), baseA);

  // 版本快照整体重写工作区后，携带旧代数的草稿写入必须被丢弃
  workspaceSandboxManager.syncWorkspaceFromFiles({
    sessionId: session.id,
    files: new Map([
      ['src/A.ts', 'A-saved'],
      ['src/B.ts', baseB],
    ]),
    frontendStack: 'react-ts',
    backendStack: 'none',
  });
  assert.equal(read(workDir, 'src/A.ts'), 'A-saved');
  const staleEpoch = sync({ files: { 'src/A.ts': 'A-old-draft' }, syncSeq: 3, workspaceEpoch: epoch });
  assert.equal(staleEpoch.skipped, true);
  assert.equal(read(workDir, 'src/A.ts'), 'A-saved', '旧请求不能覆盖保存或生成后的工作区');

  const freshEpoch = workspaceSandboxManager.getWorkspaceEpoch(session.id);
  assert.notEqual(freshEpoch, epoch);
  const fresh = sync({ files: { 'src/B.ts': 'B2' }, syncSeq: 4, workspaceEpoch: freshEpoch });
  assert.equal(fresh.skipped ?? false, false);
  assert.equal(read(workDir, 'src/B.ts'), 'B2');
});

test('路径校验仍然生效：越界路径不会写入或删除工作区之外的文件', () => {
  const { session, version, workDir } = makeSession([{ path: 'src/A.ts', content: baseA }]);
  const outside = path.join(workDir, '..', 'outside-draft.txt');
  fs.writeFileSync(outside, 'keep', 'utf8');
  workspaceSandboxManager.syncDraftFilesToLiveWorkspace({
    db,
    sessionId: session.id,
    ownerId,
    versionId: version.id,
    files: { '../outside-draft.txt': 'pwn', 'src/A.ts': 'A1' },
    deletedPaths: ['../outside-draft.txt'],
  });
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.equal(read(workDir, 'src/A.ts'), 'A1');
});
