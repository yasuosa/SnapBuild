import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { getSession, getVersion, getVersionFiles } from '../db/repositories.js';
import { getEffectiveOwnerId, requireAuthenticatedUser } from '../security/userAuth.js';
import { exportVersionToGitHub } from '../services/githubExportService.js';
import { workspaceSandboxManager } from '../services/sandbox/workspaceSandboxManager.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';

const exportGitHubSchema = z.object({
  token: z.string().trim().min(1, '请提供 GitHub Personal Access Token').max(300),
  repoName: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._-]{1,100}$/, '仓库名仅允许字母、数字、点、横线与下划线'),
  description: z.string().trim().max(200).optional(),
  isPrivate: z.boolean().optional(),
  commitMessage: z.string().trim().max(200).optional(),
});

export function createDeployRoutes(): Hono {
  const router = new Hono();

  router.post('/sessions/:sessionId/versions/:versionId/export-github', async (c) => {
    const db = getDb();
    if (siteConfigService.getConfig(db).requireLogin) {
      requireAuthenticatedUser(c);
    }
    const ownerId = getEffectiveOwnerId(c);
    const sessionId = c.req.param('sessionId');
    const versionId = c.req.param('versionId');

    const session = getSession(db, sessionId, ownerId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在或无访问权限');
    }
    const version = getVersion(db, session.id, versionId);
    if (!version) {
      throw new AppError(404, 'VERSION_NOT_FOUND', '版本不存在');
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
    }
    const input = exportGitHubSchema.parse(raw);
    const files: Array<{ path: string; content: string | Buffer }> = getVersionFiles(
      db,
      version.id,
    ).map((f) => ({
      path: f.path,
      content: f.content,
    }));
    const existingSet = new Set(files.map((f) => f.path.toLowerCase()));
    for (const pubFile of workspaceSandboxManager.collectWorkspacePublicFiles(session.id)) {
      if (!existingSet.has(pubFile.path.toLowerCase())) {
        files.push(pubFile);
        existingSet.add(pubFile.path.toLowerCase());
      }
    }

    const result = await exportVersionToGitHub({
      token: input.token,
      repoName: input.repoName,
      description: input.description,
      isPrivate: input.isPrivate,
      commitMessage: input.commitMessage,
      title: session.title,
      frontendStack: version.frontendStack,
      backendStack: version.backendStack,
      entryFile: version.entryFile,
      files,
      signal: c.req.raw.signal,
    });

    return c.json(result);
  });

  return router;
}
