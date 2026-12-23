import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-rewind-test-'));
process.env.SNAPBUILD_DATA_DIR = tempDataDir;

const { initDatabase } = await import('../src/db/index.ts');
const {
  createAiVersionAtomic,
  createGenerationMessagesAtomic,
  createSession,
  createShareRecord,
  getSessionContextSummary,
  getShareRecordBySlug,
  getVersionFiles,
  listGenerationRuns,
  listMessages,
  listVersions,
  rewindSessionToMessageAtomic,
  saveManualVersionAtomic,
  updateSessionContextSummary,
} = await import('../src/db/repositories.ts');

let db: DatabaseSync;

before(() => {
  db = initDatabase(path.join(tempDataDir, 'snapbuild.db'));
});

after(() => {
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

function createTurnWithVersion(params: {
  sessionId: string;
  baseVersionId: string | null;
  prompt: string;
  assistantReply: string;
  codeContent: string;
  title: string;
}) {
  const runId = crypto.randomUUID();
  const { userMessage, assistantMessage, run } = createGenerationMessagesAtomic(db, {
    sessionId: params.sessionId,
    userPrompt: params.prompt,
    baseVersionId: params.baseVersionId,
    frontendStack: 'react-ts',
    backendStack: 'none',
    providerId: 'openai',
    modelName: 'gpt-4.1',
    runId,
    mode: 'agent',
    activeSkills: [],
  });

  const created = createAiVersionAtomic(db, {
    sessionId: params.sessionId,
    parentVersionId: params.baseVersionId,
    triggerMessageId: assistantMessage.id,
    assistantContent: params.assistantReply,
    tokenUsage: null,
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    title: params.title,
    summary: `生成 ${params.title}`,
    files: [{ path: 'src/App.tsx', content: params.codeContent }],
    providerId: 'openai',
    modelName: 'gpt-4.1',
  });
  db.prepare(`UPDATE generation_runs SET status = 'completed', result_version_id = ? WHERE id = ?`).run(
    created.version.id,
    runId,
  );
  return { userMessage, assistantMessage, version: created.version, run };
}

test('rewindSessionToMessageAtomic rolls back assistant node, clears context summary, preserves shares, and reuses version numbers cleanly', () => {
  const session = createSession(db, {
    title: '咖啡品牌官网',
    frontendStack: 'react-ts',
    backendStack: 'none',
    ownerId: 'user-a',
  });

  const t1 = createTurnWithVersion({
    sessionId: session.id,
    baseVersionId: null,
    prompt: '第一轮：做首页',
    assistantReply: '已完成首页 v1',
    codeContent: 'export default function App() { return <h1>V1</h1>; }',
    title: 'V1 首页',
  });
  const t2 = createTurnWithVersion({
    sessionId: session.id,
    baseVersionId: t1.version.id,
    prompt: '第二轮：加菜单页',
    assistantReply: '已完成菜单页 v2',
    codeContent: 'export default function App() { return <h1>V2 Menu</h1>; }',
    title: 'V2 菜单',
  });
  const t3 = createTurnWithVersion({
    sessionId: session.id,
    baseVersionId: t2.version.id,
    prompt: '第三轮：加会员积分',
    assistantReply: '已完成会员积分 v3',
    codeContent: 'export default function App() { return <h1>V3 Loyalty</h1>; }',
    title: 'V3 会员',
  });

  // 写入滚动上下文摘要，验证回溯后彻底清空，避免未来轮次记忆泄漏
  updateSessionContextSummary(db, session.id, '- 用户需求：加会员积分 v3', 4);
  assert.equal(getSessionContextSummary(db, session.id).compactedCount, 4);

  // 对 v3 发布一个公开分享快照，验证回溯后已发布分享仍完好无损
  const share = createShareRecord(db, {
    slug: 'coffee-v3-share',
    ownerId: 'user-a',
    sourceSessionId: session.id,
    sourceVersionId: t3.version.id,
    versionNumber: t3.version.versionNumber,
    title: 'V3 分享',
    description: '公开展示',
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    snapshotFiles: [
      {
        path: 'src/App.tsx',
        content: 'export default function App() { return <h1>V3 Loyalty</h1>; }',
        language: 'tsx',
      },
    ],
    allowCodeView: true,
    allowFork: true,
    passwordHash: null,
    expiresAt: null,
  });

  // 1) 回溯到第二轮助手节点（mode='after'）：保留 t1 + t2（v1, v2），删除 t3（v3）
  const resAfter = rewindSessionToMessageAtomic(
    db,
    session.id,
    { messageId: t2.assistantMessage.id, mode: 'after' },
    'user-a',
    true,
  );
  assert.equal(resAfter.removedMessageCount, 2);
  assert.equal(resAfter.removedVersionCount, 1);
  assert.equal(resAfter.restoredPrompt, null);
  assert.equal(resAfter.session.activeVersionId, t2.version.id);
  assert.equal(resAfter.session.latestVersionNumber, 2);
  assert.equal(resAfter.messages.length, 4);
  assert.equal(resAfter.versions.length, 2);
  assert.equal(resAfter.activeVersionFiles[0]?.content, 'export default function App() { return <h1>V2 Menu</h1>; }');
  assert.equal(listGenerationRuns(db, session.id, 30, false).length, 2);

  // 上下文摘要已清空
  const ctxAfter = getSessionContextSummary(db, session.id);
  assert.equal(ctxAfter.summary, '');
  assert.equal(ctxAfter.compactedCount, 0);

  // 已发布分享完全不受影响
  const stillShared = getShareRecordBySlug(db, share.slug);
  assert.ok(stillShared);
  assert.equal(stillShared.status, 'active');

  // 回溯后继续生成新版本应平滑递增为 v3，无 UNIQUE(session_id, version_number) 冲突
  const t3Retry = createTurnWithVersion({
    sessionId: session.id,
    baseVersionId: t2.version.id,
    prompt: '第三轮重做：改为预约品鉴',
    assistantReply: '已完成预约品鉴 v3',
    codeContent: 'export default function App() { return <h1>V3 Booking</h1>; }',
    title: 'V3 预约',
  });
  assert.equal(t3Retry.version.versionNumber, 3);
  assert.equal(listVersions(db, session.id).length, 3);
});

test('rewindSessionToMessageAtomic on user message restores prompt and supports rewinding to empty state', () => {
  const session = createSession(db, {
    title: '任务看板',
    frontendStack: 'react-ts',
    backendStack: 'none',
    ownerId: 'user-b',
  });

  const t1 = createTurnWithVersion({
    sessionId: session.id,
    baseVersionId: null,
    prompt: '初版看板需求',
    assistantReply: '完成 v1',
    codeContent: 'export default function App() { return <div>Board v1</div>; }',
    title: 'Board v1',
  });
  const t2 = createTurnWithVersion({
    sessionId: session.id,
    baseVersionId: t1.version.id,
    prompt: '把看板改成深色霓虹风',
    assistantReply: '完成 v2',
    codeContent: 'export default function App() { return <div>Board v2</div>; }',
    title: 'Board v2',
  });

  // 撤回第二条用户消息（默认 mode='before'）
  const resBeforeT2 = rewindSessionToMessageAtomic(
    db,
    session.id,
    { messageId: t2.userMessage.id },
    'user-b',
    true,
  );
  assert.equal(resBeforeT2.restoredPrompt, '把看板改成深色霓虹风');
  assert.equal(resBeforeT2.removedMessageCount, 2);
  assert.equal(resBeforeT2.removedVersionCount, 1);
  assert.equal(resBeforeT2.session.activeVersionId, t1.version.id);
  assert.equal(resBeforeT2.session.latestVersionNumber, 1);
  assert.equal(resBeforeT2.messages.length, 2);

  // 撤回第一条用户消息 -> 回到初始空工作区
  const resBeforeT1 = rewindSessionToMessageAtomic(
    db,
    session.id,
    { messageId: t1.userMessage.id },
    'user-b',
    true,
  );
  assert.equal(resBeforeT1.restoredPrompt, '初版看板需求');
  assert.equal(resBeforeT1.session.activeVersionId, null);
  assert.equal(resBeforeT1.session.latestVersionNumber, 0);
  assert.equal(resBeforeT1.messages.length, 0);
  assert.equal(resBeforeT1.versions.length, 0);
  assert.equal(resBeforeT1.activeVersionFiles.length, 0);
});

test('rewindSessionToMessageAtomic preserves forked base version v1 and handles error turns without versions', () => {
  const session = createSession(db, {
    title: 'Fork 项目',
    frontendStack: 'react-ts',
    backendStack: 'none',
    ownerId: 'user-c',
    forkedFromShareId: 'share-origin-1',
  });

  // 模拟 Fork 产生的初始根版本 v1（无 trigger_message_id）
  const rootVerId = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO versions (
      id, session_id, version_number, parent_version_id, trigger_message_id,
      source, frontend_stack, backend_stack, entry_file, title, summary, created_at
    ) VALUES (?, ?, 1, NULL, NULL, 'manual', 'react-ts', 'none', 'src/App.tsx', 'Fork 基线', '来自公开分享', ?)`,
  ).run(rootVerId, session.id, now);
  db.prepare(
    `INSERT INTO version_files (id, version_id, path, content, language, content_hash)
     VALUES (?, ?, 'src/App.tsx', 'export default function App() { return <p>Fork Base</p>; }', 'tsx', 'hash1')`,
  ).run(crypto.randomUUID(), rootVerId);
  db.prepare(
    `UPDATE sessions SET active_version_id = ?, latest_version_number = 1 WHERE id = ?`,
  ).run(rootVerId, session.id);

  // 用户基于 Fork v1 发送第一轮修改 -> v2
  const t1 = createTurnWithVersion({
    sessionId: session.id,
    baseVersionId: rootVerId,
    prompt: '修改配色为海洋蓝',
    assistantReply: '已更新 v2',
    codeContent: 'export default function App() { return <p>Ocean v2</p>; }',
    title: 'Ocean v2',
  });

  // 又追加一轮失败对话（未生成版本）
  const failedTurn = createGenerationMessagesAtomic(db, {
    sessionId: session.id,
    userPrompt: '失败的一轮提问',
    baseVersionId: t1.version.id,
    frontendStack: 'react-ts',
    backendStack: 'none',
    providerId: 'openai',
    modelName: 'gpt-4.1',
  });
  db.prepare(`UPDATE messages SET status = 'error', error_message = 'timeout' WHERE id = ?`).run(
    failedTurn.assistantMessage.id,
  );

  // 1) 撤回失败的那一轮：仅删除失败对话，保留 v2 不变
  const resErrUndo = rewindSessionToMessageAtomic(
    db,
    session.id,
    { messageId: failedTurn.userMessage.id },
    'user-c',
    true,
  );
  assert.equal(resErrUndo.removedMessageCount, 2);
  assert.equal(resErrUndo.removedVersionCount, 0);
  assert.equal(resErrUndo.session.activeVersionId, t1.version.id);
  assert.equal(resErrUndo.restoredPrompt, '失败的一轮提问');

  // 2) 撤回基于 Fork 的第一轮修改：删除 v2，完好保留 Fork 初始基线 v1
  const resBackToFork = rewindSessionToMessageAtomic(
    db,
    session.id,
    { messageId: t1.userMessage.id },
    'user-c',
    true,
  );
  assert.equal(resBackToFork.removedVersionCount, 1);
  assert.equal(resBackToFork.session.activeVersionId, rootVerId);
  assert.equal(resBackToFork.session.latestVersionNumber, 1);
  assert.equal(getVersionFiles(db, rootVerId)[0]?.content, 'export default function App() { return <p>Fork Base</p>; }');
  assert.equal(listMessages(db, session.id).length, 0);

  // 3) 手动保存 v2 后再验证跨用户越权隔离
  const manual = saveManualVersionAtomic(
    db,
    session.id,
    {
      parentVersionId: rootVerId,
      files: [{ path: 'src/App.tsx', content: 'export default function App() { return <p>Manual</p>; }' }],
    },
    'user-c',
    true,
  );
  assert.throws(
    () =>
      rewindSessionToMessageAtomic(
        db,
        session.id,
        { messageId: manual.systemMessage.id, mode: 'before' },
        'other-user',
        true,
      ),
    (err: unknown) => err instanceof Error && err.message.includes('会话不存在'),
  );
});
