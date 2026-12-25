import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { getBuiltinAgentTools } from '../src/agent/toolDefinitions.js';
import { executeAgentTool } from '../src/agent/tools.js';
import { VirtualWorkspace } from '../src/agent/virtualWorkspace.js';
import { initDatabase } from '../src/db/index.js';
import { createSession } from '../src/db/repositories.js';
import { buildAgentSystemPrompt } from '../src/llm/prompts.js';
import { optimizeGeneratedImageBuffer } from '../src/services/imageOptimizer.js';
import {
  AESTHETIC_VISION_PASS_THRESHOLD,
  buildAestheticVisionCritiquePrompt,
} from '../src/services/renderCriticService.js';
import {
  MAX_SCREENSHOTS_PER_CALL,
  inspectLivePreviewUrl,
  runBrowserSessionManager,
} from '../src/services/sandbox/liveBrowserInspector.js';
import { inspectRecoverableWorkspace } from '../src/services/sandbox/workspaceRecoveryService.js';
import {
  resolveLocalSandboxFontsDir,
  workspaceSandboxManager,
} from '../src/services/sandbox/workspaceSandboxManager.js';
import {
  PRE_MATERIALIZED_UI_KIT_REL_PATHS,
  ensureWorkspaceScaffold,
  getBaseTemplatePackageJson,
} from '../src/services/sandbox/workspaceTemplates.js';
import { augmentExportFilesWithScaffold } from '../src/services/zipScaffold.js';

function createTempDir(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

test('v0.29.0 离线字体资产：fonts.css 包含拉丁与 CJK 切片且导出 ZIP 自动替换为 Google Fonts', () => {
  const fontsDir = resolveLocalSandboxFontsDir();
  assert.ok(fontsDir, 'resolveLocalSandboxFontsDir 应定位到本地 sandbox/fonts 目录');
  const fontsCssPath = path.join(fontsDir, 'fonts.css');
  assert.equal(fs.existsSync(fontsCssPath), true, 'sandbox/fonts/fonts.css 应已生成');
  const css = fs.readFileSync(fontsCssPath, 'utf8');
  assert.ok(css.includes('Plus Jakarta Sans'));
  assert.ok(css.includes('Space Grotesk'));
  assert.ok(css.includes('Instrument Serif'));
  assert.ok(css.includes('Playfair Display'));
  assert.ok(css.includes('JetBrains Mono'));
  assert.ok(css.includes('Noto Sans SC'));
  assert.ok(css.includes('Noto Serif SC'));
  assert.ok(css.includes('./cjk/'));

  // 导出 ZIP 时应自动把私有 /sandbox/fonts/fonts.css 替换为公开 Google Fonts，杜绝 404
  const exported = augmentExportFilesWithScaffold({
    files: [
      {
        path: 'index.html',
        content:
          '<!doctype html><html><head><link rel="stylesheet" href="/sandbox/fonts/fonts.css" data-snapbuild-fonts="1" /></head><body><div id="root"></div></body></html>',
      },
      {
        path: 'src/App.tsx',
        content: 'export default function App() { return <h1>Hello</h1>; }',
      },
    ],
    frontendStack: 'react-ts',
    backendStack: 'none',
    entryFile: 'src/App.tsx',
    title: 'Export Font Check',
  });
  const exportedHtml = String(exported.find((f) => f.path === 'index.html')?.content ?? '');
  assert.equal(exportedHtml.includes('/sandbox/fonts/fonts.css'), false);
  assert.ok(exportedHtml.includes('fonts.googleapis.com'));
});

test('v0.29.0 预物化核心 UI Kit：新建 React 工作区直接可见 13 个基础组件，且空脚手架不误报可恢复', () => {
  const tmpDir = createTempDir('snapbuild-v029-uikit-');
  const dbPath = path.join(tmpDir, 'test.db');
  const db = initDatabase(dbPath);
  const prevWorkspacesDir = process.env.SNAPBUILD_WORKSPACES_DIR;
  process.env.SNAPBUILD_WORKSPACES_DIR = path.join(tmpDir, 'workspaces');

  try {
    const session = createSession(db, {
      ownerId: 'usr_v029_uikit',
      title: 'UI Kit Scaffold Test',
      frontendStack: 'react-ts',
      backendStack: 'none',
    });
    const workDir = workspaceSandboxManager.getSessionWorkDir(session.id);
    ensureWorkspaceScaffold({
      workDir,
      frontendStack: 'react-ts',
      backendStack: 'none',
      title: 'UI Kit Scaffold Test',
    });

    assert.equal(PRE_MATERIALIZED_UI_KIT_REL_PATHS.length, 13);
    for (const relPath of PRE_MATERIALIZED_UI_KIT_REL_PATHS) {
      assert.equal(
        fs.existsSync(path.join(workDir, relPath)),
        true,
        `应预物化 ${relPath}`,
      );
    }

    const basePkg = getBaseTemplatePackageJson('react-ts') as {
      dependencies: Record<string, string>;
    };
    assert.ok(basePkg.dependencies['class-variance-authority']);
    assert.ok(basePkg.dependencies['@radix-ui/react-dialog']);
    assert.ok(basePkg.dependencies['@radix-ui/react-tabs']);
    assert.ok(basePkg.dependencies['@radix-ui/react-slider']);

    // 未修改的预物化 UI Kit 不应误触发「存在未保存代码可恢复」
    const emptyInspect = inspectRecoverableWorkspace(db, session);
    assert.equal(emptyInspect.hasRecoverableWorkspace, false);

    // 修改任一文件后应立刻识别为可恢复
    fs.writeFileSync(
      path.join(workDir, 'src/App.tsx'),
      'import { Button } from "@/components/ui/button";\nexport default function App() { return <Button>Run</Button>; }\n',
      'utf8',
    );
    const modifiedInspect = inspectRecoverableWorkspace(db, session);
    assert.equal(modifiedInspect.hasRecoverableWorkspace, true);
  } finally {
    if (prevWorkspacesDir === undefined) delete process.env.SNAPBUILD_WORKSPACES_DIR;
    else process.env.SNAPBUILD_WORKSPACES_DIR = prevWorkspacesDir;
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.29.0 AI 工具链路：plan_design_system 落盘 DESIGN.md、未配置媒体工具自动隐藏、系统提示词含组件与本地字体索引', async () => {
  const tmpDir = createTempDir('snapbuild-v029-tools-');
  const dbPath = path.join(tmpDir, 'test.db');
  const db = initDatabase(dbPath);
  try {
    // 1. 工具按配置动态裁剪，避免未配置图库/生图白耗步数
    const defaultTools = getBuiltinAgentTools().map((t) => t.name);
    assert.ok(defaultTools.includes('plan_design_system'));
    assert.ok(defaultTools.includes('search_stock_image'));
    assert.ok(defaultTools.includes('generate_image'));

    const trimmedTools = getBuiltinAgentTools({
      stockSearchEnabled: false,
      imageGenerationEnabled: false,
    }).map((t) => t.name);
    assert.equal(trimmedTools.includes('search_stock_image'), false);
    assert.equal(trimmedTools.includes('generate_image'), false);
    assert.ok(trimmedTools.includes('plan_design_system'));

    // 2. 系统提示词显式暴露预装组件与本地离线字体
    const sysPrompt = buildAgentSystemPrompt('react-ts', 'none', {
      explicitSkills: [],
      catalogSkills: [],
    });
    assert.ok(sysPrompt.includes('plan_design_system'));
    assert.ok(sysPrompt.includes('Instrument Serif'));
    assert.ok(sysPrompt.includes('Noto Serif SC'));
    assert.ok(sysPrompt.includes('@/components/ui/'));

    // 3. 执行 plan_design_system 生成工作区 DESIGN.md
    const ws = new VirtualWorkspace([]);
    const res = await executeAgentTool(
      {
        id: 'call_design_1',
        name: 'plan_design_system',
        arguments: {
          aesthetic_direction: '京都纸墨建筑档案',
          theme_mode: 'dark',
          palette: {
            background: '#111214',
            surface: '#191b1f',
            foreground: '#f3efe8',
            muted_foreground: '#a19b90',
            primary: '#c8b69e',
            accent: '#d6a46c',
            border: '#2b2d33',
          },
          typography: {
            display: 'Instrument Serif + Noto Serif SC',
            body: 'Plus Jakarta Sans + Noto Sans SC',
            mono: 'JetBrains Mono',
          },
          surface_strategy: '以炭黑/暖岩灰两级底色区分层次，取消重复 1px 描边套娃',
          section_rhythm: ['全出血社论首屏', '非对称精选项目网格', '材质与年表横轴', '极简预约页脚'],
          ui_components: ['button', 'dialog', 'tabs', 'sheet'],
          signature_detail: '大号衬线竖排编号与悬停微距光影画框',
        },
      },
      {
        db,
        workspace: ws,
        frontendStack: 'react-ts',
        backendStack: 'none',
      },
    );
    assert.equal(res.ok, true, res.summary);
    const designMd = ws.getFileMap().get('DESIGN.md');
    assert.ok(designMd && designMd.includes('京都纸墨建筑档案'));
    assert.ok(designMd.includes('#c8b69e'));
    assert.ok(designMd.includes('Instrument Serif + Noto Serif SC'));
    assert.ok(designMd.includes('非对称精选项目网格'));
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.29.0 生图自动压缩：大尺寸 PNG 自动缩放转 WebP 体积骤降，小图直通与坏字节安全回退', async () => {
  // 1. 生成一张 2400x1350 渐变摄影感大体积 PNG（模拟 AI 生图 2816x1584 场景）
  const width = 2400;
  const height = 1350;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const fy = y / height;
    for (let x = 0; x < width; x++) {
      const fx = x / width;
      const idx = (y * width + x) * 3;
      raw[idx] = Math.round(128 + 120 * Math.sin(fx * 6 + fy * 2));
      raw[idx + 1] = Math.round(128 + 120 * Math.cos(fy * 5 - fx * 3));
      raw[idx + 2] = Math.round(128 + 100 * Math.sin((fx + fy) * 8));
    }
  }
  const bigPng = await sharp(raw, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 0 })
    .toBuffer();
  assert.ok(bigPng.length > 2 * 1024 * 1024, `测试 PNG 应大于 2MB，实际 ${bigPng.length}`);

  const opt = await optimizeGeneratedImageBuffer(bigPng);
  assert.equal(opt.optimized, true);
  assert.equal(opt.format, 'webp');
  assert.ok(opt.finalBytes < bigPng.length * 0.1, `压缩率应显著下降 (${bigPng.length} -> ${opt.finalBytes})`);
  const meta = await sharp(opt.buffer).metadata();
  assert.equal(meta.format, 'webp');
  assert.ok((meta.width ?? 9999) <= 1600);
  assert.ok((meta.height ?? 9999) <= 1600);

  // 2. 小图（< 200KB 且 <= 1600px）直通不改格式
  const smallPng = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 24, g: 24, b: 27 } },
  })
    .png()
    .toBuffer();
  const passthrough = await optimizeGeneratedImageBuffer(smallPng);
  assert.equal(passthrough.optimized, false);
  assert.equal(passthrough.format, 'original');
  assert.equal(passthrough.buffer.length, smallPng.length);

  // 3. 损坏字节优雅回退不抛错
  const corrupt = Buffer.alloc(300 * 1024, 0xab);
  const safeFallback = await optimizeGeneratedImageBuffer(corrupt);
  assert.equal(safeFallback.optimized, false);
  assert.equal(safeFallback.buffer.length, corrupt.length);
});

test('v0.29.0 真机 Chrome 端到端：Vite 实时加载本地离线字体 + 预物化 shadcn/ui + 全页三段滚动巡检与审美提示词', async () => {
  assert.equal(MAX_SCREENSHOTS_PER_CALL, 5);
  assert.equal(AESTHETIC_VISION_PASS_THRESHOLD, 4.1);
  const rubricPrompt = buildAestheticVisionCritiquePrompt();
  assert.ok(rubricPrompt.includes('4.1'));
  assert.ok(rubricPrompt.includes('宋体') || rubricPrompt.includes('排版'));

  const sessionId = `v029-e2e-${Date.now()}`;
  const runId = `run-v029-e2e-${Date.now()}`;
  try {
    const appSource = `import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

export default function App() {
  return (
    <div className="min-h-screen bg-[#111214] text-[#f3efe8]">
      <header className="px-10 py-6 flex items-center justify-between border-b border-white/10">
        <span className="font-serif text-xl tracking-wide">Lumen Atelier</span>
        <Badge variant="outline" className="text-[#c8b69e] border-[#c8b69e]/40">2026 作品集</Badge>
      </header>
      <section className="px-10 py-24 min-h-[760px] flex flex-col justify-center">
        <h1 className="font-serif text-6xl tracking-tight leading-tight">以光丈量留白</h1>
        <p className="mt-6 max-w-xl text-base leading-relaxed text-[#b7b1a8]">
          使用本地自托管离线字体与预物化核心组件渲染的真实长页面验证样本。
        </p>
        <div className="mt-8 flex gap-3">
          <Button>浏览在展作品</Button>
        </div>
      </section>
      <section className="px-10 py-24 min-h-[900px] bg-[#18191c]">
        <h2 className="font-display text-3xl mb-8">中段内容区块</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {[1, 2, 3].map((n) => (
            <Card key={n} className="bg-[#1e2024] border-white/10 text-[#f3efe8]">
              <CardHeader><CardTitle>项目 0{n}</CardTitle></CardHeader>
              <CardContent className="text-sm text-[#b7b1a8]">空间光影与材质档案研究</CardContent>
            </Card>
          ))}
        </div>
      </section>
      <footer className="px-10 py-24 min-h-[600px] border-t border-white/10 flex items-end justify-between">
        <div>
          <p className="font-serif text-4xl">联系事务所</p>
          <p className="mt-2 font-mono text-sm text-[#8d877e]">studio@lumen.example · 杭州</p>
        </div>
        <span className="font-mono text-xs text-[#8d877e]">© 2026 Lumen Atelier</span>
      </footer>
    </div>
  );
}
`;
    const liveSb = await workspaceSandboxManager.ensureLivePreview({
      sessionId,
      ownerId: 'usr_v029_e2e',
      filesOverride: new Map([['src/App.tsx', appSource]]),
      frontendStack: 'react-ts',
      backendStack: 'none',
      title: 'v0.29.0 Live Fonts & Full-Page Audit',
    });
    assert.equal(liveSb.status, 'running', liveSb.errorMessage ?? 'Vite 启动失败');
    assert.ok(liveSb.internalPreviewUrl);

    // 校验直连 Vite 能以 200 返回 /sandbox/fonts/fonts.css，且拦截路径穿越
    const cssRes = await fetch(new URL('/sandbox/fonts/fonts.css', liveSb.internalPreviewUrl));
    assert.equal(cssRes.status, 200);
    const cssBody = await cssRes.text();
    assert.ok(cssBody.includes('Noto Serif SC'));

    const traversalRes = await fetch(
      new URL('/sandbox/fonts/..%2F..%2Fpackage.json', liveSb.internalPreviewUrl),
    );
    assert.notEqual(traversalRes.status, 200);

    // 真机无头 Chrome 全页巡检：验证 3 段桌面截图 + 移动端 + 真实字体加载 + 设计健康信号
    const inspect = await inspectLivePreviewUrl({
      baseUrl: liveSb.internalPreviewUrl,
      runId,
      mode: 'audit',
      includeTablet: true,
      includeMobile: true,
    });
    assert.equal(inspect.skipped, false);
    assert.equal(inspect.passed, true, `p0Issues: ${inspect.p0Issues.join('; ')}`);
    assert.ok(inspect.desktop);
    assert.ok(inspect.desktop.midPageScreenshotBase64, '长页面应采集桌面端中段截图');
    assert.ok(inspect.desktop.bottomPageScreenshotBase64, '长页面应采集桌面端底部页脚截图');
    assert.ok(
      inspect.screenshots.some((s) => s.label.startsWith('desktop-hero-')),
      '应含 desktop-hero 截图',
    );
    assert.ok(
      inspect.screenshots.some((s) => s.label.startsWith('desktop-mid-')),
      '应含 desktop-mid 截图',
    );
    assert.ok(
      inspect.screenshots.some((s) => s.label.startsWith('desktop-bottom-')),
      '应含 desktop-bottom 截图',
    );
    assert.ok(
      inspect.screenshots.some((s) => s.label.startsWith('mobile-')),
      '应优先保留 mobile 截图',
    );
    const loadedFonts = inspect.desktop.loadedFontFamilies ?? [];
    assert.ok(
      loadedFonts.some((f) => /Noto Serif SC|Noto Sans SC|Instrument Serif|Plus Jakarta Sans|JetBrains Mono/i.test(f)),
      `document.fonts 应成功加载本地离线字体，实际: ${JSON.stringify(loadedFonts)}`,
    );
    assert.ok(inspect.desktop.designHealthSignals);
    assert.ok((inspect.desktop.designHealthSignals?.pageHeightRatio ?? 0) >= 2.5);
  } finally {
    await runBrowserSessionManager.closeSession(runId).catch(() => {});
    await workspaceSandboxManager.stopAll().catch(() => {});
    const workDir = workspaceSandboxManager.getSessionWorkDir(sessionId);
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});
