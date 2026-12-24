import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { LLMAttachmentImage, LLMProviderPlugin } from '../../llm/plugin.js';
import {
  findHeadlessChromePath,
  type CriticAxeViolation,
  type CriticVisionAssessment,
  type RenderCriticVisionTarget,
} from '../renderCriticService.js';

const require = createRequire(import.meta.url);
let cachedAxeSource: string | null | undefined;

function loadAxeSource(): string | null {
  if (cachedAxeSource !== undefined) return cachedAxeSource;
  try {
    cachedAxeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  } catch {
    cachedAxeSource = null;
  }
  return cachedAxeSource;
}

export interface BrowserInspectAction {
  type: 'goto' | 'click' | 'fill' | 'select' | 'press' | 'set_slider' | 'drag' | 'wait';
  ref?: string;
  selector?: string;
  text?: string;
  value?: string | number;
  key?: string;
  urlPath?: string;
  dx?: number;
  dy?: number;
  ms?: number;
}

export interface BrowserInteractiveRef {
  ref: string;
  tag: string;
  role: string;
  label: string;
  type?: string;
  disabled?: boolean;
  bounds: { x: number; y: number; w: number; h: number };
}

export interface LiveViewportInspection {
  viewport: 'desktop' | 'tablet' | 'mobile';
  width: number;
  height: number;
  url: string;
  rootHeight: number;
  isEmptyRoot: boolean;
  textLength: number;
  horizontalOverflowPx: number;
  canvasCount: number;
  brokenImages: Array<{ src: string; alt: string }>;
  consoleErrors: string[];
  consoleWarnings: string[];
  networkErrors: Array<{ url: string; status: number | string; type: string }>;
  axeViolations: CriticAxeViolation[];
  interactiveRefs: BrowserInteractiveRef[];
  screenshotBase64: string;
}

export interface LiveBrowserInspectResult {
  passed: boolean;
  skipped: boolean;
  skipReason?: string;
  baseUrl: string;
  desktop: LiveViewportInspection | null;
  tablet: LiveViewportInspection | null;
  mobile: LiveViewportInspection | null;
  actionLogs: string[];
  actionErrors: string[];
  p0Issues: string[];
  vision: CriticVisionAssessment | null;
  durationMs: number;
}

class LiveCdpSession {
  private ws!: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  constructor(private readonly wsUrl: string) {}

  async connect(timeoutMs = 8000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), timeoutMs);
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      this.ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP 连接失败'));
      }, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: unknown;
          error?: { code: number; message: string };
          method?: string;
          params?: Record<string, unknown>;
        };
        if (msg.id) {
          const item = this.pending.get(msg.id);
          if (item) {
            this.pending.delete(msg.id);
            if (msg.error) item.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
            else item.resolve(msg.result);
          }
        } else if (msg.method) {
          const set = this.listeners.get(msg.method);
          if (set) for (const fn of set) fn(msg.params ?? {});
        }
      } catch {
        // ignore
      }
    });
  }

  on(method: string, fn: (params: Record<string, unknown>) => void): () => void {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method)!.add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 8000,
  ): Promise<T> {
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async evaluate<T>(expression: string, sessionId: string, timeoutMs = 8000): Promise<T> {
    const res = await this.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
      timeoutMs,
    );
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime evaluate error',
      );
    }
    return res.result?.value as T;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function launchChromeForLiveUrl(chromePath: string): Promise<{
  proc: ChildProcess;
  wsUrl: string;
  userDataDir: string;
}> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapbuild-live-browser-'));
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader-webgl',
      '--enable-webgl',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--hide-scrollbars',
      '--mute-audio',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );

  const wsUrl = await new Promise<string>((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`无头 Chrome 启动超时: ${stderr.slice(-200)}`));
    }, 10_000);
    const onData = (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      const m = /DevTools listening on (ws:\/\/[^\s]+)/i.exec(stderr);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1].trim());
      }
    };
    proc.stderr?.on('data', onData);
    proc.stdout?.on('data', onData);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出 (code=${code ?? 'null'})`));
    });
  });

  return { proc, wsUrl, userDataDir };
}

const COLLECT_DOM_AND_REFS_EXPR = `
(async () => {
  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
    }
  } catch (_) {}
  await new Promise((r) => setTimeout(r, 320));
  for (let f = 0; f < 2; f++) {
    await new Promise((r) => requestAnimationFrame(() => r()));
  }

  const root = document.getElementById('root') || document.getElementById('app') || document.body;
  const rootRect = root ? root.getBoundingClientRect() : { height: 0 };
  const rootHeight = Math.round(Math.max(rootRect.height || 0, document.body ? document.body.scrollHeight : 0));
  const textLength = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim().length;
  const canvases = Array.from(document.querySelectorAll('canvas')).filter((c) => {
    const r = c.getBoundingClientRect();
    return r.width >= 40 && r.height >= 40;
  });
  const isEmptyRoot = rootHeight < 40 || (textLength === 0 && canvases.length === 0);
  const horizontalOverflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));

  const brokenImages = [];
  for (const img of Array.from(document.querySelectorAll('img'))) {
    const src = img.getAttribute('src') || '';
    if (!img.complete || img.naturalWidth === 0) {
      brokenImages.push({ src: src.slice(0, 160), alt: (img.getAttribute('alt') || '').slice(0, 60) });
    }
  }

  // 构建紧凑可交互元素树（类似 agent-browser 的 @e1/@e2 引用表），同时给元素挂 data-snap-ref 属性供后续精确操作
  const interactiveSelector = 'a[href], button, input, textarea, select, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], canvas';
  const candidates = Array.from(document.querySelectorAll(interactiveSelector));
  const interactiveRefs = [];
  let refCounter = 1;
  for (const el of candidates) {
    if (interactiveRefs.length >= 45) break;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    const ref = '@e' + (refCounter++);
    el.setAttribute('data-snap-ref', ref);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'canvas' ? 'canvas' : tag);
    const label = (
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.textContent ||
      ''
    ).replace(/\\s+/g, ' ').trim().slice(0, 64);
    interactiveRefs.push({
      ref,
      tag,
      role,
      label,
      ...(tag === 'input' ? { type: el.getAttribute('type') || 'text' } : {}),
      ...(el.hasAttribute('disabled') ? { disabled: true } : {}),
      bounds: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    });
  }

  return {
    url: location.href,
    rootHeight,
    isEmptyRoot,
    textLength,
    horizontalOverflowPx,
    canvasCount: canvases.length,
    brokenImages: brokenImages.slice(0, 10),
    interactiveRefs,
  };
})()
`;

const AXE_EXPR = `
(async () => {
  if (typeof window.axe === 'undefined' || typeof window.axe.run !== 'function') return [];
  try {
    const res = await window.axe.run(document, {
      runOnly: { type: 'rule', values: ['color-contrast', 'image-alt', 'button-name', 'label', 'link-name'] },
      resultTypes: ['violations'],
    });
    return (res.violations || []).map((v) => ({
      id: String(v.id || ''),
      impact: String(v.impact || 'moderate'),
      description: String(v.help || v.description || '').slice(0, 160),
      nodeCount: Array.isArray(v.nodes) ? v.nodes.length : 0,
      sampleTargets: (v.nodes || []).slice(0, 3).map((n) => (Array.isArray(n.target) ? n.target.join(' ') : '').slice(0, 100)).filter(Boolean),
    }));
  } catch (_) {
    return [];
  }
})()
`;

async function runLiveActions(
  cdp: LiveCdpSession,
  pageSessionId: string,
  baseUrl: string,
  actions: BrowserInspectAction[],
): Promise<{ logs: string[]; errors: string[] }> {
  const logs: string[] = [];
  const errors: string[] = [];

  for (const act of actions.slice(0, 10)) {
    try {
      if (act.type === 'goto' && act.urlPath) {
        const target = act.urlPath.startsWith('http')
          ? act.urlPath
          : `${baseUrl.replace(/\/+$/, '')}${act.urlPath.startsWith('/') ? act.urlPath : `/${act.urlPath}`}`;
        await cdp.send('Page.navigate', { url: target }, pageSessionId);
        await new Promise((r) => setTimeout(r, 450));
        await cdp.evaluate(COLLECT_DOM_AND_REFS_EXPR, pageSessionId, 8000);
        logs.push(`goto ${target}`);
        continue;
      }

      if (act.type === 'wait') {
        const ms = Math.max(50, Math.min(3000, Number(act.ms ?? 300)));
        await new Promise((r) => setTimeout(r, ms));
        logs.push(`wait ${ms}ms`);
        continue;
      }

      if (act.type === 'press') {
        const key = String(act.key || 'Enter');
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key }, pageSessionId);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key }, pageSessionId);
        await new Promise((r) => setTimeout(r, 140));
        logs.push(`press ${key}`);
        continue;
      }

      const expr = `
(async () => {
  const act = ${JSON.stringify(act)};
  const findTarget = () => {
    if (act.ref) {
      const byRef = document.querySelector('[data-snap-ref="' + String(act.ref).replace(/"/g, '') + '"]');
      if (byRef) return byRef;
    }
    if (act.selector) {
      const bySel = document.querySelector(act.selector);
      if (bySel) return bySel;
    }
    if (act.text) {
      const needle = String(act.text).trim().toLowerCase();
      return Array.from(document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="switch"], label'))
        .find((el) => (el.textContent || '').trim().toLowerCase().includes(needle)) || null;
    }
    if (act.type === 'drag') return document.querySelector('canvas');
    if (act.type === 'set_slider') return document.querySelector('input[type="range"]');
    if (act.type === 'fill') return document.querySelector('input:not([type="hidden"]):not([type="range"]), textarea');
    if (act.type === 'select') return document.querySelector('select');
    return null;
  };

  const el = findTarget();
  if (!el) return { ok: false, msg: act.type + ' target not found' };

  if (act.type === 'click') {
    el.click();
    return { ok: true, msg: 'clicked ' + (act.ref || act.text || act.selector || el.tagName) };
  }
  if (act.type === 'fill' || act.type === 'set_slider') {
    const val = String(act.value ?? '');
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, msg: act.type + ' -> ' + val.slice(0, 40) };
  }
  if (act.type === 'select' && el.tagName === 'SELECT') {
    const val = String(act.value ?? '');
    el.value = val;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, msg: 'selected ' + val };
  }
  if (act.type === 'drag') {
    const r = el.getBoundingClientRect();
    const sx = r.left + r.width * 0.5;
    const sy = r.top + r.height * 0.5;
    const dx = Number(act.dx ?? 120);
    const dy = Number(act.dy ?? -30);
    const mkP = (t, x, y, b) => new PointerEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: b, pointerId: 1, pointerType: 'mouse', isPrimary: true });
    const mkM = (t, x, y, b) => new MouseEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: b });
    el.dispatchEvent(mkP('pointerdown', sx, sy, 1));
    el.dispatchEvent(mkM('mousedown', sx, sy, 1));
    for (let s = 1; s <= 4; s++) {
      const cx = sx + (dx * s) / 4;
      const cy = sy + (dy * s) / 4;
      window.dispatchEvent(mkP('pointermove', cx, cy, 1));
      window.dispatchEvent(mkM('mousemove', cx, cy, 1));
      await new Promise((res) => setTimeout(res, 25));
    }
    window.dispatchEvent(mkP('pointerup', sx + dx, sy + dy, 0));
    window.dispatchEvent(mkM('mouseup', sx + dx, sy + dy, 0));
    return { ok: true, msg: 'drag (' + dx + ',' + dy + ')' };
  }
  return { ok: false, msg: 'unsupported action ' + act.type };
})()
`;
      const res = await cdp.evaluate<{ ok: boolean; msg: string }>(expr, pageSessionId, 6000);
      await new Promise((r) => setTimeout(r, 150));
      if (res.ok) logs.push(res.msg);
      else errors.push(res.msg);
    } catch (err) {
      errors.push(`${act.type}: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`);
    }
  }

  return { logs, errors };
}

async function runDomainAgnosticVisionCritique(params: {
  visionTarget: RenderCriticVisionTarget;
  desktop: LiveViewportInspection;
  tablet: LiveViewportInspection | null;
  mobile: LiveViewportInspection | null;
  p0Issues: string[];
  userPrompt?: string;
  signal?: AbortSignal;
}): Promise<CriticVisionAssessment | null> {
  const startedAt = Date.now();
  const images: LLMAttachmentImage[] = [];
  if (params.desktop.screenshotBase64) {
    images.push({
      id: 'live-desktop',
      name: 'desktop-1440x900.png',
      mimeType: 'image/png',
      base64: params.desktop.screenshotBase64,
    });
  }
  if (params.tablet?.screenshotBase64) {
    images.push({
      id: 'live-tablet',
      name: 'tablet-768x1024.png',
      mimeType: 'image/png',
      base64: params.tablet.screenshotBase64,
    });
  }
  if (params.mobile?.screenshotBase64) {
    images.push({
      id: 'live-mobile',
      name: 'mobile-390x844.png',
      mimeType: 'image/png',
      base64: params.mobile.screenshotBase64,
    });
  }
  if (images.length === 0) return null;

  const systemPrompt = [
    '你是通用跨端视觉与交互可用性评审员。请严格对照用户原始需求与真实浏览器多视口截图输出一个 JSON 对象：',
    '{"score":4.3,"summary":"一句话中文总评","blockingIssues":["真实可见硬伤"],"patchInstructions":["精确可执行的源码修补建议"]}',
    '仅针对真实可见问题扣分：白屏/未兑现需求、元素重叠或裁切、破图/资源 404/渲染错误、文字对比度不足或移动端布局错乱。',
  ].join('\n');

  const userContent = [
    params.userPrompt ? `【用户需求】${params.userPrompt.slice(0, 600)}` : '',
    `【确定性浏览器检查事实】${JSON.stringify({
      p0Issues: params.p0Issues,
      desktop: {
        overflowPx: params.desktop.horizontalOverflowPx,
        brokenImages: params.desktop.brokenImages.length,
        consoleErrors: params.desktop.consoleErrors.slice(0, 4),
        networkErrors: params.desktop.networkErrors.slice(0, 4),
      },
      mobile: params.mobile
        ? {
            overflowPx: params.mobile.horizontalOverflowPx,
            brokenImages: params.mobile.brokenImages.length,
          }
        : null,
    })}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const plugin: LLMProviderPlugin = params.visionTarget.runtime.plugin;
  const timeoutSignal = AbortSignal.timeout(25_000);
  const combinedSignal = params.signal
    ? AbortSignal.any([params.signal, timeoutSignal])
    : timeoutSignal;

  let rawText = '';
  let usage = null;
  try {
    const stream = plugin.streamGenerate({
      systemPrompt,
      messages: [{ role: 'user', content: userContent, images }],
      model: params.visionTarget.model,
      config: params.visionTarget.runtime.config,
      secrets: params.visionTarget.runtime.secrets,
      signal: combinedSignal,
      context: {
        sessionId: 'live-browser-inspect',
        userPrompt: params.userPrompt ?? '',
        frontendStack: 'react-ts',
        backendStack: 'none',
        baseFiles: [],
        history: [],
      },
    });
    for await (const chunk of stream) {
      if (combinedSignal.aborted) break;
      if (chunk.type === 'text_delta' && chunk.text) rawText += chunk.text;
      else if (chunk.type === 'usage' && chunk.usage) usage = chunk.usage;
    }
  } catch {
    return null;
  }

  const cleaned = rawText.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  if (s === -1 || e <= s) return null;
  try {
    const obj = JSON.parse(cleaned.slice(s, e + 1)) as Record<string, unknown>;
    const score = Math.max(1, Math.min(5, Math.round(Number(obj.score) * 10) / 10));
    if (!Number.isFinite(score)) return null;
    return {
      score,
      summary: typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 260) : `${score}/5`,
      blockingIssues: Array.isArray(obj.blockingIssues)
        ? obj.blockingIssues.filter((x): x is string => typeof x === 'string').slice(0, 6)
        : [],
      patchInstructions: Array.isArray(obj.patchInstructions)
        ? obj.patchInstructions.filter((x): x is string => typeof x === 'string').slice(0, 6)
        : [],
      providerId: params.visionTarget.providerId,
      providerName: params.visionTarget.providerName,
      model: params.visionTarget.model,
      durationMs: Date.now() - startedAt,
      usage,
    };
  } catch {
    return null;
  }
}

/**
 * 通用实时浏览器自检引擎（直接访问工作区真实 Vite Dev Server URL）：
 * - 零重复编译，直接打开用户看到的同一套实时页面；
 * - 捕获真实 CDP console.error、未捕获异常与 HTTP >= 400 / 网络加载失败；
 * - 输出紧凑可交互元素树（@e1/@e2）并支持 goto/click/fill/select/press/set_slider/drag 任意通用操作。
 */
export async function inspectLivePreviewUrl(params: {
  baseUrl: string;
  urlPath?: string;
  includeTablet?: boolean;
  includeMobile?: boolean;
  actions?: BrowserInspectAction[];
  visionTarget?: RenderCriticVisionTarget | null;
  userPrompt?: string;
  chromePath?: string;
  signal?: AbortSignal;
}): Promise<LiveBrowserInspectResult> {
  const startedAt = Date.now();
  const chromePath = findHeadlessChromePath(params.chromePath);
  if (!chromePath) {
    return {
      passed: true,
      skipped: true,
      skipReason: 'NO_BROWSER_AVAILABLE',
      baseUrl: params.baseUrl,
      desktop: null,
      tablet: null,
      mobile: null,
      actionLogs: [],
      actionErrors: [],
      p0Issues: [],
      vision: null,
      durationMs: Date.now() - startedAt,
    };
  }

  let proc: ChildProcess | null = null;
  let userDataDir: string | null = null;
  let cdp: LiveCdpSession | null = null;

  try {
    const launched = await launchChromeForLiveUrl(chromePath);
    proc = launched.proc;
    userDataDir = launched.userDataDir;
    cdp = new LiveCdpSession(launched.wsUrl);
    await cdp.connect(8000);

    const created = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const attached = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: created.targetId,
      flatten: true,
    });
    const pageSessionId = attached.sessionId;
    await cdp.send('Page.enable', {}, pageSessionId);
    await cdp.send('Runtime.enable', {}, pageSessionId);
    await cdp.send('Network.enable', {}, pageSessionId);

    const consoleErrors: string[] = [];
    const consoleWarnings: string[] = [];
    const networkErrors: Array<{ url: string; status: number | string; type: string }> = [];
    const reqUrls = new Map<string, string>();

    cdp.on('Runtime.consoleAPICalled', (ev) => {
      const type = String(ev.type ?? '');
      const args = Array.isArray(ev.args) ? ev.args : [];
      const text = args
        .slice(0, 4)
        .map((a: Record<string, unknown>) => String(a.value ?? a.description ?? ''))
        .join(' ')
        .trim()
        .slice(0, 260);
      if (!text) return;
      if (type === 'error' && consoleErrors.length < 20) consoleErrors.push(text);
      else if (type === 'warning' && consoleWarnings.length < 15) consoleWarnings.push(text);
    });
    cdp.on('Runtime.exceptionThrown', (ev) => {
      const details = ev.exceptionDetails as
        | { text?: string; exception?: { description?: string } }
        | undefined;
      const msg = (details?.exception?.description || details?.text || 'Uncaught exception').slice(0, 260);
      if (consoleErrors.length < 20) consoleErrors.push(msg);
    });
    cdp.on('Network.requestWillBeSent', (ev) => {
      const id = String(ev.requestId ?? '');
      const url = String((ev.request as { url?: string } | undefined)?.url ?? '');
      if (id && url) reqUrls.set(id, url);
    });
    cdp.on('Network.responseReceived', (ev) => {
      const resp = ev.response as { url?: string; status?: number } | undefined;
      const status = Number(resp?.status ?? 200);
      const url = String(resp?.url ?? '');
      if (status >= 400 && !url.endsWith('/favicon.ico') && networkErrors.length < 20) {
        networkErrors.push({ url: url.slice(0, 180), status, type: String(ev.type ?? 'other') });
      }
    });
    cdp.on('Network.loadingFailed', (ev) => {
      if (ev.canceled) return;
      const id = String(ev.requestId ?? '');
      const url = reqUrls.get(id) ?? '';
      if (url.endsWith('/favicon.ico')) return;
      if (networkErrors.length < 20) {
        networkErrors.push({
          url: url.slice(0, 180),
          status: String(ev.errorText ?? 'net::ERR_FAILED'),
          type: String(ev.type ?? 'other'),
        });
      }
    });

    const targetPath = params.urlPath?.trim() || '/';
    const startUrl = `${params.baseUrl.replace(/\/+$/, '')}${targetPath.startsWith('/') ? targetPath : `/${targetPath}`}`;
    const axeSource = loadAxeSource();

    const inspectViewport = async (
      viewport: 'desktop' | 'tablet' | 'mobile',
      width: number,
      height: number,
      runAxe: boolean,
    ): Promise<LiveViewportInspection> => {
      consoleErrors.length = 0;
      consoleWarnings.length = 0;
      networkErrors.length = 0;

      await cdp!.send(
        'Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: 1, mobile: viewport === 'mobile' },
        pageSessionId,
      );
      await cdp!.send('Page.navigate', { url: startUrl }, pageSessionId);

      // 等待 DOM 挂载与 Vite 首屏模块加载完成（最多 6s）
      const readyDeadline = Date.now() + 6000;
      while (Date.now() < readyDeadline) {
        const ready = await cdp!
          .evaluate<boolean>(
            `document.readyState === 'complete' && Boolean((document.getElementById('root')?.childElementCount || 0) > 0 || (document.getElementById('app')?.childElementCount || 0) > 0 || document.querySelector('canvas') || ((document.body?.innerText || '').trim().length > 10))`,
            pageSessionId,
            2000,
          )
          .catch(() => false);
        if (ready) break;
        await new Promise((r) => setTimeout(r, 180));
      }

      const dom = await cdp!.evaluate<{
        url: string;
        rootHeight: number;
        isEmptyRoot: boolean;
        textLength: number;
        horizontalOverflowPx: number;
        canvasCount: number;
        brokenImages: Array<{ src: string; alt: string }>;
        interactiveRefs: BrowserInteractiveRef[];
      }>(COLLECT_DOM_AND_REFS_EXPR, pageSessionId, 8000);

      let axeViolations: CriticAxeViolation[] = [];
      if (runAxe && axeSource) {
        try {
          await cdp!.evaluate(axeSource, pageSessionId, 5000);
          const rawAxe = await cdp!.evaluate<CriticAxeViolation[]>(AXE_EXPR, pageSessionId, 6000);
          if (Array.isArray(rawAxe)) axeViolations = rawAxe;
        } catch {
          // ignore
        }
      }

      const shot = await cdp!.send<{ data?: string }>(
        'Page.captureScreenshot',
        { format: 'png', fromSurface: true },
        pageSessionId,
        6000,
      );

      return {
        viewport,
        width,
        height,
        url: dom.url,
        rootHeight: dom.rootHeight,
        isEmptyRoot: dom.isEmptyRoot,
        textLength: dom.textLength,
        horizontalOverflowPx: dom.horizontalOverflowPx,
        canvasCount: dom.canvasCount,
        brokenImages: dom.brokenImages,
        consoleErrors: [...consoleErrors],
        consoleWarnings: [...consoleWarnings],
        networkErrors: [...networkErrors],
        axeViolations,
        interactiveRefs: dom.interactiveRefs,
        screenshotBase64: shot.data ?? '',
      };
    };

    const desktop = await inspectViewport('desktop', 1440, 900, true);

    let actionLogs: string[] = [];
    let actionErrors: string[] = [];
    if (params.actions && params.actions.length > 0) {
      const beforeErrs = consoleErrors.length;
      const beforeNet = networkErrors.length;
      const actRes = await runLiveActions(cdp, pageSessionId, params.baseUrl, params.actions);
      actionLogs = actRes.logs;
      actionErrors = [
        ...actRes.errors,
        ...consoleErrors.slice(beforeErrs).map((e) => `console.error: ${e}`),
        ...networkErrors.slice(beforeNet).map((n) => `network ${n.status}: ${n.url}`),
      ];
      // 操作后刷新桌面端引用树与截图，反映交互后的真实状态
      const afterShot = await cdp.send<{ data?: string }>(
        'Page.captureScreenshot',
        { format: 'png', fromSurface: true },
        pageSessionId,
        6000,
      );
      if (afterShot.data) desktop.screenshotBase64 = afterShot.data;
    }

    const tablet =
      params.includeTablet !== false ? await inspectViewport('tablet', 768, 1024, false) : null;
    const mobile =
      params.includeMobile !== false ? await inspectViewport('mobile', 390, 844, true) : null;

    const p0Issues: string[] = [];
    for (const vp of [desktop, tablet, mobile]) {
      if (!vp) continue;
      const label =
        vp.viewport === 'desktop'
          ? '桌面端(1440×900)'
          : vp.viewport === 'tablet'
            ? '平板端(768×1024)'
            : '移动端(390×844)';
      if (vp.consoleErrors.length > 0) {
        p0Issues.push(`${label}控制台报错：${vp.consoleErrors[0]}`);
      }
      if (vp.networkErrors.length > 0) {
        const first = vp.networkErrors[0];
        p0Issues.push(`${label}资源/接口请求失败 (${first.status})：${first.url}`);
      }
      if (vp.isEmptyRoot) {
        p0Issues.push(`${label}页面白屏或未挂载内容（rootHeight=${vp.rootHeight}px）`);
      }
      if (vp.brokenImages.length > 0) {
        p0Issues.push(`${label}存在 ${vp.brokenImages.length} 张破损图片（${vp.brokenImages[0].src}）`);
      }
      const overflowLimit = vp.viewport === 'desktop' ? 4 : 8;
      if (vp.horizontalOverflowPx > overflowLimit) {
        p0Issues.push(`${label}出现横向溢出 (+${vp.horizontalOverflowPx}px)`);
      }
      for (const v of vp.axeViolations) {
        if (v.impact === 'critical' && v.nodeCount >= 1) {
          p0Issues.push(`${label}严重无障碍问题 [${v.id}] (${v.nodeCount} 处)`);
        }
      }
    }
    if (actionErrors.length > 0) {
      p0Issues.push(`交互验证触发错误：${actionErrors[0]}`);
    }

    let vision: CriticVisionAssessment | null = null;
    if (params.visionTarget && !params.signal?.aborted) {
      vision = await runDomainAgnosticVisionCritique({
        visionTarget: params.visionTarget,
        desktop,
        tablet,
        mobile,
        p0Issues,
        userPrompt: params.userPrompt,
        signal: params.signal,
      });
    }

    const passed = p0Issues.length === 0 && (vision === null || vision.score >= 4.0);

    return {
      passed,
      skipped: false,
      baseUrl: params.baseUrl,
      desktop,
      tablet,
      mobile,
      actionLogs,
      actionErrors,
      p0Issues,
      vision,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      passed: false,
      skipped: false,
      skipReason: err instanceof Error ? err.message.slice(0, 180) : 'LIVE_BROWSER_ERROR',
      baseUrl: params.baseUrl,
      desktop: null,
      tablet: null,
      mobile: null,
      actionLogs: [],
      actionErrors: [err instanceof Error ? err.message.slice(0, 180) : String(err)],
      p0Issues: [`浏览器实机检查异常：${err instanceof Error ? err.message.slice(0, 180) : String(err)}`],
      vision: null,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    cdp?.close();
    if (proc && !proc.killed) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }
    if (userDataDir) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}
