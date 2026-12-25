import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { extractBareImportSpecifiers } from '@snapbuild/shared';
import { executeAgentTool } from '../src/agent/tools.js';
import { VirtualWorkspace } from '../src/agent/virtualWorkspace.js';
import type { LLMAgentMessage } from '../src/llm/plugin.js';
import { createPreviewProxyRoutes } from '../src/routes/workspaceSandbox.js';
import { ProgressTracker } from '../src/services/generation/progressTracker.js';
import {
  extractAndStripInlineSuggestions,
  pruneOldToolImagesInPlace,
  serializeSuggestionsComment,
} from '../src/services/generation/promptHelpers.js';
import {
  inspectLivePreviewUrl,
  runBrowserSessionManager,
} from '../src/services/sandbox/liveBrowserInspector.js';
import { workspaceSandboxManager } from '../src/services/sandbox/workspaceSandboxManager.js';

test('ProgressTracker 允许连续多步递进浏览器/命令行排查不误杀，同时拦截原地重复打转', () => {
  const files = new Map<string, string>([['src/App.tsx', 'export default function App() { return null; }']]);
  const tracker = new ProgressTracker(files);

  // 模拟 v0.dev 第 11~18 步连续 8 步只做不同排查动作、不修改文件
  for (let step = 1; step <= 8; step++) {
    const res = tracker.recordStepEnd(files, {
      ranDiagnosticTool: true,
      diagnosticActionSignature: `inspect_preview:step-${step}:unique-output-${step}`,
    });
    assert.equal(res.madeProgress, true, `第 ${step} 步递进排查应计为有效推进`);
    assert.equal(tracker.noProgressSteps, 0);
  }
  assert.equal(tracker.hasPositiveProgressInStage(files), true);

  // 模拟原地重复完全相同的排查命令 3 次，第 3 次必须停止计为推进以便触发防打转保护
  const r1 = tracker.recordStepEnd(files, {
    ranDiagnosticTool: true,
    diagnosticActionSignature: 'run_command:same-cmd:same-error',
  });
  assert.equal(r1.madeProgress, true);
  const r2 = tracker.recordStepEnd(files, {
    ranDiagnosticTool: true,
    diagnosticActionSignature: 'run_command:same-cmd:same-error',
  });
  assert.equal(r2.madeProgress, true);
  const r3 = tracker.recordStepEnd(files, {
    ranDiagnosticTool: true,
    diagnosticActionSignature: 'run_command:same-cmd:same-error',
  });
  assert.equal(r3.madeProgress, false, '连续 3 次完全相同排查动作必须被判定为停滞');
  assert.equal(tracker.noProgressSteps, 1);
});

test('pruneOldToolImagesInPlace 仅保留最近 2 轮工具截图，且 inline suggestions 解析与序列化完整', () => {
  const mkImg = (id: string) => ({
    id,
    name: `${id}.jpg`,
    mimeType: 'image/jpeg',
    base64: 'AAAA',
  });
  const messages: LLMAgentMessage[] = [
    { role: 'user', content: 'start' },
    { role: 'tool', toolCallId: 'c1', toolName: 'inspect_preview', content: 'shot1', images: [mkImg('s1')] },
    { role: 'tool', toolCallId: 'c2', toolName: 'inspect_preview', content: 'shot2', images: [mkImg('s2')] },
    { role: 'tool', toolCallId: 'c3', toolName: 'inspect_preview', content: 'shot3', images: [mkImg('s3')] },
    { role: 'tool', toolCallId: 'c4', toolName: 'inspect_preview', content: 'shot4', images: [mkImg('s4')] },
  ];

  const changed = pruneOldToolImagesInPlace(messages, 2);
  assert.equal(changed, true);
  assert.equal((messages[1] as Extract<LLMAgentMessage, { role: 'tool' }>).images, undefined);
  assert.equal((messages[2] as Extract<LLMAgentMessage, { role: 'tool' }>).images, undefined);
  assert.equal((messages[3] as Extract<LLMAgentMessage, { role: 'tool' }>).images?.length, 1);
  assert.equal((messages[4] as Extract<LLMAgentMessage, { role: 'tool' }>).images?.length, 1);

  const raw =
    '已完成 3D 地球仪实现并通过实机验证。\n\n<snap_suggestions>["增加国际空间站实时轨道","添加全球城市点击弹窗","支持切换地形高度图"]</snap_suggestions>';
  const extracted = extractAndStripInlineSuggestions(raw);
  assert.equal(extracted.cleanedText, '已完成 3D 地球仪实现并通过实机验证。');
  assert.deepEqual(extracted.suggestions, [
    '增加国际空间站实时轨道',
    '添加全球城市点击弹窗',
    '支持切换地形高度图',
  ]);
  const comment = serializeSuggestionsComment(extracted.suggestions);
  assert.ok(comment.startsWith('<!-- snap_suggestions:'));
});

test('新会话磁盘脚手架与 list_files / read_file / patch_file / run_command 视图 100% 同步且不误判变更', async () => {
  const sessionId = `test-v0271-sync-${Date.now()}`;
  const workDir = workspaceSandboxManager.getSessionWorkDir(sessionId);
  try {
    // 复现线上问题 1：新建空会话先在磁盘生成 Vite 脚手架，VirtualWorkspace 初始为空
    workspaceSandboxManager.syncWorkspaceFromFiles({
      sessionId,
      files: [],
      frontendStack: 'react-ts',
      backendStack: 'none',
      title: 'Sync Probe',
    });

    const workspace = new VirtualWorkspace([], {
      onWriteFile: (relPath, content) =>
        workspaceSandboxManager.writeWorkspaceFileDirect(sessionId, relPath, content),
      onDeleteFile: (relPath) => workspaceSandboxManager.deleteWorkspaceFileDirect(sessionId, relPath),
    });

    const toolCtx = {
      db: {} as never,
      workspace,
      frontendStack: 'react-ts' as const,
      backendStack: 'none' as const,
      sessionId,
      ownerId: 'test-owner',
    };

    // 1. list_files 必须立刻看到磁盘脚手架文件（不再返回 0 个文件）
    const listRes = await executeAgentTool(
      { id: 'c-list', name: 'list_files', arguments: {} },
      toolCtx,
    );
    assert.equal(listRes.ok, true);
    for (const expected of ['index.html', 'vite.config.ts', 'src/main.tsx', 'src/index.css', 'package.json']) {
      assert.ok(listRes.llmOutput.includes(expected), `list_files 应包含 ${expected}`);
    }

    // 2. 逐个 read_file 读取 5 个脚手架文件必须全部成功（不再报“文件不存在”）
    for (const filePath of ['index.html', 'vite.config.ts', 'src/main.tsx', 'src/index.css', 'package.json']) {
      const readRes = await executeAgentTool(
        { id: `c-read-${filePath}`, name: 'read_file', arguments: { path: filePath } },
        toolCtx,
      );
      assert.equal(readRes.ok, true, `read_file(${filePath}) 不应失败: ${readRes.llmOutput}`);
      assert.ok(readRes.llmOutput.includes(`File: ${filePath}`));
    }

    // 仅同步/读取磁盘脚手架绝不能误判为“已有代码变更”
    assert.equal(workspace.hasChanges(), false, '读取脚手架不应误触发 hasChanges()');

    // 验证 vite.config.ts 不会污染离线沙箱的裸 npm 依赖预扫描
    const bareSpecs = extractBareImportSpecifiers(workspace.getFileMap());
    assert.equal(bareSpecs.includes('vite'), false);
    assert.equal(bareSpecs.includes('@vitejs/plugin-react'), false);
    assert.equal(bareSpecs.includes('@tailwindcss/vite'), false);

    // 3. 通过 run_command 在磁盘新增与删除文件，read_file / list_files 必须实时同步
    const addCmd = await executeAgentTool(
      {
        id: 'c-add',
        name: 'run_command',
        arguments: {
          command: 'node -e "require(\'fs\').writeFileSync(\'src/fromShell.ts\', \'export const ANSWER = 42;\\n\')"',
        },
      },
      toolCtx,
    );
    assert.equal(addCmd.ok, true, `run_command add failed: ${addCmd.llmOutput}`);
    assert.equal(workspace.hasChanges(), true);

    const readShellFile = await executeAgentTool(
      { id: 'c-read-shell', name: 'read_file', arguments: { path: 'src/fromShell.ts' } },
      toolCtx,
    );
    assert.equal(readShellFile.ok, true);
    assert.ok(readShellFile.llmOutput.includes('ANSWER = 42'));

    const delCmd = await executeAgentTool(
      {
        id: 'c-del',
        name: 'run_command',
        arguments: {
          command: 'node -e "require(\'fs\').unlinkSync(\'src/fromShell.ts\')"',
        },
      },
      toolCtx,
    );
    assert.equal(delCmd.ok, true);
    assert.equal(workspace.hasFile('src/fromShell.ts'), false);
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup lock
    }
  }
});

test(
  'Disk-First 实时落盘 + strict tsconfig + dev.log + 有状态持久化浏览器（audit -> step eval/click/drag/screenshot）全链路验证',
  { timeout: 120_000 },
  async () => {
    const sessionId = `test-v027-parity-${Date.now()}`;
    const runId = `run-v027-${Date.now()}`;
    const workDir = workspaceSandboxManager.getSessionWorkDir(sessionId);

    try {
      const initialFiles = [
        {
          path: 'src/App.tsx',
          content: `import { useEffect, useRef, useState } from 'react';

export default function App() {
  const [count, setCount] = useState(0);
  const [dragMoves, setDragMoves] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.width = 320;
    c.height = 180;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(160, 90, 52, 0, Math.PI * 2);
      ctx.fill();
    }
  }, []);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-6 flex flex-col items-center gap-4">
      <h1 className="text-2xl font-semibold">v0.27 Parity Probe</h1>
      <div id="cnt" data-testid="cnt">{count}</div>
      <div id="drag-cnt">{dragMoves}</div>
      <button
        type="button"
        onClick={() => setCount((c) => c + 1)}
        className="rounded-lg bg-sky-500 px-4 py-2 text-slate-950 font-medium"
      >
        增加计数
      </button>
      <canvas
        ref={canvasRef}
        onMouseMove={(e) => {
          if (e.buttons === 1) setDragMoves((n) => n + 1);
        }}
        style={{ width: 320, height: 180, borderRadius: 12 }}
      />
      <div
        id="scroll-box"
        className="h-24 w-48 overflow-y-scroll rounded border border-slate-700 bg-slate-900 p-2 text-xs text-slate-200"
      >
        {Array.from({ length: 20 }, (_, i) => (
          <div key={i}>Row {i + 1}</div>
        ))}
      </div>
    </main>
  );
}
`,
        },
      ];

      workspaceSandboxManager.syncWorkspaceFromFiles({
        sessionId,
        files: initialFiles,
        frontendStack: 'react-ts',
        backendStack: 'none',
        title: 'v0.27 Parity Probe',
      });

      // 1. 验证生成模板已启用 strict: true 与中英文字体配置
      const tsconfig = JSON.parse(fs.readFileSync(path.join(workDir, 'tsconfig.json'), 'utf8')) as {
        compilerOptions: { strict?: boolean };
      };
      assert.equal(tsconfig.compilerOptions.strict, true);
      const indexHtml = fs.readFileSync(path.join(workDir, 'index.html'), 'utf8');
      assert.ok(indexHtml.includes('/sandbox/fonts/fonts.css'));
      assert.ok(indexHtml.includes('data-snapbuild-fonts'));
      assert.ok(indexHtml.includes('data-snapbuild-scrollbar-base'));
      const indexCss = fs.readFileSync(path.join(workDir, 'src/index.css'), 'utf8');
      assert.ok(indexCss.includes('color-scheme: dark'));
      assert.ok(indexCss.includes('::-webkit-scrollbar-thumb'));

      // 2. 验证 VirtualWorkspace Disk-First Write-Through 直写落盘与删除
      const ws = new VirtualWorkspace(initialFiles, {
        onWriteFile: (relPath, content) =>
          workspaceSandboxManager.writeWorkspaceFileDirect(sessionId, relPath, content),
        onDeleteFile: (relPath) => workspaceSandboxManager.deleteWorkspaceFileDirect(sessionId, relPath),
      });
      ws.writeFile('src/probeNote.ts', 'export const PROBE_VERSION = "v0.27.0";\n');
      assert.equal(
        fs.readFileSync(path.join(workDir, 'src/probeNote.ts'), 'utf8'),
        'export const PROBE_VERSION = "v0.27.0";\n',
      );
      ws.patchFile('src/probeNote.ts', '"v0.27.0"', '"v0.27.0-patched"');
      assert.ok(fs.readFileSync(path.join(workDir, 'src/probeNote.ts'), 'utf8').includes('v0.27.0-patched'));
      ws.deleteFile('src/probeNote.ts');
      assert.equal(fs.existsSync(path.join(workDir, 'src/probeNote.ts')), false);

      // 3. 启动真实 Vite Dev Server 并检查 .snapbuild/dev.log 落盘、同源 /preview/ 反代与快照隔离
      const liveSb = await workspaceSandboxManager.ensureLivePreview({
        sessionId,
        ownerId: 'test-user',
        filesOverride: ws.getFileMap(),
        frontendStack: 'react-ts',
        backendStack: 'none',
        title: 'v0.27 Parity Probe',
      });
      assert.equal(liveSb.status, 'running');
      assert.ok(liveSb.previewUrl && liveSb.proxyPreviewUrl && liveSb.internalPreviewUrl);
      assert.equal(liveSb.previewUrl, liveSb.proxyPreviewUrl);
      assert.ok(liveSb.previewUrl.startsWith(`/preview/${sessionId}/`));
      assert.ok(!liveSb.previewUrl.includes('127.0.0.1'));

      // 校验 /preview/:sessionId/:token 缺尾斜杠时 302 跳转补齐，带斜杠时 200 返回含 shim 的 HTML
      const proxyRoutes = createPreviewProxyRoutes();
      const noSlashPath = liveSb.previewUrl.replace(/\/+$/, '');
      const redirRes = await proxyRoutes.request(`https://snapbuild.rpy99.top${noSlashPath}`);
      assert.equal(redirRes.status, 302);
      assert.equal(redirRes.headers.get('location'), `${noSlashPath}/`);

      const okRes = await proxyRoutes.request(`https://snapbuild.rpy99.top${liveSb.previewUrl}`);
      assert.equal(okRes.status, 200);
      assert.match(await okRes.text(), /data-snapbuild-base-shim/);

      const devLogTail = workspaceSandboxManager.readDevLogTail(sessionId, 30);
      assert.ok(devLogTail.length > 0, '.snapbuild/dev.log 应记录真实 Vite 启动日志');
      const snapshotFiles = workspaceSandboxManager.readWorkspaceTextFiles(sessionId);
      assert.equal(snapshotFiles.has('.snapbuild/dev.log'), false, '.snapbuild 不得泄漏到版本快照');

      const runningInfo = workspaceSandboxManager.getRunningPreviewInfo(sessionId);
      assert.equal(runningInfo?.previewUrl, liveSb.internalPreviewUrl);
      assert.equal(runningInfo?.publicPreviewUrl, liveSb.previewUrl);
      assert.equal(runningInfo?.devLogPath, '.snapbuild/dev.log');

      // 4. 持久化有状态浏览器：第 1 次 audit 冷启 + 截图 + canvases 明细
      const auditRes = await inspectLivePreviewUrl({
        baseUrl: liveSb.internalPreviewUrl!,
        runId,
        mode: 'audit',
        includeTablet: false,
        includeMobile: true,
        skipExternalVisionWhenDirect: true,
      });
      if (!auditRes.skipped) {
        assert.equal(auditRes.passed, true, `audit 应通过: ${JSON.stringify(auditRes.p0Issues)}`);
        assert.equal(auditRes.reusedSession, false);
        assert.ok(auditRes.screenshots.length >= 1, '应直接返回实拍截图供主模型看图');
        assert.equal(auditRes.screenshots[0].mimeType, 'image/jpeg');
        assert.ok(auditRes.desktop && auditRes.desktop.canvases.length === 1);
        assert.equal(auditRes.desktop!.canvases[0].width, 320);
        assert.equal(auditRes.desktop!.canvases[0].height, 180);
        assert.ok(runBrowserSessionManager.getActiveSessionCount() >= 1);

        // 5. 第 2 次 step 模式复用同一 Chrome 会话，连续执行 click + drag + eval + screenshot
        const stepRes = await inspectLivePreviewUrl({
          baseUrl: liveSb.internalPreviewUrl!,
          runId,
          mode: 'step',
          actions: [
            { type: 'click', text: '增加计数' },
            { type: 'click', text: '增加计数' },
            { type: 'drag', dx: 120, dy: 20, steps: 6 },
            {
              type: 'eval',
              expression:
                '(() => { const sb = document.getElementById("scroll-box"); const sbW = sb ? sb.offsetWidth - sb.clientWidth : -1; return { cnt: Number(document.getElementById("cnt")?.textContent), dragMoves: Number(document.getElementById("drag-cnt")?.textContent), scrollbarWidthPx: sbW }; })()',
            },
            { type: 'screenshot', label: 'after-click-and-drag' },
          ],
        });
        assert.equal(stepRes.reusedSession, true, '同一 runId 第二次调试必须复用持久化浏览器');
        assert.equal(stepRes.passed, true, `step 调试应通过: ${JSON.stringify(stepRes.p0Issues)}`);
        assert.equal(stepRes.evalResults.length, 1);
        assert.equal(stepRes.evalResults[0].ok, true);
        const evalObj = stepRes.evalResults[0].value as {
          cnt: number;
          dragMoves: number;
          scrollbarWidthPx: number;
        };
        assert.equal(evalObj.cnt, 2, '两次点击后计数应保持为 2');
        assert.ok(evalObj.dragMoves >= 1, '真实 CDP 鼠标拖拽应触发 canvas mousemove');
        assert.ok(
          evalObj.scrollbarWidthPx >= 0 && evalObj.scrollbarWidthPx <= 8,
          `应渲染主题自适应细滚动条 (<=8px)，实际宽度为 ${evalObj.scrollbarWidthPx}px`,
        );
        assert.ok(
          stepRes.screenshots.some((s) => s.label === 'after-click-and-drag' && s.base64.length > 200),
        );

        await runBrowserSessionManager.closeSession(runId);
        assert.equal(runBrowserSessionManager.getActiveSessionCount(), 0);
      }
    } finally {
      await runBrowserSessionManager.closeSession(runId);
      await workspaceSandboxManager.stopAll();
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup lock
      }
    }
  },
);
