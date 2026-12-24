import { useEffect, useRef, useState } from 'react';
import type { PublicShowcaseItem } from '@snapbuild/shared';
import { useThemeStore } from '../../stores/useThemeStore';
import { cn } from '../../lib/cn';
import { compileSandboxHtml } from '../preview/sandboxCompiler';
import {
  acquireExploreThumbnailSlot,
  loadExploreShareForThumbnail,
} from './exploreThumbnailCache';

const THUMB_WIDTH = 1280;
const THUMB_HEIGHT = 800;
const READY_TIMEOUT_MS = 20000;
const UNMOUNT_GRACE_MS = 1200;

/** 已编译 srcdoc 缓存（slug + theme），避免滚动往返重复编译。 */
const MAX_COMPILED = 60;
interface CompiledThumb {
  srcdoc: string;
  token: string;
}
const compiledCache = new Map<string, CompiledThumb>();

function getCompiled(key: string): CompiledThumb | undefined {
  const hit = compiledCache.get(key);
  if (hit !== undefined) {
    compiledCache.delete(key);
    compiledCache.set(key, hit);
  }
  return hit;
}

function putCompiled(key: string, value: CompiledThumb): void {
  compiledCache.delete(key);
  compiledCache.set(key, value);
  while (compiledCache.size > MAX_COMPILED) {
    const oldest = compiledCache.keys().next().value;
    if (oldest === undefined) break;
    compiledCache.delete(oldest);
  }
}

function createThumbnailToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'explore-thumb-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
}

/**
 * 作品广场卡片实时缩略图：
 * - IntersectionObserver 视口懒加载（rootMargin 160px），远离视口后卸载 iframe 控制内存；
 * - 通过并发队列（最多 2 个）拉取（不计浏览量）并按与预览抽屉相同的 compileSandboxHtml 管线编译；
 * - 以 1280×800 渲染并按容器宽度等比缩放；
 * - 就绪后淡入；失败 / 超时静默保留底层骨架，不展示错误。
 */
export function ExploreLiveThumbnail({ item }: { item: PublicShowcaseItem }) {
  const theme = useThemeStore((s) => s.theme);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const tokenRef = useRef<string>('');
  const releaseSlotRef = useRef<(() => void) | null>(null);

  const [nearViewport, setNearViewport] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [srcdoc, setSrcdoc] = useState('');
  const [ready, setReady] = useState(false);
  const [scale, setScale] = useState(0);

  // 视口检测
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setNearViewport(entry.isIntersecting);
      },
      { rootMargin: '160px 0px', threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 进入视口立即挂载；离开视口延迟卸载（避免快速来回滚动抖动）
  useEffect(() => {
    if (nearViewport) {
      setMounted(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setMounted(false);
      setSrcdoc('');
      setReady(false);
    }, UNMOUNT_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [nearViewport]);

  // 容器宽度 -> 缩放比例
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setScale(w / THUMB_WIDTH);
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const staticUrl = item.staticPreviewUrl || null;

  // 拉取 + 编译（优先直出 Vite 真实静态构建产物；旧版无静态产物时受并发队列约束走离线编译）
  useEffect(() => {
    if (!mounted) return;
    if (staticUrl) {
      setSrcdoc('');
      setReady(false);
      return;
    }
    let cancelled = false;
    let released = false;
    let releaseRequested = false;
    let release: (() => void) | null = null;
    let holdTimer = 0;
    const releaseSlot = () => {
      releaseRequested = true;
      // 名额尚未到手时只做标记，到手后再释放，避免并发名额泄漏
      if (released || !release) return;
      released = true;
      if (holdTimer) window.clearTimeout(holdTimer);
      release?.();
      release = null;
    };
    releaseSlotRef.current = releaseSlot;

    const cacheKey = item.slug + '|' + theme;
    const cached = getCompiled(cacheKey);
    setReady(false);

    const slot = acquireExploreThumbnailSlot();
    void (async () => {
      try {
        release = await slot.promise;
        if (cancelled || releaseRequested) {
          releaseSlot();
          return;
        }
        if (cached) {
          tokenRef.current = cached.token;
          setSrcdoc(cached.srcdoc);
        } else {
          setSrcdoc('');
          const token = createThumbnailToken();
          tokenRef.current = token;
          const detail = await loadExploreShareForThumbnail(item.slug);
          if (cancelled) return;
          if (detail.locked || !detail.files || detail.files.length === 0) {
            releaseSlot();
            return;
          }
          const res = await compileSandboxHtml({
            frontendStack: detail.share.frontendStack,
            backendStack: detail.share.backendStack,
            entryFile: detail.share.entryFile,
            files: detail.files.map((f) => ({ path: f.path, content: f.content })),
            renderToken: token,
            theme,
            enableInspect: false,
          });
          if (cancelled) return;
          putCompiled(cacheKey, { srcdoc: res.srcdoc, token });
          setSrcdoc(res.srcdoc);
        }
        // 兜底：若沙箱始终不发 ready，超时后释放名额
        holdTimer = window.setTimeout(releaseSlot, READY_TIMEOUT_MS);
      } catch {
        // 失败时静默保留骨架
        releaseSlot();
      }
    })();

    return () => {
      cancelled = true;
      slot.cancel();
      releaseSlot();
      if (releaseSlotRef.current === releaseSlot) releaseSlotRef.current = null;
    };
  }, [mounted, item.slug, staticUrl, theme]);

  // 监听沙箱 ready（严格校验 event.source 与 renderToken）
  useEffect(() => {
    if (!srcdoc) return;
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const data = event.data as { source?: string; renderToken?: string; type?: string } | null;
      if (!data || data.source !== 'snapbuild-sandbox') return;
      if (!data.renderToken || data.renderToken !== tokenRef.current) return;
      if (data.type === 'ready') {
        releaseSlotRef.current?.();
        // 给首帧绘制留一点时间再淡入
        window.setTimeout(() => setReady(true), 120);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [srcdoc]);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      tabIndex={-1}
      className={cn(
        'pointer-events-none absolute inset-0 z-[15] select-none overflow-hidden transition-opacity duration-300',
        ready && (Boolean(staticUrl) || Boolean(srcdoc)) && scale > 0 ? 'opacity-100' : 'opacity-0',
      )}
    >
      {mounted && staticUrl ? (
        <iframe
          ref={iframeRef}
          title=""
          tabIndex={-1}
          aria-hidden="true"
          loading="lazy"
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
          src={staticUrl}
          onLoad={() => {
            window.setTimeout(() => setReady(true), 140);
          }}
          className="pointer-events-none absolute left-0 top-0 border-0 bg-transparent"
          style={{
            width: THUMB_WIDTH,
            height: THUMB_HEIGHT,
            transform: 'scale(' + (scale || 0.001) + ')',
            transformOrigin: 'top left',
          }}
        />
      ) : mounted && srcdoc ? (
        <iframe
          ref={iframeRef}
          title=""
          tabIndex={-1}
          aria-hidden="true"
          loading="lazy"
          sandbox="allow-scripts allow-forms allow-modals"
          srcDoc={srcdoc}
          className="pointer-events-none absolute left-0 top-0 border-0 bg-transparent"
          style={{
            width: THUMB_WIDTH,
            height: THUMB_HEIGHT,
            transform: 'scale(' + (scale || 0.001) + ')',
            transformOrigin: 'top left',
          }}
        />
      ) : null}
    </div>
  );
}
