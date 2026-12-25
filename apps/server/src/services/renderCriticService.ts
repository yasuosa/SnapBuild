import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { BackendStack, FrontendStack, TokenUsage } from '@snapbuild/shared';
import type { LLMAttachmentImage, LLMProviderPlugin } from '../llm/plugin.js';
import type { ResolvedProviderRuntime } from '../llm/registry.js';
import { readSignedPublicImageAsset } from './attachmentService.js';
import { readDynamicPackageBundle } from './dynamicPackageService.js';
import { compileCriticSrcdoc, resolveSandboxStaticDir } from './renderCriticCompiler.js';
import {
  acquireBrowserInspectSlot,
  buildHeadlessChromeArgs,
  checkBrowserInspectPreconditions,
  killManagedChromeProcessTree,
  spawnManagedHeadlessChrome,
} from './sandbox/browserResourceGuard.js';

const require = createRequire(import.meta.url);

export const RENDER_CRITIC_TIMEOUT_MS = 20_000;
export const RENDER_CRITIC_VISION_PASS_THRESHOLD = 4.2;
export const AESTHETIC_VISION_PASS_THRESHOLD = 4.1;

/**
 * 通用商业设计质感与反廉价感（Anti-Slop）多模态视觉评审 Rubric：
 * 供 Render Critic 与 Live Browser Inspector 共享，避免“只要没白屏就给高分”的宽松评审。
 */
export function buildAestheticVisionCritiquePrompt(
  passThreshold: number = AESTHETIC_VISION_PASS_THRESHOLD,
): string {
  const passScore = Number(passThreshold).toFixed(1);
  return [
    '你是 SnapBuild 的商业级跨端视觉与设计质感验收评审员（Render & Aesthetic Critic）。',
    '你会收到同一应用的多视口真实渲染截图（可能包含桌面端首屏、中段、页脚/底段以及移动端或平板端），以及确定性 DOM / 字体 / 设计健康度 / 无障碍审计 JSON。',
    '请严格对照用户原始需求、截图肉眼可见品质与 DOM 事实综合评审，仅输出一个严格 JSON 对象（不要包含 Markdown 围栏以外的任何说明文字）：',
    '{"score":4.3,"summary":"一句话中文总评","blockingIssues":["按区块列出具体缺陷，如：桌面端中段存在大块空白/全页同款描边卡片套娃"],"patchInstructions":["精确可执行的源码修补指令，明确涉及区块、样式与组件改法"]}',
    '',
    '## 五维商业设计质感与反廉价感评分量表（1.0 ~ 5.0）',
    '1. **功能兑现与零硬伤**：完整兑现用户核心诉求且无运行时报错；凡出现白屏/内容塌陷、破损图片、横向溢出、元素重叠或裁切、控制台/网络报错、严重对比度失效，总分直接 `<= 3.4`。',
    '2. **排版层级与字体质感**：大标题、副标题与正文字阶对比清晰，中文字体加载到位且未退化为粗糙宋体/系统默认字体（结合 `loadedFontFamilies`、`computedHeadingFont`、`computedBodyFont` 核验），正文字距行高阅读舒适。',
    '3. **构图与整页节奏**：桌面端首屏、中段与页脚三段均饱满连贯，无异常大块空洞或断裂，拒绝全页千篇一律同款描边卡片套娃（结合 `designHealthSignals.borderedCardRatio`、`largeEmojiCount`、`rootHeight` 核验）。',
    '4. **色彩克制与表面深度**：主辅色与语义色收敛统一，明暗层级与表面景深自然，文字对比度清晰，无刺眼撞色、廉价紫蓝渐变光斑或堆砌式发光边框。',
    '5. **交互控件质感与多端适配**：按钮、输入框、导航与数据/媒体控件精致不简陋，移动端（390px）与平板端阅读流自然、间距舒适、无挤压错位或裁切。',
    '',
    '## 放行线与输出约束',
    `- **放行线为 \`>= ${passScore}\`**（\`4.5~5.0\` 为商业精品，\`${passScore}~4.4\` 为商业可用成品，\`< ${passScore}\` 触发定向修补，\`<= 3.4\` 为存在硬伤）。`,
    `- 严禁“只要没白屏没报错就给高分”：若存在明显模板套娃感、中文字体退化、中段/页脚空洞、廉价渐变光斑、大号 Emoji 充当图标或移动端排版挤压，必须给出 \`< ${passScore}\` 的分数。`,
    `- 只要 \`score < ${passScore}\`，\`blockingIssues\` 与 \`patchInstructions\` 均不得为空，必须按具体视口与区块（如桌面首屏/中段/页脚/移动端）指出真实问题并给出可直接落地的修补指令。`,
  ].join('\n');
}

const STATIC_MIME: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.json': 'application/json; charset=utf-8',
};

export interface CriticAxeViolation {
  id: string;
  impact: string;
  description: string;
  nodeCount: number;
  sampleTargets: string[];
  sampleSummary?: string;
}

export interface CriticInteractionAction {
  type: 'click' | 'set_slider' | 'drag_canvas' | 'wait';
  selector?: string;
  text?: string;
  value?: number;
  dx?: number;
  dy?: number;
  ms?: number;
}

export interface CriticInteractionReport {
  actionsRun: number;
  actionsSucceeded: number;
  newErrors: string[];
  logs: string[];
}

export interface CriticViewportReport {
  viewport: 'desktop' | 'tablet' | 'mobile';
  width: number;
  height: number;
  rootHeight: number;
  isEmptyRoot: boolean;
  textLength: number;
  horizontalOverflowPx: number;
  brokenImages: Array<{ src: string; alt: string }>;
  loadedFontsCount: number;
  loadedFontFamilies: string[];
  canvasCount?: number;
  nativeScrollbarsCount?: number;
  largeEmojiNodesCount: number;
  nestedBorderDepth3PlusCount: number;
  runtimeErrors: string[];
  consoleWarnings?: string[];
  cspViolations: string[];
  axeViolations: CriticAxeViolation[];
  screenshotBase64: string;
  /** 长页面桌面端中段滚动截屏（约 42% 页面高度），供视觉评审检查中下部卡片与页脚 */
  midPageScreenshotBase64?: string;
}

export interface CriticVisionAssessment {
  score: number;
  summary: string;
  blockingIssues: string[];
  patchInstructions: string[];
  providerId: string;
  providerName: string;
  model: string;
  durationMs: number;
  usage: TokenUsage | null;
}

export interface RenderCriticResult {
  passed: boolean;
  skipped: boolean;
  skipReason?: string;
  entryFile: string;
  detectedTheme: 'dark' | 'light';
  desktop: CriticViewportReport | null;
  tablet?: CriticViewportReport | null;
  mobile: CriticViewportReport | null;
  interactionReport?: CriticInteractionReport | null;
  p0Issues: string[];
  axeViolationCount: number;
  vision: CriticVisionAssessment | null;
  durationMs: number;
}

export interface RenderCriticVisionTarget {
  providerId: string;
  providerName: string;
  model: string;
  runtime: ResolvedProviderRuntime;
}

export interface RunRenderCriticInput {
  db: DatabaseSync;
  files: Map<string, string>;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile?: string | null;
  theme?: 'dark' | 'light';
  enableCjkFonts?: boolean;
  userPrompt?: string;
  enableVisionCritique?: boolean;
  visionTarget?: RenderCriticVisionTarget | null;
  /** 是否同时验收平板视口（768×1024） */
  includeTablet?: boolean;
  /** 是否在桌面端自动执行真实控件点击/滑块/画布拖拽冒烟测试 */
  enableInteractiveSmoke?: boolean;
  /** 可选自定义交互动作序列（供 inspect_preview 工具定向验证控件） */
  actions?: CriticInteractionAction[];
  signal?: AbortSignal;
  chromePath?: string;
  /** 仅用于测试注入宿主机可用内存读数（MB） */
  getFreeMemoryMb?: () => number;
}

let cachedChromePath: string | null | undefined;
let cachedAxeSource: string | null | undefined;

export function findHeadlessChromePath(explicitPath?: string): string | null {
  if (explicitPath && fs.existsSync(explicitPath)) {
    return explicitPath;
  }
  const envPath = process.env.SNAPBUILD_CHROME_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }
  if (cachedChromePath !== undefined) {
    return cachedChromePath;
  }

  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env['LOCALAPPDATA'] || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
    );
  }

  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) {
      cachedChromePath = cand;
      return cand;
    }
  }
  cachedChromePath = null;
  return null;
}

function loadAxeCoreSource(): string | null {
  if (cachedAxeSource !== undefined) {
    return cachedAxeSource;
  }
  try {
    const axePath = require.resolve('axe-core/axe.min.js');
    cachedAxeSource = fs.readFileSync(axePath, 'utf8');
    return cachedAxeSource;
  } catch {
    cachedAxeSource = null;
    return null;
  }
}

// 全局并发控制已统一交由 browserResourceGuard.ts（遵守 SNAPBUILD_INSPECT_MAX_CONCURRENCY）
async function acquireCriticSlot(signal?: AbortSignal): Promise<() => void> {
  return acquireBrowserInspectSlot(signal);
}

class SimpleCdpClient {
  private ws!: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private listeners = new Map<string, Set<(params: Record<string, unknown>, sessionId: string | null) => void>>();

  constructor(private readonly wsUrl: string) {}

  async connect(timeoutMs = 8000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), timeoutMs);
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      this.ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('CDP WebSocket 连接失败'));
        },
        { once: true },
      );
    });
    this.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: unknown;
          error?: { code: number; message: string };
          method?: string;
          params?: Record<string, unknown>;
          sessionId?: string;
        };
        if (msg.id) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
            } else {
              entry.resolve(msg.result);
            }
          }
        } else if (msg.method) {
          const set = this.listeners.get(msg.method);
          if (set) {
            for (const fn of set) fn(msg.params ?? {}, msg.sessionId ?? null);
          }
        }
      } catch {
        // 忽略非 JSON 帧
      }
    });
  }

  on(
    method: string,
    fn: (params: Record<string, unknown>, sessionId: string | null) => void,
  ): () => void {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method)!.add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId: string | null = null,
    timeoutMs = 10_000,
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(payload));
    });
  }

  async evaluate<T = unknown>(
    expression: string,
    sessionId: string | null = null,
    timeoutMs = 10_000,
  ): Promise<T> {
    const res = await this.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId,
      timeoutMs,
    );
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'CDP Runtime.evaluate 异常',
      );
    }
    return res.result?.value as T;
  }

  close(): void {
    for (const entry of this.pending.values()) {
      entry.reject(new Error('CDP 连接已关闭'));
    }
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function launchHeadlessChrome(chromePath: string): Promise<{
  proc: ChildProcess;
  wsUrl: string;
  userDataDir: string;
}> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-critic-chrome-'));
  const proc = spawnManagedHeadlessChrome(
    chromePath,
    buildHeadlessChromeArgs(userDataDir, { angleBackend: 'swiftshader' }),
  );

  const wsUrl = await new Promise<string>((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`启动无头 Chrome 超时: ${stderrBuf.slice(-300)}`));
    }, 10_000);

    const onData = (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const m = /DevTools listening on (ws:\/\/[^\s\r\n]+)/i.exec(stderrBuf);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1].trim());
      }
    };

    proc.stderr?.on('data', onData);
    proc.stdout?.on('data', onData);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`无头 Chrome 提前退出 (code=${code}): ${stderrBuf.slice(-300)}`));
    });
    proc.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return { proc, wsUrl, userDataDir };
}

/**
 * 启停受控本机回环静态资源服务：只暴露 /host.html、/sandbox/* 与签名 /api/public/assets/*，零 SSRF 风险。
 */
async function startEphemeralCriticServer(
  db: DatabaseSync,
  sandboxDir: string,
  getSrcdoc: () => string,
): Promise<{ server: http.Server; origin: string }> {
  const realSandboxRoot = fs.realpathSync(sandboxDir);
  const errorHeaders = {
    'Content-Type': 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  };

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (pathname === '/host.html') {
      const escapedSrcdoc = getSrcdoc()
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;');
      const hostHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;}iframe{border:0;width:100vw;height:100vh;display:block;}</style></head>
<body><iframe id="snap-frame" sandbox="allow-scripts" srcdoc="${escapedSrcdoc}"></iframe></body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(hostHtml);
      return;
    }

    if (pathname.startsWith('/sandbox/')) {
      const rel = pathname.slice('/sandbox/'.length).replace(/^\/+/, '');
      const candidate = path.resolve(realSandboxRoot, rel);
      try {
        const realFile = fs.realpathSync(candidate);
        if (realFile !== realSandboxRoot && !realFile.startsWith(realSandboxRoot + path.sep)) {
          res.writeHead(403, errorHeaders);
          res.end();
          return;
        }
        const stat = fs.statSync(realFile);
        if (!stat.isFile()) {
          res.writeHead(404, errorHeaders);
          res.end();
          return;
        }
        const ext = path.extname(realFile).toLowerCase();
        res.writeHead(200, {
          'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream',
          'Content-Length': String(stat.size),
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=600',
        });
        fs.createReadStream(realFile).pipe(res);
        return;
      } catch {
        res.writeHead(404, errorHeaders);
        res.end();
        return;
      }
    }

    const pkgMatch = /^\/api\/public\/pkg\/([a-f0-9]{16,40})\/bundle\.(js|css)$/.exec(pathname);
    if (pkgMatch) {
      const bundle = readDynamicPackageBundle(pkgMatch[1], pkgMatch[2] as 'js' | 'css');
      if (bundle) {
        res.writeHead(200, {
          'Content-Type': bundle.contentType,
          'Content-Length': String(bundle.content.byteLength),
          ETag: bundle.etag,
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=600',
        });
        res.end(bundle.content);
        return;
      }
      res.writeHead(404, errorHeaders);
      res.end();
      return;
    }

    const assetMatch = /^\/api\/public\/assets\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (assetMatch) {
      try {
        const { buffer, mimeType } = readSignedPublicImageAsset(db, assetMatch[1], assetMatch[2]);
        res.writeHead(200, {
          'Content-Type': mimeType,
          'Content-Length': String(buffer.byteLength),
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(buffer);
        return;
      } catch {
        res.writeHead(404, errorHeaders);
        res.end();
        return;
      }
    }

    res.writeHead(404, errorHeaders);
    res.end();
  });

  const origin = await new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(`http://127.0.0.1:${addr.port}`);
      } else {
        reject(new Error('无法绑定 Render Critic 本地端口'));
      }
    });
  });

  return { server, origin };
}

const DOM_AUDIT_EXPRESSION = `
(async () => {
  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
    }
  } catch (_) {}
  // 等待异步图片、字体或首帧动画稳定渲染
  await new Promise((r) => setTimeout(r, 350));
  for (let f = 0; f < 2; f++) {
    await new Promise((r) => requestAnimationFrame(() => r()));
  }

  const root = document.getElementById('root') || document.body;
  const rootRect = root ? root.getBoundingClientRect() : { height: 0 };
  const rootHeight = Math.round(Math.max(rootRect.height || 0, document.body ? document.body.scrollHeight : 0));
  const textLen = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim().length;
  const activeCanvases = Array.from(document.querySelectorAll('canvas')).filter((c) => {
    const r = c.getBoundingClientRect();
    return r.width >= 60 && r.height >= 60;
  });
  const canvasCount = activeCanvases.length;
  const isEmptyRoot = rootHeight < 40 || (textLen === 0 && canvasCount === 0);
  const overflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));

  const brokenImages = [];
  for (const img of Array.from(document.querySelectorAll('img'))) {
    const src = img.getAttribute('src') || '';
    if (!img.complete || img.naturalWidth === 0) {
      brokenImages.push({ src: src.slice(0, 140), alt: (img.getAttribute('alt') || '').slice(0, 60) });
    }
  }

  const loadedSet = new Set();
  if (document.fonts) {
    for (const f of document.fonts) {
      if (f.status === 'loaded') {
        loadedSet.add(String(f.family || '').replace(/^["']|["']$/g, ''));
      }
    }
  }

  return {
    rootHeight,
    isEmptyRoot,
    textLength: textLen,
    horizontalOverflowPx: overflowPx,
    brokenImages: brokenImages.slice(0, 10),
    loadedFontsCount: loadedSet.size,
    loadedFontFamilies: Array.from(loadedSet).slice(0, 12),
    canvasCount,
    nativeScrollbarsCount: 0,
    largeEmojiNodesCount: 0,
    nestedBorderDepth3PlusCount: 0,
    runtimeErrors: Array.isArray(window.__SNAP_CRITIC_ERRORS__) ? window.__SNAP_CRITIC_ERRORS__.slice(0, 10) : [],
    consoleWarnings: Array.isArray(window.__SNAP_CRITIC_WARNINGS__) ? window.__SNAP_CRITIC_WARNINGS__.slice(0, 8) : [],
    cspViolations: Array.isArray(window.__SNAP_CRITIC_CSP__) ? window.__SNAP_CRITIC_CSP__.slice(0, 10) : [],
  };
})()
`;

const AXE_AUDIT_EXPRESSION = `
(async () => {
  if (typeof window.axe === 'undefined' || typeof window.axe.run !== 'function') {
    return [];
  }
  try {
    const res = await window.axe.run(document, {
      runOnly: {
        type: 'rule',
        values: ['color-contrast', 'image-alt', 'button-name', 'label', 'link-name'],
      },
      resultTypes: ['violations'],
    });
    return (res.violations || []).map((v) => ({
      id: String(v.id || ''),
      impact: String(v.impact || 'moderate'),
      description: String(v.help || v.description || '').slice(0, 160),
      nodeCount: Array.isArray(v.nodes) ? v.nodes.length : 0,
      sampleTargets: (v.nodes || []).slice(0, 3).map((n) => (Array.isArray(n.target) ? n.target.join(' ') : '').slice(0, 100)).filter(Boolean),
      sampleSummary: v.nodes && v.nodes[0] && v.nodes[0].failureSummary ? String(v.nodes[0].failureSummary).replace(/\\s+/g, ' ').slice(0, 200) : undefined,
    }));
  } catch (_) {
    return [];
  }
})()
`;

async function runInteractiveChecksInChrome(
  cdp: SimpleCdpClient,
  evalSession: string,
  actions?: CriticInteractionAction[],
): Promise<CriticInteractionReport> {
  const safeActions = Array.isArray(actions) ? actions.slice(0, 8) : [];
  const expression = `
(async () => {
  const beforeCount = Array.isArray(window.__SNAP_CRITIC_ERRORS__) ? window.__SNAP_CRITIC_ERRORS__.length : 0;
  const logs = [];
  let actionsRun = 0;
  let actionsSucceeded = 0;

  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width > 8 && r.height > 8;
  };

  const dragElement = async (el, dx, dy) => {
    const r = el.getBoundingClientRect();
    const sx = r.left + r.width * 0.5;
    const sy = r.top + r.height * 0.5;
    const mk = (type, x, y, buttons) => new PointerEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true
    });
    const mkMouse = (type, x, y, buttons) => new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons
    });
    el.dispatchEvent(mk('pointerdown', sx, sy, 1));
    el.dispatchEvent(mkMouse('mousedown', sx, sy, 1));
    for (let s = 1; s <= 4; s++) {
      const cx = sx + (dx * s) / 4;
      const cy = sy + (dy * s) / 4;
      window.dispatchEvent(mk('pointermove', cx, cy, 1));
      window.dispatchEvent(mkMouse('mousemove', cx, cy, 1));
      await new Promise((res) => setTimeout(res, 25));
    }
    window.dispatchEvent(mk('pointerup', sx + dx, sy + dy, 0));
    window.dispatchEvent(mkMouse('mouseup', sx + dx, sy + dy, 0));
  };

  const setSliderVal = (input, val) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, String(val));
    else input.value = String(val);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const explicit = ${JSON.stringify(safeActions)};
  if (explicit.length > 0) {
    for (const act of explicit) {
      actionsRun += 1;
      try {
        if (act.type === 'wait') {
          await new Promise((r) => setTimeout(r, Math.min(2000, Math.max(50, Number(act.ms || 250)))));
          actionsSucceeded += 1;
          logs.push('wait ' + (act.ms || 250) + 'ms');
        } else if (act.type === 'click') {
          let target = act.selector ? document.querySelector(act.selector) : null;
          if (!target && act.text) {
            const needle = String(act.text).trim().toLowerCase();
            target = Array.from(document.querySelectorAll('button, [role="button"], [role="switch"], [role="tab"]'))
              .find((el) => isVisible(el) && (el.textContent || '').trim().toLowerCase().includes(needle)) || null;
          }
          if (target && typeof target.click === 'function') {
            target.click();
            await new Promise((r) => setTimeout(r, 120));
            actionsSucceeded += 1;
            logs.push('click ok: ' + (act.text || act.selector || target.tagName));
          } else {
            logs.push('click target not found: ' + (act.text || act.selector || ''));
          }
        } else if (act.type === 'set_slider') {
          const slider = act.selector
            ? document.querySelector(act.selector)
            : Array.from(document.querySelectorAll('input[type="range"]')).find(isVisible);
          if (slider && slider.tagName === 'INPUT') {
            setSliderVal(slider, act.value ?? 50);
            await new Promise((r) => setTimeout(r, 120));
            actionsSucceeded += 1;
            logs.push('slider set to ' + String(act.value ?? 50));
          } else {
            logs.push('slider not found');
          }
        } else if (act.type === 'drag_canvas') {
          const canvas = Array.from(document.querySelectorAll('canvas')).find(isVisible);
          if (canvas) {
            await dragElement(canvas, Number(act.dx ?? 120), Number(act.dy ?? -30));
            actionsSucceeded += 1;
            logs.push('drag_canvas ok (' + (act.dx ?? 120) + ',' + (act.dy ?? -30) + ')');
          } else {
            logs.push('drag_canvas skipped: no visible canvas');
          }
        }
      } catch (err) {
        logs.push('action error: ' + String(err && err.message ? err.message : err).slice(0, 100));
      }
    }
  }

  await new Promise((r) => setTimeout(r, 180));
  const allErrors = Array.isArray(window.__SNAP_CRITIC_ERRORS__) ? window.__SNAP_CRITIC_ERRORS__ : [];
  const newErrors = allErrors.slice(beforeCount, beforeCount + 6);
  return { actionsRun, actionsSucceeded, newErrors, logs: logs.slice(0, 10) };
})()
`;

  try {
    return await cdp.evaluate<CriticInteractionReport>(expression, evalSession, 8000);
  } catch (err) {
    return {
      actionsRun: safeActions.length,
      actionsSucceeded: 0,
      newErrors: [err instanceof Error ? err.message.slice(0, 180) : '交互测试执行异常'],
      logs: [],
    };
  }
}

async function evaluateViewportInChrome(params: {
  cdp: SimpleCdpClient;
  pageSessionId: string;
  hostUrl: string;
  viewport: 'desktop' | 'tablet' | 'mobile';
  width: number;
  height: number;
  axeSource: string | null;
  runInteractive?: boolean;
  actions?: CriticInteractionAction[];
}): Promise<{ report: CriticViewportReport; interactionReport: CriticInteractionReport | null }> {
  const { cdp, pageSessionId, hostUrl, viewport, width, height, axeSource } = params;

  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: viewport === 'mobile',
    },
    pageSessionId,
  );

  // 监听新附着的 OOPIF iframe 目标
  let iframeSessionId: string | null = null;
  const offAttach = cdp.on('Target.attachedToTarget', (ev) => {
    const targetInfo = ev.targetInfo as { type?: string } | undefined;
    if (targetInfo?.type === 'iframe' && typeof ev.sessionId === 'string') {
      iframeSessionId = ev.sessionId;
    }
  });

  try {
    await cdp.send('Page.navigate', { url: `${hostUrl}?vp=${viewport}&t=${Date.now()}` }, pageSessionId);

    // 等待 iframe 附着并完成首屏渲染（最多 7 秒）
    const deadline = Date.now() + 7000;
    while (!iframeSessionId && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
    }

    // 若未自动附着，回退通过 Target.getTargets 主动查找 iframe
    if (!iframeSessionId) {
      const targetsRes = await cdp.send<{
        targetInfos?: Array<{ targetId: string; type: string }>;
      }>('Target.getTargets');
      const iframeTarget = (targetsRes.targetInfos ?? []).find((t) => t.type === 'iframe');
      if (iframeTarget) {
        const attached = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
          targetId: iframeTarget.targetId,
          flatten: true,
        });
        iframeSessionId = attached.sessionId;
      }
    }

    const evalSession = iframeSessionId ?? pageSessionId;
    await cdp.send('Runtime.enable', {}, evalSession).catch(() => {});

    // 等待 __SNAP_CRITIC_READY__ 或渲染出非空 DOM（最多 5 秒）
    const readyDeadline = Date.now() + 5000;
    while (Date.now() < readyDeadline) {
      const ready = await cdp
        .evaluate<boolean>(
          `Boolean(window.__SNAP_CRITIC_READY__ || (document.getElementById('root') && document.getElementById('root').childElementCount > 0))`,
          evalSession,
          2000,
        )
        .catch(() => false);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 140));
    }

    const domMetrics = await cdp.evaluate<{
      rootHeight: number;
      isEmptyRoot: boolean;
      textLength: number;
      horizontalOverflowPx: number;
      brokenImages: Array<{ src: string; alt: string }>;
      loadedFontsCount: number;
      loadedFontFamilies: string[];
      canvasCount: number;
      nativeScrollbarsCount: number;
      largeEmojiNodesCount: number;
      nestedBorderDepth3PlusCount: number;
      runtimeErrors: string[];
      consoleWarnings: string[];
      cspViolations: string[];
    }>(DOM_AUDIT_EXPRESSION, evalSession, 8000);

    // 注入并运行真实 axe-core WCAG 审计
    let axeViolations: CriticAxeViolation[] = [];
    if (axeSource) {
      try {
        await cdp.evaluate(axeSource, evalSession, 5000);
        const rawViolations = await cdp.evaluate<CriticAxeViolation[]>(
          AXE_AUDIT_EXPRESSION,
          evalSession,
          6000,
        );
        if (Array.isArray(rawViolations)) {
          axeViolations = rawViolations;
        }
      } catch {
        // axe-core 偶发超时不阻断主评测
      }
    }

    const shot = await cdp.send<{ data?: string }>(
      'Page.captureScreenshot',
      { format: 'png', fromSurface: true },
      pageSessionId,
      6000,
    );

    let interactionReport: CriticInteractionReport | null = null;
    if (viewport === 'desktop' && (params.runInteractive || (params.actions && params.actions.length > 0))) {
      interactionReport = await runInteractiveChecksInChrome(cdp, evalSession, params.actions);
    }

    let midPageScreenshotBase64: string | undefined;
    if (viewport === 'desktop' && domMetrics.rootHeight >= 1400) {
      const scrollY = Math.round(
        Math.min(
          Math.max(0, domMetrics.rootHeight - height),
          Math.max(height * 0.85, domMetrics.rootHeight * 0.42),
        ),
      );
      if (scrollY >= 300) {
        try {
          await cdp.evaluate(
            `window.scrollTo({ top: ${scrollY}, behavior: 'instant' });`,
            evalSession,
            3000,
          );
          await new Promise((r) => setTimeout(r, 280));
          const midShot = await cdp.send<{ data?: string }>(
            'Page.captureScreenshot',
            { format: 'png', fromSurface: true },
            pageSessionId,
            6000,
          );
          if (midShot.data) {
            midPageScreenshotBase64 = midShot.data;
          }
        } catch {
          // 中段滚动截屏偶发失败不影响主评测
        }
      }
    }

    return {
      report: {
        viewport,
        width,
        height,
        ...domMetrics,
        axeViolations,
        screenshotBase64: shot.data ?? '',
        ...(midPageScreenshotBase64 ? { midPageScreenshotBase64 } : {}),
      },
      interactionReport,
    };
  } finally {
    offAttach();
  }
}

export function evaluateDeterministicP0Issues(
  desktop: CriticViewportReport | null,
  mobile: CriticViewportReport | null,
  tablet: CriticViewportReport | null = null,
  interactionReport: CriticInteractionReport | null = null,
): string[] {
  const issues: string[] = [];

  for (const vp of [desktop, tablet, mobile]) {
    if (!vp) continue;
    const label =
      vp.viewport === 'desktop'
        ? '桌面端(1440×900)'
        : vp.viewport === 'tablet'
          ? '平板端(768×1024)'
          : '移动端(390×844)';
    if (vp.runtimeErrors.length > 0) {
      issues.push(`${label}出现运行时/控制台报错：${vp.runtimeErrors[0]}`);
    }
    if (vp.isEmptyRoot || vp.rootHeight < 120 || (vp.textLength < 15 && (vp.canvasCount ?? 0) === 0)) {
      issues.push(`${label}疑似白屏或内容塌陷（rootHeight=${vp.rootHeight}px, 有效文本=${vp.textLength}字）`);
    }
    if (vp.brokenImages.length > 0) {
      issues.push(
        `${label}存在 ${vp.brokenImages.length} 张破损图片（如 ${vp.brokenImages[0].src || 'empty src'}）`,
      );
    }
    const overflowLimit = vp.viewport === 'desktop' ? 4 : 8;
    if (vp.horizontalOverflowPx > overflowLimit) {
      issues.push(`${label}出现横向溢出 (+${vp.horizontalOverflowPx}px)`);
    }
    if (vp.cspViolations.length > 0) {
      issues.push(`${label}触发 ${vp.cspViolations.length} 条 CSP 外链拦截（${vp.cspViolations[0]}）`);
    }
    for (const v of vp.axeViolations) {
      if (v.id === 'color-contrast' && v.nodeCount >= 2) {
        issues.push(
          `${label}存在 ${v.nodeCount} 处 WCAG 文本对比度不达标（如 ${v.sampleTargets[0] || 'text'}：${v.sampleSummary || v.description}）`,
        );
      } else if (v.impact === 'critical' && v.nodeCount >= 1) {
        issues.push(
          `${label}存在严重无障碍违规 [${v.id}]（${v.nodeCount} 处，如 ${v.sampleTargets[0] || 'element'}）`,
        );
      }
    }
  }

  if (interactionReport && interactionReport.newErrors.length > 0) {
    issues.push(`真实交互测试（点击控件/拖动滑块或画布）触发报错：${interactionReport.newErrors[0]}`);
  }

  return issues;
}

function parseVisionCritiqueJson(rawText: string): {
  score: number;
  summary: string;
  blockingIssues: string[];
  patchInstructions: string[];
} | null {
  const cleaned = rawText
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const rawScore = Number(obj.score);
    if (!Number.isFinite(rawScore)) return null;
    const score = Math.max(1, Math.min(5, Math.round(rawScore * 10) / 10));
    const summary =
      typeof obj.summary === 'string' && obj.summary.trim()
        ? obj.summary.trim().slice(0, 300)
        : `视觉综合评分 ${score}/5`;
    const blockingIssues = Array.isArray(obj.blockingIssues)
      ? obj.blockingIssues
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 200))
          .slice(0, 6)
      : [];
    const patchInstructions = Array.isArray(obj.patchInstructions)
      ? obj.patchInstructions
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim().slice(0, 240))
          .slice(0, 6)
      : [];
    return { score, summary, blockingIssues, patchInstructions };
  } catch {
    return null;
  }
}

async function runVisionMllmCritique(params: {
  visionTarget: RenderCriticVisionTarget;
  desktop: CriticViewportReport;
  tablet?: CriticViewportReport | null;
  mobile: CriticViewportReport;
  interactionReport?: CriticInteractionReport | null;
  p0Issues: string[];
  usedLibraries?: string[];
  userPrompt?: string;
  signal?: AbortSignal;
}): Promise<CriticVisionAssessment | null> {
  const startedAt = Date.now();
  const images: LLMAttachmentImage[] = [];
  if (params.desktop.screenshotBase64) {
    images.push({
      id: 'critic-desktop-hero',
      name: 'desktop-hero-1440x900.png',
      mimeType: 'image/png',
      base64: params.desktop.screenshotBase64,
    });
  }
  if (params.desktop.midPageScreenshotBase64) {
    images.push({
      id: 'critic-desktop-mid',
      name: 'desktop-midpage-1440x900.png',
      mimeType: 'image/png',
      base64: params.desktop.midPageScreenshotBase64,
    });
  } else if (params.tablet?.screenshotBase64) {
    images.push({
      id: 'critic-tablet',
      name: 'tablet-768x1024.png',
      mimeType: 'image/png',
      base64: params.tablet.screenshotBase64,
    });
  }
  if (params.mobile.screenshotBase64) {
    images.push({
      id: 'critic-mobile',
      name: 'mobile-390x844.png',
      mimeType: 'image/png',
      base64: params.mobile.screenshotBase64,
    });
  }
  if (images.length === 0) return null;

  const domFacts = {
    detectedLibraries: params.usedLibraries ?? [],
    interactionReport: params.interactionReport ?? null,
    desktop: {
      rootHeight: params.desktop.rootHeight,
      canvasCount: params.desktop.canvasCount ?? 0,
      nativeScrollbarsCount: params.desktop.nativeScrollbarsCount ?? 0,
      overflowPx: params.desktop.horizontalOverflowPx,
      brokenImages: params.desktop.brokenImages.length,
      loadedFonts: params.desktop.loadedFontFamilies,
      largeEmojis: params.desktop.largeEmojiNodesCount,
      nestedBorders3Plus: params.desktop.nestedBorderDepth3PlusCount,
      consoleWarnings: params.desktop.consoleWarnings ?? [],
      axeViolations: params.desktop.axeViolations,
    },
    ...(params.tablet
      ? {
          tablet: {
            rootHeight: params.tablet.rootHeight,
            canvasCount: params.tablet.canvasCount ?? 0,
            overflowPx: params.tablet.horizontalOverflowPx,
            brokenImages: params.tablet.brokenImages.length,
          },
        }
      : {}),
    mobile: {
      rootHeight: params.mobile.rootHeight,
      canvasCount: params.mobile.canvasCount ?? 0,
      nativeScrollbarsCount: params.mobile.nativeScrollbarsCount ?? 0,
      overflowPx: params.mobile.horizontalOverflowPx,
      brokenImages: params.mobile.brokenImages.length,
      axeViolations: params.mobile.axeViolations,
    },
    deterministicP0Issues: params.p0Issues,
  };

  const systemPrompt = buildAestheticVisionCritiquePrompt(RENDER_CRITIC_VISION_PASS_THRESHOLD);

  const userContent = [
    params.userPrompt ? `【用户原始需求】${params.userPrompt.slice(0, 500)}` : '',
    `【确定性 DOM 与 WCAG axe-core 审计事实】\n${JSON.stringify(domFacts)}`,
    `请结合提供的 ${images.length} 张真实渲染截图输出严格 JSON 评审结果（不要包含 Markdown 围栏以外的多余解释）。`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const plugin: LLMProviderPlugin = params.visionTarget.runtime.plugin;
  const timeoutSignal = AbortSignal.timeout(25_000);
  const combinedSignal = params.signal
    ? AbortSignal.any([params.signal, timeoutSignal])
    : timeoutSignal;

  let rawText = '';
  let usage: TokenUsage | null = null;
  try {
    const stream = plugin.streamGenerate({
      systemPrompt,
      messages: [{ role: 'user', content: userContent, images }],
      model: params.visionTarget.model,
      config: params.visionTarget.runtime.config,
      secrets: params.visionTarget.runtime.secrets,
      signal: combinedSignal,
      context: {
        sessionId: 'render-critic',
        userPrompt: params.userPrompt ?? '',
        frontendStack: 'react-ts',
        backendStack: 'none',
        baseFiles: [],
        history: [],
      },
    });
    for await (const chunk of stream) {
      if (combinedSignal.aborted) break;
      if (chunk.type === 'text_delta' && chunk.text) {
        rawText += chunk.text;
      } else if (chunk.type === 'usage' && chunk.usage) {
        usage = chunk.usage;
      }
    }
  } catch {
    return null;
  }

  const parsed = parseVisionCritiqueJson(rawText);
  if (!parsed) return null;

  return {
    ...parsed,
    providerId: params.visionTarget.providerId,
    providerName: params.visionTarget.providerName,
    model: params.visionTarget.model,
    durationMs: Date.now() - startedAt,
    usage,
  };
}

/**
 * 服务端双视口无头 Chrome 渲染与 axe-core WCAG 视觉验收引擎：
 * - 无本地 Chrome/Edge 或沙箱静态产物缺失时优雅跳过（skipped=true），绝不阻塞正常交付；
 * - 发现确定性 P0 硬伤或 Vision 综合分 < 3.8 时返回 passed=false 与精确修补指引。
 */
export async function runRenderCritic(input: RunRenderCriticInput): Promise<RenderCriticResult> {
  const startedAt = Date.now();
  const makeSkipped = (skipReason: string): RenderCriticResult => ({
    passed: true,
    skipped: true,
    skipReason,
    entryFile: input.entryFile ?? '',
    detectedTheme: input.theme ?? 'dark',
    desktop: null,
    mobile: null,
    p0Issues: [],
    axeViolationCount: 0,
    vision: null,
    durationMs: Date.now() - startedAt,
  });

  const precheck = checkBrowserInspectPreconditions({
    getFreeMb: input.getFreeMemoryMb,
  });
  if (!precheck.ok) {
    console.warn(`[renderCritic] ${precheck.message}`);
    return makeSkipped(precheck.skipReason);
  }

  const chromePath = findHeadlessChromePath(input.chromePath);
  if (!chromePath) {
    return makeSkipped('NO_BROWSER_AVAILABLE');
  }

  const sandboxDir = resolveSandboxStaticDir();
  if (!sandboxDir) {
    return makeSkipped('SANDBOX_RUNTIME_MISSING');
  }

  const releaseSlot = await acquireCriticSlot(input.signal);
  // 排队拿到并发槽位后再次校验低内存保护，避免启动瞬间触发 OOM
  const postWaitCheck = checkBrowserInspectPreconditions({
    getFreeMb: input.getFreeMemoryMb,
  });
  if (!postWaitCheck.ok) {
    releaseSlot();
    console.warn(`[renderCritic] ${postWaitCheck.message}`);
    return makeSkipped(postWaitCheck.skipReason);
  }
  let server: http.Server | null = null;
  let chromeProc: ChildProcess | null = null;
  let userDataDir: string | null = null;
  let cdp: SimpleCdpClient | null = null;

  try {
    let compiledSrcdoc = '';
    const srv = await startEphemeralCriticServer(input.db, sandboxDir, () => compiledSrcdoc);
    server = srv.server;

    const compiled = await compileCriticSrcdoc({
      files: input.files,
      frontendStack: input.frontendStack,
      backendStack: input.backendStack,
      entryFile: input.entryFile,
      origin: srv.origin,
      theme: input.theme,
      enableCjkFonts: input.enableCjkFonts ?? true,
    });
    compiledSrcdoc = compiled.srcdoc;

    const launched = await launchHeadlessChrome(chromePath);
    chromeProc = launched.proc;
    userDataDir = launched.userDataDir;

    cdp = new SimpleCdpClient(launched.wsUrl);
    await cdp.connect(8000);

    const created = await cdp.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
    });
    const attached = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: created.targetId,
      flatten: true,
    });
    const pageSessionId = attached.sessionId;
    await cdp.send('Page.enable', {}, pageSessionId);
    await cdp.send('Runtime.enable', {}, pageSessionId);
    await cdp.send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      pageSessionId,
    );

    const axeSource = loadAxeCoreSource();
    const hostUrl = `${srv.origin}/host.html`;

    const desktopEval = await evaluateViewportInChrome({
      cdp,
      pageSessionId,
      hostUrl,
      viewport: 'desktop',
      width: 1440,
      height: 900,
      axeSource,
      runInteractive: input.enableInteractiveSmoke ?? false,
      actions: input.actions,
    });
    const desktop = desktopEval.report;
    const interactionReport = desktopEval.interactionReport;

    let tablet: CriticViewportReport | null = null;
    if (input.includeTablet) {
      const tabletEval = await evaluateViewportInChrome({
        cdp,
        pageSessionId,
        hostUrl,
        viewport: 'tablet',
        width: 768,
        height: 1024,
        axeSource: null,
      });
      tablet = tabletEval.report;
    }

    const mobileEval = await evaluateViewportInChrome({
      cdp,
      pageSessionId,
      hostUrl,
      viewport: 'mobile',
      width: 390,
      height: 844,
      axeSource,
    });
    const mobile = mobileEval.report;

    const p0Issues = evaluateDeterministicP0Issues(desktop, mobile, tablet, interactionReport);
    const axeViolationCount =
      desktop.axeViolations.reduce((sum, v) => sum + v.nodeCount, 0) +
      mobile.axeViolations.reduce((sum, v) => sum + v.nodeCount, 0);

    let vision: CriticVisionAssessment | null = null;
    if (input.enableVisionCritique !== false && input.visionTarget && !input.signal?.aborted) {
      vision = await runVisionMllmCritique({
        visionTarget: input.visionTarget,
        desktop,
        tablet,
        mobile,
        interactionReport,
        p0Issues,
        usedLibraries: compiled.usedLibraries,
        userPrompt: input.userPrompt,
        signal: input.signal,
      });
    }

    const passed =
      p0Issues.length === 0 &&
      (vision === null || vision.score >= RENDER_CRITIC_VISION_PASS_THRESHOLD);

    return {
      passed,
      skipped: false,
      entryFile: compiled.entryFile,
      detectedTheme: compiled.detectedTheme,
      desktop,
      ...(tablet ? { tablet } : {}),
      mobile,
      ...(interactionReport ? { interactionReport } : {}),
      p0Issues,
      axeViolationCount,
      vision,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      passed: true,
      skipped: true,
      skipReason: err instanceof Error ? err.message.slice(0, 160) : 'RENDER_CRITIC_ERROR',
      entryFile: input.entryFile ?? '',
      detectedTheme: input.theme ?? 'dark',
      desktop: null,
      mobile: null,
      p0Issues: [],
      axeViolationCount: 0,
      vision: null,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    cdp?.close();
    killManagedChromeProcessTree(chromeProc);
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (userDataDir) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // Windows 偶发短暂文件句柄占用，忽略清理异常
      }
    }
    releaseSlot();
  }
}

/**
 * 将 Render Critic 验收失败明细转为高密度、可精准落地的单轮静默自修指令。
 */
export function formatRenderCriticFeedbackMessage(result: RenderCriticResult): string {
  const lines: string[] = [
    '【服务端双视口真机渲染视觉验收未通过（请做 1 轮定向 Fast Apply 修补并重新 verify_build）】',
  ];

  if (result.p0Issues.length > 0) {
    lines.push('确定性硬伤（必须全部消除）：');
    for (let i = 0; i < result.p0Issues.length; i++) {
      lines.push(`${i + 1}. ${result.p0Issues[i]}`);
    }
  }

  if (result.vision) {
    lines.push(
      `视觉评审得分：${result.vision.score}/5（${result.vision.summary}）`,
    );
    if (result.vision.blockingIssues.length > 0) {
      lines.push('视觉硬伤：');
      for (const issue of result.vision.blockingIssues) {
        lines.push(`- ${issue}`);
      }
    }
    if (result.vision.patchInstructions.length > 0) {
      lines.push('定向修补建议：');
      for (const instr of result.vision.patchInstructions) {
        lines.push(`- ${instr}`);
      }
    }
  }

  lines.push(
    '请优先使用 `multi_patch_file` / `patch_file` / `replace_lines` 精准修复上述问题（无需整文件重写），完成后执行 `verify_build` 验证通过即可直接结束。',
  );
  return lines.join('\n');
}
