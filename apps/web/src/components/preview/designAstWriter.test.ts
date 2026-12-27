import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSourceLoc,
  updateCssThemeTokensInSource,
  updateElementClassNameInSource,
  updateElementDirectTextInSource,
} from './designAstWriter';

test('parseSourceLoc supports both path:line:col and legacy path:line formats', () => {
  assert.deepEqual(parseSourceLoc('src/App.tsx:42:15'), {
    filePath: 'src/App.tsx',
    line: 42,
    column: 15,
  });
  assert.deepEqual(parseSourceLoc('./frontend/src/Hero.tsx:10'), {
    filePath: 'frontend/src/Hero.tsx',
    line: 10,
    column: null,
  });
  assert.equal(parseSourceLoc('invalid'), null);
});

test('updateElementClassNameInSource disambiguates sibling elements on the same line via column and merges Tailwind classes cleanly', () => {
  const source = [
    'export default function App() {',
    '  return (',
    '    <div className="flex gap-3"><button className="p-4 bg-zinc-900 rounded-md">左按钮</button><button className="p-2 bg-zinc-800 rounded-sm">右按钮</button></div>',
    '  );',
    '}',
  ].join('\n');

  const secondBtnCol = source.split('\n')[2].lastIndexOf('<button') + 1;
  const loc = parseSourceLoc(`src/App.tsx:3:${secondBtnCol}`)!;

  const res = updateElementClassNameInSource(source, loc, ['p-6', 'rounded-xl', 'bg-primary'], {
    tagNameHint: 'button',
  });
  assert.equal(res.ok, true, res.reason);
  // 第一个按钮完全 untouched
  assert.match(res.content, /<button className="p-4 bg-zinc-900 rounded-md">左按钮<\/button>/);
  // 第二个按钮通过 tailwind-merge 精准替换 p-2/bg-zinc-800/rounded-sm，无冲突残留
  assert.match(res.content, /<button className="p-6 rounded-xl bg-primary">右按钮<\/button>/);
});

test('updateElementClassNameInSource merges inside cn(...) and inserts className when absent', () => {
  const source = [
    'export function Card() {',
    '  return (',
    `    <section className={cn('px-4 py-2 text-sm', active && 'ring-1')}>`,
    '      <h2>标题</h2>',
    '    </section>',
    '  );',
    '}',
  ].join('\n');

  const r1 = updateElementClassNameInSource(source, { filePath: 'src/Card.tsx', line: 3, column: 5 }, [
    'px-8',
    'text-lg',
  ]);
  assert.equal(r1.ok, true, r1.reason);
  assert.match(r1.content, /cn\('py-2 px-8 text-lg', active && 'ring-1'\)/);

  const r2 = updateElementClassNameInSource(r1.content, { filePath: 'src/Card.tsx', line: 4, column: 7 }, [
    'font-serif',
    'text-2xl',
  ]);
  assert.equal(r2.ok, true, r2.reason);
  assert.match(r2.content, /<h2 className="font-serif text-2xl">标题<\/h2>/);
});

test('updateElementDirectTextInSource edits literal text and refuses dynamic JSX expressions', () => {
  const source = [
    'export function Hero() {',
    '  return (',
    '    <div>',
    '      <h1>原始主标题</h1>',
    '      <p>{dynamicCopy}</p>',
    '    </div>',
    '  );',
    '}',
  ].join('\n');

  const okRes = updateElementDirectTextInSource(
    source,
    { filePath: 'src/Hero.tsx', line: 4, column: 7 },
    '焕新品牌主标题',
    { tagNameHint: 'h1' },
  );
  assert.equal(okRes.ok, true, okRes.reason);
  assert.match(okRes.content, /<h1>焕新品牌主标题<\/h1>/);

  const blocked = updateElementDirectTextInSource(
    source,
    { filePath: 'src/Hero.tsx', line: 5, column: 7 },
    '不应覆盖变量',
    { tagNameHint: 'p' },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.content, source);
});

test('updateCssThemeTokensInSource updates existing :root/.dark variables and creates missing block', () => {
  const css = `@import "tailwindcss";\n:root {\n  --primary: #18181b;\n  --radius: 0.5rem;\n}\n`;
  const updatedRoot = updateCssThemeTokensInSource(css, ':root', {
    '--primary': '#2563eb',
    '--radius': '1rem',
    '--background': '#fafafa',
  });
  assert.match(updatedRoot, /--primary:\s*#2563eb;/);
  assert.match(updatedRoot, /--radius:\s*1rem;/);
  assert.match(updatedRoot, /--background:\s*#fafafa;/);

  const withDark = updateCssThemeTokensInSource(updatedRoot, '.dark', {
    '--background': '#09090b',
    '--primary': '#38bdf8',
  });
  assert.match(withDark, /\.dark\s*\{[\s\S]*--primary:\s*#38bdf8;/);
});

test('updateElementClassNameInSource prioritizes exact column for wrapped UI components and supports Vue class attribute', () => {
  const jsxSource = [
    'export default function App() {',
    '  return (',
    '    <div className="p-4"><Card className="bg-zinc-900">内容</Card></div>',
    '  );',
    '}',
  ].join('\n');
  const cardCol = jsxSource.split('\n')[2].indexOf('<Card') + 1;
  const cardRes = updateElementClassNameInSource(
    jsxSource,
    { filePath: 'src/App.tsx', line: 3, column: cardCol },
    ['bg-slate-950', 'rounded-2xl'],
    { tagNameHint: 'div' },
  );
  assert.equal(cardRes.ok, true, cardRes.reason);
  assert.match(cardRes.content, /<div className="p-4"><Card className="bg-slate-950 rounded-2xl">内容<\/Card><\/div>/);

  const vueSource = [
    '<template>',
    '  <main>',
    '    <h1>标题</h1>',
    '  </main>',
    '</template>',
  ].join('\n');
  const vueRes = updateElementClassNameInSource(
    vueSource,
    { filePath: 'src/App.vue', line: 3, column: 5 },
    ['text-3xl', 'font-bold'],
    { tagNameHint: 'h1', isHtmlFile: true },
  );
  assert.equal(vueRes.ok, true, vueRes.reason);
  assert.match(vueRes.content, /<h1 class="text-3xl font-bold">标题<\/h1>/);
});
