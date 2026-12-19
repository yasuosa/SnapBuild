import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  McpServerDetailResponse,
  McpServerListResponse,
  McpTestResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  createMcpServerRecord,
  deleteMcpServer,
  getMcpServerRecordById,
  getMcpServerRecordBySlug,
  listMcpServers,
  toMcpServerItem,
  updateMcpServerRecord,
} from '../db/repositories.js';
import {
  MCP_SLUG_RE,
  mcpManager,
  validateMcpStdioArgs,
  validateMcpStdioCommand,
} from '../mcp/mcpManager.js';
import { decryptSecrets, encryptSecrets } from '../security/keyVault.js';
import { isAdminRequest, requireAdminRoleMiddleware } from '../security/adminRoleGuard.js';
import { isBlockedChildEnvKey } from '../security/minimalEnv.js';
import { validateExternalUrl } from '../security/urlGuard.js';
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

export function createMcpRoutes(): Hono {
  const router = new Hono();

  router.get('/mcp/servers', (c) => {
    const db = getDb();
    const isAdmin = isAdminRequest(c);
    const rawServers = listMcpServers(db);
    const servers = isAdmin
      ? rawServers
      : rawServers.map((item) => ({
          ...item,
          endpointUrl: null,
          command: null,
          args: [],
          headers: {},
          maskedSecrets: {},
          lastError: null,
        }));
    const body: McpServerListResponse = {
      servers,
    };
    return c.json(body);
  });

  router.post('/mcp/servers', requireAdminRoleMiddleware, async (c) => {
    const input = await parseBody(c, createMcpServerSchema);
    const db = getDb();

    if (getMcpServerRecordBySlug(db, input.slug)) {
      throw new AppError(409, 'MCP_SLUG_CONFLICT', `已存在相同 slug 的 MCP 服务：${input.slug}`);
    }

    let endpointUrl: string | null = null;
    let command: string | null = null;
    let args: string[] = [];

    if (input.transport === 'streamable-http' || input.transport === 'sse') {
      if (!input.endpointUrl) {
        throw new AppError(400, 'MISSING_ENDPOINT_URL', 'HTTP / SSE 传输必须填写 endpointUrl');
      }
      const validated = await validateExternalUrl(input.endpointUrl, { allowLoopback: true });
      endpointUrl = validated.href;
    } else {
      if (!siteConfigService.getConfig(db).allowStdioMcp) {
        throw new AppError(403, 'STDIO_MCP_DISABLED', '站点管理员已禁用新建本地 stdio 类型 MCP 服务');
      }
      command = validateMcpStdioCommand(input.command ?? '');
      args = validateMcpStdioArgs(input.args);
      assertSafeStdioSecrets(input.secrets);
    }

    const record = createMcpServerRecord(db, {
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

    const body: McpServerDetailResponse = { server: toMcpServerItem(record) };
    return c.json(body, 201);
  });

  router.put('/mcp/servers/:id', requireAdminRoleMiddleware, async (c) => {
    const id = c.req.param('id');
    const input = await parseBody(c, updateMcpServerSchema);
    const db = getDb();

    const existing = getMcpServerRecordById(db, id);
    if (!existing) {
      throw new AppError(404, 'MCP_SERVER_NOT_FOUND', 'MCP 服务不存在');
    }

    let nextEndpointUrl = existing.endpointUrl;
    let nextCommand = existing.command;
    let nextArgs = existing.args;

    if (existing.transport === 'streamable-http' || existing.transport === 'sse') {
      if (input.endpointUrl !== undefined) {
        if (!input.endpointUrl) {
          throw new AppError(400, 'MISSING_ENDPOINT_URL', 'HTTP / SSE 传输必须提供有效的 endpointUrl');
        }
        const validated = await validateExternalUrl(input.endpointUrl, { allowLoopback: true });
        nextEndpointUrl = validated.href;
      }
    } else {
      if (input.enabled === true && !siteConfigService.getConfig(db).allowStdioMcp) {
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

    const body: McpServerDetailResponse = { server: toMcpServerItem(updated) };
    return c.json(body);
  });

  router.delete('/mcp/servers/:id', requireAdminRoleMiddleware, async (c) => {
    const id = c.req.param('id');
    const db = getDb();
    const existing = getMcpServerRecordById(db, id);
    if (!existing) {
      throw new AppError(404, 'MCP_SERVER_NOT_FOUND', 'MCP 服务不存在');
    }

    await mcpManager.invalidate(id);
    deleteMcpServer(db, id);
    return c.json({ ok: true });
  });

  router.post('/mcp/servers/:id/test', requireAdminRoleMiddleware, async (c) => {
    const id = c.req.param('id');
    const db = getDb();
    const result: McpTestResponse = await mcpManager.testServer(db, id, c.req.raw.signal);
    return c.json(result);
  });

  return router;
}
