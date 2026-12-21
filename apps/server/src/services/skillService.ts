import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  isBackendStack,
  isFrontendStack,
  type BackendStack,
  type FrontendStack,
  type ImportSkillZipResponse,
  type SkillFileDetailResponse,
  type SkillFileEntry,
  type SkillItem,
} from '@snapbuild/shared';
import {
  countPersonalSkillsByOwner,
  createCustomSkill,
  deleteSkill,
  deleteSkillsByPluginId,
  getSkillById,
  getSkillBySlug,
  getSkillRecordById,
  getSkillRecordBySlug,
  listSkillRecordsByPluginId,
  listSkills,
  normalizePersonalOwnerId,
  resolveSkillRecordBySlug,
  toSkillItem,
  updateSkill,
  upsertBuiltinSkill,
  type SkillRecord,
} from '../db/repositories.js';
import { AppError } from '../utils/httpError.js';
import {
  getSkillsDir,
  getUserSkillsDir,
  isPathInsideDir,
  resolveStoredProjectPath,
  toProjectRelativePosixPath,
} from '../utils/paths.js';
import { siteConfigService } from './siteConfigService.js';
import {
  MAX_SKILL_BUNDLE_FILES,
  MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES,
  MAX_SKILL_BUNDLE_TOTAL_BYTES,
  extractSkillZip,
  validateSkillBundleFilePath,
} from './zipImport.js';

export const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const MAX_SKILL_MD_BYTES = 64 * 1024;
export const MAX_EXPLICIT_SKILLS = 3;
export const MAX_PERSONAL_SKILLS_PER_USER = 20;
export const RESERVED_GLOBAL_SKILL_SLUGS = new Set(['users']);

const SAFE_DIR_SEGMENT_RE = /^[A-Za-z0-9_-]{1,80}$/;

export interface ParsedSkillFile {
  slug: string;
  name: string;
  description: string;
  triggerHint: string;
  stacks: Array<FrontendStack | BackendStack>;
  tags: string[];
  defaultEnabled: boolean;
  contentMd: string;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseInlineYamlList(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return [];
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) {
    return [];
  }
  return inner
    .split(',')
    .map((item) => unquoteYamlValue(item))
    .filter(Boolean);
}

/**
 * 零依赖轻量 YAML Frontmatter 解析器：支持键值标量、行内数组 [a, b] 与多行 - item 列表。
 */
export function parseSkillMarkdown(rawText: string, fallbackSlug: string): ParsedSkillFile | null {
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const match = cleaned.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return null;
  }

  const frontmatterRaw = match[1];
  const contentMd = match[2].trim();
  if (!contentMd) {
    return null;
  }

  const scalars: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  let currentListKey: string | null = null;

  for (const rawLine of frontmatterRaw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (currentListKey && /^\-\s+/.test(trimmed)) {
      const item = unquoteYamlValue(trimmed.replace(/^\-\s+/, ''));
      if (item) {
        lists[currentListKey] = lists[currentListKey] ?? [];
        lists[currentListKey].push(item);
      }
      continue;
    }

    currentListKey = null;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }

    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();
    if (!rawVal) {
      currentListKey = key;
      lists[key] = lists[key] ?? [];
    } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      lists[key] = parseInlineYamlList(rawVal);
    } else {
      scalars[key] = unquoteYamlValue(rawVal);
    }
  }

  const slug = (scalars.slug || fallbackSlug).trim().toLowerCase();
  if (!SKILL_SLUG_RE.test(slug)) {
    return null;
  }

  const name = (scalars.name || '').trim();
  const description = (scalars.description || '').trim();
  if (!name || !description) {
    return null;
  }

  const triggerHint = (scalars.triggerHint || scalars.trigger_hint || '').trim();
  const rawStacks = lists.stacks ?? (scalars.stacks ? [scalars.stacks] : []);
  const stacks: Array<FrontendStack | BackendStack> = [];
  for (const s of rawStacks) {
    if (isFrontendStack(s) || (isBackendStack(s) && s !== 'none')) {
      if (!stacks.includes(s)) {
        stacks.push(s);
      }
    }
  }

  const tags = (lists.tags ?? (scalars.tags ? [scalars.tags] : []))
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 12);

  const rawDefaultEnabled = (scalars.defaultEnabled ?? scalars.default_enabled ?? 'true')
    .trim()
    .toLowerCase();
  const defaultEnabled = rawDefaultEnabled !== 'false' && rawDefaultEnabled !== '0';

  return {
    slug,
    name,
    description,
    triggerHint,
    stacks,
    tags,
    defaultEnabled,
    contentMd,
  };
}

function sanitizeSlugCandidate(raw: string): string {
  const base = raw
    .replace(/\.zip$/i, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  if (SKILL_SLUG_RE.test(base)) {
    return base;
  }
  const suffix = crypto.createHash('sha256').update(raw || String(Date.now())).digest('hex').slice(0, 6);
  const prefixed = `skill-${base.replace(/^-+/, '') || suffix}`.slice(0, 48).replace(/-+$/, '');
  return SKILL_SLUG_RE.test(prefixed) ? prefixed : `skill-${suffix}`;
}

/**
 * 宽容版 Skill Markdown 解析器（供 ZIP 导入使用）：
 * 优先走标准 YAML Frontmatter；缺失时从文件名与首行标题安全推导 slug/name/description。
 */
export function parseSkillMarkdownFlexible(
  rawText: string,
  fallbackSlugSource: string,
): ParsedSkillFile {
  const cleanFallback = sanitizeSlugCandidate(fallbackSlugSource);
  const strict = parseSkillMarkdown(rawText, cleanFallback);
  if (strict) {
    return strict;
  }

  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new AppError(400, 'SKILL_MD_EMPTY', 'SKILL.md 内容为空');
  }
  if (Buffer.byteLength(cleaned, 'utf8') > MAX_SKILL_MD_BYTES) {
    throw new AppError(400, 'SKILL_CONTENT_TOO_LARGE', 'SKILL.md 内容超过 64KB 上限');
  }

  const lines = cleaned.split(/\r?\n/);
  let name = '';
  let description = '';

  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (!name && /^#{1,3}\s+/.test(t)) {
      name = t.replace(/^#{1,3}\s+/, '').trim().slice(0, 80);
      continue;
    }
    if (!description && !t.startsWith('#') && !t.startsWith('```') && !t.startsWith('---')) {
      description = t.replace(/^[*\-]\s+/, '').trim().slice(0, 260);
      if (name) {
        break;
      }
    }
  }

  if (!name) {
    name = cleanFallback;
  }
  if (!description) {
    description = `导入的自定义技能包：${name}`;
  }

  return {
    slug: cleanFallback,
    name,
    description,
    triggerHint: '',
    stacks: [],
    tags: ['自定义包'],
    defaultEnabled: true,
    contentMd: cleaned,
  };
}

function getPersonalSkillsUsersRoot(): string {
  return path.join(getUserSkillsDir(), 'users');
}

function resolvePersonalSkillDirStrict(ownerId: string, skillId: string): string | null {
  const cleanOwner = ownerId.trim();
  const cleanSkillId = skillId.trim();
  if (!SAFE_DIR_SEGMENT_RE.test(cleanOwner) || !SAFE_DIR_SEGMENT_RE.test(cleanSkillId)) {
    return null;
  }
  const usersRoot = getPersonalSkillsUsersRoot();
  const target = path.join(usersRoot, cleanOwner, cleanSkillId);
  if (!isPathInsideDir(target, usersRoot)) {
    return null;
  }
  return target;
}

/**
 * 递归扫描 Skill 目录下的 scripts/、references/、assets/ 附属文件清单（跳过符号链接与隐藏文件）。
 */
export function scanSkillBundleFiles(skillDir: string): SkillFileEntry[] {
  const entries: SkillFileEntry[] = [];
  const rootDirs = ['scripts', 'references', 'assets'];
  const resolvedBase = path.resolve(skillDir);

  const walk = (absDir: string, relPrefix: string) => {
    if (!fs.existsSync(absDir)) {
      return;
    }
    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dirent of dirEntries) {
      if (entries.length >= MAX_SKILL_BUNDLE_FILES) {
        break;
      }
      if (dirent.isSymbolicLink() || dirent.name.startsWith('.')) {
        continue;
      }

      const nextRel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      const nextAbs = path.join(absDir, dirent.name);
      if (!isPathInsideDir(nextAbs, resolvedBase)) {
        continue;
      }

      if (dirent.isDirectory()) {
        walk(nextAbs, nextRel);
      } else if (dirent.isFile()) {
        try {
          const validated = validateSkillBundleFilePath(nextRel);
          const stat = fs.statSync(nextAbs);
          if (stat.size <= MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES) {
            entries.push({
              path: validated.path,
              kind: validated.kind,
              sizeBytes: stat.size,
            });
          }
        } catch {
          // 跳过不在扩展名白名单中的文件
        }
      }
    }
  };

  for (const sub of rootDirs) {
    walk(path.join(resolvedBase, sub), sub);
  }

  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * 解析并校验 Skill 包的磁盘根目录：
 * - 内置技能限定在 skills/<slug>/ 下；
 * - 个人技能强制隔离在 data/skills/users/<ownerId>/<skillId>/ 下；
 * - 全局自定义技能限定在 data/skills/<slug>/ 下且严禁落入 data/skills/users/ 目录树。
 */
export function resolveSkillBundleDir(skill: SkillRecord): string | null {
  if (skill.source === 'builtin') {
    const allowedRoot = getSkillsDir();
    const candidate = skill.storageDir
      ? resolveStoredProjectPath(skill.storageDir)
      : path.join(allowedRoot, skill.slug);
    return isPathInsideDir(candidate, allowedRoot) ? candidate : null;
  }

  const userSkillsRoot = getUserSkillsDir();
  if (skill.ownerId) {
    const expectedDir = resolvePersonalSkillDirStrict(skill.ownerId, skill.id);
    if (!expectedDir) {
      return null;
    }
    if (skill.storageDir) {
      const candidate = resolveStoredProjectPath(skill.storageDir);
      return isPathInsideDir(candidate, expectedDir) ? candidate : null;
    }
    return expectedDir;
  }

  const usersRoot = getPersonalSkillsUsersRoot();
  if (RESERVED_GLOBAL_SKILL_SLUGS.has(skill.slug)) {
    return null;
  }
  const candidate = skill.storageDir
    ? resolveStoredProjectPath(skill.storageDir)
    : path.join(userSkillsRoot, skill.slug);

  if (
    !isPathInsideDir(candidate, userSkillsRoot) ||
    path.resolve(candidate).toLowerCase() === path.resolve(userSkillsRoot).toLowerCase() ||
    isPathInsideDir(candidate, usersRoot)
  ) {
    return null;
  }
  return candidate;
}

/**
 * 扫描项目根 skills/ 目录下的 SKILL.md 与附属资源文件并同步到 SQLite（保留用户对 builtin 的开关与全部 custom 技能）。
 */
export function syncBuiltinSkills(
  db: DatabaseSync,
  customSkillsDir?: string,
): { skills: SkillItem[]; syncedCount: number } {
  const skillsDir = customSkillsDir ?? getSkillsDir();
  let syncedCount = 0;

  if (fs.existsSync(skillsDir)) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(skillsDir, { withFileTypes: true });
    } catch (err) {
      console.warn('[skills] 扫描内置技能目录失败:', err instanceof Error ? err.message : err);
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        continue;
      }
      const dirSlug = entry.name.trim().toLowerCase();
      if (!SKILL_SLUG_RE.test(dirSlug)) {
        console.warn(`[skills] 跳过非法技能目录名: ${entry.name}`);
        continue;
      }

      const skillAbsDir = path.join(skillsDir, entry.name);
      const filePath = path.join(skillAbsDir, 'SKILL.md');
      if (!fs.existsSync(filePath)) {
        continue;
      }

      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size > MAX_SKILL_MD_BYTES) {
          console.warn(`[skills] 技能文件超过 64KB 上限或非普通文件，已跳过: ${filePath}`);
          continue;
        }

        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = parseSkillMarkdown(raw, dirSlug);
        if (!parsed) {
          console.warn(`[skills] 技能 Frontmatter 解析失败，已跳过: ${filePath}`);
          continue;
        }
        if (Buffer.byteLength(parsed.contentMd, 'utf8') > MAX_SKILL_MD_BYTES) {
          console.warn(`[skills] 技能正文超过 64KB，已跳过: ${filePath}`);
          continue;
        }

        const bundleFiles = scanSkillBundleFiles(skillAbsDir);
        const res = upsertBuiltinSkill(db, {
          ...parsed,
          files: bundleFiles,
          hasScripts: bundleFiles.some((f) => f.kind === 'script'),
          storageDir: toProjectRelativePosixPath(skillAbsDir),
        });
        if (res.synced) {
          syncedCount += 1;
        }
      } catch (err) {
        console.warn(
          `[skills] 读取技能文件失败 (${filePath}):`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  return {
    skills: listSkills(db, { scope: 'global' }),
    syncedCount,
  };
}

/**
 * 读取指定 Skill 包内的某个附属文件（带严格路径白名单与符号链接防逃逸校验）。
 */
export function readSkillBundleFile(
  db: DatabaseSync,
  lookup: { id?: string; slug?: string },
  rawRelPath: string,
  ownerId?: string | null,
): SkillFileDetailResponse {
  const effectiveOwnerId = siteConfigService.getConfig(db).allowUserCustomSkills
    ? normalizePersonalOwnerId(ownerId)
    : null;
  const skill = lookup.id
    ? getSkillRecordById(db, lookup.id)
    : lookup.slug
      ? resolveSkillRecordBySlug(db, lookup.slug.trim().toLowerCase(), effectiveOwnerId, false)
      : null;

  if (!skill) {
    throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
  }

  const validated = validateSkillBundleFilePath(rawRelPath);
  const bundleDir = resolveSkillBundleDir(skill);
  if (!bundleDir || !fs.existsSync(bundleDir)) {
    throw new AppError(404, 'SKILL_FILE_NOT_FOUND', `技能包文件不存在：${validated.path}`);
  }

  const absFile = path.resolve(bundleDir, validated.path);
  if (!isPathInsideDir(absFile, bundleDir) || !fs.existsSync(absFile)) {
    throw new AppError(404, 'SKILL_FILE_NOT_FOUND', `技能包文件不存在：${validated.path}`);
  }

  const realRoot = fs.realpathSync(bundleDir);
  const realFile = fs.realpathSync(absFile);
  if (!isPathInsideDir(realFile, realRoot)) {
    throw new AppError(400, 'INVALID_SKILL_FILE_PATH', '禁止通过符号链接越界读取技能文件');
  }

  const stat = fs.statSync(realFile);
  if (!stat.isFile()) {
    throw new AppError(404, 'SKILL_FILE_NOT_FOUND', `目标不是普通文件：${validated.path}`);
  }
  if (stat.size > MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES) {
    throw new AppError(400, 'SKILL_FILE_TOO_LARGE', `文件 ${validated.path} 超过 200KB 上限`);
  }

  const content = fs.readFileSync(realFile, 'utf8');
  return {
    path: validated.path,
    kind: validated.kind,
    content,
    sizeBytes: stat.size,
  };
}

function writeSkillMdToDir(skillDir: string, skill: SkillItem): void {
  const mdPath = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(mdPath)) {
    fs.writeFileSync(mdPath, skill.contentMd, 'utf8');
  }
}

/**
 * 在自定义 Skill 包内新建或覆写附属文件，同步落盘到 data/skills/<slug>/ 并刷新数据库元数据。
 */
export function upsertCustomSkillBundleFile(
  db: DatabaseSync,
  skillId: string,
  rawRelPath: string,
  content: string,
): { skill: SkillItem; file: SkillFileDetailResponse } {
  const existing = getSkillRecordById(db, skillId);
  if (!existing) {
    throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
  }
  if (existing.source === 'builtin') {
    throw new AppError(
      400,
      'BUILTIN_SKILL_READONLY',
      '内置精选 Skill 为只读，不可修改或添加附属文件',
    );
  }

  const validated = validateSkillBundleFilePath(rawRelPath);
  const sizeBytes = Buffer.byteLength(content, 'utf8');
  if (sizeBytes > MAX_SKILL_BUNDLE_SINGLE_FILE_BYTES) {
    throw new AppError(
      400,
      'SKILL_FILE_TOO_LARGE',
      `文件 ${validated.path} 大小为 ${Math.ceil(sizeBytes / 1024)}KB，超过 200KB 上限`,
    );
  }

  const bundleDir = resolveSkillBundleDir(existing);
  if (!bundleDir) {
    throw new AppError(400, 'INVALID_SKILL_SLUG', '无法定位技能包存储目录');
  }

  fs.mkdirSync(bundleDir, { recursive: true });
  writeSkillMdToDir(bundleDir, existing);

  const absTarget = path.resolve(bundleDir, validated.path);
  if (!isPathInsideDir(absTarget, bundleDir)) {
    throw new AppError(400, 'INVALID_SKILL_FILE_PATH', '非法目标路径');
  }

  const existedBefore = fs.existsSync(absTarget);
  const prevContent = existedBefore ? fs.readFileSync(absTarget) : null;

  fs.mkdirSync(path.dirname(absTarget), { recursive: true });
  fs.writeFileSync(absTarget, content, 'utf8');

  const scanned = scanSkillBundleFiles(bundleDir);
  const totalBytes = scanned.reduce((sum, f) => sum + f.sizeBytes, 0);
  if (scanned.length > MAX_SKILL_BUNDLE_FILES || totalBytes > MAX_SKILL_BUNDLE_TOTAL_BYTES) {
    // 回滚此次写入
    if (prevContent !== null) {
      fs.writeFileSync(absTarget, prevContent);
    } else {
      fs.rmSync(absTarget, { force: true });
    }
    throw new AppError(
      400,
      'SKILL_BUNDLE_QUOTA_EXCEEDED',
      `Skill 包超出配额限制（最多 ${MAX_SKILL_BUNDLE_FILES} 个文件且总计不超过 4MB）`,
    );
  }

  const updated = updateSkill(db, skillId, {
    files: scanned,
    hasScripts: scanned.some((f) => f.kind === 'script'),
    storageDir: toProjectRelativePosixPath(bundleDir),
  })!;

  return {
    skill: updated,
    file: {
      path: validated.path,
      kind: validated.kind,
      content,
      sizeBytes,
    },
  };
}

function pruneEmptyParentDirs(startDir: string, stopDir: string): void {
  let current = path.resolve(startDir);
  const root = path.resolve(stopDir);
  while (current !== root && isPathInsideDir(current, root)) {
    try {
      const items = fs.readdirSync(current);
      if (items.length === 0) {
        fs.rmdirSync(current);
        current = path.dirname(current);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

/**
 * 删除自定义 Skill 包内的指定附属文件并刷新数据库清单。
 */
export function deleteCustomSkillBundleFile(
  db: DatabaseSync,
  skillId: string,
  rawRelPath: string,
): { skill: SkillItem } {
  const existing = getSkillRecordById(db, skillId);
  if (!existing) {
    throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
  }
  if (existing.source === 'builtin') {
    throw new AppError(
      400,
      'BUILTIN_SKILL_READONLY',
      '内置精选 Skill 为只读，不可删除附属文件',
    );
  }

  const validated = validateSkillBundleFilePath(rawRelPath);
  const bundleDir = resolveSkillBundleDir(existing);
  if (!bundleDir || !fs.existsSync(bundleDir)) {
    throw new AppError(404, 'SKILL_FILE_NOT_FOUND', `技能包文件不存在：${validated.path}`);
  }

  const absTarget = path.resolve(bundleDir, validated.path);
  if (!isPathInsideDir(absTarget, bundleDir) || !fs.existsSync(absTarget)) {
    throw new AppError(404, 'SKILL_FILE_NOT_FOUND', `技能包文件不存在：${validated.path}`);
  }

  fs.rmSync(absTarget, { force: true });
  pruneEmptyParentDirs(path.dirname(absTarget), bundleDir);

  const scanned = scanSkillBundleFiles(bundleDir);
  const updated = updateSkill(db, skillId, {
    files: scanned,
    hasScripts: scanned.some((f) => f.kind === 'script'),
    storageDir: toProjectRelativePosixPath(bundleDir),
  })!;

  return { skill: updated };
}

function writeSkillBundleToDisk(
  target: { ownerId: string | null; skillId?: string; slug: string },
  skillMd: string,
  files: Array<{ path: string; content: string }>,
): { absDir: string; storageDir: string; entries: SkillFileEntry[] } {
  const userSkillsRoot = getUserSkillsDir();
  let targetDir: string;
  if (target.ownerId) {
    const resolvedPersonal = target.skillId
      ? resolvePersonalSkillDirStrict(target.ownerId, target.skillId)
      : null;
    if (!resolvedPersonal) {
      throw new AppError(400, 'INVALID_SKILL_SLUG', '非法的个人技能存储目录');
    }
    targetDir = resolvedPersonal;
  } else {
    if (RESERVED_GLOBAL_SKILL_SLUGS.has(target.slug)) {
      throw new AppError(400, 'INVALID_SKILL_SLUG', `slug "${target.slug}" 为系统保留名称，请更换其他名称`);
    }
    targetDir = path.join(userSkillsRoot, target.slug);
    if (
      !isPathInsideDir(targetDir, userSkillsRoot) ||
      isPathInsideDir(targetDir, getPersonalSkillsUsersRoot())
    ) {
      throw new AppError(400, 'INVALID_SKILL_SLUG', `非法技能目录名：${target.slug}`);
    }
  }

  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'SKILL.md'), skillMd, 'utf8');

  const entries: SkillFileEntry[] = [];
  for (const file of files) {
    const validated = validateSkillBundleFilePath(file.path);
    const absPath = path.resolve(targetDir, validated.path);
    if (!isPathInsideDir(absPath, targetDir)) {
      throw new AppError(400, 'INVALID_SKILL_FILE_PATH', `非法文件路径：${file.path}`);
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, file.content, 'utf8');
    entries.push({
      path: validated.path,
      kind: validated.kind,
      sizeBytes: Buffer.byteLength(file.content, 'utf8'),
    });
  }

  entries.sort((a, b) => a.path.localeCompare(b.path));
  return {
    absDir: targetDir,
    storageDir: toProjectRelativePosixPath(targetDir),
    entries,
  };
}

/**
 * 从 .zip 字节流导入完整 Skill Bundle 2.0：
 * - 全局技能落盘至 data/skills/<slug>/；
 * - 个人技能强制隔离落盘至 data/skills/users/<ownerId>/<skillId>/。
 */
export function importSkillFromZip(
  db: DatabaseSync,
  zipBuffer: Buffer,
  fileName?: string,
  options?: { ownerId?: string | null },
): ImportSkillZipResponse {
  const ownerId = normalizePersonalOwnerId(options?.ownerId);
  if (ownerId) {
    const existingCount = countPersonalSkillsByOwner(db, ownerId);
    if (existingCount >= MAX_PERSONAL_SKILLS_PER_USER) {
      throw new AppError(
        400,
        'PERSONAL_SKILL_LIMIT_EXCEEDED',
        `个人技能数量已达上限（最多 ${MAX_PERSONAL_SKILLS_PER_USER} 个），请先删除不需要的个人技能后再导入`,
      );
    }
  }

  const extracted = extractSkillZip(zipBuffer);
  const fallbackSlugSource = extracted.suggestedSlug || fileName || 'imported-skill';
  const parsed = parseSkillMarkdownFlexible(extracted.skillMd, fallbackSlugSource);

  if (!ownerId && RESERVED_GLOBAL_SKILL_SLUGS.has(parsed.slug)) {
    throw new AppError(
      400,
      'INVALID_SKILL_SLUG',
      `slug "${parsed.slug}" 为系统保留名称，请修改 SKILL.md 中的 slug 后重新导入`,
    );
  }

  const conflict = getSkillBySlug(db, parsed.slug, ownerId);
  if (conflict) {
    throw new AppError(
      409,
      'SKILL_SLUG_CONFLICT',
      conflict.source === 'builtin'
        ? `禁止覆盖内置精选 Skill（slug: ${parsed.slug}），请修改 SKILL.md 中的 slug 后重新导入`
        : ownerId
          ? `你的个人技能中已存在相同 slug：${parsed.slug}`
          : `已存在相同 slug 的技能：${parsed.slug}`,
    );
  }

  const skillId = crypto.randomUUID();
  const { absDir, storageDir, entries } = writeSkillBundleToDisk(
    { ownerId, skillId, slug: parsed.slug },
    extracted.skillMd,
    extracted.files.map((f) => ({ path: f.path, content: f.content })),
  );

  try {
    const skill = createCustomSkill(db, {
      id: skillId,
      ownerId,
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      triggerHint: parsed.triggerHint,
      contentMd: parsed.contentMd,
      stacks: parsed.stacks,
      tags: parsed.tags,
      enabled: parsed.defaultEnabled,
      files: entries,
      hasScripts: entries.some((f) => f.kind === 'script'),
      storageDir,
    });
    return {
      skill,
      importedFiles: entries.length + 1,
    };
  } catch (err) {
    fs.rmSync(absDir, { recursive: true, force: true });
    if (ownerId) {
      pruneEmptyParentDirs(path.dirname(absDir), getPersonalSkillsUsersRoot());
    }
    throw err;
  }
}

/**
 * 删除自定义 Skill 并同步清理其受控磁盘目录（全局或个人隔离目录）。
 */
export function deleteCustomSkillWithDisk(db: DatabaseSync, skillId: string): void {
  const existing = getSkillRecordById(db, skillId);
  if (!existing) {
    throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
  }
  if (existing.source === 'builtin') {
    throw new AppError(
      400,
      'BUILTIN_SKILL_DELETE_FORBIDDEN',
      '内置精选 Skill 不可删除，可通过开关停用',
    );
  }

  deleteSkill(db, skillId);

  const dirToClean = resolveSkillBundleDir(existing);
  const userSkillsRoot = getUserSkillsDir();
  if (
    dirToClean &&
    isPathInsideDir(dirToClean, userSkillsRoot) &&
    path.resolve(dirToClean).toLowerCase() !== path.resolve(userSkillsRoot).toLowerCase()
  ) {
    fs.rmSync(dirToClean, { recursive: true, force: true });
    if (existing.ownerId) {
      pruneEmptyParentDirs(path.dirname(dirToClean), getPersonalSkillsUsersRoot());
    }
  }
}

/**
 * 供插件市场安装 kind='skill' 技能包插件使用：写入全局磁盘目录并入库关联 plugin_id。
 */
export function installMarketplaceSkillBundle(
  db: DatabaseSync,
  pluginId: string,
  bundle: {
    slug: string;
    skillMd: string;
    files?: Array<{ path: string; content: string }>;
  },
  enabled = true,
): SkillItem {
  const parsed = parseSkillMarkdownFlexible(bundle.skillMd, bundle.slug);
  const existing = getSkillRecordBySlug(db, parsed.slug, null);
  if (existing && existing.pluginId !== pluginId) {
    throw new AppError(
      409,
      'SKILL_SLUG_CONFLICT',
      `技能 slug "${parsed.slug}" 已被其他技能占用，无法安装该技能包插件`,
    );
  }

  const { storageDir, entries } = writeSkillBundleToDisk(
    { ownerId: null, slug: parsed.slug },
    bundle.skillMd,
    bundle.files ?? [],
  );

  if (existing) {
    return updateSkill(db, existing.id, {
      name: parsed.name,
      description: parsed.description,
      triggerHint: parsed.triggerHint,
      contentMd: parsed.contentMd,
      stacks: parsed.stacks,
      tags: parsed.tags,
      enabled,
      files: entries,
      hasScripts: entries.some((f) => f.kind === 'script'),
      storageDir,
      pluginId,
    })!;
  }

  return createCustomSkill(db, {
    ownerId: null,
    slug: parsed.slug,
    name: parsed.name,
    description: parsed.description,
    triggerHint: parsed.triggerHint,
    contentMd: parsed.contentMd,
    stacks: parsed.stacks,
    tags: parsed.tags,
    enabled,
    files: entries,
    hasScripts: entries.some((f) => f.kind === 'script'),
    storageDir,
    pluginId,
  });
}

export function removeMarketplaceSkillBundles(db: DatabaseSync, pluginId: string): void {
  const records = listSkillRecordsByPluginId(db, pluginId);
  const userSkillsRoot = getUserSkillsDir();
  deleteSkillsByPluginId(db, pluginId);

  for (const rec of records) {
    const dir = resolveSkillBundleDir(rec);
    if (
      dir &&
      isPathInsideDir(dir, userSkillsRoot) &&
      path.resolve(dir).toLowerCase() !== path.resolve(userSkillsRoot).toLowerCase()
    ) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

export function matchesSkillStack(
  skill: SkillItem,
  frontendStack: FrontendStack,
  backendStack: BackendStack,
): boolean {
  if (skill.stacks.length === 0) {
    return true;
  }
  if (skill.stacks.includes(frontendStack)) {
    return true;
  }
  if (backendStack !== 'none' && skill.stacks.includes(backendStack)) {
    return true;
  }
  return false;
}

/**
 * 为本轮 Agent 生成解析两类技能（支持多租户隔离：全站公共 + 当前用户个人项，同名 slug 优先取个人项）：
 * - explicitSkills：用户在输入框显式挂载的技能（最多 3 个），将直接注入系统提示词正文；
 * - catalogSkills：其余已启用且匹配当前技术栈的技能，以单行目录供 load_skill 按需调用。
 */
export function resolveSkillsForGeneration(
  db: DatabaseSync,
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  requestedSlugs?: string[],
  ownerId?: string | null,
): {
  explicitSkills: SkillItem[];
  catalogSkills: SkillItem[];
} {
  const effectiveOwnerId = siteConfigService.getConfig(db).allowUserCustomSkills
    ? normalizePersonalOwnerId(ownerId)
    : null;
  const visibleSkills = listSkills(db, {
    ownerId: effectiveOwnerId,
    scope: 'workspace',
  });

  const effectiveBySlug = new Map<string, SkillItem>();
  for (const skill of visibleSkills) {
    if (!skill.enabled) {
      continue;
    }
    const prev = effectiveBySlug.get(skill.slug);
    // 同名 slug 优先采用当前用户的个人技能覆盖全站公共技能
    if (!prev || (skill.ownerId && !prev.ownerId)) {
      effectiveBySlug.set(skill.slug, skill);
    }
  }

  const explicitSkills: SkillItem[] = [];
  const explicitSet = new Set<string>();

  if (Array.isArray(requestedSlugs)) {
    for (const rawSlug of requestedSlugs) {
      if (explicitSkills.length >= MAX_EXPLICIT_SKILLS) {
        break;
      }
      const slug = rawSlug.trim().toLowerCase();
      if (!slug || explicitSet.has(slug)) {
        continue;
      }
      const skill = effectiveBySlug.get(slug);
      if (skill) {
        explicitSkills.push(skill);
        explicitSet.add(slug);
      }
    }
  }

  const catalogSkills = Array.from(effectiveBySlug.values()).filter(
    (skill) =>
      !explicitSet.has(skill.slug) &&
      matchesSkillStack(skill, frontendStack, backendStack),
  );

  return { explicitSkills, catalogSkills };
}

export function loadEnabledSkillBySlug(
  db: DatabaseSync,
  slug: string,
  ownerId?: string | null,
): SkillItem | null {
  const clean = slug.trim().toLowerCase();
  if (!clean) {
    return null;
  }
  const effectiveOwnerId = siteConfigService.getConfig(db).allowUserCustomSkills
    ? normalizePersonalOwnerId(ownerId)
    : null;
  const record = resolveSkillRecordBySlug(db, clean, effectiveOwnerId, true);
  if (!record || !record.enabled) {
    return null;
  }
  return toSkillItem(record);
}

export function getSkillByIdStrict(db: DatabaseSync, id: string): SkillItem {
  const skill = getSkillById(db, id);
  if (!skill) {
    throw new AppError(404, 'SKILL_NOT_FOUND', '技能不存在');
  }
  return skill;
}
