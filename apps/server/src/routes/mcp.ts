import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  McpServerDetailResponse,
  McpServerItem,
  McpServerListResponse,
  McpTestResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  countPersonalMcpServersByOwner,
  createMcpServerRecord,
  deleteMcpServer,
  getMcpServerRecordById,
  getMcpServerRecordBySlug,
  listMcpServers,
  toMcpServerItem,
  updateMcpServerRecord,
  type McpServerRecord,
} from '../db/repositories.js';
import {
  MAX_PERSONAL_MCP_PER_USER,
  MCP_SLUG_RE,
  mcpManager,
  validateMcpStdioArgs,
  validateMcpStdioCommand,
} from '../mcp/mcpManager.js';
import {
  assertAdminRole,
  hasAdminSessionCookie,
  isAdminConsoleRequest,
  isAdminRequest,
  recordAdminConfigAudit,
} from '../security/adminRoleGuard.js';
import { decryptSecrets, encryptSecrets } from '../security/keyVault.js';
import { isBlockedChildEnvKey } from '../security/minimalEnv.js';
import { validateExternalUrl } from '../security/urlGuard.js';
import { getCurrentUser, requireAuthenticatedUser } from '../security/userAuth.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { AppError } from '../utils/httpError.js';

function assertSafeStdioSecrets(secrets?: Record<string, string>): void {
  if (!secrets) {
    return;
  }
  for (const key of Object.keys(secrets)) {
    if (isBlockedChildEnvKey(key)) {
      throw new AppError(
        400,
        'INVALID_MCP_ENV',
        `stdio 模式禁止配置危险环境变量：${key}`,
      );
    }
  }
}

const transportSchema = z.enum(['streamable-http', 'sse', 'stdio']);
const approvalPolicySchema = z.enum(['always', 'write_only', 'never']);
const scopeSchema = z.enum(['global', 'personal']);

const createMcpServerSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(MCP_SLUG_RE, 'slug 必须以小写字母或数字开头，长度 2~49，仅允许小写字母、数字和连字符'),
  name: z.string().trim().min(1, '请填写 MCP 服务名称').max(80),
  description: z.string().trim().max(300).optional().default(''),
  transport: transportSchema,
  endpointUrl: z.string().trim().max(1000).optional(),
  command: z.string().trim().max(120).optional(),
  args: z.array(z.string().max(1024)).max(32).optional().default([]),
  headers: z.record(z.string().max(2000)).optional().default({}),
  secrets: z.record(z.string().max(4000)).optional().default({}),
  approvalPolicy: approvalPolicySchema.optional().default('write_only'),
  enabled: z.boolean().optional().default(true),
  scope: scopeSchema.optional(),
});

const updateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  endpointUrl: z.string().trim().max(1000).nullable().optional(),
  command: z.string().trim().max(120).nullable().optional(),
  args: z.array(z.string().max(1024)).max(32).optional(),
  headers: z.record(z.string().max(2000)).optional(),
  secrets: z.record(z.string().max(4000)).optional(),
  clearSecrets: z.array(z.string()).optional(),
  approvalPolicy: approvalPolicySchema.optional(),
  enabled: z.boolean().optional(),
});

async function parseBody<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式');
  }
  return schema.parse(raw);
}

function decorateMcpServerItem(
  item: McpServerItem,
  ctx: { isAdmin: boolean; currentUserId: string | null },
): McpServerItem {
  const ownerId = item.ownerId ?? null;
  const scope: 'global' | 'personal' = ownerId ? 'personal' : 'global';
  const isOwner = Boolean(ownerId && ctx.currentUserId && ownerId === ctx.currentUserId);
  const canEdit = ownerId ? Boolean(ctx.isAdmin || isOwner) : ctx.isAdmin;

  // 非管理员读取全局 MCP 时继续脱敏端点、命令与凭据头；用户自己的个人 MCP 保留 endpointUrl 与 headers 供编辑，密钥仍仅返回 maskedSecrets
  if (!ownerId && !ctx.isAdmin) {
    return {
      ...item,
      ownerId: null,
      scope: 'global',
      canEdit: false,
      endpointUrl: null,
      command: null,
      args: [],
      headers: {},
      maskedSecrets: {},
      lastError: null,
    };
  }

  return {
    ...item,
    ownerId,
    scope,
    canEdit,
  };
}

function assertAnyWriteIdentity(c: Context): void {
  if (isAdminRequest(c) || getCurrentUser(c)) {
    return;
  }
  if (isAdminConsoleRequest(c) || hasAdminSessionCookie(c)) {
    throw new AppError(401, 'ADMIN_UNAUTHORIZED', '管理员未登录或会话已过期，请重新登录');
  }
  throw new AppError(401, 'AUTH_REQUIRED', '请先登录账号后再执行此操作');
}

function resolveCreateMcpScope(
  c: Context,
  requestedScope?: 'global' | 'personal',
): { targetScope: 'global' | 'personal'; ownerId: string | null } {
  const currentUser = getCurrentUser(c);
  const isGlobalIntent =
    requestedScope === 'global' ||
    isAdminConsoleRequest(c) ||
    (isAdminRequest(c) && !currentUser);

  if (isGlobalIntent) {
    assertAdminRole(c);
    return { targetScope: 'global', ownerId: null };
  }

  const { user } = requireAuthenticatedUser(c);
  return { targetScope: 'personal', ownerId: user.id };
}

function assertMcpWriteAccess(
  c: Context,
  existing: McpServerRecord,
  options?: { allowWhenPersonalDisabled?: boolean },
): { shouldAudit: boolean; isAdminModeration: boolean } {
  if (!existing.ownerId) {
    assertAdminRole(c);
    return { shouldAudit: true, isAdminModeration: false };
  }

  const currentUser = getCurrentUser(c);
  const isOwner = Boolean(currentUser && currentUser.id === existing.ownerId);
  const isAdmin = isAdminRequest(c);

  if (!isOwner && !isAdmin) {
    if (!currentUser && (isAdminConsoleRequest(c) || hasAdminSessionCookie(c))) {
      throw new AppError(401, 'ADMIN_UNAUTHORIZED', '管理员未登录或会话已过期，请重新登录');
    }
    if (!currentUser) {
      throw new AppError(401, 'AUTH_REQUIRED', '请先登录账号后再执行此操作');
    }
    throw new AppError(404, 'MCP_SERVER_NOT_FOUND', 'MCP 服务不存在');
  }

  if (
    isOwner &&
    !isAdmin &&
    !options?.allowWhenPersonalDisabled &&
    !siteConfigService.getConfig(getDb()).allowUserCustomMcp
  ) {
    throw new AppError(403, 'USER_CUSTOM_MCP_DISABLED', '站点管理员已关闭个人自定义 MCP 功能');
  }

  return {
    shouldAudit: !isOwner && isAdmin,
    isAdminModeration: !isOwner && isAdmin,
  };
}

export function createMcpRoutes(): Hono {
  const router = new Hono();

  router.get('/mcp/servers', (c) => {
    const db = getDb();
    const rawScope = (c.req.query('scope') ?? '').trim();
    const isAdmin = isAdminRequest(c);
    const currentUser = getCurrentUser(c);
    const currentUserId = currentUser?.id ?? null;

    let rawServers: McpServerItem[];
    if (rawScope === 'all') {
      assertAdminRole(c);
      rawServers = listMcpServers(db, { scope: 'all' });
    } else if (rawScope === 'global') {
      rawServers = listMcpServers(db, { scope: 'global' });
    } else {
      rawServers = listMcpServers(db, { ownerId: currentUserId, scope: 'workspace' });
    }

    const siteCfg = siteConfigService.getConfig(db);
    const servers = rawServers.map((item) =>
      decorateMcpServerItem(item, { isAdmin, currentUserId }),
    );
    const body: McpServerListResponse = {
      servers,
      allowUserCustomMcp: siteCfg.allowUserCustomMcp,
      allowStdioMcp: siteCfg.allowStdioMcp,
    };
    return c.json(body);
  });

  router.post('/mcp/servers', async (c) => {
    assertAnyWriteIdentity(c);
    const input = await parseBody(c, createMcpServerSchema);
    const { targetScope, ownerId } = resolveCreateMcpScope(c, input.scope);
    const db = getDb();
    const isPersonal = targetScope === 'personal';

    if (isPersonal) {
      if (!siteConfigService.getConfig(db).allowUserCustomMcp) {
        throw new AppError(403, 'USER_CUSTOM_MCP_DISABLED', '站点管理员已关闭个人自定义 MCP 功能');
      }
      const existingCount = countPersonalMcpServersByOwner(db, ownerId!);
      if (existingCount >= MAX_PERSONAL_MCP_PER_USER) {
        throw new AppError(
          400,
          'PERSONAL_MCP_LIMIT_EXCEEDED',
          `个人 MCP 服务数量已达上限（最多 ${MAX_PERSONAL_MCP_PER_USER} 个），请先删除不需要的个人 MCP 后再创建`,
        );
      }
    }

    if (getMcpServerRecordBySlug(db, input.slug, ownerId)) {
      throw new AppError(
        409,
        'MCP_SLUG_CONFLICT',
        isPersonal
          ? `你的个人 MCP 中已存在相同 slug：${input.slug}`
          : `已存在相同 slug 的 MCP 服务：${input.slug}`,
      );
    }

    let endpointUrl: string | null = null;
    let command: string | null = null;
    let args: string[] = [];

    if (input.transport === 'streamable-http' || input.transport === 'sse') {
      if (!input.endpointUrl) {
        throw new AppError(400, 'MISSING_ENDPOINT_URL', 'HTTP / SSE 传输必须填写 endpointUrl');
      }
      const urlOptions = isPersonal
        ? { allowLoopback: false, strictNoLoopback: true }
        : { allowLoopback: true };
      const validated = await validateExternalUrl(input.endpointUrl, urlOptions);
      endpointUrl = validated.href;
    } else {
      if (isPersonal) {
        throw new AppError(
          403,
          'PERSONAL_MCP_STDIO_FORBIDDEN',
          '个人 MCP 仅支持远程 streamable-http / sse 协议，禁止配置本地 stdio 进程',
        );
      }
      if (!siteConfigService.getConfig(db).allowStdioMcp) {
        throw new AppError(403, 'STDIO_MCP_DISABLED', '站点管理员已禁用新建本地 stdio 类型 MCP 服务');
      }
      command = validateMcpStdioCommand(input.command ?? '');
      args = validateMcpStdioArgs(input.args);
      assertSafeStdioSecrets(input.secrets);
    }

    const record = createMcpServerRecord(db, {
      ownerId,
      slug: input.slug,
      name: input.name,
      description: input.description,
      transport: input.transport,
      endpointUrl,
      command,
      args,
      headers: input.headers,
      encryptedSecrets: encryptSecrets(input.secrets),
      approvalPolicy: input.approvalPolicy,
      enabled: input.enabled,
    });

    if (targetScope === 'global') {
      recordAdminConfigAudit(c, 'admin.mcp.create', 'mcp_server', record.id, {
        slug: record.slug,
        name: record.name,
        scope: 'global',
        transport: record.transport,
        approvalPolicy: record.approvalPolicy,
        enabled: record.enabled,
        headerKeys: Object.keys(input.headers),
        secretKeys: Object.entries(input.secrets)
          .filter(([, v]) => Boolean(v.trim()))
          .map(([k]) => k),
      });
    }

    const body: McpServerDetailResponse = {
      server: decorateMcpServerItem(toMcpServerItem(record), {
        isAdmin: isAdminRequest(c),
        currentUserId: getCurrentUser(c)?.id ?? null,
      }),
    };
    return c.json(body, 201);
  });

  router.put('/mcp/servers/:id', async (c) => {
    assertAnyWriteIdentity(c);
    const id = c.req.param('id');
    const db = getDb();

    const existing = getMcpServerRecordById(db, id);
    if (!existing) {
      throw new AppError(404, 'MCP_SERVER_NOT_FOUND', 'MCP 服务不存在');
    }

    const input = await parseBody(c, updateMcpServerSchema);
    const isPureDisable =
      input.enabled === false &&
      input.name === undefined &&
      input.description === undefined &&
      input.endpointUrl === undefined &&
      input.command === undefined &&
      input.args === undefined &&
      input.headers === undefined &&
      input.secrets === undefined &&
      input.clearSecrets === undefined &&
      input.approvalPolicy === undefined;
    const { shouldAudit, isAdminModeration } = assertMcpWriteAccess(c, existing, {
      allowWhenPersonalDisabled: isPureDisable,
    });

    const isPersonal = Boolean(existing.ownerId);
    let nextEndpointUrl = existing.endpointUrl;
    let nextCommand = existing.command;
    let nextArgs = existing.args;

    if (existing.transport === 'streamable-http' || existing.transport === 'sse') {
      if (input.endpointUrl !== undefined) {
        if (!input.endpointUrl) {
          throw new AppError(400, 'MISSING_ENDPOINT_URL', 'HTTP / SSE 传输必须提供有效的 endpointUrl');
        }
        const urlOptions = isPersonal
          ? { allowLoopback: false, strictNoLoopback: true }
          : { allowLoopback: true };
        const validated = await validateExternalUrl(input.endpointUrl, urlOptions);
        nextEndpointUrl = validated.href;
      }
    } else {
      if (isPersonal && !isPureDisable) {
        throw new AppError(
          403,
          'PERSONAL_MCP_STDIO_FORBIDDEN',
          '个人 MCP 仅支持远程 streamable-http / sse 协议，禁止运行本地 stdio 进程',
        );
      }
      if (!isPersonal && input.enabled === true && !siteConfigService.getConfig(db).allowStdioMcp) {
        throw new AppError(403, 'STDIO_MCP_DISABLED', '站点管理员已禁用启用本地 stdio 类型 MCP 服务');
      }
      if (input.command !== undefined) {
        nextCommand = validateMcpStdioCommand(input.command ?? '');
      }
      if (input.args !== undefined) {
        nextArgs = validateMcpStdioArgs(input.args);
      }
      if (input.secrets) {
        assertSafeStdioSecrets(input.secrets);
      }
    }

    const nextSecrets = decryptSecrets(existing.encryptedSecrets);
    if (input.clearSecrets) {
      for (const key of input.clearSecrets) {
        delete nextSecrets[key];
      }
    }
    if (input.secrets) {
      for (const [k, v] of Object.entries(input.secrets)) {
        const trimmed = v.trim();
        if (trimmed) {
          nextSecrets[k] = trimmed;
        }
      }
    }

    const updated = updateMcpServerRecord(db, id, {
      name: input.name,
      description: input.description,
      endpointUrl: nextEndpointUrl,
      command: nextCommand,
      args: nextArgs,
      headers: input.headers,
      encryptedSecrets: encryptSecrets(nextSecrets),
      approvalPolicy: input.approvalPolicy,
      enabled: input.enabled,
    })!;

    await mcpManager.invalidate(id);

    if (shouldAudit) {
      recordAdminConfigAudit(
        c,
        isAdminModeration ? 'admin.personal_mcp.update' : 'admin.mcp.update',
        'mcp_server',
        existing.id,
        {
          slug: existing.slug,
          scope: existing.ownerId ? 'personal' : 'global',
          ownerId: existing.ownerId ?? null,
          enabled: updated.enabled,
          approvalPolicy: updated.approvalPolicy,
          updatedHeaderKeys: input.headers ? Object.keys(input.headers) : undefined,
          updatedSecretKeys: input.secrets
            ? Object.entries(input.secrets)
                .filter(([, v]) => Boolean(v.trim()))
                .map(([k]) => k)
            : undefined,
          clearedSecretKeys: input.clearSecrets,
        },
      );
    }

    const body: McpServerDetailResponse = {
      server: decorateMcpServerItem(toMcpServerItem(updated), {
        isAdmin: isAdminRequest(c),
        currentUserId: getCurrentUser(c)?.id ?? null,
      }),
    };
    return c.json(body);
  });

  router.delete('/mcp/servers/:id', async (c) => {
    assertAnyWriteIdentity(c);
    const id = c.req.param('id');
    const db = getDb();
    const existing = getMcpServerRecordById(db, id);
    if (!existing) {
      throw new AppError(404, 'MCP_SERVER_NOT_FOUND', 'MCP 服务不存在');
    }

    const { shouldAudit, isAdminModeration } = assertMcpWriteAccess(c, existing, {
      allowWhenPersonalDisabled: true,
    });

    await mcpManager.invalidate(id);
    deleteMcpServer(db, id);

    if (shouldAudit) {
      recordAdminConfigAudit(
        c,
        isAdminModeration ? 'admin.personal_mcp.delete' : 'admin.mcp.delete',
        'mcp_server',
        existing.id,
        {
          slug: existing.slug,
          name: existing.name,
          scope: existing.ownerId ? 'personal' : 'global',
          ownerId: existing.ownerId ?? null,
          transport: existing.transport,
        },
      );
    }
    return c.json({ ok: true });
  });

  router.post('/mcp/servers/:id/test', async (c) => {
    assertAnyWriteIdentity(c);
    const id = c.req.param('id');
    const db = getDb();
    const existing = getMcpServerRecordById(db, id);
    if (!existing) {
      throw new AppError(404, 'MCP_SERVER_NOT_FOUND', 'MCP 服务不存在');
    }

    assertMcpWriteAccess(c, existing);

    const result: McpTestResponse = await mcpManager.testServer(db, id, c.req.raw.signal);
    return c.json(result);
  });

  return router;
}
