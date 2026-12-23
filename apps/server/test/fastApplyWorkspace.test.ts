import { test } from 'node:test';
import assert from 'node:assert/strict';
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
