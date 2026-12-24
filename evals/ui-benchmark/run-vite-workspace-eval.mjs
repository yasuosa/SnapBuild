#!/usr/bin/env node
/**
 * SnapBuild Vite Real-Workspace Evaluation Runner (v0.28.0)
 *
 * Uses the real Vite build + live workspace engine against cases in evals/ui-benchmark/cases.json
 * (or custom --cases) to verify that the Vite workspace toolchain (`tsc --noEmit` + `vite build`
 * + optional headless Chrome live render audit) passes cleanly end-to-end.
 *
 * Usage:
 *   npm run eval:vite -- --cases b2b-saas-dashboard-dark,ai-product-landing-bento
 *   node evals/ui-benchmark/run-vite-workspace-eval.mjs --base-url http://127.0.0.1:3001 --email ... --password ...
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CASES_FILE = path.join(__dirname, 'cases.json');

const { values } = parseArgs({
  options: {
    'base-url': { type: 'string', default: 'http://127.0.0.1:3001' },
    cases: { type: 'string' },
    email: { type: 'string' },
    password: { type: 'string' },
    'auth-cookie': { type: 'string' },
    'out-dir': { type: 'string' },
    help: { type: 'boolean', default: false },
  },
  strict: true,
});

if (values.help) {
  console.log(`SnapBuild Vite Real-Workspace Eval Runner

Options:
  --base-url <url>        Running SnapBuild server URL (default: http://127.0.0.1:3001)
  --cases <id1,id2>       Comma-separated case IDs from evals/ui-benchmark/cases.json
  --email <email>         Account email (when server requires login)
  --password <password>   Account password
  --auth-cookie <cookie>  Explicit Cookie header
  --out-dir <dir>         Directory for vite-eval-report.json
`);
  process.exit(0);
}

const baseUrl = String(values['base-url']).replace(/\/+$/, '');
const rawCases = JSON.parse(fs.readFileSync(CASES_FILE, 'utf8'));
const filterSet = values.cases
  ? new Set(
      values.cases
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
  : null;
const selectedCases = (rawCases.cases || []).filter((c) => !filterSet || filterSet.has(c.id));

async function resolveCookie() {
  if (values['auth-cookie']) return values['auth-cookie'];
  if (!values.email || !values.password) return '';
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: values.email, password: values.password }),
  });
  if (!res.ok) {
    throw new Error(`Login failed (${res.status}): ${await res.text()}`);
  }
  const setCookie = res.headers.getSetCookie?.() || [];
  return setCookie.map((c) => c.split(';')[0]).join('; ');
}

async function main() {
  const healthRes = await fetch(`${baseUrl}/api/sandbox/capabilities`);
  if (!healthRes.ok) {
    throw new Error(`Server not reachable or capabilities failed: HTTP ${healthRes.status}`);
  }
  const caps = await healthRes.json();
  console.log(
    `[eval:vite] Server=${baseUrl} engine=${caps.engineMode} provider=${caps.preferredProvider} cases=${selectedCases.length}`,
  );
  const cookie = await resolveCookie();
  const headers = {
    'Content-Type': 'application/json',
    ...(cookie ? { Cookie: cookie } : {}),
  };

  const results = [];
  for (const tc of selectedCases) {
    const t0 = Date.now();
    const files = Object.entries(tc.fixtureFiles || {}).map(([p, content]) => ({
      path: p,
      content: String(content),
    }));
    if (files.length === 0) {
      results.push({ id: tc.id, ok: true, skipped: true, reason: 'no fixtureFiles' });
      continue;
    }

    const createRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: `[eval:vite] ${tc.id}`,
        frontendStack: tc.frontendStack || 'react-ts',
        backendStack: tc.backendStack || 'none',
      }),
    });
    if (!createRes.ok) {
      results.push({
        id: tc.id,
        ok: false,
        error: `create session failed: HTTP ${createRes.status}`,
      });
      continue;
    }
    const { session } = await createRes.json();
    try {
      const verRes = await fetch(`${baseUrl}/api/sessions/${session.id}/versions/manual`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          parentVersionId: null,
          files,
          entryFile: tc.entryFile || 'src/App.tsx',
          title: tc.title || tc.id,
          summary: 'Vite workspace eval snapshot',
          verifyBuild: true,
        }),
      });
      const verBody = await verRes.json().catch(() => ({}));
      if (!verRes.ok) {
        results.push({
          id: tc.id,
          ok: false,
          durationMs: Date.now() - t0,
          error: verBody?.error?.message || `manual version/verify failed: HTTP ${verRes.status}`,
        });
        continue;
      }

      const startRes = await fetch(`${baseUrl}/api/sandbox/${session.id}/start`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ versionId: verBody.version?.id }),
      });
      const startBody = await startRes.json().catch(() => ({}));
      const previewUrl = startBody.proxyPreviewUrl || startBody.previewUrl;
      let httpStatus = 0;
      if (startBody.status === 'running' && previewUrl) {
        const target = previewUrl.startsWith('http') ? previewUrl : `${baseUrl}${previewUrl}`;
        const pageRes = await fetch(target, { headers: cookie ? { Cookie: cookie } : {} });
        httpStatus = pageRes.status;
      }

      const ok = startBody.status === 'running' && httpStatus === 200;
      results.push({
        id: tc.id,
        ok,
        status: startBody.status,
        httpStatus,
        durationMs: Date.now() - t0,
        error: ok ? null : startBody.errorMessage || `HTTP ${httpStatus}`,
      });
      console.log(
        `[eval:vite] ${ok ? 'PASS' : 'FAIL'} ${tc.id} (status=${startBody.status}, http=${httpStatus}, ${Date.now() - t0}ms)`,
      );
    } finally {
      await fetch(`${baseUrl}/api/sandbox/${session.id}/stop`, {
        method: 'POST',
        headers,
      }).catch(() => {});
      await fetch(`${baseUrl}/api/sessions/${session.id}`, {
        method: 'DELETE',
        headers,
      }).catch(() => {});
    }
  }

  const outDir = values['out-dir']
    ? path.resolve(values['out-dir'])
    : path.join(os.tmpdir(), `snapbuild-vite-eval-${Date.now()}`);
  fs.mkdirSync(outDir, { recursive: true });
  const reportPath = path.join(outDir, 'vite-eval-report.json');
  const passed = results.filter((r) => r.ok).length;
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        baseUrl,
        capabilities: caps,
        summary: { total: results.length, passed, failed: results.length - passed },
        results,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  console.log(`[eval:vite] Done: ${passed}/${results.length} passed. Report: ${reportPath}`);
  if (passed < results.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[eval:vite] Failed:', err);
  process.exitCode = 1;
});
