import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  BackendStack,
  FrontendStack,
  ImportSkillZipResponse,
  SkillDetailResponse,
  SkillFileDetailResponse,
  SkillListResponse,
  SkillRescanResponse,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import {
  createCustomSkill,
  getSkillById,
  getSkillBySlug,
  listSkills,
  updateSkill,
} from '../db/repositories.js';
import {
  MAX_SKILL_MD_BYTES,
  SKILL_SLUG_RE,
  deleteCustomSkillBundleFile,
  deleteCustomSkillWithDisk,
  importSkillFromZip,
  readSkillBundleFile,
  syncBuiltinSkills,
  upsertCustomSkillBundleFile,
} from '../services/skillService.js';
import { MAX_ZIP_UPLOAD_BYTES } from '../services/zipImport.js';
import { requireAdminRoleMiddleware } from '../security/adminRoleGuard.js';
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

export function createSkillRoutes(): Hono {
  const router = new Hono();

  router.get('/skills', (c) => {
    const db = getDb();
    const body: SkillListResponse = {
      skills: listSkills(db),
    };
    return c.json(body);
  });

  router.post('/skills/rescan', requireAdminRoleMiddleware, (c) => {
    const db = getDb();
    const result = syncBuiltinSkills(db);
    const body: SkillRescanResponse = result;
    return c.json(body);
  });

  router.post('/skills/import-zip', requireAdminRoleMiddleware, async (c) => {
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    let zipBuffer: Buffer;
    let fileName: string | undefined;

    if (contentType.includes('multipart/form-data')) {
      let formData: FormData;
      try {
        formData = await c.req.formData();
      } catch {
        throw new AppError(400, 'INVALID_MULTIPART', '无法解析 multipart/form-data 上传请求');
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
    } else {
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
    }

    const db = getDb();
    const result: ImportSkillZipResponse = importSkillFromZip(db, zipBuffer, fileName);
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
    const file: SkillFileDetailResponse = readSkillBundleFile(db, { id: skillId }, relPath);
    return c.json(file);
  });

  router.put('/skills/:id/files', requireAdminRoleMiddleware, async (c) => {
    const skillId = c.req.param('id');
    const input = await parseBody(c, upsertSkillFileSchema);
    const db = getDb();
    const result = upsertCustomSkillBundleFile(db, skillId, input.path, input.content);
    return c.json(result);
  });

  router.delete('/skills/:id/files', requireAdminRoleMiddleware, (c) => {
    const skillId = c.req.param('id');
    const relPath = c.req.query('path') ?? '';
    if (!relPath.trim()) {
      throw new AppError(400, 'MISSING_FILE_PATH', '请通过查询参数 path 指定待删除的附属文件路径');
    }
    const db = getDb();
    const result = deleteCustomSkillBundleFile(db, skillId, relPath);
    return c.json({ ok: true, skill: result.skill });
  });

  router.post('/skills', requireAdminRoleMiddleware, async (c) => {
    const input = await parseBody(c, createSkillSchema);
    assertContentMdSize(input.contentMd);

    const db = getDb();
    const conflict = getSkillBySlug(db, input.slug);
    if (conflict) {
      throw new AppError(409, 'SKILL_SLUG_CONFLICT', `已存在相同 slug 的技能：${input.slug}`);
    }

    const filteredStacks = Array.from(
      new Set(input.stacks.filter((s) => s !== 'none')),
    ) as Array<FrontendStack | BackendStack>;
    const uniqueTags = Array.from(new Set(input.tags));

    const skill = createCustomSkill(db, {
      slug: input.slug,
      name: input.name,
      description: input.description,
      triggerHint: input.triggerHint,
      contentMd: input.contentMd,
      stacks: filteredStacks,
      tags: uniqueTags,
      enabled: input.enabled,
    });

    const body: SkillDetailResponse = { skill };
    return c.json(body, 201);
  });

  router.put('/skills/:id', requireAdminRoleMiddleware, async (c) => {
    const skillId = c.req.param('id');
    const input = await parseBody(c, updateSkillSchema);

    const db = getDb();
    const existing = getSkillById(db, skillId);
    if (!existing) {
      throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
    }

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
      });
      const body: SkillDetailResponse = { skill: updated! };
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
    });

    const body: SkillDetailResponse = { skill: updated! };
    return c.json(body);
  });

  router.delete('/skills/:id', requireAdminRoleMiddleware, (c) => {
    const skillId = c.req.param('id');
    const db = getDb();
    deleteCustomSkillWithDisk(db, skillId);
    return c.json({ ok: true });
  });

  return router;
}
