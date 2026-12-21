import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  BackendStack,
  FrontendStack,
  ImportSkillZipResponse,
  SkillDetailResponse,
  SkillFileDetailResponse,
  SkillItem,
  SkillListResponse,
  SkillRescanResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  countPersonalSkillsByOwner,
  createCustomSkill,
  getSkillBySlug,
  getSkillRecordById,
  listSkills,
  updateSkill,
  type SkillRecord,
} from '../db/repositories.js';
import {
  assertAdminRole,
  hasAdminSessionCookie,
  isAdminConsoleRequest,
  isAdminRequest,
  recordAdminConfigAudit,
  requireAdminRoleMiddleware,
} from '../security/adminRoleGuard.js';
import { getCurrentUser, requireAuthenticatedUser } from '../security/userAuth.js';
import { siteConfigService } from '../services/siteConfigService.js';
import {
  MAX_PERSONAL_SKILLS_PER_USER,
  MAX_SKILL_MD_BYTES,
  RESERVED_GLOBAL_SKILL_SLUGS,
  SKILL_SLUG_RE,
  deleteCustomSkillBundleFile,
  deleteCustomSkillWithDisk,
  importSkillFromZip,
  readSkillBundleFile,
  syncBuiltinSkills,
  upsertCustomSkillBundleFile,
} from '../services/skillService.js';
import { MAX_ZIP_UPLOAD_BYTES } from '../services/zipImport.js';
import { AppError } from '../utils/httpError.js';

const stackEnumSchema = z.enum([
  'react-ts',
  'react-js',
  'vue-ts',
  'html',
  'none',
  'node-ts',
  'python-fastapi',
  'go-gin',
]);

const scopeSchema = z.enum(['global', 'personal']);

const createSkillSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(SKILL_SLUG_RE, 'slug 必须以小写字母或数字开头，长度 2~49，仅允许小写字母、数字和连字符'),
  name: z.string().trim().min(1, '请填写技能名称').max(80, '技能名称不能超过 80 字符'),
  description: z.string().trim().min(1, '请填写技能简介').max(300, '技能简介不能超过 300 字符'),
  triggerHint: z.string().trim().max(300, '触发提示不能超过 300 字符').optional().default(''),
  contentMd: z.string().trim().min(1, '请填写技能指南正文'),
  stacks: z.array(stackEnumSchema).max(10).optional().default([]),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional().default([]),
  enabled: z.boolean().optional().default(true),
  scope: scopeSchema.optional(),
});

const updateSkillSchema = z.object({
  name: z.string().trim().min(1, '技能名称不能为空').max(80).optional(),
  description: z.string().trim().min(1, '技能简介不能为空').max(300).optional(),
  triggerHint: z.string().trim().max(300).optional(),
  contentMd: z.string().trim().min(1, '技能指南正文不能为空').optional(),
  stacks: z.array(stackEnumSchema).max(10).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  enabled: z.boolean().optional(),
});

const upsertSkillFileSchema = z.object({
  path: z.string().trim().min(1, '请填写附属文件路径').max(260),
  content: z.string(),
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

function assertContentMdSize(contentMd: string): void {
  const bytes = Buffer.byteLength(contentMd, 'utf8');
  if (bytes > MAX_SKILL_MD_BYTES) {
    throw new AppError(
      400,
      'SKILL_CONTENT_TOO_LARGE',
      `技能正文大小为 ${Math.ceil(bytes / 1024)}KB，超过 64KB 上限`,
    );
  }
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function decorateSkillItem(
  item: SkillItem,
  ctx: { isAdmin: boolean; currentUserId: string | null },
): SkillItem {
  const ownerId = item.ownerId ?? null;
  const scope: 'global' | 'personal' = ownerId ? 'personal' : 'global';
  const canEdit = ownerId
    ? Boolean(ctx.isAdmin || (ctx.currentUserId && ownerId === ctx.currentUserId))
    : ctx.isAdmin;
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

function resolveCreateSkillScope(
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

function assertSkillWriteAccess(
  c: Context,
  existing: SkillRecord,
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
    throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
  }

  if (
    isOwner &&
    !isAdmin &&
    !options?.allowWhenPersonalDisabled &&
    !siteConfigService.getConfig(getDb()).allowUserCustomSkills
  ) {
    throw new AppError(
      403,
      'USER_CUSTOM_SKILLS_DISABLED',
      '站点管理员已关闭个人自定义技能功能',
    );
  }

  return {
    shouldAudit: !isOwner && isAdmin,
    isAdminModeration: !isOwner && isAdmin,
  };
}

function parseOptionalScopeParam(raw: unknown): 'global' | 'personal' | undefined {
  if (typeof raw !== 'string' || !raw.trim()) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === 'global' || trimmed === 'personal') {
    return trimmed;
  }
  throw new AppError(400, 'INVALID_SCOPE', 'scope 仅支持 global 或 personal');
}

export function createSkillRoutes(): Hono {
  const router = new Hono();

  router.get('/skills', (c) => {
    const db = getDb();
    const rawScope = (c.req.query('scope') ?? '').trim();
    const isAdmin = isAdminRequest(c);
    const currentUser = getCurrentUser(c);
    const currentUserId = currentUser?.id ?? null;

    let skills: SkillItem[];
    if (rawScope === 'all') {
      assertAdminRole(c);
      skills = listSkills(db, { scope: 'all' });
    } else if (rawScope === 'global') {
      skills = listSkills(db, { scope: 'global' });
    } else {
      skills = listSkills(db, { ownerId: currentUserId, scope: 'workspace' });
    }

    const siteCfg = siteConfigService.getConfig(db);
    const body: SkillListResponse = {
      skills: skills.map((item) => decorateSkillItem(item, { isAdmin, currentUserId })),
      allowUserCustomSkills: siteCfg.allowUserCustomSkills,
      allowUserSkillScripts: siteCfg.allowUserSkillScripts,
    };
    return c.json(body);
  });

  router.post('/skills/rescan', requireAdminRoleMiddleware, (c) => {
    const db = getDb();
    const result = syncBuiltinSkills(db);
    const isAdmin = true;
    const currentUserId = getCurrentUser(c)?.id ?? null;
    recordAdminConfigAudit(c, 'admin.skill.rescan', 'skill', null, {
      syncedCount: result.syncedCount,
      totalSkills: result.skills.length,
    });
    const body: SkillRescanResponse = {
      skills: result.skills.map((item) => decorateSkillItem(item, { isAdmin, currentUserId })),
      syncedCount: result.syncedCount,
    };
    return c.json(body);
  });

  router.post('/skills/import-zip', async (c) => {
    assertAnyWriteIdentity(c);

    const queryScope = parseOptionalScopeParam(c.req.query('scope'));
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    let requestedScope = queryScope;
    let zipBuffer: Buffer;
    let fileName: string | undefined;

    if (contentType.includes('multipart/form-data')) {
      let formData: FormData;
      try {
        formData = await c.req.formData();
      } catch {
        throw new AppError(400, 'INVALID_MULTIPART', '无法解析 multipart/form-data 上传请求');
      }
      const formScopeRaw = formData.get('scope');
      if (typeof formScopeRaw === 'string' && formScopeRaw.trim()) {
        requestedScope = parseOptionalScopeParam(formScopeRaw);
      }

      const { targetScope, ownerId } = resolveCreateSkillScope(c, requestedScope);
      const db = getDb();
      if (targetScope === 'personal' && !siteConfigService.getConfig(db).allowUserCustomSkills) {
        throw new AppError(
          403,
          'USER_CUSTOM_SKILLS_DISABLED',
          '站点管理员已关闭个人自定义技能功能',
        );
      }

      const field = formData.get('file');
      if (!field || typeof field === 'string') {
        throw new AppError(400, 'MISSING_ZIP_FILE', '请使用 file 字段上传 .zip 文件');
      }
      if (field.size > MAX_ZIP_UPLOAD_BYTES) {
        throw new AppError(
          400,
          'ZIP_TOO_LARGE',
          `上传 ZIP 包大小为 ${Math.ceil(field.size / 1024)}KB，超过 2MB 上限`,
        );
      }
      fileName = field.name || undefined;
      zipBuffer = Buffer.from(await field.arrayBuffer());

      const imported = importSkillFromZip(db, zipBuffer, fileName, { ownerId });
      if (targetScope === 'global') {
        recordAdminConfigAudit(c, 'admin.skill.import_zip', 'skill', imported.skill.id, {
          slug: imported.skill.slug,
          name: imported.skill.name,
          scope: 'global',
          importedFiles: imported.importedFiles,
          hasScripts: Boolean(imported.skill.hasScripts),
        });
      }
      const result: ImportSkillZipResponse = {
        skill: decorateSkillItem(imported.skill, {
          isAdmin: isAdminRequest(c),
          currentUserId: getCurrentUser(c)?.id ?? null,
        }),
        importedFiles: imported.importedFiles,
      };
      return c.json(result, 201);
    }

    const { targetScope, ownerId } = resolveCreateSkillScope(c, requestedScope);
    const db = getDb();
    if (targetScope === 'personal' && !siteConfigService.getConfig(db).allowUserCustomSkills) {
      throw new AppError(
        403,
        'USER_CUSTOM_SKILLS_DISABLED',
        '站点管理员已关闭个人自定义技能功能',
      );
    }

    const declaredLen = Number(c.req.header('content-length') ?? 0);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_ZIP_UPLOAD_BYTES) {
      throw new AppError(400, 'ZIP_TOO_LARGE', '上传 ZIP 包超过 2MB 上限');
    }
    const arrayBuf = await c.req.arrayBuffer();
    if (arrayBuf.byteLength > MAX_ZIP_UPLOAD_BYTES) {
      throw new AppError(400, 'ZIP_TOO_LARGE', '上传 ZIP 包超过 2MB 上限');
    }
    zipBuffer = Buffer.from(arrayBuf);
    const headerName = c.req.header('x-file-name');
    if (headerName) {
      try {
        fileName = decodeURIComponent(headerName);
      } catch {
        fileName = headerName;
      }
    }

    const imported = importSkillFromZip(db, zipBuffer, fileName, { ownerId });
    if (targetScope === 'global') {
      recordAdminConfigAudit(c, 'admin.skill.import_zip', 'skill', imported.skill.id, {
        slug: imported.skill.slug,
        name: imported.skill.name,
        scope: 'global',
        importedFiles: imported.importedFiles,
        hasScripts: Boolean(imported.skill.hasScripts),
      });
    }
    const result: ImportSkillZipResponse = {
      skill: decorateSkillItem(imported.skill, {
        isAdmin: isAdminRequest(c),
        currentUserId: getCurrentUser(c)?.id ?? null,
      }),
      importedFiles: imported.importedFiles,
    };
    return c.json(result, 201);
  });

  router.get('/skills/:id/files/:path{.+}', (c) => {
    const skillId = c.req.param('id');
    let relPath = c.req.param('path');
    try {
      relPath = decodeURIComponent(relPath);
    } catch {
      // 保留原始路径交由校验器处理
    }
    const db = getDb();
    const existing = getSkillRecordById(db, skillId);
    if (!existing) {
      throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
    }
    if (existing.ownerId) {
      const currentUser = getCurrentUser(c);
      const isAllowed = isAdminRequest(c) || (currentUser && currentUser.id === existing.ownerId);
      if (!isAllowed) {
        throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
      }
    }

    const file: SkillFileDetailResponse = readSkillBundleFile(db, { id: skillId }, relPath);
    return c.json(file);
  });

  router.put('/skills/:id/files', async (c) => {
    assertAnyWriteIdentity(c);
    const skillId = c.req.param('id');
    const db = getDb();
    const existing = getSkillRecordById(db, skillId);
    if (!existing) {
      throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
    }

    const { shouldAudit, isAdminModeration } = assertSkillWriteAccess(c, existing);
    const input = await parseBody(c, upsertSkillFileSchema);
    const result = upsertCustomSkillBundleFile(db, skillId, input.path, input.content);

    if (shouldAudit) {
      recordAdminConfigAudit(
        c,
        isAdminModeration ? 'admin.personal_skill.file_upsert' : 'admin.skill.file_upsert',
        'skill',
        existing.id,
        {
          slug: existing.slug,
          scope: existing.ownerId ? 'personal' : 'global',
          ownerId: existing.ownerId ?? null,
          path: result.file.path,
          kind: result.file.kind,
          sizeBytes: result.file.sizeBytes,
        },
      );
    }

    return c.json({
      skill: decorateSkillItem(result.skill, {
        isAdmin: isAdminRequest(c),
        currentUserId: getCurrentUser(c)?.id ?? null,
      }),
      file: result.file,
    });
  });

  router.delete('/skills/:id/files', (c) => {
    assertAnyWriteIdentity(c);
    const skillId = c.req.param('id');
    const relPath = c.req.query('path') ?? '';
    if (!relPath.trim()) {
      throw new AppError(400, 'MISSING_FILE_PATH', '请通过查询参数 path 指定待删除的附属文件路径');
    }
    const db = getDb();
    const existing = getSkillRecordById(db, skillId);
    if (!existing) {
      throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
    }

    const { shouldAudit, isAdminModeration } = assertSkillWriteAccess(c, existing, {
      allowWhenPersonalDisabled: true,
    });
    const result = deleteCustomSkillBundleFile(db, skillId, relPath);

    if (shouldAudit) {
      recordAdminConfigAudit(
        c,
        isAdminModeration ? 'admin.personal_skill.file_delete' : 'admin.skill.file_delete',
        'skill',
        existing.id,
        {
          slug: existing.slug,
          scope: existing.ownerId ? 'personal' : 'global',
          ownerId: existing.ownerId ?? null,
          path: relPath,
        },
      );
    }

    return c.json({
      ok: true,
      skill: decorateSkillItem(result.skill, {
        isAdmin: isAdminRequest(c),
        currentUserId: getCurrentUser(c)?.id ?? null,
      }),
    });
  });

  router.post('/skills', async (c) => {
    assertAnyWriteIdentity(c);
    const input = await parseBody(c, createSkillSchema);
    const { targetScope, ownerId } = resolveCreateSkillScope(c, input.scope);
    assertContentMdSize(input.contentMd);

    const db = getDb();
    if (targetScope === 'personal') {
      if (!siteConfigService.getConfig(db).allowUserCustomSkills) {
        throw new AppError(
          403,
          'USER_CUSTOM_SKILLS_DISABLED',
          '站点管理员已关闭个人自定义技能功能',
        );
      }
      const existingCount = countPersonalSkillsByOwner(db, ownerId!);
      if (existingCount >= MAX_PERSONAL_SKILLS_PER_USER) {
        throw new AppError(
          400,
          'PERSONAL_SKILL_LIMIT_EXCEEDED',
          `个人技能数量已达上限（最多 ${MAX_PERSONAL_SKILLS_PER_USER} 个），请先删除不需要的个人技能后再创建`,
        );
      }
    } else if (RESERVED_GLOBAL_SKILL_SLUGS.has(input.slug)) {
      throw new AppError(
        400,
        'INVALID_SKILL_SLUG',
        `slug "${input.slug}" 为系统保留名称，请更换其他 slug`,
      );
    }

    const conflict = getSkillBySlug(db, input.slug, ownerId);
    if (conflict) {
      throw new AppError(
        409,
        'SKILL_SLUG_CONFLICT',
        ownerId
          ? `你的个人技能中已存在相同 slug：${input.slug}`
          : `已存在相同 slug 的技能：${input.slug}`,
      );
    }

    const filteredStacks = Array.from(
      new Set(input.stacks.filter((s) => s !== 'none')),
    ) as Array<FrontendStack | BackendStack>;
    const uniqueTags = Array.from(new Set(input.tags));

    const skill = createCustomSkill(db, {
      ownerId,
      slug: input.slug,
      name: input.name,
      description: input.description,
      triggerHint: input.triggerHint,
      contentMd: input.contentMd,
      stacks: filteredStacks,
      tags: uniqueTags,
      enabled: input.enabled,
    });

    if (targetScope === 'global') {
      recordAdminConfigAudit(c, 'admin.skill.create', 'skill', skill.id, {
        slug: skill.slug,
        name: skill.name,
        scope: 'global',
        enabled: skill.enabled,
        stacks: skill.stacks,
      });
    }

    const body: SkillDetailResponse = {
      skill: decorateSkillItem(skill, {
        isAdmin: isAdminRequest(c),
        currentUserId: getCurrentUser(c)?.id ?? null,
      }),
    };
    return c.json(body, 201);
  });

  router.put('/skills/:id', async (c) => {
    assertAnyWriteIdentity(c);
    const skillId = c.req.param('id');
    const db = getDb();
    const existing = getSkillRecordById(db, skillId);
    if (!existing) {
      throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
    }

    const input = await parseBody(c, updateSkillSchema);
    const isPureDisable =
      input.enabled === false &&
      input.name === undefined &&
      input.description === undefined &&
      input.triggerHint === undefined &&
      input.contentMd === undefined &&
      input.stacks === undefined &&
      input.tags === undefined;
    const { shouldAudit, isAdminModeration } = assertSkillWriteAccess(c, existing, {
      allowWhenPersonalDisabled: isPureDisable,
    });

    if (existing.source === 'builtin') {
      const triesToEditImmutable =
        (input.name !== undefined && input.name !== existing.name) ||
        (input.description !== undefined && input.description !== existing.description) ||
        (input.triggerHint !== undefined && input.triggerHint !== existing.triggerHint) ||
        (input.contentMd !== undefined && input.contentMd !== existing.contentMd) ||
        (input.stacks !== undefined && !sameStringArray(input.stacks, existing.stacks)) ||
        (input.tags !== undefined && !sameStringArray(input.tags, existing.tags));

      if (triesToEditImmutable) {
        throw new AppError(
          400,
          'BUILTIN_SKILL_READONLY',
          '内置精选 Skill 仅允许修改启用开关（enabled），不可修改内容',
        );
      }

      const updated = updateSkill(db, skillId, {
        enabled: input.enabled ?? existing.enabled,
      })!;
      if (shouldAudit) {
        recordAdminConfigAudit(c, 'admin.skill.update', 'skill', existing.id, {
          slug: existing.slug,
          scope: 'global',
          ownerId: null,
          source: 'builtin',
          enabled: updated.enabled,
        });
      }
      const body: SkillDetailResponse = {
        skill: decorateSkillItem(updated, {
          isAdmin: isAdminRequest(c),
          currentUserId: getCurrentUser(c)?.id ?? null,
        }),
      };
      return c.json(body);
    }

    if (input.contentMd !== undefined) {
      assertContentMdSize(input.contentMd);
    }

    const filteredStacks =
      input.stacks !== undefined
        ? (Array.from(new Set(input.stacks.filter((s) => s !== 'none'))) as Array<
            FrontendStack | BackendStack
          >)
        : undefined;
    const uniqueTags = input.tags !== undefined ? Array.from(new Set(input.tags)) : undefined;

    const updated = updateSkill(db, skillId, {
      name: input.name,
      description: input.description,
      triggerHint: input.triggerHint,
      contentMd: input.contentMd,
      stacks: filteredStacks,
      tags: uniqueTags,
      enabled: input.enabled,
    })!;

    if (shouldAudit) {
      recordAdminConfigAudit(
        c,
        isAdminModeration ? 'admin.personal_skill.update' : 'admin.skill.update',
        'skill',
        existing.id,
        {
          slug: existing.slug,
          scope: existing.ownerId ? 'personal' : 'global',
          ownerId: existing.ownerId ?? null,
          updatedFields: Object.keys(input),
          enabled: updated.enabled,
        },
      );
    }

    const body: SkillDetailResponse = {
      skill: decorateSkillItem(updated, {
        isAdmin: isAdminRequest(c),
        currentUserId: getCurrentUser(c)?.id ?? null,
      }),
    };
    return c.json(body);
  });

  router.delete('/skills/:id', (c) => {
    assertAnyWriteIdentity(c);
    const skillId = c.req.param('id');
    const db = getDb();
    const existing = getSkillRecordById(db, skillId);
    if (!existing) {
      throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
    }

    const { shouldAudit, isAdminModeration } = assertSkillWriteAccess(c, existing, {
      allowWhenPersonalDisabled: true,
    });
    deleteCustomSkillWithDisk(db, skillId);

    if (shouldAudit) {
      recordAdminConfigAudit(
        c,
        isAdminModeration ? 'admin.personal_skill.delete' : 'admin.skill.delete',
        'skill',
        existing.id,
        {
          slug: existing.slug,
          name: existing.name,
          scope: existing.ownerId ? 'personal' : 'global',
          ownerId: existing.ownerId ?? null,
        },
      );
    }
    return c.json({ ok: true });
  });

  return router;
}
