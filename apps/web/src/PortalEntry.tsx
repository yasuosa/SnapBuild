import { lazy, Suspense, useEffect, useState } from 'react';
import type { PublicSiteConfigResponse } from '@snapbuild/shared';
import { setPreloadedSiteConfig } from './lib/preloadedSiteConfig';

const ClassicApp = lazy(() => import('./App'));
const NocturneApp = lazy(() => import('./App2'));

const SUB_ROUTE_REGEX = /^\/(?:admin|s\/[a-zA-Z0-9_-]{4,32}|profile|explore)(?:\/.*)?$/;

function getInitialForcedMode(): 'classic' | 'new' | null {
  if (typeof window === 'undefined') return 'new';
  const uiParam = new URLSearchParams(window.location.search).get('ui');
  if (uiParam === 'classic') return 'classic';
  if (uiParam === 'new') return 'new';
  // 独立子路由（管理后台、公开分享、作品广场、个人中心）在两版中一致，无需等待首页配置
  if (SUB_ROUTE_REGEX.test(window.location.pathname)) {
    return 'new';
  }
  return null;
}

/**
 * 根入口路由器：读取后台站点配置 `enableNewPortal` 按需懒加载新版暗夜门户（App2）或原版经典工作台（App）。
 * URL 参数 `?ui=classic` / `?ui=new` 始终拥有最高预览优先级；原版 App.tsx 保持完全未改动且不会混入新版首屏包。
 */
export function PortalEntry() {
  const forced = getInitialForcedMode();
  const [mode, setMode] = useState<'classic' | 'new' | null>(forced);

  useEffect(() => {
    if (forced !== null) return;

    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1800);

    fetch('/api/site/config', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<PublicSiteConfigResponse>) : null))
      .then((cfg) => {
        if (cancelled) return;
        if (cfg) {
          setPreloadedSiteConfig(cfg);
          setMode(cfg.enableNewPortal === false ? 'classic' : 'new');
        } else {
          setMode('new');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMode('new');
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [forced]);

  if (mode === null) {
    return <div className="h-dvh w-full bg-black" aria-hidden="true" />;
  }

  const fallback = (
    <div
      className={mode === 'classic' ? 'h-dvh w-full bg-[var(--bg-canvas)]' : 'h-dvh w-full bg-black'}
      aria-hidden="true"
    />
  );

  return (
    <Suspense fallback={fallback}>
      {mode === 'classic' ? <ClassicApp /> : <NocturneApp />}
    </Suspense>
  );
}
