import type { PublicShareDetail } from '@snapbuild/shared';
import { api } from '../../lib/api';

/**
 * 作品广场卡片缩略图共享的公开快照缓存与并发调度。
 *
 * - 缩略图通过 api.getPublicShare(slug, undefined, { trackView: false }) 拉取，不计入浏览量；
 * - 缓存按「slug」保存（最多 60 条，LRU 淘汰），滚动往返 / 切换筛选 / 打开预览抽屉都可复用；
 * - 同一 slug 的并发请求合并为同一个 Promise；
 * - 缩略图初始化（拉取 + 编译）全局最多 2 个并发，避免打开 /explore 时挤爆主线程与 esbuild.wasm。
 */

const MAX_CACHE_ENTRIES = 60;
export const EXPLORE_THUMBNAIL_MAX_CONCURRENCY = 2;

const detailCache = new Map<string, PublicShareDetail>();
const inflight = new Map<string, Promise<PublicShareDetail>>();

function touch(slug: string, detail: PublicShareDetail): void {
  detailCache.delete(slug);
  detailCache.set(slug, detail);
  while (detailCache.size > MAX_CACHE_ENTRIES) {
    const oldest = detailCache.keys().next().value;
    if (oldest === undefined) break;
    detailCache.delete(oldest);
  }
}

export function peekExploreShareCache(slug: string): PublicShareDetail | undefined {
  const hit = detailCache.get(slug);
  if (hit) touch(slug, hit);
  return hit;
}

/** 预览抽屉等真实浏览请求拿到结果后写入缓存，供缩略图复用。 */
export function putExploreShareCache(slug: string, detail: PublicShareDetail): void {
  if (detail.locked) return;
  touch(slug, detail);
}

/** 缩略图专用：不计浏览量地获取公开快照（带缓存与请求合并）。 */
export function loadExploreShareForThumbnail(slug: string): Promise<PublicShareDetail> {
  const cached = peekExploreShareCache(slug);
  if (cached) return Promise.resolve(cached);
  const pending = inflight.get(slug);
  if (pending) return pending;
  const task = api
    .getPublicShare(slug, undefined, { trackView: false })
    .then((detail) => {
      putExploreShareCache(slug, detail);
      return detail;
    })
    .finally(() => {
      inflight.delete(slug);
    });
  inflight.set(slug, task);
  return task;
}

// ---------------- 并发队列 ----------------

interface QueueWaiter {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  cancelled: boolean;
}

let activeSlots = 0;
const waiters: QueueWaiter[] = [];

function makeRelease(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeSlots = Math.max(0, activeSlots - 1);
    pumpQueue();
  };
}

function pumpQueue(): void {
  while (activeSlots < EXPLORE_THUMBNAIL_MAX_CONCURRENCY && waiters.length > 0) {
    const next = waiters.shift()!;
    if (next.cancelled) continue;
    activeSlots += 1;
    next.resolve(makeRelease());
  }
}

/**
 * 申请一个缩略图初始化名额。返回 release；若在排队期间调用 cancel()，Promise 以 AbortError 拒绝。
 */
export function acquireExploreThumbnailSlot(): {
  promise: Promise<() => void>;
  cancel: () => void;
} {
  if (activeSlots < EXPLORE_THUMBNAIL_MAX_CONCURRENCY) {
    activeSlots += 1;
    return { promise: Promise.resolve(makeRelease()), cancel: () => undefined };
  }
  const waiter: QueueWaiter = {
    resolve: () => undefined,
    reject: () => undefined,
    cancelled: false,
  };
  const promise = new Promise<() => void>((resolve, reject) => {
    waiter.resolve = resolve;
    waiter.reject = reject;
  });
  waiters.push(waiter);
  return {
    promise,
    cancel: () => {
      if (waiter.cancelled) return;
      waiter.cancelled = true;
      const idx = waiters.indexOf(waiter);
      if (idx >= 0) waiters.splice(idx, 1);
      const err = new Error('thumbnail slot cancelled');
      err.name = 'AbortError';
      waiter.reject(err);
    },
  };
}
