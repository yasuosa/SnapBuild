import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  extractBareImportSpecifiers,
  parseNpmPackageSpecifier,
} from '@snapbuild/shared';
import { createApp } from '../src/app.js';
import { initDatabase } from '../src/db/index.js';
import {
  readDynamicPackageBundle,
  resolveDynamicPackage,
} from '../src/services/dynamicPackageService.js';
import { resolveDomainBlueprint } from '../src/services/generation/domainBlueprints.js';
import {
  findHeadlessChromePath,
  runRenderCritic,
} from '../src/services/renderCriticService.js';
import { verifyBuild } from '../src/services/verifyBuild.js';
import { augmentExportFilesWithScaffold } from '../src/services/zipScaffold.js';

test('parseNpmPackageSpecifier validates browser npm packages and blocks Node/server internals', () => {
  const validCases = [
    { raw: 'three/examples/jsm/controls/OrbitControls', pkg: 'three', css: false, json: false },
    { raw: 'three/examples/jsm/controls/OrbitControls.js', pkg: 'three', css: false, json: false },
    { raw: '@xyflow/react', pkg: '@xyflow/react', css: false, json: false },
    { raw: '@xyflow/react/dist/style.css', pkg: '@xyflow/react', css: true, json: false },
    { raw: 'world-atlas/countries-110m.json', pkg: 'world-atlas', css: false, json: true },
    { raw: 'topojson-client', pkg: 'topojson-client', css: false, json: false },
    { raw: 'cobe', pkg: 'cobe', css: false, json: false },
  ];

  for (const item of validCases) {
    const res = parseNpmPackageSpecifier(item.raw);
    assert.equal(res.ok, true, `expected ${item.raw} to be valid`);
    if (res.ok) {
      assert.equal(res.parsed.packageName, item.pkg);
      assert.equal(res.parsed.isCssOnly, item.css);
      assert.equal(res.parsed.isJson, item.json);
    }
  }

  const invalidCases = [
    '',
    './local',
    '../escape',
    '@/components/ui/button',
    'node:fs',
    'fs',
    'fs/promises',
    'child_process',
    'crypto',
    'better-sqlite3',
    'sharp',
    'puppeteer',
    'https://esm.sh/three',
    'three/../../etc/passwd',
    'foo bar',
  ];

  for (const bad of invalidCases) {
    const res = parseNpmPackageSpecifier(bad);
    assert.equal(res.ok, false, `expected ${bad} to be rejected`);
  }
});

test('extractBareImportSpecifiers ignores comments, relative paths, and @/ aliases', () => {
  const files = [
    {
      path: 'src/App.tsx',
      content: `
        // import fake from 'commented-out-pkg';
        /* import fake2 from 'block-comment-pkg'; */
        import React from 'react';
        import * as THREE from 'three';
        import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
        import '@xyflow/react/dist/style.css';
        import world from 'world-atlas/countries-110m.json';
        import { Button } from '@/components/ui/button';
        import { data } from './data/earth';
        export default function App() { return null; }
      `,
    },
    {
      path: 'backend/src/index.ts',
      content: `import { Hono } from 'hono';`,
    },
  ];

  const specs = extractBareImportSpecifiers(files);
  assert.deepEqual(specs, [
    '@xyflow/react/dist/style.css',
    'react',
    'three',
    'three/examples/jsm/controls/OrbitControls',
    'world-atlas/countries-110m.json',
  ]);
});

test('resolveDynamicPackage bundles workspace subpath three/examples/jsm/controls/OrbitControls with shared three singleton', async () => {
  const first = await resolveDynamicPackage('three/examples/jsm/controls/OrbitControls');
  assert.equal(first.packageName, 'three');
  assert.ok(first.resolvedVersion.length > 0);
  assert.ok(first.externalSecondaryDeps.includes('three'), 'OrbitControls must externalize three');
  assert.equal(first.isCssOnly, false);

  const bundle = readDynamicPackageBundle(first.bundleKey, 'js');
  assert.ok(bundle, 'bundle.js must exist on disk');
  const code = bundle.content.toString('utf8');
  assert.ok(code.includes('__SNAP_EXT__'), 'bundle must bridge to window.__SNAP_EXT__["three"]');
  assert.ok(
    code.includes('three/examples/jsm/controls/OrbitControls'),
    'bundle must register original specifier on window.__SNAP_DYN__',
  );

  // Second call hits memory/disk cache immediately
  const second = await resolveDynamicPackage('three/examples/jsm/controls/OrbitControls');
  assert.equal(second.bundleKey, first.bundleKey);
  assert.equal(second.cached, true);
});

test('dynamic npm install + verifyBuild + /api/public/pkg routes + zipScaffold export end-to-end', async () => {
  const files = new Map<string, string>([
    [
      'src/App.tsx',
      `import React from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import * as topojson from 'topojson-client';
import worldAtlas from 'world-atlas/countries-110m.json';

export default function App() {
  const ready = Boolean(THREE.SphereGeometry && OrbitControls && topojson.feature && worldAtlas);
  return <div className="min-h-screen bg-slate-950 text-white p-6">{ready ? 'OK' : 'NO'}</div>;
}
`,
    ],
  ]);

  const verifyRes = await verifyBuild({
    files,
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    qualityMode: 'agent',
  });
  assert.equal(verifyRes.ok, true, `verifyBuild failed: ${verifyRes.errors.join('; ')}`);
  assert.ok(
    verifyRes.resolvedDynamicPackages?.includes('three/examples/jsm/controls/OrbitControls'),
  );
  assert.ok(verifyRes.resolvedDynamicPackages?.includes('topojson-client'));
  assert.ok(verifyRes.resolvedDynamicPackages?.includes('world-atlas/countries-110m.json'));

  // Node built-in package must be blocked immediately
  const badVerify = await verifyBuild({
    files: new Map([
      [
        'src/App.tsx',
        `import fs from 'fs';\nexport default function App(){ return <div>{String(Boolean(fs))}</div>; }\n`,
      ],
    ]),
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    qualityMode: 'off',
  });
  assert.equal(badVerify.ok, false);
  assert.ok(badVerify.errors.some((e) => e.includes('Node 内置') || e.includes('fs')));

  // HTTP route /api/public/pkg/resolve & bundle.js streaming + CORS/CORP + ETag 304
  const app = createApp();
  const resolveResp = await app.request('/api/public/pkg/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      specifiers: ['three/examples/jsm/controls/OrbitControls', 'topojson-client'],
    }),
  });
  assert.equal(resolveResp.status, 200);
  const payload = (await resolveResp.json()) as {
    packages: Record<string, { jsUrl: string; bundleKey: string }>;
  };
  const orbitEntry = payload.packages['three/examples/jsm/controls/OrbitControls'];
  assert.ok(orbitEntry?.jsUrl);

  const jsResp = await app.request(orbitEntry.jsUrl);
  assert.equal(jsResp.status, 200);
  assert.equal(jsResp.headers.get('access-control-allow-origin'), '*');
  assert.equal(jsResp.headers.get('cross-origin-resource-policy'), 'cross-origin');
  const etag = jsResp.headers.get('etag');
  assert.ok(etag);

  const notModified = await app.request(orbitEntry.jsUrl, {
    headers: { 'If-None-Match': etag },
  });
  assert.equal(notModified.status, 304);

  const missingResp = await app.request('/api/public/pkg/deadbeefdeadbeefdeadbeef/bundle.js');
  assert.equal(missingResp.status, 404);
  assert.equal(missingResp.headers.get('content-type'), 'application/octet-stream');

  // ZIP export auto-populates dynamic dependencies into package.json
  const exported = augmentExportFilesWithScaffold({
    files: [{ path: 'src/App.tsx', content: files.get('src/App.tsx')! }],
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    title: 'Interactive 3D Earth',
  });
  const pkgJsonFile = exported.find((f) => f.path === 'package.json');
  assert.ok(pkgJsonFile && typeof pkgJsonFile.content === 'string');
  const parsedPkg = JSON.parse(pkgJsonFile.content) as { dependencies: Record<string, string> };
  assert.ok(parsedPkg.dependencies['three']);
  assert.ok(parsedPkg.dependencies['topojson-client']);
  assert.ok(parsedPkg.dependencies['world-atlas']);
});

test('universal engine router classifies 6 engine-driven domains and tech authenticity gate blocks fake 2D Earth', async () => {
  const cases: Array<{ prompt: string; expectedId: string }> = [
    { prompt: '实现一个3d地球', expectedId: 'spatial_3d' },
    { prompt: '帮我做一个全球航线交互地理地图', expectedId: 'geo_map' },
    { prompt: '做一个 AI 工作流节点编排流程图画布', expectedId: 'graph_network' },
    { prompt: '做一个加密货币 K线 量化交易终端', expectedId: 'pro_dataviz' },
    { prompt: '做一个 Web Audio 复古模拟合成器与音频频谱', expectedId: 'audio_studio' },
    { prompt: '做一个 2D 刚体物理引擎粒子模拟沙盒', expectedId: 'canvas_creative' },
  ];

  for (const c of cases) {
    const recipe = resolveDomainBlueprint(c.prompt);
    assert.equal(recipe.id, c.expectedId, `prompt "${c.prompt}" should map to ${c.expectedId}`);
    assert.equal(recipe.isEngineDriven, true);
    assert.equal(recipe.expectsRealPhotography, false);
    assert.ok(recipe.techAuthenticitySpec);
  }

  const earthRecipe = resolveDomainBlueprint('实现一个3d地球');

  // Fake CSS-spinning 2D Earth image must be caught by [QUALITY:TECH_AUTHENTICITY]
  const fakeEarthFiles = new Map<string, string>([
    [
      'src/App.tsx',
      `import React from 'react';
export default function App() {
  return (
    <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">
      <div className="w-80 h-80 rounded-full overflow-hidden animate-spin">
        <img src="/placeholder.svg?width=600&height=600&label=Earth" alt="Earth" className="w-full h-full object-cover" />
      </div>
    </div>
  );
}
`,
    ],
  ]);
  const blockedRes = await verifyBuild({
    files: fakeEarthFiles,
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    qualityMode: 'agent',
    techAuthenticitySpec: earthRecipe.techAuthenticitySpec,
    allowTechAuthenticityBlock: true,
  });
  assert.equal(blockedRes.ok, false);
  assert.ok(
    blockedRes.errors.some((e) => e.includes('[QUALITY:TECH_AUTHENTICITY]')),
    `expected TECH_AUTHENTICITY error, got: ${blockedRes.errors.join('; ')}`,
  );

  // Authentic Three.js + OrbitControls 3D Earth passes TECH_AUTHENTICITY cleanly
  const realEarthFiles = new Map<string, string>([
    [
      'src/App.tsx',
      `import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';

export default function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.z = 5;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(400, 400);
    el.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.5, 32, 24), new THREE.MeshBasicMaterial({ color: 0x2563eb }));
    scene.add(mesh);
    renderer.render(scene, camera);
    return () => {
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return <div ref={hostRef} className="h-screen w-screen bg-slate-950 text-white" />;
}
`,
    ],
  ]);
  const passedRes = await verifyBuild({
    files: realEarthFiles,
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    qualityMode: 'agent',
    techAuthenticitySpec: earthRecipe.techAuthenticitySpec,
    allowTechAuthenticityBlock: true,
  });
  assert.equal(passedRes.ok, true, `real 3D Earth should pass, got: ${passedRes.errors.join('; ')}`);
});

test('Render Critic renders a real Three.js + OrbitControls WebGL 3D scene via SwiftShader with zero runtime errors', async (t) => {
  const chromePath = findHeadlessChromePath();
  if (!chromePath) {
    t.skip('No local Chrome/Edge available');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-webgl-critic-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const db = initDatabase(dbPath);

  try {
    const files = new Map<string, string>([
      [
        'src/App.tsx',
        `import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';

export default function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState('initializing');

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x030712);
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
    camera.position.set(0, 0.5, 5.2);

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    const texCanvas = document.createElement('canvas');
    texCanvas.width = 512;
    texCanvas.height = 256;
    const ctx = texCanvas.getContext('2d')!;
    ctx.fillStyle = '#0b3b75';
    ctx.fillRect(0, 0, 512, 256);
    ctx.fillStyle = '#2ea043';
    ctx.beginPath();
    ctx.arc(160, 110, 48, 0, Math.PI * 2);
    ctx.arc(320, 95, 58, 0, Math.PI * 2);
    ctx.arc(360, 175, 32, 0, Math.PI * 2);
    ctx.fill();

    const texture = new THREE.CanvasTexture(texCanvas);
    const earth = new THREE.Mesh(
      new THREE.SphereGeometry(1.8, 48, 36),
      new THREE.MeshStandardMaterial({ map: texture, roughness: 0.65, metalness: 0.1 }),
    );
    scene.add(earth);

    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(5, 3, 5);
    scene.add(sun);
    scene.add(new THREE.AmbientLight(0x6088b8, 0.65));

    let rafId = 0;
    const animate = () => {
      earth.rotation.y += 0.005;
      controls.update();
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(animate);
    };
    animate();
    setStatus('WebGL 3D Active');

    return () => {
      cancelAnimationFrame(rafId);
      controls.dispose();
      texture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-950 text-white">
      <div ref={mountRef} className="absolute inset-0" />
      <header className="pointer-events-none absolute top-4 left-4 rounded-xl border border-white/15 bg-slate-950/70 px-4 py-2.5 backdrop-blur-md">
        <h1 className="text-base font-semibold tracking-tight text-white">轨道 3D 地球观测台</h1>
        <p className="text-xs text-slate-300">{status}</p>
      </header>
    </div>
  );
}
`,
      ],
    ]);

    const critic = await runRenderCritic({
      db,
      files,
      frontendStack: 'react-ts',
      backendStack: 'none',
      entryFile: 'src/App.tsx',
      enableVisionCritique: false,
      chromePath,
    });

    assert.equal(critic.skipped, false, `critic skipped: ${critic.skipReason}`);
    assert.ok(critic.desktop, 'desktop report missing');
    assert.equal(
      critic.desktop.runtimeErrors.length,
      0,
      `WebGL runtime errors: ${critic.desktop.runtimeErrors.join('; ')}`,
    );
    assert.equal(
      critic.desktop.cspViolations.length,
      0,
      `CSP violations: ${critic.desktop.cspViolations.join('; ')}`,
    );
    assert.ok((critic.desktop.canvasCount ?? 0) >= 1, 'expected rendered WebGL <canvas>');
    assert.ok(critic.desktop.screenshotBase64.length > 3000, 'expected non-empty screenshot');
    assert.equal(critic.passed, true, `critic failed: ${critic.p0Issues.join('; ')}`);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
