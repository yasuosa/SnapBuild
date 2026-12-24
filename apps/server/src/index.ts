import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { initDatabase } from './db/index.js';
import {
  deleteExpiredAdminSessions,
  deleteExpiredEmailVerificationCodes,
  deleteExpiredUserSessions,
  reconcileInterruptedRunsOnStartup,
} from './db/repositories.js';
import { providerRegistry } from './llm/registry.js';
import { mcpManager } from './mcp/mcpManager.js';
import { pluginWorkerRunner } from './plugins/pluginWorkerRunner.js';
import { cleanupExpiredOrphanAttachments } from './services/attachmentService.js';
import { restoreInstalledPlugins } from './services/marketplaceService.js';
import { opsScheduler } from './services/opsScheduler.js';
import { fullstackRuntimeManager } from './services/runtime/runtimeManager.js';
import { runBrowserSessionManager } from './services/sandbox/liveBrowserInspector.js';
import { workspaceSandboxManager } from './services/sandbox/workspaceSandboxManager.js';
import { syncBuiltinSkills } from './services/skillService.js';
import { stopVerifyBuildService } from './services/verifyBuild.js';
import { loadEnvLocal, resolveProjectRoot } from './utils/paths.js';

async function bootstrap(): Promise<void> {
  loadEnvLocal();

  const projectRoot = resolveProjectRoot();
  const db = initDatabase();
  const reconciled = reconcileInterruptedRunsOnStartup(db);
  if (reconciled.reconciledRuns > 0 || reconciled.reconciledMessages > 0) {
    console.warn(
      `[server] 启动自愈已清理僵尸运行态: runs=${reconciled.reconciledRuns}, messages=${reconciled.reconciledMessages}, sessions=[${reconciled.sessionIds.join(', ')}]`,
    );
  }
  const cleanedOrphans = cleanupExpiredOrphanAttachments(db);
  deleteExpiredAdminSessions(db);
  deleteExpiredUserSessions(db);
  deleteExpiredEmailVerificationCodes(db);
  const skillSync = syncBuiltinSkills(db);
  await providerRegistry.init(db);
  const pluginRestore = await restoreInstalledPlugins(db);
  opsScheduler.start(db);

  const app = createApp();
  const host = process.env.HOST?.trim() || '127.0.0.1';
  const port = Number(process.env.PORT ?? 3001);

  const server = serve(
    {
      fetch: app.fetch,
      hostname: host,
      port,
    },
    (info) => {
      console.log(
        `[server] SnapBuild 后端已启动: http://${host}:${info.port} (root=${projectRoot}, activeProvider=${providerRegistry.getActiveProviderId()}, plugins=${providerRegistry.getLoadedPluginIds().join(',')}, skills=${skillSync.skills.length}, restoredMarketplace=${pluginRestore.restored}, cleanedOrphanAttachments=${cleanedOrphans})`,
      );
    },
  );

  server.on('upgrade', (req, socket, head) => {
    if (!workspaceSandboxManager.handleWebSocketUpgrade(req, socket, head)) {
      socket.destroy();
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[server] 收到 ${signal}，正在优雅关闭服务...`);
    opsScheduler.stop();
    server.close(() => {
      void Promise.allSettled([
        mcpManager.shutdownAll(),
        pluginWorkerRunner.shutdownAll(),
        fullstackRuntimeManager.stopAll(),
        workspaceSandboxManager.stopAll(),
        Promise.resolve(runBrowserSessionManager.closeAll()),
        stopVerifyBuildService(),
      ]).finally(() => {
        try {
          db.close();
        } catch {
          // 忽略重复关闭
        }
        process.exit(0);
      });
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('[server] 启动失败:', err);
  process.exit(1);
});
