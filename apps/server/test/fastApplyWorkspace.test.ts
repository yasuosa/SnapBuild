import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeAgentTool, sanitizeArgsPreview } from '../src/agent/tools.ts';
import { VirtualWorkspace } from '../src/agent/virtualWorkspace.ts';
import { isTargetedLocalEditPrompt } from '../src/services/generation/promptHelpers.ts';

test('patchFile supports safe unique trimmed-line whitespace fallback without touching ambiguous targets', () => {
  const ws = new VirtualWorkspace([
    {
      path: 'src/App.tsx',
      content: [
        'export default function App() {',
        '  const title = "SnapBuild";',
        '  return (',
        '    <main className="p-6">',
        '      <h1>{title}</h1>',
        '    </main>',
        '  );',
        '}',
      ].join('\n'),
    },
  ]);

  // 缩进差异（0 空格 vs 4/6 空格）仍能唯一安全匹配
  const res = ws.patchFile(
    'src/App.tsx',
    '<main className="p-6">\n<h1>{title}</h1>',
    '    <main className="p-8 bg-background">\n      <h1 className="text-3xl">{title}</h1>',
  );
  assert.equal(res.matchedLine, 4);
  assert.match(res.newContent, /p-8 bg-background/);
});

test('patchFileMulti applies multiple non-overlapping hunks atomically and rolls back on overlap or missing hunk', () => {
  const initial = [
    'import React from "react";',
    'const BRAND = "OldBrand";',
    'const PRICE = 99;',
    'export default function App() {',
    '  return <div>{BRAND} - {PRICE}</div>;',
    '}',
  ].join('\n');
  const ws = new VirtualWorkspace([{ path: 'src/App.tsx', content: initial }]);

  // 含错误编辑时整体拒绝，不污染文件
  assert.throws(() => {
    ws.patchFileMulti('src/App.tsx', [
      { search: 'const BRAND = "OldBrand";', replace: 'const BRAND = "NewBrand";' },
      { search: 'NON_EXISTENT_LINE', replace: 'x' },
    ]);
  }, /原子校验失败/);
  assert.equal(ws.getFileContent('src/App.tsx'), initial);

  // 重叠区间整体拒绝
  assert.throws(() => {
    ws.patchFileMulti('src/App.tsx', [
      { search: 'const BRAND = "OldBrand";\nconst PRICE = 99;', replace: 'a' },
      { search: 'const PRICE = 99;', replace: 'b' },
    ]);
  }, /重叠/);
  assert.equal(ws.getFileContent('src/App.tsx'), initial);

  // 合法多处编辑原子生效
  const okRes = ws.patchFileMulti('src/App.tsx', [
    { search: 'const BRAND = "OldBrand";', replace: 'const BRAND = "Kestrel";' },
    { search: 'const PRICE = 99;', replace: 'const PRICE = 199;' },
  ]);
  assert.equal(okRes.appliedCount, 2);
  assert.deepEqual(okRes.matchedLines, [2, 3]);
  assert.match(ws.getFileContent('src/App.tsx') ?? '', /Kestrel/);
  assert.match(ws.getFileContent('src/App.tsx') ?? '', /199/);
});

test('replaceLines performs exact 1-indexed inclusive line range replacement and guards bounds', () => {
  const ws = new VirtualWorkspace([
    {
      path: 'src/Header.tsx',
      content: ['line1', 'line2', 'line3', 'line4', 'line5'].join('\n'),
    },
  ]);

  const res = ws.replaceLines('src/Header.tsx', 2, 4, 'newA\nnewB');
  assert.equal(res.replacedLineCount, 3);
  assert.equal(res.lineCount, 4);
  assert.equal(ws.getFileContent('src/Header.tsx'), ['line1', 'newA', 'newB', 'line5'].join('\n'));

  assert.throws(() => ws.replaceLines('src/Header.tsx', 2, 99, 'x'), /越界/);
  assert.throws(() => ws.replaceLines('src/Header.tsx', 4, 2, 'x'), /行号无效/);
});

test('isTargetedLocalEditPrompt routes local tweaks to Fast Apply while preserving Thinker Brief for fresh builds or full rebuilds', () => {
  assert.equal(
    isTargetedLocalEditPrompt({ prompt: '把标题改成暖橙色', hasExistingFiles: false }),
    false,
  );
  assert.equal(
    isTargetedLocalEditPrompt({ prompt: '把标题改成暖橙色', hasExistingFiles: true }),
    true,
  );
  assert.equal(
    isTargetedLocalEditPrompt({
      prompt: '优化这里的排版间距',
      hasExistingFiles: true,
      inspectAnchorsCount: 1,
    }),
    true,
  );
  assert.equal(
    isTargetedLocalEditPrompt({
      prompt: '从零重新做一个全新的暗色量化交易平台',
      hasExistingFiles: true,
    }),
    false,
  );
  assert.equal(
    isTargetedLocalEditPrompt({
      prompt: '整体改版，换一套风格',
      hasExistingFiles: true,
      inspectAnchorsCount: 1,
    }),
    false,
  );
});

test('patchFileMulti supports spacing-insensitive long line matching, trailing newline normalization, diagnostic hints, and stringified edits', async () => {
  const initial = [
    'const CONTINENTS = [',
    '    [[-168,70],[-145,72],[-125,62],[-112,55],[-104,49]],',
    '    [[-80,10],[-70,-5],[-55,-20],[-65,-40],[-75,-20]],',
    '];',
  ].join('\n');
  const ws = new VirtualWorkspace([{ path: 'src/App.tsx', content: initial }]);

  // 水平空格差异（逗号后带空格）+ 末尾多余换行仍可唯一安全匹配
  const res = ws.patchFileMulti('src/App.tsx', [
    {
      search: '  [[-168, 70], [-145, 72], [-125, 62], [-112, 55], [-104, 49]],\n',
      replace: '    [[-168,70],[-145,72],[-125,62],[-112,55],[-104,49],[-96,50]],\n',
    },
  ]);
  assert.equal(res.appliedCount, 1);
  assert.deepEqual(res.matchedLines, [2]);
  assert.match(ws.getFileContent('src/App.tsx') ?? '', /\[-96,50\]/);

  // 真实未命中时必须附带文件中相近行号提示，方便模型一步修正
  assert.throws(
    () => {
      ws.patchFileMulti('src/App.tsx', [
        {
          search: '    [[-80,10],[-70,-5],[-55,-20],[-99,-99]],',
          replace: '    [[-80,10]],',
        },
      ]);
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /原子校验失败/);
      assert.match(err.message, /L3:/);
      return true;
    },
  );

  // sanitizeArgsPreview 应将 multi_patch_file 的 edits 格式化为结构化预览
  const preview = sanitizeArgsPreview('multi_patch_file', {
    path: 'src/App.tsx',
    edits: JSON.stringify([{ search: 'const CONTINENTS = [', replace: 'const LAND = [' }]),
  });
  assert.equal(preview.editsCount, 1);
  assert.ok(Array.isArray(preview.edits));

  // executeAgentTool 兼容网关把 edits 双重编码为 JSON 字符串的情况
  const toolRes = await executeAgentTool(
    {
      id: 'call_mp_str',
      name: 'multi_patch_file',
      arguments: {
        path: 'src/App.tsx',
        edits: JSON.stringify([
          { search: 'const CONTINENTS = [', replace: 'const LAND_POLYGONS = [' },
        ]),
      },
    },
    {
      db: null as never,
      workspace: ws,
      frontendStack: 'react-ts',
      backendStack: 'none',
    },
  );
  assert.equal(toolRes.ok, true);
  assert.match(ws.getFileContent('src/App.tsx') ?? '', /LAND_POLYGONS/);
});
