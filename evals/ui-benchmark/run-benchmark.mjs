#!/usr/bin/env node
/**
 * SnapBuild 12-Scenario Cross-Category Visual & Interactive UI Benchmark Runner.
 *
 * Modes:
 *   --mode=fixture (default): Zero-LLM regression benchmark compiling reference TSX/HTML fixtures
 *                             through the real SnapBuild sandboxCompiler + headless Chrome OOPIF.
 *   --mode=live:              Drives a running SnapBuild server API (/api/sessions + /generate),
 *                             then compiles and grades the live LLM-generated output in Chrome.
 *
 * Zero external runtime dependencies: pure Node.js 22+/24+ (built-in fetch, WebSocket, parseArgs)
 * + repo-local esbuild + local Chrome/Edge CDP.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const WEIGHTS = {
  runtime: 15,
  security_csp_orb: 15,
  render_visibility: 10,
  responsive_overflow: 15,
  media_integrity: 10,
  webfonts: 15,
  interactions: 10,
  theme_contrast: 10,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function printHelp() {
  console.log(`SnapBuild 12-Case Visual QA & UI Benchmark Runner

Usage:
  node evals/ui-benchmark/run-benchmark.mjs [options]

Options:
  --mode <fixture|live>       Benchmark mode (default: fixture)
  --base-url <url>            Running SnapBuild server origin (e.g. http://127.0.0.1:3199).
                              In fixture mode, omitting starts an ephemeral local static server.
  --cases <id1,id2,...>       Run only matching case IDs from cases.json
  --cases-file <path>         Custom cases JSON path (default: evals/ui-benchmark/cases.json)
  --viewports <desktop,mobile> Viewports to evaluate (default: desktop,mobile)
  --out-dir <dir>             Output directory for report.json & scorecard.md
                              (default: <os.tmpdir>/snapbuild-ui-benchmark-<timestamp>)
  --screenshots               Capture Desktop/Mobile PNG screenshots into <out-dir>/screenshots
  --chrome-path <path>        Explicit Chrome/Edge/Chromium executable path
  --timeout-ms <ms>           Per-viewport render timeout in ms (default: 12000)
  --live-timeout-ms <ms>      Per-case live generation timeout in ms (default: 180000)
  --auth-cookie <cookie>      Session Cookie header for --mode=live
  --email <email>             Login email for --mode=live
  --password <password>       Login password for --mode=live
  --provider-id <id>          Provider ID override for --mode=live
  --model <name>              Model name override for --mode=live
  --agent-mode <agent|fast>   Generation mode for --mode=live (default: agent)
  --fail-under <0-100>        Exit non-zero if average score is below threshold (default: 0)
  --strict                    Exit non-zero if any case fails any scoring gate
  --help                      Show this help message
`);
}

function parseCliArgs() {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string', default: 'fixture' },
      'base-url': { type: 'string' },
      cases: { type: 'string' },
      'cases-file': { type: 'string', default: path.join(__dirname, 'cases.json') },
      viewports: { type: 'string', default: 'desktop,mobile' },
      'out-dir': { type: 'string' },
      screenshots: { type: 'boolean', default: false },
      'chrome-path': { type: 'string' },
      'timeout-ms': { type: 'string', default: '12000' },
      'live-timeout-ms': { type: 'string', default: '180000' },
      'auth-cookie': { type: 'string' },
      email: { type: 'string' },
      password: { type: 'string' },
      'provider-id': { type: 'string' },
      model: { type: 'string' },
      'agent-mode': { type: 'string', default: 'agent' },
      'fail-under': { type: 'string', default: '0' },
      strict: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const mode = values.mode === 'live' ? 'live' : 'fixture';
  const requestedViewports = String(values.viewports || 'desktop,mobile')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v === 'desktop' || v === 'mobile');
  if (requestedViewports.length === 0) {
    throw new Error('At least one valid viewport (desktop or mobile) must be specified');
  }

  const caseFilter = values.cases
    ? new Set(
        values.cases
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = values['out-dir']
    ? path.resolve(values['out-dir'])
    : path.join(os.tmpdir(), `snapbuild-ui-benchmark-${stamp}`);

  return {
    mode,
    baseUrl: values['base-url'] ? values['base-url'].replace(/\/+$/, '') : null,
    caseFilter,
    casesFile: path.resolve(values['cases-file']),
    viewports: requestedViewports,
    outDir,
    screenshots: Boolean(values.screenshots),
    chromePath: values['chrome-path'] || null,
    timeoutMs: Math.max(3000, Number(values['timeout-ms']) || 12000),
    liveTimeoutMs: Math.max(15000, Number(values['live-timeout-ms']) || 180000),
    authCookie: values['auth-cookie'] || null,
    email: values.email || null,
    password: values.password || null,
    providerId: values['provider-id'] || null,
    model: values.model || null,
    agentMode: values['agent-mode'] === 'fast' ? 'fast' : 'agent',
    failUnder: Math.max(0, Math.min(100, Number(values['fail-under']) || 0)),
    strict: Boolean(values.strict),
  };
}

function findChromiumBinary(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      throw new Error(`Configured --chrome-path does not exist: ${explicitPath}`);
    }
    return explicitPath;
  }

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
          ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry until ready
    }
    await sleep(150);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}`);
}

async function killProcessTree(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    // ignore
  }
  await sleep(250);
  if (proc.exitCode === null && proc.pid) {
    if (process.platform === 'win32') {
      await new Promise((resolve) => {
        const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        killer.on('close', resolve);
        killer.on('error', resolve);
      });
    } else {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Starts a lightweight embedded static server serving built sandbox assets when --base-url
 * is omitted in --mode=fixture, replicating exact production CORS/CORP/ORB-safe headers.
 */
async function startEmbeddedStaticServer() {
  const webDistDir = path.join(REPO_ROOT, 'apps', 'web', 'dist');
  const webPublicDir = path.join(REPO_ROOT, 'apps', 'web', 'public');
  const roots = [webDistDir, webPublicDir].filter((d) => fs.existsSync(d));

  if (roots.length === 0) {
    throw new Error(
      'Cannot start embedded static server: neither apps/web/dist nor apps/web/public exists. Run `npm run build` or pass `--base-url`.',
    );
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>SnapBuild Benchmark Host</title></head><body></body></html>');
      return;
    }

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, embeddedStaticHost: true }));
      return;
    }

    const rel = pathname.replace(/^\/+/, '');
    const isSandbox = pathname.startsWith('/sandbox/');

    for (const rootDir of roots) {
      const resolvedRoot = path.resolve(rootDir);
      const candidate = path.resolve(resolvedRoot, rel);
      if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
        continue;
      }
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const ext = path.extname(candidate).toLowerCase();
        const headers = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Length': String(fs.statSync(candidate).size),
        };
        if (isSandbox) {
          headers['Access-Control-Allow-Origin'] = '*';
          headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
          headers['Cache-Control'] = 'public, max-age=3600';
        }
        res.writeHead(200, headers);
        fs.createReadStream(candidate).pipe(res);
        return;
      }
    }

    if (isSandbox) {
      res.writeHead(404, {
        'Content-Type': 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'X-SnapBuild-Error': 'ASSET_NOT_FOUND',
      });
      res.end();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * Bundles the real production apps/web/src/components/preview/sandboxCompiler.ts in memory
 * so headless Chrome compiles every benchmark case through the real esbuild-wasm pipeline.
 */
async function buildInMemoryCompilerBundle() {
  const requireFromRepo = createRequire(path.join(REPO_ROOT, 'package.json'));
  const esbuild = requireFromRepo('esbuild');
  const compilerPath = path.join(
    REPO_ROOT,
    'apps',
    'web',
    'src',
    'components',
    'preview',
    'sandboxCompiler.ts',
  );
  const fontsPath = path.join(
    REPO_ROOT,
    'apps',
    'web',
    'src',
    'components',
    'preview',
    'sandboxFonts.ts',
  );

  const result = await esbuild.build({
    stdin: {
      contents: `
        import { compileSandboxHtml } from ${JSON.stringify(compilerPath)};
        import {
          buildSandboxFontFacesCss,
          buildSandboxBaseStyleCss,
          buildSandboxTailwindConfigCss,
        } from ${JSON.stringify(fontsPath)};
        window.__SNAP_BENCH__ = {
          compileSandboxHtml,
          buildSandboxFontFacesCss,
          buildSandboxBaseStyleCss,
          buildSandboxTailwindConfigCss,
        };
      `,
      resolveDir: REPO_ROOT,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });

  const code = result.outputFiles?.[0]?.text;
  if (!code) {
    throw new Error('Failed to bundle sandboxCompiler.ts for benchmark harness');
  }
  return code;
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const fn of handlers) fn(msg.params, msg.sessionId || null);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}, sessionId = null) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(payload));
    });
  }

  async evaluate(expression, options = {}, sessionId = null) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        ...options,
      },
      sessionId,
    );
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Browser eval exception: ${desc}`);
    }
    return res.result?.value;
  }

  async dispatchClick(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
      clickCount: 0,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  }

  async dispatchEscape() {
    await this.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Authenticates against a live SnapBuild API if requireLogin is enabled.
 */
async function resolveLiveAuthCookie(baseUrl, config) {
  if (config.authCookie) return config.authCookie;

  const probe = await fetch(`${baseUrl}/api/sessions`);
  if (probe.status !== 401) {
    const cookies =
      typeof probe.headers.getSetCookie === 'function' ? probe.headers.getSetCookie() : [];
    return cookies.map((c) => c.split(';')[0]).join('; ');
  }

  if (config.email && config.password) {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ account: config.email, password: config.password }),
    });
    if (!loginRes.ok) {
      throw new Error(`Live auth login failed (${loginRes.status}): ${await loginRes.text()}`);
    }
    const cookies =
      typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
    return cookies.map((c) => c.split(';')[0]).join('; ');
  }

  const qaEmail = `bench-${Date.now()}@example.com`;
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({
      email: qaEmail,
      password: 'BenchPassword123!',
      displayName: 'UI Benchmark Runner',
    }),
  });
  if (!regRes.ok) {
    throw new Error(
      `Live mode requires authentication (--auth-cookie or --email/--password). Auto-register failed (${regRes.status}): ${await regRes.text()}`,
    );
  }
  const regBody = await regRes.json();
  let setCookies =
    typeof regRes.headers.getSetCookie === 'function' ? regRes.headers.getSetCookie() : [];

  if (regBody.requiresEmailVerification) {
    if (!regBody.devPreviewCode) {
      throw new Error(
        'Live server requires email verification without devPreviewCode; pass --auth-cookie or --email/--password.',
      );
    }
    const verifyRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: qaEmail, code: regBody.devPreviewCode }),
    });
    if (!verifyRes.ok) {
      throw new Error(`Email verification failed (${verifyRes.status}): ${await verifyRes.text()}`);
    }
    setCookies =
      typeof verifyRes.headers.getSetCookie === 'function' ? verifyRes.headers.getSetCookie() : [];
  }

  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

/**
 * Executes a single case generation against a live SnapBuild API (--mode=live)
 * and returns the generated virtual workspace files + entryFile.
 */
async function generateCaseViaLiveApi(baseUrl, authCookie, testCase, config) {
  const headers = {
    'Content-Type': 'application/json',
    Origin: baseUrl,
    ...(authCookie ? { Cookie: authCookie } : {}),
  };

  const createRes = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: `[Bench] ${testCase.id}`,
      frontendStack: testCase.frontendStack,
      backendStack: testCase.backendStack || 'none',
      ...(config.providerId ? { providerId: config.providerId } : {}),
      ...(config.model ? { modelName: config.model } : {}),
    }),
  });
  if (!createRes.ok) {
    throw new Error(`POST /api/sessions failed (${createRes.status}): ${await createRes.text()}`);
  }
  const { session } = await createRes.json();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.liveTimeoutMs);
  let sseError = null;
  let sseCompleted = false;

  try {
    const genRes = await fetch(`${baseUrl}/api/sessions/${session.id}/generate`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        prompt: testCase.prompt,
        frontendStack: testCase.frontendStack,
        backendStack: testCase.backendStack || 'none',
        mode: config.agentMode,
        ...(Array.isArray(testCase.skillSlugs) && testCase.skillSlugs.length > 0
          ? { skillSlugs: testCase.skillSlugs }
          : {}),
        ...(config.providerId ? { providerId: config.providerId } : {}),
        ...(config.model ? { model: config.model } : {}),
      }),
    });

    if (!genRes.ok) {
      throw new Error(
        `POST /api/sessions/${session.id}/generate failed (${genRes.status}): ${await genRes.text()}`,
      );
    }

    const reader = genRes.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    if (reader) {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() || '';
        for (const chunk of events) {
          const eventMatch = /^event:\s*(.+)$/m.exec(chunk);
          const dataLines = chunk
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim());
          const eventType = eventMatch?.[1]?.trim() || '';
          const rawData = dataLines.join('\n');
          if (eventType === 'done' || eventType === 'complete') {
            sseCompleted = true;
          } else if (eventType === 'error') {
            sseError = rawData || 'SSE error event';
          }
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }

  const detailRes = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
    headers: authCookie ? { Cookie: authCookie } : {},
  });
  if (!detailRes.ok) {
    throw new Error(`GET /api/sessions/${session.id} failed (${detailRes.status})`);
  }
  const detail = await detailRes.json();
  const latestVersion = (detail.versions || []).find(
    (v) => v.id === detail.session?.activeVersionId,
  ) || detail.versions?.[detail.versions.length - 1];

  const files = (detail.activeVersionFiles || []).map((f) => ({
    path: f.path,
    content: f.content,
  }));

  if (files.length === 0) {
    throw new Error(
      `Live generation for ${testCase.id} produced 0 files (sseCompleted=${sseCompleted}, sseError=${sseError})`,
    );
  }

  return {
    sessionId: session.id,
    versionId: latestVersion?.id || null,
    entryFile: latestVersion?.entryFile || testCase.entryFile,
    files,
    sseError,
  };
}

/**
 * Evaluates DOM visibility, fonts, images, overflow, touch targets, and WCAG theme contrast
 * inside the real sandboxed null-origin OOPIF iframe.
 */
const IN_IFRAME_DOM_AUDIT_EXPR = `
(async (opts) => {
  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch (_) {}
  }
  await new Promise((r) => setTimeout(r, 180));

  // 1. Loaded WebFonts inspection
  const loadedFaces = [];
  if (document.fonts) {
    document.fonts.forEach((f) => {
      if (f && f.status === 'loaded') {
        loadedFaces.push({
          family: String(f.family || '').replace(/^["']|["']$/g, '').trim(),
          weight: String(f.weight || ''),
          style: String(f.style || ''),
          unicodeRange: String(f.unicodeRange || '').slice(0, 80),
        });
      }
    });
  }
  const uniqueLoadedFamilies = Array.from(new Set(loadedFaces.map((f) => f.family).filter(Boolean)));

  // 2. StyleSheets & CSS rules count
  let totalCssRules = 0;
  for (const sheet of Array.from(document.styleSheets || [])) {
    try {
      totalCssRules += sheet.cssRules ? sheet.cssRules.length : 0;
    } catch (_) {}
  }

  // 3. Root geometry & horizontal overflow
  const rootEl = document.getElementById('root');
  const measureEl = rootEl || document.body;
  const measureRect = measureEl ? measureEl.getBoundingClientRect() : { height: 0, width: 0 };
  const docEl = document.documentElement;
  const scrollWidth = docEl ? docEl.scrollWidth : 0;
  const clientWidth = docEl ? docEl.clientWidth : window.innerWidth;
  const horizontalOverflowPx = Math.max(0, Math.round(scrollWidth - clientWidth));
  const rootHeight = Math.round(Math.max(measureRect.height || 0, document.body ? document.body.scrollHeight : 0));
  const visibleText = (document.body && typeof document.body.innerText === 'string'
    ? document.body.innerText
    : (document.body ? document.body.textContent : '') || ''
  ).replace(/\\s+/g, ' ').trim();
  const visibleTextLength = visibleText.length;
  const visibleElementCount = measureEl ? measureEl.querySelectorAll('*').length : 0;

  // 4. Images audit
  const imgs = Array.from(document.querySelectorAll('img')).map((img) => ({
    src: (img.getAttribute('src') || img.currentSrc || '').slice(0, 140),
    alt: (img.getAttribute('alt') || '').slice(0, 60),
    complete: Boolean(img.complete),
    naturalWidth: Number(img.naturalWidth || 0),
    naturalHeight: Number(img.naturalHeight || 0),
    ok: Boolean(img.complete && img.naturalWidth > 0 && img.naturalHeight > 0),
  }));
  const brokenImages = imgs.filter((i) => !i.ok);

  // 5. Touch target audit (when mobile viewport & minTouchTargetPx configured)
  const undersizedTouchTargets = [];
  if (opts.minTouchTargetPx && opts.isMobile) {
    const interactive = Array.from(
      document.querySelectorAll('button, [role="tab"], [role="switch"], a[href]'),
    );
    for (const el of interactive) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.height < opts.minTouchTargetPx && r.width < opts.minTouchTargetPx) {
        undersizedTouchTargets.push({
          tag: el.tagName.toLowerCase(),
          text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 32),
          width: Math.round(r.width),
          height: Math.round(r.height),
        });
      }
    }
  }

  // 6. Canvas-backed CSS color -> sRGB -> WCAG 2.1 luminance & contrast analyzer (handles oklch/lab/p3/rgb!)
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  function parseCssColorRgba(colorStr) {
    if (!ctx || !colorStr || colorStr === 'transparent') return [0, 0, 0, 0];
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.fillStyle = colorStr;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  }

  function compositeOver(fg, bg) {
    const a = fg[3];
    if (a >= 0.995) return [fg[0], fg[1], fg[2], 1];
    return [
      Math.round(fg[0] * a + bg[0] * (1 - a)),
      Math.round(fg[1] * a + bg[1] * (1 - a)),
      Math.round(fg[2] * a + bg[2] * (1 - a)),
      1,
    ];
  }

  function relativeLuminance(rgb) {
    const lin = rgb.slice(0, 3).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  }

  function contrastRatio(rgbA, rgbB) {
    const l1 = relativeLuminance(rgbA);
    const l2 = relativeLuminance(rgbB);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function resolveEffectiveBg(el) {
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      const rgba = parseCssColorRgba(cs.backgroundColor);
      if (rgba[3] > 0.01) layers.push(rgba);
      if (rgba[3] >= 0.995) break;
      cur = cur.parentElement;
    }
    let acc = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = compositeOver(layers[i], acc);
    }
    return acc;
  }

  const rootCandidate = (rootEl && rootEl.firstElementChild) || document.body;
  const surfaceRgb = resolveEffectiveBg(rootCandidate);
  const surfaceLuminance = Number(relativeLuminance(surfaceRgb).toFixed(4));

  const contrastSamples = [];
  const sampleEls = Array.from(document.querySelectorAll('h1, h2, h3, p')).slice(0, 16);
  for (const el of sampleEls) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.2) continue;
    const text = (el.textContent || '').trim();
    if (text.length < 4) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const bg = resolveEffectiveBg(el);
    const fgRaw = parseCssColorRgba(cs.color);
    const fg = compositeOver(fgRaw, bg);
    const ratio = Number(contrastRatio(fg, bg).toFixed(2));
    const fontSizePx = parseFloat(cs.fontSize || '14');
    const isLarge = fontSizePx >= 24 || (fontSizePx >= 18.66 && Number(cs.fontWeight || 400) >= 700);
    const minReq = isLarge ? 3.0 : 4.5;
    contrastSamples.push({
      tag: el.tagName.toLowerCase(),
      text: text.slice(0, 30),
      fontSizePx: Math.round(fontSizePx),
      ratio,
      minReq,
      pass: ratio >= minReq,
    });
  }

  const minContrastRatio = contrastSamples.length > 0
    ? Math.min(...contrastSamples.map((s) => s.ratio))
    : null;
  const failedContrastSamples = contrastSamples.filter((s) => !s.pass);

  // Check if HTML standalone fixture padding test element exists
  const p6El = document.querySelector('[data-qa="html-p6-check"]');
  const p6PaddingTop = p6El ? getComputedStyle(p6El).paddingTop : null;

  return {
    iframeOrigin: window.origin,
    snapSandboxFlag: Boolean(window.__SNAP_SANDBOX__),
    htmlClassName: document.documentElement.className,
    prefersDarkMedia: window.matchMedia('(prefers-color-scheme: dark)').matches,
    rootHeight,
    visibleTextLength,
    visibleElementCount,
    horizontalOverflowPx,
    styleSheetCount: document.styleSheets ? document.styleSheets.length : 0,
    totalCssRules,
    loadedFacesCount: loadedFaces.length,
    loadedFamilies: uniqueLoadedFamilies,
    loadedFaces: loadedFaces.slice(0, 40),
    totalImages: imgs.length,
    brokenImagesCount: brokenImages.length,
    brokenImages,
    undersizedTouchTargets,
    surfaceRgb: surfaceRgb.slice(0, 3),
    surfaceLuminance,
    minContrastRatio,
    contrastSampleCount: contrastSamples.length,
    failedContrastSamples,
    p6PaddingTop,
  };
})
`;

async function runSingleInteraction(cdp, iframeSessionId, iframeContextId, step) {
  const evalTarget = (expr) =>
    cdp.evaluate(expr, iframeContextId ? { contextId: iframeContextId } : {}, iframeSessionId);

  async function locateAndClick(selector, waitMs = 1000) {
    const start = Date.now();
    let coords = null;
    while (Date.now() - start < waitMs) {
      coords = await evalTarget(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (_) {}
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (r.width <= 0 || r.height <= 0 || cs.visibility === 'hidden' || cs.display === 'none') return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
      })()`);
      if (coords) break;
      await sleep(60);
    }
    if (!coords) {
      return { ok: false, reason: `Element not visible/found for selector: ${selector}` };
    }
    await sleep(40);
    await cdp.dispatchClick(coords.x, coords.y);
    await sleep(200);
    return { ok: true, coords };
  }

  try {
    const first = await locateAndClick(step.clickSelector, 1500);
    if (!first.ok) {
      return { name: step.name, passed: false, reason: first.reason };
    }

    if (step.secondClickSelector) {
      const second = await locateAndClick(step.secondClickSelector, 1500);
      if (!second.ok) {
        if (step.pressEscape) {
          await cdp.dispatchEscape();
          await sleep(120);
        }
        return { name: step.name, passed: false, reason: second.reason };
      }
    }

    // Verify assertions (with brief settle polling up to 800ms for portal animations)
    const assertStart = Date.now();
    let lastFailure = null;
    let passed = false;

    while (Date.now() - assertStart < 900) {
      const check = await evalTarget(`(() => {
        const step = ${JSON.stringify(step)};
        if (step.assertAttr) {
          const attrEl = document.querySelector(step.assertAttr.selector);
          if (!attrEl) return { ok: false, reason: 'assertAttr target not found: ' + step.assertAttr.selector };
          const actual = attrEl.getAttribute(step.assertAttr.attr);
          if (actual !== step.assertAttr.value) {
            return { ok: false, reason: 'Expected ' + step.assertAttr.attr + '=' + step.assertAttr.value + ', got ' + actual };
          }
        }
        let targetEl = document.body;
        if (step.assertSelector) {
          targetEl = document.querySelector(step.assertSelector);
          if (!targetEl) return { ok: false, reason: 'assertSelector not found: ' + step.assertSelector };
          const r = targetEl.getBoundingClientRect();
          const cs = getComputedStyle(targetEl);
          if (r.width <= 0 || r.height <= 0 || cs.visibility === 'hidden' || cs.display === 'none') {
            return { ok: false, reason: 'assertSelector is hidden/zero-size: ' + step.assertSelector };
          }
        }
        if (step.assertTextContains) {
          const text = (targetEl.textContent || '').toLowerCase();
          if (!text.includes(step.assertTextContains.toLowerCase())) {
            return { ok: false, reason: 'Text "' + step.assertTextContains + '" not found in ' + (step.assertSelector || 'body') };
          }
        }
        return { ok: true };
      })()`);

      if (check.ok) {
        passed = true;
        break;
      }
      lastFailure = check.reason;
      await sleep(80);
    }

    if (step.pressEscape) {
      await cdp.dispatchEscape();
      await sleep(160);
    }

    return {
      name: step.name,
      passed,
      reason: passed ? 'ok' : lastFailure || 'Assertion failed',
    };
  } catch (err) {
    return {
      name: step.name,
      passed: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * In --mode=live where generated apps do not carry fixture data-testid attributes,
 * probes up to 2 visible interactive buttons/tabs to ensure interactions don't crash.
 */
async function runGenericLiveInteractionProbe(cdp, iframeSessionId, iframeContextId) {
  const evalTarget = (expr) =>
    cdp.evaluate(expr, iframeContextId ? { contextId: iframeContextId } : {}, iframeSessionId);

  const candidates = await evalTarget(`(() => {
    const els = Array.from(document.querySelectorAll('[role="tab"], [role="switch"], button'));
    const picks = [];
    for (const el of els) {
      if (picks.length >= 2) break;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 12 || r.height < 12) continue;
      if (el.disabled) continue;
      picks.push({
        label: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 32),
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
      });
    }
    return picks;
  })()`);

  if (!Array.isArray(candidates) || candidates.length === 0) {
    return [{ name: 'Live interactive controls discovery', passed: true, reason: 'No clickable controls found (static page)' }];
  }

  const results = [];
  for (const item of candidates) {
    await cdp.dispatchClick(item.x, item.y);
    await sleep(150);
    await cdp.dispatchEscape();
    await sleep(80);
    results.push({
      name: `Live smoke click: "${item.label}"`,
      passed: true,
      reason: 'Clicked cleanly without crash',
    });
  }
  return results;
}

/**
 * Computes the 8-dimension deterministic 0-100 score for a case across Desktop + Mobile runs.
 */
function gradeCaseResult(testCase, viewportRuns, compileInfo, mode) {
  const exp = testCase.expectations || {};
  const runsList = Object.values(viewportRuns);

  // 1. Runtime errors (15)
  const totalRuntimeErrors = runsList.reduce(
    (sum, r) =>
      sum + r.runtimeErrors.length + r.network.exceptionsCount + r.network.consoleErrorsCount,
    0,
  );
  const compileFailed = Boolean(compileInfo.compileError);
  const runtimePass = !compileFailed && totalRuntimeErrors === 0;
  const runtimeScore = runtimePass ? WEIGHTS.runtime : 0;

  // 2. CSP & ORB (15)
  const totalCsp = runsList.reduce(
    (sum, r) => sum + (r.visualHealth?.cspViolationCount || 0) + r.network.cspFailuresCount,
    0,
  );
  const totalOrb = runsList.reduce((sum, r) => sum + r.network.orbFailuresCount, 0);
  const secPass = !compileFailed && totalCsp === 0 && totalOrb === 0;
  const secScore = secPass ? WEIGHTS.security_csp_orb : 0;

  // 3. Render visibility (10)
  const minH = exp.minRootHeight ?? 300;
  const minTxt = exp.minTextLength ?? 80;
  const visFailures = [];
  for (const [vp, r] of Object.entries(viewportRuns)) {
    if (!r.domAudit || r.domAudit.rootHeight < minH) {
      visFailures.push(`${vp} rootHeight=${r.domAudit?.rootHeight ?? 0} < ${minH}`);
    }
    if (!r.domAudit || r.domAudit.visibleTextLength < minTxt) {
      visFailures.push(`${vp} textLength=${r.domAudit?.visibleTextLength ?? 0} < ${minTxt}`);
    }
    if (r.visualHealth?.isEmptyRoot) {
      visFailures.push(`${vp} isEmptyRoot=true`);
    }
  }
  const visPass = !compileFailed && visFailures.length === 0;
  const visScore = visPass ? WEIGHTS.render_visibility : 0;

  // 4. Responsive dual-viewport zero horizontal overflow (+ touch targets on mobile) (15)
  const maxOverflow = exp.maxHorizontalOverflowPx ?? 2;
  const overflowFailures = [];
  for (const [vp, r] of Object.entries(viewportRuns)) {
    const px = r.domAudit?.horizontalOverflowPx ?? 9999;
    if (px > maxOverflow) {
      overflowFailures.push(`${vp} overflow=${px}px > ${maxOverflow}px`);
    }
    if (vp === 'mobile' && exp.minTouchTargetPx && r.domAudit?.undersizedTouchTargets?.length > 0) {
      overflowFailures.push(
        `mobile ${r.domAudit.undersizedTouchTargets.length} touch target(s) < ${exp.minTouchTargetPx}px`,
      );
    }
  }
  const overflowPass = !compileFailed && overflowFailures.length === 0;
  const overflowScore = overflowPass ? WEIGHTS.responsive_overflow : 0;

  // 5. Image integrity (10)
  const brokenImagesTotal = runsList.reduce(
    (sum, r) => sum + (r.domAudit?.brokenImagesCount ?? 0),
    0,
  );
  const mediaPass = !compileFailed && brokenImagesTotal === 0;
  const mediaScore = mediaPass ? WEIGHTS.media_integrity : 0;

  // 6. Offline WebFont loading (Latin + CJK subset) (15)
  const allLoadedFamilies = new Set();
  const allWoff2Urls = new Set();
  for (const r of runsList) {
    for (const fam of r.domAudit?.loadedFamilies || []) allLoadedFamilies.add(fam);
    for (const w of r.network?.woff2Responses || []) {
      if (w.status === 200) allWoff2Urls.add(w.url);
    }
  }
  const loadedFamilyList = Array.from(allLoadedFamilies);
  const cjkFamiliesLoaded = loadedFamilyList.filter((f) => /noto\s+(?:sans|serif)\s+sc/i.test(f));
  const latinFamiliesLoaded = loadedFamilyList.filter((f) => !/noto\s+(?:sans|serif)\s+sc/i.test(f));

  const fontFailures = [];
  const latinOk = !exp.requireLatinWebFont || latinFamiliesLoaded.length > 0;
  if (!latinOk) {
    fontFailures.push('No Latin bundled WebFont loaded in document.fonts');
  }

  let cjkOk = true;
  if (exp.requireCjkWebFont) {
    const expectedCjk = exp.expectedCjkFamilies || ['Noto Sans SC', 'Noto Serif SC'];
    const matchedExpected = expectedCjk.some((want) =>
      loadedFamilyList.some((got) => got.toLowerCase() === want.toLowerCase()),
    );
    if (!matchedExpected) {
      cjkOk = false;
      fontFailures.push(
        `Expected CJK WebFont (${expectedCjk.join(' / ')}) not loaded; loaded=[${loadedFamilyList.join(', ')}]`,
      );
    }
  }
  const fontPass = !compileFailed && latinOk && cjkOk;
  const fontScore = compileFailed
    ? 0
    : fontPass
      ? WEIGHTS.webfonts
      : latinOk && exp.requireCjkWebFont && !cjkOk
        ? 8
        : 0;

  // 7. Interactive Radix / UI Kit checks (10)
  const allInteractions = runsList.flatMap((r) => r.interactions || []);
  let interactionsPass = true;
  let interactionsScore = WEIGHTS.interactions;
  const interactionFailures = [];
  if (compileFailed) {
    interactionsPass = false;
    interactionsScore = 0;
    interactionFailures.push('Skipped due to compile error');
  } else if (allInteractions.length > 0) {
    const passedCount = allInteractions.filter((i) => i.passed).length;
    interactionsPass = passedCount === allInteractions.length;
    interactionsScore = Math.round((passedCount / allInteractions.length) * WEIGHTS.interactions);
    for (const item of allInteractions) {
      if (!item.passed) interactionFailures.push(`${item.name}: ${item.reason}`);
    }
  } else if (mode === 'fixture' && (exp.interactions?.length || 0) > 0) {
    interactionsPass = false;
    interactionsScore = 0;
    interactionFailures.push('Expected fixture interactions did not execute');
  }

  // 8. Theme background & WCAG contrast guard (10)
  const contrastFailures = [];
  for (const [vp, r] of Object.entries(viewportRuns)) {
    const lum = r.domAudit?.surfaceLuminance;
    if (typeof lum === 'number') {
      if (exp.expectedDarkSurface && lum > 0.12) {
        contrastFailures.push(`${vp} dark surface leaked light background (luminance=${lum})`);
      }
      if (exp.expectedDarkSurface === false && lum < 0.55) {
        contrastFailures.push(`${vp} light surface unexpectedly dark (luminance=${lum})`);
      }
    }
    const failedSamples = r.domAudit?.failedContrastSamples || [];
    if (failedSamples.length > 0) {
      const worst = failedSamples[0];
      contrastFailures.push(
        `${vp} low contrast (${worst.ratio}:1 < ${worst.minReq}:1 on <${worst.tag}> "${worst.text}")`,
      );
    }
  }
  const contrastPass = !compileFailed && contrastFailures.length === 0;
  const contrastScore = contrastPass ? WEIGHTS.theme_contrast : 0;

  const dimensions = {
    runtime: {
      score: runtimeScore,
      max: WEIGHTS.runtime,
      passed: runtimePass,
      detail: compileFailed
        ? `Compile error: ${compileInfo.compileError}`
        : `runtimeErrors=${totalRuntimeErrors}`,
    },
    security_csp_orb: {
      score: secScore,
      max: WEIGHTS.security_csp_orb,
      passed: secPass,
      detail: `csp=${totalCsp}, orb=${totalOrb}`,
    },
    render_visibility: {
      score: visScore,
      max: WEIGHTS.render_visibility,
      passed: visPass,
      detail: visPass ? 'visible on all viewports' : visFailures.join('; '),
    },
    responsive_overflow: {
      score: overflowScore,
      max: WEIGHTS.responsive_overflow,
      passed: overflowPass,
      detail: overflowPass ? '0px overflow across viewports' : overflowFailures.join('; '),
    },
    media_integrity: {
      score: mediaScore,
      max: WEIGHTS.media_integrity,
      passed: mediaPass,
      detail: `brokenImages=${brokenImagesTotal}`,
    },
    webfonts: {
      score: fontScore,
      max: WEIGHTS.webfonts,
      passed: fontPass,
      detail: fontPass
        ? `loaded=[${loadedFamilyList.join(', ')}]`
        : fontFailures.join('; '),
      loadedFamilies: loadedFamilyList,
      cjkFamiliesLoaded,
      woff2Count: allWoff2Urls.size,
    },
    interactions: {
      score: interactionsScore,
      max: WEIGHTS.interactions,
      passed: interactionsPass,
      detail:
        allInteractions.length === 0
          ? 'no scripted steps'
          : interactionsPass
            ? `${allInteractions.length}/${allInteractions.length} passed`
            : interactionFailures.join('; '),
    },
    theme_contrast: {
      score: contrastScore,
      max: WEIGHTS.theme_contrast,
      passed: contrastPass,
      detail: contrastPass
        ? `surfaceLum=${viewportRuns.desktop?.domAudit?.surfaceLuminance ?? viewportRuns.mobile?.domAudit?.surfaceLuminance}, minContrast=${viewportRuns.desktop?.domAudit?.minContrastRatio ?? viewportRuns.mobile?.domAudit?.minContrastRatio}:1`
        : contrastFailures.join('; '),
    },
  };

  const totalScore = Object.values(dimensions).reduce((s, d) => s + d.score, 0);
  const passed = Object.values(dimensions).every((d) => d.passed);

  return {
    totalScore,
    passed,
    dimensions,
  };
}

function buildScorecardMarkdown(report) {
  const lines = [];
  lines.push(`# SnapBuild UI Benchmark Scorecard (${report.suite})`);
  lines.push('');
  lines.push(`- **Timestamp**: ${report.timestamp}`);
  lines.push(`- **Mode**: \`${report.mode}\``);
  lines.push(`- **Target Origin**: \`${report.baseUrl}\``);
  lines.push(`- **Browser**: \`${report.browserBinary}\``);
  lines.push(`- **Cases Passed**: **${report.summary.passedCases} / ${report.summary.totalCases}** (${report.summary.passRatePct}%)`);
  lines.push(`- **Average Score**: **${report.summary.averageScore} / 100**`);
  lines.push(`- **Duration**: ${(report.durationMs / 1000).toFixed(2)}s`);
  lines.push('');
  lines.push('## Summary Matrix');
  lines.push('');
  lines.push('| # | Case ID | Stack | Theme | Score | Status | Desktop Overflow | Mobile Overflow | Fonts Loaded | Interactions | Min Contrast |');
  lines.push('|---|---|---|---|---:|---|---:|---:|---|---|---:|');

  report.results.forEach((item, idx) => {
    const deskOv = item.viewports.desktop?.domAudit?.horizontalOverflowPx;
    const mobOv = item.viewports.mobile?.domAudit?.horizontalOverflowPx;
    const fonts = item.grading.dimensions.webfonts.loadedFamilies || [];
    const fontLabel = fonts.length > 0 ? fonts.slice(0, 3).join(', ') + (fonts.length > 3 ? ` (+${fonts.length - 3})` : '') : 'none';
    const minC =
      item.viewports.desktop?.domAudit?.minContrastRatio ??
      item.viewports.mobile?.domAudit?.minContrastRatio ??
      '-';
    lines.push(
      `| ${idx + 1} | \`${item.id}\` | \`${item.frontendStack}\` | ${item.theme} | **${item.grading.totalScore}** | ${item.grading.passed ? 'PASS' : 'FAIL'} | ${deskOv !== undefined ? `${deskOv}px` : '-'} | ${mobOv !== undefined ? `${mobOv}px` : '-'} | ${fontLabel} | ${item.grading.dimensions.interactions.detail} | ${minC === '-' ? '-' : `${minC}:1`} |`,
    );
  });

  const failedCases = report.results.filter((r) => !r.grading.passed);
  lines.push('');
  lines.push('## Failure Diagnostics');
  lines.push('');
  if (failedCases.length === 0) {
    lines.push('All benchmark cases passed every gate with 0 failures.');
  } else {
    for (const fc of failedCases) {
      lines.push(`### \`${fc.id}\` (${fc.grading.totalScore}/100)`);
      if (fc.compile.compileError) {
        lines.push(`- **Compile Error**: \`${fc.compile.compileError}\``);
      }
      for (const [dimName, dim] of Object.entries(fc.grading.dimensions)) {
        if (!dim.passed) {
          lines.push(`- **${dimName}** (${dim.score}/${dim.max}): ${dim.detail}`);
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n') + '\n';
}

async function main() {
  const startedAt = Date.now();
  const config = parseCliArgs();

  const casesPayload = JSON.parse(fs.readFileSync(config.casesFile, 'utf8'));
  const allCases = casesPayload.cases || [];
  const selectedCases = config.caseFilter
    ? allCases.filter((c) => config.caseFilter.has(c.id))
    : allCases;

  if (selectedCases.length === 0) {
    throw new Error('No benchmark cases matched the requested filter.');
  }

  const browserBinary = findChromiumBinary(config.chromePath);
  if (!browserBinary) {
    throw new Error(
      'No Chrome/Edge/Chromium binary found. Pass --chrome-path <executable> to run the visual benchmark.',
    );
  }

  fs.mkdirSync(config.outDir, { recursive: true });
  if (config.screenshots) {
    fs.mkdirSync(path.join(config.outDir, 'screenshots'), { recursive: true });
  }

  let embeddedServer = null;
  let baseUrl = config.baseUrl;
  if (!baseUrl) {
    if (config.mode === 'live') {
      baseUrl = 'http://127.0.0.1:3001';
    } else {
      embeddedServer = await startEmbeddedStaticServer();
      baseUrl = embeddedServer.baseUrl;
    }
  }

  await waitForHttp(`${baseUrl}/api/health`, 10000);
  const authCookie =
    config.mode === 'live' ? await resolveLiveAuthCookie(baseUrl, config) : null;
  const compilerBundle = await buildInMemoryCompilerBundle();

  const cdpPort = await getFreePort();
  const chromeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-bench-chrome-'));
  const chromeProc = spawn(
    browserBinary,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--window-size=1440,900',
      `--user-data-dir=${chromeProfileDir}`,
      `--remote-debugging-port=${cdpPort}`,
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );

  let cdp = null;
  const results = [];

  try {
    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, 15000);
    const listRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
    const targets = await listRes.json();
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) {
      throw new Error('No CDP page target available in headless Chromium.');
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    });

    const contextsByFrame = new Map();
    let latestIframeSessionId = null;
    let mainFrameId = null;
    let activeRunLog = null;

    cdp.on('Target.attachedToTarget', async ({ sessionId, targetInfo }) => {
      try {
        if (targetInfo?.type === 'iframe' || targetInfo?.type === 'page') {
          latestIframeSessionId = sessionId;
          await cdp.send('Runtime.enable', {}, sessionId);
          await cdp.send('Network.enable', {}, sessionId);
          await cdp.send('Log.enable', {}, sessionId);
          await cdp.send(
            'Emulation.setEmulatedMedia',
            { features: [{ name: 'prefers-color-scheme', value: 'light' }] },
            sessionId,
          );
        }
      } catch {
        // target may detach between viewports
      } finally {
        await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
      }
    });

    cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
      if (latestIframeSessionId === sessionId) latestIframeSessionId = null;
    });

    await cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });

    cdp.on('Runtime.executionContextCreated', ({ context }, sessionId) => {
      if (!sessionId && context.auxData?.isDefault && context.auxData?.frameId) {
        contextsByFrame.set(context.auxData.frameId, context.id);
      }
    });

    cdp.on('Network.responseReceived', ({ requestId, response }, sessionId) => {
      if (!activeRunLog) return;
      activeRunLog.responses.push({
        requestId,
        sessionId: sessionId || 'main',
        url: response.url,
        status: response.status,
        mimeType: response.mimeType,
      });
    });

    cdp.on('Network.loadingFailed', ({ requestId, errorText, blockedReason, canceled }, sessionId) => {
      if (!activeRunLog) return;
      activeRunLog.failedRequests.push({
        requestId,
        sessionId: sessionId || 'main',
        errorText: errorText || '',
        blockedReason: blockedReason || null,
        canceled: Boolean(canceled),
      });
    });

    cdp.on('Log.entryAdded', ({ entry }, sessionId) => {
      if (!activeRunLog) return;
      activeRunLog.browserLogs.push({
        sessionId: sessionId || 'main',
        source: entry.source,
        level: entry.level,
        text: entry.text || '',
        url: entry.url || '',
      });
    });

    cdp.on('Runtime.consoleAPICalled', ({ type, args }, sessionId) => {
      if (!activeRunLog) return;
      const text = (args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      activeRunLog.consoleEntries.push({ sessionId: sessionId || 'main', type, text });
    });

    cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }, sessionId) => {
      if (!activeRunLog) return;
      activeRunLog.exceptions.push({
        sessionId: sessionId || 'main',
        text: exceptionDetails.exception?.description || exceptionDetails.text || 'Uncaught exception',
      });
    });

    const loadDone = new Promise((resolve) => {
      const off = cdp.on('Page.loadEventFired', () => {
        off();
        resolve();
      });
    });
    const nav = await cdp.send('Page.navigate', { url: `${baseUrl}/` });
    mainFrameId = nav.frameId;
    await loadDone;

    await cdp.evaluate(`
      document.documentElement.style.margin = '0';
      document.documentElement.style.padding = '0';
      document.body.innerHTML = '';
      document.body.style.margin = '0';
      document.body.style.padding = '0';
      document.body.style.overflow = 'hidden';
      true;
    `);
    await cdp.evaluate(
      compilerBundle + '\n; Boolean(window.__SNAP_BENCH__ && window.__SNAP_BENCH__.compileSandboxHtml);',
    );

    const viewportDefs = casesPayload.viewports || {
      desktop: { width: 1440, height: 900, mobile: false },
      mobile: { width: 390, height: 844, mobile: true },
    };

    for (let i = 0; i < selectedCases.length; i++) {
      const testCase = selectedCases[i];
      const caseStart = Date.now();
      let files = testCase.files;
      let entryFile = testCase.entryFile;
      let liveMeta = null;

      if (config.mode === 'live') {
        liveMeta = await generateCaseViaLiveApi(baseUrl, authCookie, testCase, config);
        files = liveMeta.files;
        entryFile = liveMeta.entryFile;
      }

      // Compile once via real browser esbuild-wasm sandboxCompiler
      const renderTokenBase = `bench-${testCase.id}-${Date.now()}`;
      let compiled = null;
      let compileError = null;

      try {
        compiled = await cdp.evaluate(`
          (async () => {
            return await window.__SNAP_BENCH__.compileSandboxHtml(${JSON.stringify({
              frontendStack: testCase.frontendStack,
              backendStack: testCase.backendStack || 'none',
              entryFile,
              files,
              renderToken: renderTokenBase,
              theme: testCase.theme || 'dark',
              enableInspect: false,
              enableTelemetry: true,
            })});
          })()
        `);
      } catch (err) {
        compileError = err instanceof Error ? err.message : String(err);
      }

      const compileInfo = {
        compileError,
        warnings: compiled?.warnings || [],
        srcdocBytes: compiled?.srcdoc?.length || 0,
      };

      const viewportRuns = {};

      if (compiled) {
        for (const vpName of config.viewports) {
          const vp = viewportDefs[vpName];
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: vp.width,
            height: vp.height,
            deviceScaleFactor: 1,
            mobile: Boolean(vp.mobile),
          });

          const vpToken = `${renderTokenBase}-${vpName}`;
          const vpSrcdoc = compiled.srcdoc.replaceAll(renderTokenBase, vpToken);

          activeRunLog = {
            responses: [],
            failedRequests: [],
            browserLogs: [],
            consoleEntries: [],
            exceptions: [],
          };
          latestIframeSessionId = null;
          const beforeFrames = new Set(contextsByFrame.keys());

          const hostMessages = await cdp.evaluate(`
            new Promise((resolve) => {
              const prev = document.getElementById('bench-sandbox-iframe');
              if (prev) prev.remove();

              const messages = [];
              const TOKEN = ${JSON.stringify(vpToken)};
              let timer = null;

              function onMsg(ev) {
                const d = ev.data;
                if (!d || typeof d !== 'object') return;
                if (d.source !== 'snapbuild-sandbox' || d.renderToken !== TOKEN) return;
                messages.push({ type: d.type, payload: d.payload, origin: ev.origin });
                if (d.type === 'visual_health') {
                  clearTimeout(timer);
                  window.removeEventListener('message', onMsg);
                  resolve(messages);
                }
              }

              window.addEventListener('message', onMsg);
              timer = setTimeout(() => {
                window.removeEventListener('message', onMsg);
                resolve(messages);
              }, ${config.timeoutMs});

              const iframe = document.createElement('iframe');
              iframe.id = 'bench-sandbox-iframe';
              iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
              iframe.style.position = 'fixed';
              iframe.style.top = '0';
              iframe.style.left = '0';
              iframe.style.width = '${vp.width}px';
              iframe.style.height = '${vp.height}px';
              iframe.style.border = '0';
              iframe.srcdoc = ${JSON.stringify(vpSrcdoc)};
              document.body.appendChild(iframe);
            })
          `);

          let iframeSessionId = latestIframeSessionId;
          let iframeContextId = null;
          if (!iframeSessionId) {
            for (const [fid, cid] of contextsByFrame.entries()) {
              if (fid !== mainFrameId && !beforeFrames.has(fid)) iframeContextId = cid;
            }
            if (!iframeContextId) {
              for (const [fid, cid] of contextsByFrame.entries()) {
                if (fid !== mainFrameId) iframeContextId = cid;
              }
            }
          }

          let domAudit = null;
          if (iframeSessionId || iframeContextId) {
            domAudit = await cdp.evaluate(
              `(${IN_IFRAME_DOM_AUDIT_EXPR})(${JSON.stringify({
                isMobile: Boolean(vp.mobile),
                minTouchTargetPx: testCase.expectations?.minTouchTargetPx || 0,
              })})`,
              iframeContextId ? { contextId: iframeContextId } : {},
              iframeSessionId || null,
            );
          }

          // Capture optional screenshot BEFORE running state-mutating interactions
          if (config.screenshots) {
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            if (shot?.data) {
              const pngPath = path.join(config.outDir, 'screenshots', `${testCase.id}-${vpName}.png`);
              fs.writeFileSync(pngPath, Buffer.from(shot.data, 'base64'));
            }
          }

          // Execute scripted interactions on desktop (or mobile when explicitly configured)
          const interactions = [];
          const shouldRunInteractions =
            (vpName === 'desktop' && !testCase.expectations?.runInteractionsOnMobile) ||
            (vpName === 'mobile' && Boolean(testCase.expectations?.runInteractionsOnMobile)) ||
            (config.viewports.length === 1);

          if (shouldRunInteractions && (iframeSessionId || iframeContextId)) {
            if (config.mode === 'fixture') {
              for (const step of testCase.expectations?.interactions || []) {
                const res = await runSingleInteraction(cdp, iframeSessionId, iframeContextId, step);
                interactions.push(res);
              }
            } else {
              const liveSteps = await runGenericLiveInteractionProbe(
                cdp,
                iframeSessionId,
                iframeContextId,
              );
              interactions.push(...liveSteps);
            }
          }

          const readyMsg = hostMessages.find((m) => m.type === 'ready');
          const healthMsg = hostMessages.find((m) => m.type === 'visual_health');
          const runtimeErrors = hostMessages
            .filter((m) => m.type === 'runtime_error')
            .map((m) => m.payload?.message || 'runtime_error');

          const captured = activeRunLog;
          activeRunLog = null;

          const woff2Responses = captured.responses.filter((r) => r.url.endsWith('.woff2'));
          const orbFailures = [
            ...captured.failedRequests.filter((f) => /ERR_BLOCKED_BY_ORB/i.test(f.errorText)),
            ...captured.browserLogs.filter((l) => /ERR_BLOCKED_BY_ORB|\bORB\b/i.test(l.text)),
          ];
          const cspFailures = [
            ...captured.failedRequests.filter(
              (f) => /ERR_BLOCKED_BY_CSP|\bCSP\b/i.test(f.errorText) || f.blockedReason === 'csp',
            ),
            ...captured.browserLogs.filter((l) => /Content Security Policy/i.test(l.text)),
            ...captured.consoleEntries.filter((c) => /Content Security Policy/i.test(c.text)),
          ];
          const consoleErrors = [
            ...captured.consoleEntries.filter((c) => c.type === 'error').map((c) => c.text),
            ...captured.browserLogs.filter((l) => l.level === 'error').map((l) => l.text),
          ];

          viewportRuns[vpName] = {
            viewport: vp,
            readyReceived: Boolean(readyMsg),
            visualHealth: healthMsg?.payload || null,
            runtimeErrors,
            domAudit,
            interactions,
            network: {
              totalResponses: captured.responses.length,
              woff2Responses: woff2Responses.map((r) => ({
                url: r.url,
                status: r.status,
                mimeType: r.mimeType,
              })),
              orbFailuresCount: orbFailures.length,
              cspFailuresCount: cspFailures.length,
              consoleErrorsCount: consoleErrors.length,
              consoleErrors,
              exceptionsCount: captured.exceptions.length,
              exceptions: captured.exceptions,
            },
          };
        }
      }

      const grading = gradeCaseResult(testCase, viewportRuns, compileInfo, config.mode);
      const caseResult = {
        id: testCase.id,
        title: testCase.title,
        category: testCase.category,
        language: testCase.language,
        theme: testCase.theme,
        frontendStack: testCase.frontendStack,
        durationMs: Date.now() - caseStart,
        liveMeta,
        compile: compileInfo,
        viewports: viewportRuns,
        grading,
      };
      results.push(caseResult);

      const badge = grading.passed ? 'PASS' : 'FAIL';
      console.log(
        `[${String(i + 1).padStart(2, '0')}/${selectedCases.length}] ${badge} ${testCase.id.padEnd(32)} score=${String(grading.totalScore).padStart(3)}/100 (${caseResult.durationMs}ms)`,
      );
    }
  } finally {
    cdp?.close();
    await killProcessTree(chromeProc);
    await sleep(200);
    try {
      fs.rmSync(chromeProfileDir, { recursive: true, force: true });
    } catch {
      // ignore Windows profile cleanup race
    }
    if (embeddedServer) {
      await embeddedServer.close();
    }
  }

  const totalCases = results.length;
  const passedCases = results.filter((r) => r.grading.passed).length;
  const averageScore =
    totalCases > 0
      ? Number(
          (results.reduce((sum, r) => sum + r.grading.totalScore, 0) / totalCases).toFixed(1),
        )
      : 0;
  const passRatePct = totalCases > 0 ? Number(((passedCases / totalCases) * 100).toFixed(1)) : 0;

  const report = {
    version: casesPayload.version || '1.0.0',
    suite: casesPayload.suite || 'snapbuild-v0.14-ui-benchmark',
    timestamp: new Date().toISOString(),
    mode: config.mode,
    baseUrl,
    browserBinary,
    viewports: config.viewports,
    durationMs: Date.now() - startedAt,
    summary: {
      totalCases,
      passedCases,
      failedCases: totalCases - passedCases,
      passRatePct,
      averageScore,
    },
    results,
  };

  const reportPath = path.join(config.outDir, 'report.json');
  const scorecardPath = path.join(config.outDir, 'scorecard.md');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(scorecardPath, buildScorecardMarkdown(report), 'utf8');

  console.log('');
  console.log(
    `Benchmark finished: ${passedCases}/${totalCases} passed (${passRatePct}%), average score ${averageScore}/100`,
  );
  console.log(`Report JSON : ${reportPath}`);
  console.log(`Scorecard MD: ${scorecardPath}`);

  if (config.strict && passedCases < totalCases) {
    process.exitCode = 1;
  } else if (config.failUnder > 0 && averageScore < config.failUnder) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Benchmark runner failed:', err);
  process.exitCode = 1;
});
