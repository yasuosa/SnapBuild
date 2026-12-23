import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  clampMaxChars,
  decodeHtmlEntities,
  decodeTextBody,
  extractHtmlContent,
  fetchUrlReadable,
  formatFetchUrlOutput,
  isPublicIp,
  validatePublicUrl,
  type RawResponse,
  type ResolvedTarget,
} from '../src/agent/webFetch.ts';
import { AGENT_TOOLS, PLAN_MODE_READONLY_TOOLS, getPlanModeTools } from '../src/agent/tools.ts';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

async function expectBlocked(url: string, lookup = publicLookup) {
  await assert.rejects(
    () => validatePublicUrl(url, lookup),
    (err: unknown) => err instanceof Error && /拒绝|仅支持|无效|不允许/.test(err.message),
    `expected ${url} to be blocked`,
  );
}

test('blocks localhost and internal hostnames', async () => {
  for (const u of [
    'http://localhost/',
    'http://localhost:3000/admin',
    'http://foo.localhost/',
    'http://printer.local/',
    'http://svc.internal/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://intranet/',
  ]) {
    await expectBlocked(u);
  }
});

test('blocks private, loopback, link-local and reserved IP literals', async () => {
  for (const u of [
    'http://127.0.0.1/',
    'http://127.1.2.3/',
    'http://0.0.0.0/',
    'http://10.0.0.1/',
    'http://10.255.255.255/',
    'http://100.64.0.1/',
    'http://172.16.0.1/',
    'http://172.31.255.254/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.0.0.1/',
    'http://198.18.0.1/',
    'http://224.0.0.1/',
    'http://255.255.255.255/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:c0a8:1]/',
    'http://[fe80::1]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[ff02::1]/',
    'http://[64:ff9b::7f00:1]/',
  ]) {
    await expectBlocked(u);
  }
});

test('blocks non-http(s) schemes and URL credentials', async () => {
  for (const u of ['file:///etc/passwd', 'ftp://example.com/a', 'data:text/html,hi', 'gopher://example.com/', 'javascript:alert(1)']) {
    await expectBlocked(u);
  }
  await expectBlocked('http://user:pass@example.com/');
});

test('blocks hostnames whose DNS resolves to any non-public address', async () => {
  await expectBlocked('http://evil.example.com/', async () => [{ address: '127.0.0.1', family: 4 }]);
  await expectBlocked('http://evil.example.com/', async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.5', family: 4 },
  ]);
  await expectBlocked('http://evil.example.com/', async () => [{ address: '::1', family: 6 }]);
  await expectBlocked('http://evil.example.com/', async () => [{ address: '::ffff:192.168.0.1', family: 6 }]);
});

test('allows public addresses and pins the resolved IP', async () => {
  for (const ip of ['8.8.8.8', '93.184.216.34', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicIp(ip), true, ip);
  }
  const t = await validatePublicUrl('https://example.com/a?b=1', publicLookup);
  assert.equal(t.address, '93.184.216.34');
  assert.equal(t.hostname, 'example.com');
  const lit = await validatePublicUrl('https://[2606:4700:4700::1111]/', publicLookup);
  assert.equal(lit.family, 6);
});

function htmlResponse(html: string, extra: Partial<RawResponse> = {}): RawResponse {
  return {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(html, 'utf8'),
    bodyTruncated: false,
    ...extra,
  };
}

test('re-validates every redirect hop and blocks redirect to private IP', async () => {
  const seen: string[] = [];
  await assert.rejects(
    () =>
      fetchUrlReadable('https://example.com/start', {
        deps: {
          lookup: publicLookup,
          request: async (target: ResolvedTarget) => {
            seen.push(target.url.toString());
            return {
              status: 302,
              headers: { location: 'http://169.254.169.254/latest/meta-data/' },
              body: Buffer.alloc(0),
              bodyTruncated: false,
            };
          },
        },
      }),
    /拒绝/,
  );
  assert.deepEqual(seen, ['https://example.com/start']);

  // 相对跳转到内网主机名
  await assert.rejects(
    () =>
      fetchUrlReadable('https://example.com/start', {
        deps: {
          lookup: publicLookup,
          request: async () => ({
            status: 301,
            headers: { location: 'http://localhost:8080/' },
            body: Buffer.alloc(0),
            bodyTruncated: false,
          }),
        },
      }),
    /拒绝/,
  );

  // DNS rebinding 风格：重定向到解析为内网地址的域名
  await assert.rejects(
    () =>
      fetchUrlReadable('https://example.com/start', {
        deps: {
          lookup: async (h) =>
            h === 'rebind.example.com' ? [{ address: '127.0.0.1', family: 4 }] : publicLookup(),
          request: async () => ({
            status: 307,
            headers: { location: 'https://rebind.example.com/' },
            body: Buffer.alloc(0),
            bodyTruncated: false,
          }),
        },
      }),
    /拒绝/,
  );
});

test('follows safe redirects and extracts page', async () => {
  let calls = 0;
  const res = await fetchUrlReadable('https://example.com/', {
    deps: {
      lookup: publicLookup,
      request: async (target) => {
        calls++;
        if (target.url.pathname === '/') {
          return { status: 301, headers: { location: '/home' }, body: Buffer.alloc(0), bodyTruncated: false };
        }
        return htmlResponse('<html><head><title>Home</title></head><body><h1>Hello</h1></body></html>');
      },
    },
  });
  assert.equal(calls, 2);
  assert.equal(res.ok, true);
  assert.equal(res.finalUrl, 'https://example.com/home');
  assert.equal(res.page?.title, 'Home');
  assert.deepEqual(res.page?.headings, ['H1: Hello']);
});

test('stops after too many redirects', async () => {
  await assert.rejects(
    () =>
      fetchUrlReadable('https://example.com/', {
        deps: {
          lookup: publicLookup,
          request: async () => ({ status: 302, headers: { location: '/again' }, body: Buffer.alloc(0), bodyTruncated: false }),
        },
      }),
    /重定向/,
  );
});

test('decompresses gzip and truncated gzip bodies', async () => {
  const html = '<html><head><title>压缩页面</title></head><body><p>' + '段落内容 '.repeat(3000) + '</p></body></html>';
  const gz = zlib.gzipSync(Buffer.from(html));
  const full = await fetchUrlReadable('https://example.com/', {
    deps: {
      lookup: publicLookup,
      request: async () => htmlResponse('', { headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' }, body: gz }),
    },
  });
  assert.equal(full.page?.title, '压缩页面');
  const partial = await fetchUrlReadable('https://example.com/', {
    deps: {
      lookup: publicLookup,
      request: async () =>
        htmlResponse('', {
          headers: { 'content-type': 'text/html', 'content-encoding': 'br' },
          body: zlib.brotliCompressSync(Buffer.from(html)).subarray(0, 2000),
          bodyTruncated: true,
        }),
    },
  });
  assert.equal(partial.page?.title, '压缩页面');
  assert.equal(partial.bodyTruncated, true);
});

test('reports binary responses clearly', async () => {
  const res = await fetchUrlReadable('https://example.com/a.png', {
    deps: {
      lookup: publicLookup,
      request: async () => ({
        status: 200,
        headers: { 'content-type': 'image/png' },
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        bodyTruncated: false,
      }),
    },
  });
  assert.equal(res.binary, true);
  assert.equal(res.ok, false);
  assert.match(formatFetchUrlOutput(res), /二进制/);
});

test('decodes gbk pages declared via meta charset', () => {
  // "中文" in GBK
  const body = Buffer.concat([Buffer.from('<meta charset="gb2312"><p>'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('</p>')]);
  const d = decodeTextBody(body, 'text/html');
  assert.equal(d.charset, 'gbk');
  assert.match(d.text, /中文/);
  const d2 = decodeTextBody(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), 'text/html; charset=gb18030');
  assert.match(d2.text, /中文/);
});

const SAMPLE = `<!doctype html>
<html><head>
<!-- 注释不应出现 -->
<title>暖居 &amp; 生活馆</title>
<meta name="description" content="温馨的家居生活品牌 &#x5B98;网">
<meta name="theme-color" content="#F6EFE6">
<style>:root{--bg:#f6efe6;--accent:#c97b4a} body{color:#333} .x{color:#c97b4a} .y{background:#FFF}</style>
<script>window.secret = 'SCRIPT_SHOULD_GO';</script>
</head>
<body>
<svg><text>SVG_SHOULD_GO</text></svg>
<noscript>NOSCRIPT_SHOULD_GO</noscript>
<template><p>TEMPLATE_SHOULD_GO</p></template>
<header><h1>欢迎来到 <em>暖居</em></h1></header>
<h2>精选好物</h2>
<p>原木 &lt;家具&gt; &quot;手工&quot; &#39;质感&#39;&nbsp;&mdash; 舒适</p>
<style>.hidden{display:none}</style>
<h3 style="color:#c97b4a">联系我们</h3>
</body></html>`;

test('extracts title, description, theme color, headings, colors and visible text', () => {
  const p = extractHtmlContent(SAMPLE);
  assert.equal(p.title, '暖居 & 生活馆');
  assert.equal(p.description, '温馨的家居生活品牌 官网');
  assert.equal(p.themeColor, '#F6EFE6');
  assert.deepEqual(p.headings, ['H1: 欢迎来到 暖居', 'H2: 精选好物', 'H3: 联系我们']);
  assert.equal(p.colors[0], '#c97b4a');
  assert.ok(p.colors.includes('#f6efe6'));
  assert.ok(p.colors.includes('#ffffff'));
  for (const bad of ['SCRIPT_SHOULD_GO', 'SVG_SHOULD_GO', 'NOSCRIPT_SHOULD_GO', 'TEMPLATE_SHOULD_GO', '注释不应出现', '--accent']) {
    assert.ok(!p.text.includes(bad), `text should not contain ${bad}`);
  }
  assert.ok(p.text.includes('原木 <家具> "手工" \'质感\' — 舒适'), p.text);
  assert.equal(p.truncated, false);
});

test('falls back to og:description', () => {
  const p = extractHtmlContent('<html><head><meta property="og:description" content="OG 描述"></head><body>x</body></html>');
  assert.equal(p.description, 'OG 描述');
});

test('decodes common html entities', () => {
  assert.equal(decodeHtmlEntities('&amp;&lt;&gt;&quot;&#39;&nbsp;&#x4E2D;&#25991;&unknown;'), '&<>"\' 中文&unknown;');
});

test('truncates long text and clamps maxChars', () => {
  const html = `<html><body><p>${'字'.repeat(5000)}</p></body></html>`;
  const p = extractHtmlContent(html, 1000);
  assert.equal(p.truncated, true);
  assert.ok(p.text.startsWith('字'.repeat(1000)));
  assert.ok(p.text.length < 1100);
  assert.equal(clampMaxChars(undefined), 12000);
  assert.equal(clampMaxChars(10), 1000);
  assert.equal(clampMaxChars(99999), 24000);
  assert.equal(clampMaxChars('5000'), 5000);
});

test('formatted output carries external-content notice', () => {
  const out = formatFetchUrlOutput({
    ok: true,
    requestedUrl: 'https://example.com/',
    finalUrl: 'https://example.com/',
    status: 200,
    contentType: 'text/html',
    redirects: [],
    binary: false,
    bytes: 10,
    bodyTruncated: false,
    page: extractHtmlContent(SAMPLE),
    displayTarget: 'example.com',
  });
  assert.match(out, /外部站点，仅作为参考数据/);
  assert.match(out, /Title: 暖居 & 生活馆/);
});

test('fetch_url is registered and allowed in Plan Mode', () => {
  assert.ok(AGENT_TOOLS.some((t) => t.name === 'fetch_url'));
  assert.equal(PLAN_MODE_READONLY_TOOLS.has('fetch_url'), true);
  assert.ok(getPlanModeTools().some((t) => t.name === 'fetch_url'));
});

test('extracts CSS design tokens, fonts, rgb colors and layout sections', () => {
  const richHtml = `<!doctype html>
<html>
<head>
  <title>山野烘培工坊</title>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600&family=Plus+Jakarta+Sans:wght@400;600&display=swap" />
  <style>
    :root {
      --bg-canvas: #faf6f0;
      --accent-crust: #b85d2b;
      --radius-card: 16px;
      --counter-step: 1;
    }
    body {
      font-family: "Instrument Serif", "PingFang SC", sans-serif;
      color: rgb(32, 24, 20);
      background: rgba(250, 246, 240, 1);
    }
  </style>
</head>
<body>
  <header>
    <nav><a href="/">首页</a><a href="/menu">每日出炉</a><a href="/story">酵种故事</a></nav>
  </header>
  <main>
    <section id="hero"><h1>今日酸种面团与手工可颂</h1><p>每日清晨六点石窑现烤。</p></section>
    <section aria-label="门店地址"><h2>杭州天目里工坊</h2></section>
  </main>
  <footer>© 山野烘培</footer>
</body>
</html>`;

  const p = extractHtmlContent(richHtml);
  assert.ok(p.fonts?.includes('Playfair Display'));
  assert.ok(p.fonts?.includes('Plus Jakarta Sans'));
  assert.ok(p.fonts?.includes('Instrument Serif'));
  assert.ok(p.cssVariables?.some((v) => v.name === '--bg-canvas' && v.value === '#faf6f0'));
  assert.ok(p.cssVariables?.some((v) => v.name === '--accent-crust' && v.value === '#b85d2b'));
  assert.ok(!p.cssVariables?.some((v) => v.name === '--counter-step'));
  assert.ok(p.colors.includes('#201814'));
  assert.ok(p.layoutSections?.some((s) => s.includes('Nav:') && s.includes('每日出炉')));
  assert.ok(p.layoutSections?.some((s) => s.includes('Section: 今日酸种面团与手工可颂')));
  assert.equal(p.isLikelySpaShell, undefined);

  const formatted = formatFetchUrlOutput({
    ok: true,
    requestedUrl: 'https://bakery.example.com/',
    finalUrl: 'https://bakery.example.com/',
    status: 200,
    contentType: 'text/html',
    redirects: [],
    binary: false,
    bytes: 512,
    bodyTruncated: false,
    page: p,
    displayTarget: 'bakery.example.com',
  });
  assert.match(formatted, /Fonts \(页面声明字体\):.*Playfair Display/);
  assert.match(formatted, /CSS Design Tokens/);
  assert.match(formatted, /Layout Structure:/);
});

test('detects empty JS SPA shell and emits anti-hallucination warning', () => {
  const spaHtml = `<!doctype html>
<html>
<head><title>App Shell</title><script type="module" src="/assets/index.js"></script></head>
<body><div id="root"></div></body>
</html>`;
  const p = extractHtmlContent(spaHtml);
  assert.equal(p.isLikelySpaShell, true);
  assert.equal(p.text, '');
  const formatted = formatFetchUrlOutput({
    ok: true,
    requestedUrl: 'https://spa.example.com/',
    finalUrl: 'https://spa.example.com/',
    status: 200,
    contentType: 'text/html',
    redirects: [],
    binary: false,
    bytes: 180,
    bodyTruncated: false,
    page: p,
    displayTarget: 'spa.example.com',
  });
  assert.match(formatted, /SPA 空壳/);
  assert.match(formatted, /严禁假装已经看过/);
});
