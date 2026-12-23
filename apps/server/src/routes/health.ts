import { Hono } from 'hono';
import {
  BACKEND_STACKS,
  FRONTEND_STACKS,
  type HealthResponse,
  type PublicSiteConfigResponse,
  type StacksResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { providerRegistry } from '../llm/registry.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { findHeadlessChromePath } from '../services/renderCriticService.js';

export function createHealthRoutes(): Hono {
  const router = new Hono();

  router.get('/health', (c) => {
    const body: HealthResponse = {
      ok: true,
      db: 'sqlite',
      activeProviderId: providerRegistry.getActiveProviderId(),
      loadedPlugins: providerRegistry.getLoadedPluginIds(),
      renderCriticBrowserAvailable: Boolean(findHeadlessChromePath()),
    };
    return c.json(body);
  });

  router.get('/stacks', (c) => {
    const body: StacksResponse = {
      frontend: FRONTEND_STACKS,
      backend: BACKEND_STACKS,
    };
    return c.json(body);
  });

  router.get('/site/config', (c) => {
    const db = getDb();
    const body: PublicSiteConfigResponse = siteConfigService.getPublicConfig(db);
    return c.json(body);
  });

  return router;
}
