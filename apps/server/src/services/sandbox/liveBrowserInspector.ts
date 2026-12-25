import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { LLMAttachmentImage, LLMProviderPlugin } from '../../llm/plugin.js';
import {
  AESTHETIC_VISION_PASS_THRESHOLD,
  buildAestheticVisionCritiquePrompt,
  findHeadlessChromePath,
  type CriticAxeViolation,
  type CriticVisionAssessment,
  type RenderCriticVisionTarget,
} from '../renderCriticService.js';
import {
  acquireBrowserInspectSlot,
  buildHeadlessChromeArgs,
  checkBrowserInspectPreconditions,
  getBrowserInspectGuardConfig,
  killManagedChromeProcessTree,
  spawnManagedHeadlessChrome,
} from './browserResourceGuard.js';

export { AESTHETIC_VISION_PASS_THRESHOLD, buildAestheticVisionCritiquePrompt };

const require = createRequire(import.meta.url);
let cachedAxeSource: string | null | undefined;

const RUN_BROWSER_IDLE_TTL_MS = 8 * 60 * 1000;
export const MAX_SCREENSHOTS_PER_CALL = 5;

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
  type:
    | 'goto'
    | 'reload'
    | 'viewport'
    | 'snapshot'
    | 'click'
    | 'fill'
    | 'select'
    | 'press'
    | 'set_slider'
    | 'drag'
    | 'eval'
    | 'wait'
    | 'screenshot'
    | 'console';
  ref?: string;
  selector?: string;
  text?: string;
  value?: string | number;
  key?: string;
  urlPath?: string;
  expression?: string;
  label?: string;
  width?: number;
  height?: number;
  mobile?: boolean;
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  dx?: number;
  dy?: number;
  steps?: number;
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

export interface BrowserCanvasTelemetry {
  width: number;
  height: number;
  rectW: number;
  rectH: number;
  connected: boolean;
}

export interface CapturedBrowserScreenshot {
  label: string;
  mimeType: string;
  base64: string;
}

export interface LiveDesignHealthSignals {
  cardCount: number;
  borderedCardRatio: number;
  largeEmojiCount: number;
  pageHeightRatio: number;
}

export interface LiveViewportInspection {
  viewport: 'desktop' | 'tablet' | 'mobile' | 'custom';
  width: number;
  height: number;
  url: string;
  rootHeight: number;
  isEmptyRoot: boolean;
  textLength: number;
  horizontalOverflowPx: number;
  canvasCount: number;
  canvases: BrowserCanvasTelemetry[];
  brokenImages: Array<{ src: string; alt: string }>;
  consoleLogs: string[];
  consoleErrors: string[];
  consoleWarnings: string[];
  networkErrors: Array<{ url: string; status: number | string; type: string }>;
  axeViolations: CriticAxeViolation[];
  interactiveRefs: BrowserInteractiveRef[];
  screenshotBase64: string;
  screenshotMimeType: string;
  loadedFontFamilies?: string[];
  computedBodyFont?: string;
  computedHeadingFont?: string;
  midPageScreenshotBase64?: string;
  bottomPageScreenshotBase64?: string;
  designHealthSignals?: LiveDesignHealthSignals;
}

export interface LiveBrowserEvalResult {
  expression: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

export interface LiveBrowserInspectResult {
  passed: boolean;
  skipped: boolean;
  skipReason?: string;
  mode: 'audit' | 'step';
  reusedSession: boolean;
  baseUrl: string;
  desktop: LiveViewportInspection | null;
  tablet: LiveViewportInspection | null;
  mobile: LiveViewportInspection | null;
  current: LiveViewportInspection | null;
  actionLogs: string[];
  actionErrors: string[];
  evalResults: LiveBrowserEvalResult[];
  screenshots: CapturedBrowserScreenshot[];
  p0Issues: string[];
  vision: CriticVisionAssessment | null;
  durationMs: number;
}

function isOptionalExternalFontUrl(url: string): boolean {
  return (
    url.includes('fonts.googleapis.com') ||
    url.includes('fonts.gstatic.com') ||
    url.endsWith('/favicon.ico')
  );
}

function killBrowserProcessTree(proc: ChildProcess | null | undefined): void {
  killManagedChromeProcessTree(proc);
}

class LiveCdpSession {
  private ws!: WebSocket;
  private nextId = 1;
  private closed = false;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  constructor(private readonly wsUrl: string) {}

  isOpen(): boolean {
    return !this.closed && Boolean(this.ws) && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(timeoutMs = 8000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), timeoutMs);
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
          reject(new Error('CDP 连接失败'));
        },
        { once: true },
      );
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const [, p] of this.pending) {
        p.reject(new Error('CDP 连接已关闭'));
      }
      this.pending.clear();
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
        // ignore malformed CDP packet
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
    timeoutMs = 10_000,
  ): Promise<T> {
    if (!this.isOpen()) {
      throw new Error(`CDP 连接不可用，无法执行 ${method}`);
    }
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
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async evaluate<T>(expression: string, sessionId: string, timeoutMs = 10_000): Promise<T> {
    const res = await this.send<{
      result?: { value?: T; description?: string; type?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
      timeoutMs,
    );
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime evaluate error',
      );
    }
    return res.result?.value as T;
  }

  close(): void {
    this.closed = true;
    try {
      this.ws?.close();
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
  const proc = spawnManagedHeadlessChrome(
    chromePath,
    buildHeadlessChromeArgs(userDataDir, { angleBackend: 'swiftshader-webgl' }),
  );

  const wsUrl = await new Promise<string>((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      killBrowserProcessTree(proc);
      reject(new Error(`无头 Chrome 启动超时: ${stderr.slice(-200)}`));
    }, 12_000);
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

interface ManagedRunBrowserSession {
  runId: string;
  proc: ChildProcess;
  userDataDir: string;
  cdp: LiveCdpSession;
  pageSessionId: string;
  consoleLogs: string[];
  consoleErrors: string[];
  consoleWarnings: string[];
  networkErrors: Array<{ url: string; status: number | string; type: string }>;
  reqUrls: Map<string, string>;
  viewport: { width: number; height: number; mobile: boolean };
  hasNavigated: boolean;
  lastUsedAt: number;
  exited: boolean;
}

class RunBrowserSessionManager {
  private readonly sessions = new Map<string, ManagedRunBrowserSession>();
  private reaperTimer: NodeJS.Timeout | null = null;
  private hooksInstalled = false;

  private ensureHooks(): void {
    if (this.hooksInstalled) return;
    this.hooksInstalled = true;
    const cleanup = () => {
      for (const runId of Array.from(this.sessions.keys())) {
        this.closeSessionSync(runId);
      }
    };
    process.once('exit', cleanup);
    process.once('SIGINT', cleanup);
    process.once('SIGTERM', cleanup);
    this.reaperTimer = setInterval(() => {
      const now = Date.now();
      for (const [runId, sess] of this.sessions.entries()) {
        if (now - sess.lastUsedAt > RUN_BROWSER_IDLE_TTL_MS || !this.isSessionHealthy(sess)) {
          this.closeSessionSync(runId);
        }
      }
    }, 60_000);
    this.reaperTimer.unref();
  }

  private isSessionHealthy(sess: ManagedRunBrowserSession): boolean {
    return !sess.exited && !sess.proc.killed && sess.cdp.isOpen();
  }

  private async createSession(runId: string, chromePath: string): Promise<ManagedRunBrowserSession> {
    const launched = await launchChromeForLiveUrl(chromePath);
    const cdp = new LiveCdpSession(launched.wsUrl);
    try {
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
      await cdp.send('Network.enable', {}, pageSessionId);

      const sess: ManagedRunBrowserSession = {
        runId,
        proc: launched.proc,
        userDataDir: launched.userDataDir,
        cdp,
        pageSessionId,
        consoleLogs: [],
        consoleErrors: [],
        consoleWarnings: [],
        networkErrors: [],
        reqUrls: new Map<string, string>(),
        viewport: { width: 1280, height: 800, mobile: false },
        hasNavigated: false,
        lastUsedAt: Date.now(),
        exited: false,
      };

      launched.proc.once('exit', () => {
        sess.exited = true;
      });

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
        if (type === 'error') {
          sess.consoleErrors.push(text);
          if (sess.consoleErrors.length > 30) sess.consoleErrors.shift();
        } else if (type === 'warning') {
          sess.consoleWarnings.push(text);
          if (sess.consoleWarnings.length > 25) sess.consoleWarnings.shift();
        } else {
          sess.consoleLogs.push(`[${type}] ${text}`);
          if (sess.consoleLogs.length > 40) sess.consoleLogs.shift();
        }
      });

      cdp.on('Runtime.exceptionThrown', (ev) => {
        const details = ev.exceptionDetails as
          | { text?: string; exception?: { description?: string } }
          | undefined;
        const msg = (
          details?.exception?.description ||
          details?.text ||
          'Uncaught exception'
        ).slice(0, 260);
        sess.consoleErrors.push(msg);
        if (sess.consoleErrors.length > 30) sess.consoleErrors.shift();
      });

      cdp.on('Network.requestWillBeSent', (ev) => {
        const id = String(ev.requestId ?? '');
        const url = String((ev.request as { url?: string } | undefined)?.url ?? '');
        if (id && url) {
          sess.reqUrls.set(id, url);
          if (sess.reqUrls.size > 400) {
            const firstKey = sess.reqUrls.keys().next().value;
            if (firstKey) sess.reqUrls.delete(firstKey);
          }
        }
      });

      cdp.on('Network.responseReceived', (ev) => {
        const resp = ev.response as { url?: string; status?: number } | undefined;
        const status = Number(resp?.status ?? 200);
        const url = String(resp?.url ?? '');
        if (status >= 400 && !isOptionalExternalFontUrl(url)) {
          sess.networkErrors.push({
            url: url.slice(0, 180),
            status,
            type: String(ev.type ?? 'other'),
          });
          if (sess.networkErrors.length > 30) sess.networkErrors.shift();
        }
      });

      cdp.on('Network.loadingFailed', (ev) => {
        if (ev.canceled) return;
        const id = String(ev.requestId ?? '');
        const url = sess.reqUrls.get(id) ?? '';
        if (isOptionalExternalFontUrl(url)) return;
        sess.networkErrors.push({
          url: url.slice(0, 180),
          status: String(ev.errorText ?? 'net::ERR_FAILED'),
          type: String(ev.type ?? 'other'),
        });
        if (sess.networkErrors.length > 30) sess.networkErrors.shift();
      });

      return sess;
    } catch (err) {
      cdp.close();
      killBrowserProcessTree(launched.proc);
      try {
        fs.rmSync(launched.userDataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async getOrCreate(
    runId: string,
    chromePath: string,
  ): Promise<{ session: ManagedRunBrowserSession; reused: boolean }> {
    this.ensureHooks();
    const existing = this.sessions.get(runId);
    if (existing && this.isSessionHealthy(existing)) {
      existing.lastUsedAt = Date.now();
      return { session: existing, reused: true };
    }
    if (existing) {
      this.closeSessionSync(runId);
    }

    const maxSessions = getBrowserInspectGuardConfig().maxConcurrency;
    while (this.sessions.size >= maxSessions) {
      let oldestId: string | null = null;
      let oldestAt = Infinity;
      for (const [id, s] of this.sessions.entries()) {
        if (s.lastUsedAt < oldestAt) {
          oldestAt = s.lastUsedAt;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      this.closeSessionSync(oldestId);
    }

    const session = await this.createSession(runId, chromePath);
    this.sessions.set(runId, session);
    return { session, reused: false };
  }

  async createEphemeral(chromePath: string): Promise<ManagedRunBrowserSession> {
    return this.createSession(`ephemeral-${Date.now()}`, chromePath);
  }

  closeDirectSession(sess: ManagedRunBrowserSession): void {
    sess.cdp.close();
    killBrowserProcessTree(sess.proc);
    try {
      fs.rmSync(sess.userDataDir, { recursive: true, force: true });
    } catch {
      // ignore Windows transient lock on temp profile dir
    }
  }

  closeSessionSync(runId: string): void {
    const sess = this.sessions.get(runId);
    if (!sess) return;
    this.sessions.delete(runId);
    this.closeDirectSession(sess);
  }

  async closeSession(runId: string): Promise<void> {
    this.closeSessionSync(runId);
  }

  closeAll(): void {
    for (const runId of Array.from(this.sessions.keys())) {
      this.closeSessionSync(runId);
    }
  }

  hasHealthySession(runId: string): boolean {
    const existing = this.sessions.get(runId);
    return Boolean(existing && this.isSessionHealthy(existing));
  }

  getActiveSessionCount(): number {
    return this.sessions.size;
  }
}

export const runBrowserSessionManager = new RunBrowserSessionManager();

const COLLECT_DOM_AND_REFS_EXPR = `
(async () => {
  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
    }
  } catch (_) {}
  await new Promise((r) => setTimeout(r, 260));
  for (let f = 0; f < 2; f++) {
    await new Promise((r) => requestAnimationFrame(() => r()));
  }

  const root = document.getElementById('root') || document.getElementById('app') || document.body;
  const rootRect = root ? root.getBoundingClientRect() : { height: 0 };
  const rootHeight = Math.round(Math.max(rootRect.height || 0, document.body ? document.body.scrollHeight : 0));
  const textLength = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim().length;
  const allCanvasEls = Array.from(document.querySelectorAll('canvas'));
  const canvases = allCanvasEls.slice(0, 8).map((c) => {
    const r = c.getBoundingClientRect();
    return {
      width: c.width || 0,
      height: c.height || 0,
      rectW: Math.round(r.width),
      rectH: Math.round(r.height),
      connected: Boolean(c.isConnected),
    };
  });
  const visibleCanvases = canvases.filter((c) => c.rectW >= 40 && c.rectH >= 40);
  const isEmptyRoot = rootHeight < 40 || (textLength === 0 && visibleCanvases.length === 0);
  const horizontalOverflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));

  const brokenImages = [];
  for (const img of Array.from(document.querySelectorAll('img'))) {
    const src = img.getAttribute('src') || '';
    if (!img.complete || img.naturalWidth === 0) {
      brokenImages.push({ src: src.slice(0, 160), alt: (img.getAttribute('alt') || '').slice(0, 60) });
    }
  }

  // 构建紧凑可交互元素树（@e1/@e2 引用表），并写入 data-snap-ref 供后续步骤精确操作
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

  const loadedFontSet = new Set();
  try {
    if (document.fonts) {
      for (const f of document.fonts) {
        if (f && f.status === 'loaded') {
          const name = String(f.family || '').replace(/^["']+|["']+$/g, '').trim();
          if (name) loadedFontSet.add(name);
          if (loadedFontSet.size >= 12) break;
        }
      }
    }
  } catch (_) {}
  const loadedFontFamilies = Array.from(loadedFontSet).slice(0, 12);

  const computedBodyFont = document.body
    ? String(getComputedStyle(document.body).fontFamily || '').slice(0, 120)
    : '';

  let computedHeadingFont = '';
  for (const h of Array.from(document.querySelectorAll('h1, h2'))) {
    const cs = getComputedStyle(h);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) continue;
    const r = h.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    computedHeadingFont = String(cs.fontFamily || '').slice(0, 120);
    break;
  }

  const isVisibleBorderColor = (c) => {
    if (!c || c === 'transparent') return false;
    if (/rgba\\([^)]*,\\s*0(?:\\.0+)?\\s*\\)$/i.test(c)) return false;
    if (/\\/\\s*0(?:\\.0+)?\\s*\\)$/.test(c)) return false;
    return true;
  };

  let cardCount = 0;
  const cardRadiusCounts = new Map();
  const cardCandidates = Array.from(
    document.querySelectorAll('[class*="rounded"][class*="border"], article, [data-slot="card"]'),
  ).slice(0, 120);
  for (const el of cardCandidates) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 180 || r.height < 90) continue;
    cardCount += 1;
    const hasVisibleBorder =
      parseFloat(cs.borderTopWidth || '0') >= 1 &&
      parseFloat(cs.borderRightWidth || '0') >= 1 &&
      parseFloat(cs.borderBottomWidth || '0') >= 1 &&
      parseFloat(cs.borderLeftWidth || '0') >= 1 &&
      cs.borderTopStyle !== 'none' &&
      cs.borderTopStyle !== 'hidden' &&
      isVisibleBorderColor(cs.borderTopColor);
    const rtl = Math.round(parseFloat(cs.borderTopLeftRadius || '0'));
    const rtr = Math.round(parseFloat(cs.borderTopRightRadius || '0'));
    const rbr = Math.round(parseFloat(cs.borderBottomRightRadius || '0'));
    const rbl = Math.round(parseFloat(cs.borderBottomLeftRadius || '0'));
    if (hasVisibleBorder && rtl > 0 && rtl === rtr && rtl === rbr && rtl === rbl) {
      cardRadiusCounts.set(rtl, (cardRadiusCounts.get(rtl) || 0) + 1);
    }
  }
  let maxIdenticalRadiusCards = 0;
  for (const cnt of cardRadiusCounts.values()) {
    if (cnt > maxIdenticalRadiusCards) maxIdenticalRadiusCards = cnt;
  }
  const borderedCardRatio =
    cardCount > 0 ? Math.round((maxIdenticalRadiusCards / cardCount) * 100) / 100 : 0;

  let largeEmojiCount = 0;
  try {
    const hasEmojiRe = /[\\p{Extended_Pictographic}\\p{Regional_Indicator}]/u;
    const emojiOnlyRe = /^(?:[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\p{Emoji_Modifier}]|\\uFE0F|\\uFE0E|\\u200D|\\s)+$/u;
    const allEls = document.body ? Array.from(document.body.querySelectorAll('*')).slice(0, 1200) : [];
    for (const el of allEls) {
      if (el.children && el.children.length > 0) continue;
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'SVG' || tag === 'PATH') continue;
      const rawText = (el.textContent || '').trim();
      if (!rawText || rawText.length > 16) continue;
      const chars = Array.from(rawText);
      if (chars.length === 0 || chars.length > 4) continue;
      if (!hasEmojiRe.test(rawText) || !emojiOnlyRe.test(rawText)) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) continue;
      if (parseFloat(cs.fontSize || '0') < 24) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      largeEmojiCount += 1;
    }
  } catch (_) {}

  const pageHeightRatio = Math.round((rootHeight / Math.max(1, window.innerHeight)) * 10) / 10;
  const designHealthSignals = {
    cardCount,
    borderedCardRatio,
    largeEmojiCount,
    pageHeightRatio,
  };

  return {
    url: location.href,
    rootHeight,
    isEmptyRoot,
    textLength,
    horizontalOverflowPx,
    canvasCount: visibleCanvases.length,
    canvases,
    brokenImages: brokenImages.slice(0, 10),
    interactiveRefs,
    loadedFontFamilies,
    computedBodyFont,
    computedHeadingFont,
    designHealthSignals,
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

async function capturePageScreenshot(
  cdp: LiveCdpSession,
  pageSessionId: string,
): Promise<{ base64: string; mimeType: string }> {
  // JPEG 85 兼顾画面清晰度与多模态 Token 体积（通常 60~140KB），全厂商模型原生兼容
  const shot = await cdp.send<{ data?: string }>(
    'Page.captureScreenshot',
    { format: 'jpeg', quality: 85, fromSurface: true },
    pageSessionId,
    8000,
  );
  return { base64: shot.data ?? '', mimeType: 'image/jpeg' };
}

async function waitForPageReady(
  cdp: LiveCdpSession,
  pageSessionId: string,
  maxMs = 12_000,
): Promise<void> {
  const readyDeadline = Date.now() + maxMs;
  while (Date.now() < readyDeadline) {
    const ready = await cdp
      .evaluate<boolean>(
        `Boolean((document.getElementById('root')?.childElementCount || 0) > 0 || (document.getElementById('app')?.childElementCount || 0) > 0 || document.querySelector('canvas') || ((document.body?.innerText || '').trim().length > 10))`,
        pageSessionId,
        2000,
      )
      .catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 180));
  }
}

async function setSessionViewport(
  sess: ManagedRunBrowserSession,
  width: number,
  height: number,
  mobile: boolean,
): Promise<void> {
  const w = Math.max(320, Math.min(1920, Math.round(width)));
  const h = Math.max(320, Math.min(1600, Math.round(height)));
  await sess.cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: w, height: h, deviceScaleFactor: 1, mobile },
    sess.pageSessionId,
  );
  sess.viewport = { width: w, height: h, mobile };
}

async function collectViewportSnapshot(
  sess: ManagedRunBrowserSession,
  viewportName: 'desktop' | 'tablet' | 'mobile' | 'custom',
  runAxe: boolean,
  captureShot: boolean,
): Promise<LiveViewportInspection> {
  const dom = await sess.cdp.evaluate<{
    url: string;
    rootHeight: number;
    isEmptyRoot: boolean;
    textLength: number;
    horizontalOverflowPx: number;
    canvasCount: number;
    canvases: BrowserCanvasTelemetry[];
    brokenImages: Array<{ src: string; alt: string }>;
    interactiveRefs: BrowserInteractiveRef[];
    loadedFontFamilies: string[];
    computedBodyFont: string;
    computedHeadingFont: string;
    designHealthSignals: LiveDesignHealthSignals;
  }>(COLLECT_DOM_AND_REFS_EXPR, sess.pageSessionId, 10_000);

  let axeViolations: CriticAxeViolation[] = [];
  if (runAxe) {
    const axeSource = loadAxeSource();
    if (axeSource) {
      try {
        await sess.cdp.evaluate(axeSource, sess.pageSessionId, 5000);
        const rawAxe = await sess.cdp.evaluate<CriticAxeViolation[]>(
          AXE_EXPR,
          sess.pageSessionId,
          6000,
        );
        if (Array.isArray(rawAxe)) axeViolations = rawAxe;
      } catch {
        // ignore axe injection failures on restricted pages
      }
    }
  }

  const shot = captureShot
    ? await capturePageScreenshot(sess.cdp, sess.pageSessionId)
    : { base64: '', mimeType: 'image/jpeg' };

  return {
    viewport: viewportName,
    width: sess.viewport.width,
    height: sess.viewport.height,
    url: dom.url,
    rootHeight: dom.rootHeight,
    isEmptyRoot: dom.isEmptyRoot,
    textLength: dom.textLength,
    horizontalOverflowPx: dom.horizontalOverflowPx,
    canvasCount: dom.canvasCount,
    canvases: dom.canvases ?? [],
    brokenImages: dom.brokenImages,
    consoleLogs: [...sess.consoleLogs],
    consoleErrors: [...sess.consoleErrors],
    consoleWarnings: [...sess.consoleWarnings],
    networkErrors: [...sess.networkErrors],
    axeViolations,
    interactiveRefs: dom.interactiveRefs,
    screenshotBase64: shot.base64,
    screenshotMimeType: shot.mimeType,
    loadedFontFamilies: Array.isArray(dom.loadedFontFamilies) ? dom.loadedFontFamilies : [],
    computedBodyFont: typeof dom.computedBodyFont === 'string' ? dom.computedBodyFont : '',
    computedHeadingFont: typeof dom.computedHeadingFont === 'string' ? dom.computedHeadingFont : '',
    designHealthSignals: dom.designHealthSignals,
  };
}

function truncateEvalValue(val: unknown): unknown {
  if (val === undefined) return null;
  try {
    const serialized = JSON.stringify(val);
    if (serialized && serialized.length > 4000) {
      return `${serialized.slice(0, 4000)}...(已截断，原长 ${serialized.length} 字符)`;
    }
    return val;
  } catch {
    return String(val).slice(0, 4000);
  }
}

async function dispatchRealCdpDrag(
  cdp: LiveCdpSession,
  pageSessionId: string,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  steps = 8,
): Promise<void> {
  const n = Math.max(2, Math.min(20, Math.round(steps)));
  await cdp.send(
    'Input.dispatchMouseEvent',
    { type: 'mouseMoved', x: fromX, y: fromY, button: 'none', buttons: 0 },
    pageSessionId,
  );
  await cdp.send(
    'Input.dispatchMouseEvent',
    { type: 'mousePressed', x: fromX, y: fromY, button: 'left', buttons: 1, clickCount: 1 },
    pageSessionId,
  );
  for (let i = 1; i <= n; i++) {
    const cx = fromX + ((toX - fromX) * i) / n;
    const cy = fromY + ((toY - fromY) * i) / n;
    await cdp.send(
      'Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: cx, y: cy, button: 'left', buttons: 1 },
      pageSessionId,
    );
    await new Promise((r) => setTimeout(r, 24));
  }
  await cdp.send(
    'Input.dispatchMouseEvent',
    { type: 'mouseReleased', x: toX, y: toY, button: 'left', buttons: 0, clickCount: 1 },
    pageSessionId,
  );
}

async function resolveElementCenter(
  cdp: LiveCdpSession,
  pageSessionId: string,
  act: BrowserInspectAction,
): Promise<{ x: number; y: number; desc: string } | null> {
  const expr = `
(() => {
  const act = ${JSON.stringify({ ref: act.ref, selector: act.selector, text: act.text, type: act.type })};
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
    if (act.type === 'drag') {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      return canvases.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      })[0] || null;
    }
    return null;
  };
  const el = findTarget();
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {
    x: Math.round(r.left + r.width * 0.5),
    y: Math.round(r.top + r.height * 0.5),
    desc: act.ref || act.text || act.selector || el.tagName.toLowerCase(),
  };
})()
`;
  return cdp.evaluate<{ x: number; y: number; desc: string } | null>(expr, pageSessionId, 5000);
}

async function runLiveActions(
  sess: ManagedRunBrowserSession,
  baseUrl: string,
  actions: BrowserInspectAction[],
  screenshotsOut: CapturedBrowserScreenshot[],
): Promise<{ logs: string[]; errors: string[]; evalResults: LiveBrowserEvalResult[] }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const evalResults: LiveBrowserEvalResult[] = [];
  const { cdp, pageSessionId } = sess;

  for (const act of actions.slice(0, 15)) {
    try {
      if (act.type === 'goto' && act.urlPath) {
        const target = act.urlPath.startsWith('http')
          ? act.urlPath
          : `${baseUrl.replace(/\/+$/, '')}${act.urlPath.startsWith('/') ? act.urlPath : `/${act.urlPath}`}`;
        await cdp.send('Page.navigate', { url: target }, pageSessionId);
        sess.hasNavigated = true;
        await waitForPageReady(cdp, pageSessionId, 6000);
        await cdp.evaluate(COLLECT_DOM_AND_REFS_EXPR, pageSessionId, 8000);
        logs.push(`goto ${target}`);
        continue;
      }

      if (act.type === 'reload') {
        sess.consoleErrors.length = 0;
        sess.consoleWarnings.length = 0;
        sess.networkErrors.length = 0;
        await cdp.send('Page.reload', { ignoreCache: true }, pageSessionId);
        await waitForPageReady(cdp, pageSessionId, 6000);
        await cdp.evaluate(COLLECT_DOM_AND_REFS_EXPR, pageSessionId, 8000);
        logs.push('reload (ignoreCache)');
        continue;
      }

      if (act.type === 'viewport') {
        const w = Number(act.width ?? 1280);
        const h = Number(act.height ?? 800);
        const mobile = typeof act.mobile === 'boolean' ? act.mobile : w <= 480;
        await setSessionViewport(sess, w, h, mobile);
        await new Promise((r) => setTimeout(r, 220));
        logs.push(`viewport ${sess.viewport.width}x${sess.viewport.height}${mobile ? ' (mobile)' : ''}`);
        continue;
      }

      if (act.type === 'snapshot') {
        await cdp.evaluate(COLLECT_DOM_AND_REFS_EXPR, pageSessionId, 8000);
        logs.push('snapshot refreshed');
        continue;
      }

      if (act.type === 'console') {
        logs.push(
          `console snapshot: errors=${sess.consoleErrors.length}, warnings=${sess.consoleWarnings.length}, networkErrors=${sess.networkErrors.length}`,
        );
        continue;
      }

      if (act.type === 'screenshot') {
        if (screenshotsOut.length < MAX_SCREENSHOTS_PER_CALL) {
          const shot = await capturePageScreenshot(cdp, pageSessionId);
          if (shot.base64) {
            const label =
              (act.label || '').trim().slice(0, 48) ||
              `step-shot-${screenshotsOut.length + 1}-${sess.viewport.width}x${sess.viewport.height}`;
            screenshotsOut.push({ label, mimeType: shot.mimeType, base64: shot.base64 });
            logs.push(`screenshot "${label}"`);
          }
        } else {
          logs.push('screenshot skipped (per-call cap reached)');
        }
        continue;
      }

      if (act.type === 'wait') {
        if (act.text && act.text.trim()) {
          const needle = act.text.trim();
          const deadline = Date.now() + Math.max(500, Math.min(6000, Number(act.ms ?? 3500)));
          let found = false;
          while (Date.now() < deadline) {
            found = await cdp
              .evaluate<boolean>(
                `Boolean((document.body?.innerText || '').includes(${JSON.stringify(needle)}))`,
                pageSessionId,
                2000,
              )
              .catch(() => false);
            if (found) break;
            await new Promise((r) => setTimeout(r, 180));
          }
          if (found) logs.push(`wait text "${needle}" matched`);
          else errors.push(`wait text "${needle}" timed out`);
        } else {
          const ms = Math.max(50, Math.min(4000, Number(act.ms ?? 350)));
          await new Promise((r) => setTimeout(r, ms));
          logs.push(`wait ${ms}ms`);
        }
        continue;
      }

      if (act.type === 'eval') {
        const expr = String(act.expression ?? '').trim();
        if (!expr) {
          errors.push('eval 缺少 expression');
          continue;
        }
        try {
          const rawVal = await cdp.evaluate<unknown>(expr, pageSessionId, 8000);
          const safeVal = truncateEvalValue(rawVal);
          evalResults.push({ expression: expr.slice(0, 160), ok: true, value: safeVal });
          logs.push(`eval ok (${expr.slice(0, 56)})`);
        } catch (evalErr) {
          const msg = evalErr instanceof Error ? evalErr.message.slice(0, 220) : String(evalErr);
          evalResults.push({ expression: expr.slice(0, 160), ok: false, error: msg });
          errors.push(`eval error: ${msg}`);
        }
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

      if (act.type === 'drag') {
        let fromX = typeof act.fromX === 'number' && Number.isFinite(act.fromX) ? act.fromX : null;
        let fromY = typeof act.fromY === 'number' && Number.isFinite(act.fromY) ? act.fromY : null;
        let desc = 'coords';
        if (fromX === null || fromY === null) {
          const center = await resolveElementCenter(cdp, pageSessionId, act);
          if (!center) {
            errors.push('drag target not found');
            continue;
          }
          fromX = center.x;
          fromY = center.y;
          desc = center.desc;
        }
        const toX =
          typeof act.toX === 'number' && Number.isFinite(act.toX)
            ? act.toX
            : fromX + Number(act.dx ?? 140);
        const toY =
          typeof act.toY === 'number' && Number.isFinite(act.toY)
            ? act.toY
            : fromY + Number(act.dy ?? -30);
        await dispatchRealCdpDrag(cdp, pageSessionId, fromX, fromY, toX, toY, act.steps ?? 8);
        await new Promise((r) => setTimeout(r, 220));
        logs.push(
          `drag ${desc} (${Math.round(fromX)},${Math.round(fromY)})->(${Math.round(toX)},${Math.round(toY)})`,
        );
        continue;
      }

      if (
        act.type === 'click' &&
        typeof act.x === 'number' &&
        Number.isFinite(act.x) &&
        typeof act.y === 'number' &&
        Number.isFinite(act.y)
      ) {
        await cdp.send(
          'Input.dispatchMouseEvent',
          { type: 'mousePressed', x: act.x, y: act.y, button: 'left', buttons: 1, clickCount: 1 },
          pageSessionId,
        );
        await cdp.send(
          'Input.dispatchMouseEvent',
          { type: 'mouseReleased', x: act.x, y: act.y, button: 'left', buttons: 0, clickCount: 1 },
          pageSessionId,
        );
        await new Promise((r) => setTimeout(r, 160));
        logs.push(`click (${Math.round(act.x)},${Math.round(act.y)})`);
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
  return { ok: false, msg: 'unsupported action ' + act.type };
})()
`;
      const res = await cdp.evaluate<{ ok: boolean; msg: string }>(expr, pageSessionId, 6000);
      await new Promise((r) => setTimeout(r, 180));
      if (res.ok) logs.push(res.msg);
      else errors.push(res.msg);
    } catch (err) {
      errors.push(`${act.type}: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`);
    }
  }

  return { logs, errors, evalResults };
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
  const desktopMime = params.desktop.screenshotMimeType || 'image/jpeg';
  if (params.desktop.screenshotBase64) {
    images.push({
      id: 'live-desktop-hero',
      name: `desktop-hero-${params.desktop.width}x${params.desktop.height}.jpg`,
      mimeType: desktopMime,
      base64: params.desktop.screenshotBase64,
    });
  }
  if (params.desktop.midPageScreenshotBase64) {
    images.push({
      id: 'live-desktop-mid',
      name: `desktop-mid-${params.desktop.width}x${params.desktop.height}.jpg`,
      mimeType: desktopMime,
      base64: params.desktop.midPageScreenshotBase64,
    });
  }
  if (params.desktop.bottomPageScreenshotBase64) {
    images.push({
      id: 'live-desktop-bottom',
      name: `desktop-bottom-${params.desktop.width}x${params.desktop.height}.jpg`,
      mimeType: desktopMime,
      base64: params.desktop.bottomPageScreenshotBase64,
    });
  }
  if (params.mobile?.screenshotBase64 && images.length < 4) {
    images.push({
      id: 'live-mobile',
      name: `mobile-${params.mobile.width}x${params.mobile.height}.jpg`,
      mimeType: params.mobile.screenshotMimeType || 'image/jpeg',
      base64: params.mobile.screenshotBase64,
    });
  }
  // 无中段/底段滚动截屏时回退附带平板端截图，确保最多 4 张高价值视角
  if (
    !params.desktop.midPageScreenshotBase64 &&
    !params.desktop.bottomPageScreenshotBase64 &&
    params.tablet?.screenshotBase64 &&
    images.length < 4
  ) {
    images.push({
      id: 'live-tablet',
      name: `tablet-${params.tablet.width}x${params.tablet.height}.jpg`,
      mimeType: params.tablet.screenshotMimeType || 'image/jpeg',
      base64: params.tablet.screenshotBase64,
    });
  }
  if (images.length === 0) return null;

  const systemPrompt = buildAestheticVisionCritiquePrompt();

  const userContent = [
    params.userPrompt ? `【用户需求】${params.userPrompt.slice(0, 600)}` : '',
    `【本次提交截图清单】${images.map((img) => img.name).join('、')}`,
    `【确定性浏览器与设计健康检查事实】${JSON.stringify({
      p0Issues: params.p0Issues,
      desktop: {
        viewport: `${params.desktop.width}x${params.desktop.height}`,
        rootHeight: params.desktop.rootHeight,
        overflowPx: params.desktop.horizontalOverflowPx,
        brokenImages: params.desktop.brokenImages.length,
        loadedFontFamilies: params.desktop.loadedFontFamilies ?? [],
        computedHeadingFont: params.desktop.computedHeadingFont ?? '',
        computedBodyFont: params.desktop.computedBodyFont ?? '',
        designHealthSignals: params.desktop.designHealthSignals ?? null,
        axeViolations: params.desktop.axeViolations,
        consoleErrors: params.desktop.consoleErrors.slice(0, 4),
        networkErrors: params.desktop.networkErrors.slice(0, 4),
      },
      mobile: params.mobile
        ? {
            viewport: `${params.mobile.width}x${params.mobile.height}`,
            rootHeight: params.mobile.rootHeight,
            overflowPx: params.mobile.horizontalOverflowPx,
            brokenImages: params.mobile.brokenImages.length,
            axeViolations: params.mobile.axeViolations,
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

function collectViewportP0Issues(
  viewports: Array<LiveViewportInspection | null>,
  actionErrors: string[],
): string[] {
  const p0Issues: string[] = [];
  for (const vp of viewports) {
    if (!vp) continue;
    const label =
      vp.viewport === 'desktop'
        ? `桌面端(${vp.width}×${vp.height})`
        : vp.viewport === 'tablet'
          ? `平板端(${vp.width}×${vp.height})`
          : vp.viewport === 'mobile'
            ? `移动端(${vp.width}×${vp.height})`
            : `当前视口(${vp.width}×${vp.height})`;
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
    const overflowLimit = vp.width >= 900 ? 4 : 8;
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
    p0Issues.push(`交互或脚本排查错误：${actionErrors[0]}`);
  }
  return p0Issues;
}

/**
 * 通用实时浏览器自检与有状态调试引擎：
 * - 传入 `runId` 时在同一任务生命周期内复用单个无头 Chrome + CDP 会话（免重复冷启，保持页面状态）；
 * - 支持 `mode: 'audit'`（完整桌面/平板/手机三视口体检）与 `mode: 'step'`（在当前页面状态连续执行 eval/click/drag/viewport/screenshot/reload/console）；
 * - 返回高清晰度 JPEG 截图列表，供主编码模型直接多模态阅图自检（纯文本模型自动降级走旁路视觉评审）。
 */
export async function inspectLivePreviewUrl(params: {
  baseUrl: string;
  runId?: string | null;
  mode?: 'audit' | 'step';
  urlPath?: string;
  includeTablet?: boolean;
  includeMobile?: boolean;
  captureFinalScreenshot?: boolean;
  actions?: BrowserInspectAction[];
  visionTarget?: RenderCriticVisionTarget | null;
  skipExternalVisionWhenDirect?: boolean;
  userPrompt?: string;
  chromePath?: string;
  signal?: AbortSignal;
  /** 仅用于测试注入宿主机可用内存读数（MB） */
  getFreeMemoryMb?: () => number;
}): Promise<LiveBrowserInspectResult> {
  const startedAt = Date.now();
  const mode: 'audit' | 'step' = params.mode === 'step' ? 'step' : 'audit';
  const persistentRunId = params.runId?.trim() || null;

  const makeSkippedResult = (skipReason: string): LiveBrowserInspectResult => ({
    passed: true,
    skipped: true,
    skipReason,
    mode,
    reusedSession: false,
    baseUrl: params.baseUrl,
    desktop: null,
    tablet: null,
    mobile: null,
    current: null,
    actionLogs: [],
    actionErrors: [],
    evalResults: [],
    screenshots: [],
    p0Issues: [],
    vision: null,
    durationMs: Date.now() - startedAt,
  });

  // 1. 统一检查视觉检查总开关与低内存门禁（启动 Chrome 前先判定，避免触发 OOM / Swap 抖动）
  const precheck = checkBrowserInspectPreconditions({
    getFreeMb: params.getFreeMemoryMb,
  });
  if (!precheck.ok) {
    console.warn(`[liveBrowserInspector] ${precheck.message}`);
    return makeSkippedResult(precheck.skipReason);
  }

  const chromePath = findHeadlessChromePath(params.chromePath);
  if (!chromePath) {
    return makeSkippedResult('NO_BROWSER_AVAILABLE');
  }

  // 2. 申请全局共享并发信号量（遵守 SNAPBUILD_INSPECT_MAX_CONCURRENCY）
  let releaseSlot: (() => void) | null = null;
  try {
    releaseSlot = await acquireBrowserInspectSlot(params.signal);
  } catch (err) {
    return makeSkippedResult(err instanceof Error ? err.message : 'ABORTED_WAITING_BROWSER_SLOT');
  }

  // 排队拿到槽位后若将启动新 Chrome，再次复核可用内存（防止等待期间内存下降）
  const willReuseExisting = Boolean(
    persistentRunId && runBrowserSessionManager.hasHealthySession(persistentRunId),
  );
  if (!willReuseExisting) {
    const postWaitCheck = checkBrowserInspectPreconditions({
      getFreeMb: params.getFreeMemoryMb,
    });
    if (!postWaitCheck.ok) {
      releaseSlot();
      console.warn(`[liveBrowserInspector] ${postWaitCheck.message}`);
      return makeSkippedResult(postWaitCheck.skipReason);
    }
  }

  let sess: ManagedRunBrowserSession | null = null;
  let reusedSession = false;
  let timedOut = false;
  const totalTimeoutMs = precheck.config.inspectTimeoutMs;

  const killActiveChromeOnInterrupt = () => {
    if (persistentRunId) {
      runBrowserSessionManager.closeSessionSync(persistentRunId);
    } else if (sess) {
      runBrowserSessionManager.closeDirectSession(sess);
      sess = null;
    }
  };

  const totalTimer = setTimeout(() => {
    timedOut = true;
    killActiveChromeOnInterrupt();
  }, totalTimeoutMs);

  const onAbort = () => {
    killActiveChromeOnInterrupt();
  };
  params.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    if (persistentRunId) {
      const acquired = await runBrowserSessionManager.getOrCreate(persistentRunId, chromePath);
      sess = acquired.session;
      reusedSession = acquired.reused;
    } else {
      sess = await runBrowserSessionManager.createEphemeral(chromePath);
    }

    const screenshots: CapturedBrowserScreenshot[] = [];
    const targetPath = params.urlPath?.trim() || '';
    const resolvedUrl = `${params.baseUrl.replace(/\/+$/, '')}${
      targetPath ? (targetPath.startsWith('/') ? targetPath : `/${targetPath}`) : '/'
    }`;

    if (mode === 'step') {
      const isColdFirstLoad = !sess.hasNavigated;
      if (isColdFirstLoad || Boolean(targetPath)) {
        sess.consoleErrors.length = 0;
        sess.consoleWarnings.length = 0;
        sess.networkErrors.length = 0;
        await setSessionViewport(sess, sess.viewport.width, sess.viewport.height, sess.viewport.mobile);
        await sess.cdp.send('Page.navigate', { url: resolvedUrl }, sess.pageSessionId, 20_000);
        sess.hasNavigated = true;
        await waitForPageReady(sess.cdp, sess.pageSessionId, isColdFirstLoad ? 22_000 : 10_000);
        await sess.cdp.evaluate(COLLECT_DOM_AND_REFS_EXPR, sess.pageSessionId, 8000);
      }

      const beforeErrs = sess.consoleErrors.length;
      const beforeNet = sess.networkErrors.length;
      const actRes =
        params.actions && params.actions.length > 0
          ? await runLiveActions(sess, params.baseUrl, params.actions, screenshots)
          : { logs: [], errors: [], evalResults: [] };

      const actionErrors = [
        ...actRes.errors,
        ...sess.consoleErrors.slice(beforeErrs).map((e) => `console.error: ${e}`),
        ...sess.networkErrors.slice(beforeNet).map((n) => `network ${n.status}: ${n.url}`),
      ];

      const shouldCaptureFinal =
        params.captureFinalScreenshot !== false && screenshots.length < MAX_SCREENSHOTS_PER_CALL;
      const current = await collectViewportSnapshot(sess, 'custom', false, shouldCaptureFinal);
      if (shouldCaptureFinal && current.screenshotBase64 && screenshots.length === 0) {
        screenshots.push({
          label: `current-${current.width}x${current.height}`,
          mimeType: current.screenshotMimeType,
          base64: current.screenshotBase64,
        });
      }

      const p0Issues = collectViewportP0Issues([current], actionErrors);
      const passed = p0Issues.length === 0;

      return {
        passed,
        skipped: false,
        mode: 'step',
        reusedSession,
        baseUrl: params.baseUrl,
        desktop: null,
        tablet: null,
        mobile: null,
        current,
        actionLogs: actRes.logs,
        actionErrors,
        evalResults: actRes.evalResults,
        screenshots,
        p0Issues,
        vision: null,
        durationMs: Date.now() - startedAt,
      };
    }

    // 完整多视口体检模式（mode: 'audit'）
    const navigateAndInspect = async (
      viewport: 'desktop' | 'tablet' | 'mobile',
      width: number,
      height: number,
      runAxe: boolean,
    ): Promise<LiveViewportInspection> => {
      const isColdFirstLoad = !sess!.hasNavigated;
      sess!.consoleErrors.length = 0;
      sess!.consoleWarnings.length = 0;
      sess!.networkErrors.length = 0;
      await setSessionViewport(sess!, width, height, viewport === 'mobile');
      await sess!.cdp.send('Page.navigate', { url: resolvedUrl }, sess!.pageSessionId, 20_000);
      sess!.hasNavigated = true;
      // 首次冷启访问 Vite Dev Server 时需预留 optimizeDeps + Tailwind JIT 首次编译窗口（热服务 200ms 内即返回）
      await waitForPageReady(sess!.cdp, sess!.pageSessionId, isColdFirstLoad ? 22_000 : 10_000);
      let snap = await collectViewportSnapshot(sess!, viewport, runAxe, true);
      // 兜底：若首次冷启正好撞上 Vite optimizeDeps 完成后的 full-reload，短暂等待后复采一次避免误报白屏
      if (
        isColdFirstLoad &&
        snap.isEmptyRoot &&
        snap.consoleErrors.length === 0 &&
        snap.networkErrors.length === 0
      ) {
        await waitForPageReady(sess!.cdp, sess!.pageSessionId, 6000);
        snap = await collectViewportSnapshot(sess!, viewport, runAxe, true);
      }
      return snap;
    };

    const desktop = await navigateAndInspect('desktop', 1280, 800, true);
    if (desktop.screenshotBase64) {
      screenshots.push({
        label: `desktop-hero-${desktop.width}x${desktop.height}`,
        mimeType: desktop.screenshotMimeType,
        base64: desktop.screenshotBase64,
      });
    }

    let actionLogs: string[] = [];
    let actionErrors: string[] = [];
    let evalResults: LiveBrowserEvalResult[] = [];
    if (params.actions && params.actions.length > 0) {
      const beforeErrs = sess.consoleErrors.length;
      const beforeNet = sess.networkErrors.length;
      const actRes = await runLiveActions(sess, params.baseUrl, params.actions, screenshots);
      actionLogs = actRes.logs;
      evalResults = actRes.evalResults;
      actionErrors = [
        ...actRes.errors,
        ...sess.consoleErrors.slice(beforeErrs).map((e) => `console.error: ${e}`),
        ...sess.networkErrors.slice(beforeNet).map((n) => `network ${n.status}: ${n.url}`),
      ];
      // 交互后刷新桌面端引用树与最新画面（仅当动作未显式把视口切走时）
      const afterShot = await capturePageScreenshot(sess.cdp, sess.pageSessionId);
      if (afterShot.base64) {
        desktop.screenshotBase64 = afterShot.base64;
        desktop.screenshotMimeType = afterShot.mimeType;
        if (screenshots.length < MAX_SCREENSHOTS_PER_CALL) {
          screenshots.push({
            label: `desktop-after-actions`,
            mimeType: afterShot.mimeType,
            base64: afterShot.base64,
          });
        } else {
          screenshots[0] = {
            label: `desktop-hero-${desktop.width}x${desktop.height}-after`,
            mimeType: afterShot.mimeType,
            base64: afterShot.base64,
          };
        }
      }
    }

    // 长页面桌面端多段滚动巡检（中段 45% + 底段/页脚 92%），让首屏之外的空洞、破图与动画未触发无处遁形
    if (desktop.rootHeight > desktop.height + 280) {
      const maxScroll = Math.max(0, desktop.rootHeight - desktop.height);
      try {
        const midY = Math.round(maxScroll * 0.45);
        await sess.cdp.evaluate(
          `window.scrollTo({ top: ${midY}, behavior: 'instant' });`,
          sess.pageSessionId,
          3000,
        );
        await new Promise((r) => setTimeout(r, 260));
        const midShot = await capturePageScreenshot(sess.cdp, sess.pageSessionId);
        if (midShot.base64) {
          desktop.midPageScreenshotBase64 = midShot.base64;
          if (screenshots.length < MAX_SCREENSHOTS_PER_CALL) {
            screenshots.push({
              label: `desktop-mid-${desktop.width}x${desktop.height}`,
              mimeType: midShot.mimeType,
              base64: midShot.base64,
            });
          }
        }

        if (maxScroll > desktop.height * 0.75) {
          const bottomY = Math.round(maxScroll * 0.92);
          await sess.cdp.evaluate(
            `window.scrollTo({ top: ${bottomY}, behavior: 'instant' });`,
            sess.pageSessionId,
            3000,
          );
          await new Promise((r) => setTimeout(r, 260));
          const bottomShot = await capturePageScreenshot(sess.cdp, sess.pageSessionId);
          if (bottomShot.base64) {
            desktop.bottomPageScreenshotBase64 = bottomShot.base64;
            if (screenshots.length < MAX_SCREENSHOTS_PER_CALL) {
              screenshots.push({
                label: `desktop-bottom-${desktop.width}x${desktop.height}`,
                mimeType: bottomShot.mimeType,
                base64: bottomShot.base64,
              });
            }
          }
        }
      } catch {
        // 中段/底段滚动截屏偶发失败不阻断主审计链路
      } finally {
        await sess.cdp
          .evaluate(`window.scrollTo({ top: 0, behavior: 'instant' });`, sess.pageSessionId, 3000)
          .catch(() => {});
      }
    }

    const tablet =
      params.includeTablet !== false
        ? await navigateAndInspect('tablet', 768, 1024, false)
        : null;
    const mobile =
      params.includeMobile !== false
        ? await navigateAndInspect('mobile', 390, 844, true)
        : null;

    // 移动端截屏必保：若 5 个槽位已满，优先腾出 tablet 或非 hero/mid/bottom 附加截图再塞入 mobile
    if (mobile?.screenshotBase64) {
      const mobileShot: CapturedBrowserScreenshot = {
        label: `mobile-${mobile.width}x${mobile.height}`,
        mimeType: mobile.screenshotMimeType,
        base64: mobile.screenshotBase64,
      };
      if (screenshots.length < MAX_SCREENSHOTS_PER_CALL) {
        screenshots.push(mobileShot);
      } else {
        const tabletIdx = screenshots.findIndex((s) => s.label.startsWith('tablet-'));
        if (tabletIdx >= 0) {
          screenshots.splice(tabletIdx, 1);
        } else {
          const extraIdx = [...screenshots]
            .reverse()
            .findIndex(
              (s) =>
                !s.label.startsWith('desktop-hero-') &&
                !s.label.startsWith('desktop-mid-') &&
                !s.label.startsWith('desktop-bottom-'),
            );
          if (extraIdx >= 0) {
            screenshots.splice(screenshots.length - 1 - extraIdx, 1);
          } else {
            screenshots.pop();
          }
        }
        screenshots.push(mobileShot);
      }
    }
    if (tablet?.screenshotBase64 && screenshots.length < MAX_SCREENSHOTS_PER_CALL) {
      screenshots.push({
        label: `tablet-${tablet.width}x${tablet.height}`,
        mimeType: tablet.screenshotMimeType,
        base64: tablet.screenshotBase64,
      });
    }

    // 审计结束后把持久化会话恢复到桌面视口，方便主模型下一步直接用 mode='step' 交互排查
    if (persistentRunId && (tablet || mobile)) {
      await setSessionViewport(sess, 1280, 800, false).catch(() => {});
      await sess.cdp.send('Page.navigate', { url: resolvedUrl }, sess.pageSessionId).catch(() => {});
      await waitForPageReady(sess.cdp, sess.pageSessionId, 4000).catch(() => {});
      await sess.cdp.evaluate(COLLECT_DOM_AND_REFS_EXPR, sess.pageSessionId, 6000).catch(() => {});
    }

    const p0Issues = collectViewportP0Issues([desktop, tablet, mobile], actionErrors);

    // 主编码模型原生支持视觉时直接把截图交回主模型自己看，仅在主模型无视觉能力且配置了旁路视觉模型时才调用旁路评审
    let vision: CriticVisionAssessment | null = null;
    if (
      params.visionTarget &&
      !params.skipExternalVisionWhenDirect &&
      !params.signal?.aborted
    ) {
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

    const passed =
      p0Issues.length === 0 && (vision === null || vision.score >= AESTHETIC_VISION_PASS_THRESHOLD);

    return {
      passed,
      skipped: false,
      mode: 'audit',
      reusedSession,
      baseUrl: params.baseUrl,
      desktop,
      tablet,
      mobile,
      current: desktop,
      actionLogs,
      actionErrors,
      evalResults,
      screenshots,
      p0Issues,
      vision,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    // 若持久化浏览器出现断连/崩溃/超时，立刻清理进程树，避免僵尸会话或孤儿进程残留
    if (persistentRunId) {
      runBrowserSessionManager.closeSessionSync(persistentRunId);
    }
    const errText = timedOut
      ? `浏览器实机检查超过 ${Math.round(totalTimeoutMs / 1000)}s 总超时限制，已强制回收 Chrome 进程树`
      : err instanceof Error
        ? err.message.slice(0, 180)
        : String(err);
    return {
      passed: false,
      skipped: false,
      skipReason: timedOut ? 'INSPECT_TIMEOUT' : errText,
      mode,
      reusedSession,
      baseUrl: params.baseUrl,
      desktop: null,
      tablet: null,
      mobile: null,
      current: null,
      actionLogs: [],
      actionErrors: [errText],
      evalResults: [],
      screenshots: [],
      p0Issues: [`浏览器实机检查异常：${errText}`],
      vision: null,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(totalTimer);
    params.signal?.removeEventListener('abort', onAbort);
    if (!persistentRunId && sess) {
      runBrowserSessionManager.closeDirectSession(sess);
    }
    releaseSlot?.();
  }
}
