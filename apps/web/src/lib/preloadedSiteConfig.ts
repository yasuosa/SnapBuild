import type { PublicSiteConfigResponse } from '@snapbuild/shared';

let preloadedSiteConfig: PublicSiteConfigResponse | null = null;

/**
 * 在 PortalEntry 极简首屏入口完成 `/api/site/config` 预取后暂存结果，
 * 避免入口层静态引入庞大的 useWorkspaceStore，同时让工作台首帧零闪烁拿到配置。
 */
export function setPreloadedSiteConfig(config: PublicSiteConfigResponse): void {
  preloadedSiteConfig = config;
}

export function getPreloadedSiteConfig(): PublicSiteConfigResponse | null {
  return preloadedSiteConfig;
}
