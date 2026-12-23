import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type BackendStack,
  type CustomTemplateItem,
  type FrontendStack,
  type McpApprovalPolicy,
  type McpServerItem,
  type McpServerStatus,
  type McpToolSummary,
  type McpTransportType,
  type PluginKind,
  type PluginManifest,
  type PluginPermission,
  type PluginSourceType,
  type ProviderApiFormat,
  type SkillFileEntry,
  type SkillItem,
} from '@snapbuild/shared';
import { withTransaction } from '../index.js';
import {
  type Row,
  type ProviderConfigRow,
  type SkillRecord,
  type McpServerRecord,
  type InstalledPluginRecord,
  mapProviderConfigRow,
  mapSkillRecordRow,
  toSkillItem,
  mapMcpServerRecordRow,
  toMcpServerItem,
  mapInstalledPluginRecordRow,
  mapCustomTemplateRow,
} from './shared.js';

// ========================= Multi-tenant Ownership Helpers =========================

export type CapabilityListScope = 'workspace' | 'global' | 'all';

export interface CapabilityListOptions {
  ownerId?: string | null;
  scope?: CapabilityListScope;
}

/**
 * 统一归一化个人能力归属用户 ID：
 * - null / undefined / 空串 / anon_*（匿名游客）统一归为 null（仅可访问全站公共能力）；
 * - 兼容传入 usr_<userId> 或裸 <userId>，落库与匹配统一使用裸 <userId>。
 */
export function normalizePersonalOwnerId(ownerId?: string | null): string | null {
  if (typeof ownerId !== 'string') {
    return null;
  }
  const trimmed = ownerId.trim();
  if (!trimmed || trimmed.startsWith('anon_')) {
    return null;
  }
  if (trimmed.startsWith('usr_')) {
    const bare = trimmed.slice(4).trim();
    return bare || null;
  }
  return trimmed;
}

function attachSkillOwnership(row: Row): SkillRecord {
  const base = mapSkillRecordRow(row);
  const ownerId = row.owner_id == null ? null : String(row.owner_id);
  return {
    ...base,
    ownerId,
    scope: ownerId ? 'personal' : 'global',
  };
}

function attachMcpOwnership(row: Row): McpServerRecord {
  const base = mapMcpServerRecordRow(row);
  const ownerId = row.owner_id == null ? null : String(row.owner_id);
  return {
    ...base,
    ownerId,
    scope: ownerId ? 'personal' : 'global',
  };
}

// ========================= Skills =========================

export function listSkillRecords(
  db: DatabaseSync,
  options?: CapabilityListOptions,
): SkillRecord[] {
  const ownerId = normalizePersonalOwnerId(options?.ownerId);
  const scope: CapabilityListScope = options?.scope ?? (ownerId ? 'workspace' : 'global');

  let rows: Row[];
  if (scope === 'all') {
    rows = db
      .prepare(
        `SELECT * FROM skills
         ORDER BY CASE WHEN owner_id IS NULL THEN 0 ELSE 1 END,
                  CASE WHEN source = 'builtin' THEN 0 ELSE 1 END,
                  created_at ASC, slug ASC`,
      )
      .all() as Row[];
  } else if (scope === 'workspace' && ownerId) {
    rows = db
      .prepare(
        `SELECT * FROM skills
         WHERE owner_id IS NULL OR owner_id = ?
         ORDER BY CASE WHEN owner_id IS NULL THEN 0 ELSE 1 END,
                  CASE WHEN source = 'builtin' THEN 0 ELSE 1 END,
                  created_at ASC, slug ASC`,
      )
      .all(ownerId) as Row[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM skills
         WHERE owner_id IS NULL
         ORDER BY CASE WHEN source = 'builtin' THEN 0 ELSE 1 END,
                  created_at ASC, slug ASC`,
      )
      .all() as Row[];
  }
  return rows.map(attachSkillOwnership);
}

export function listSkills(
  db: DatabaseSync,
  options?: CapabilityListOptions,
): SkillItem[] {
  return listSkillRecords(db, options).map(toSkillItem);
}

export function getSkillRecordById(db: DatabaseSync, id: string): SkillRecord | null {
  const row = db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row | undefined;
  return row ? attachSkillOwnership(row) : null;
}

export function getSkillRecordBySlug(
  db: DatabaseSync,
  slug: string,
  ownerId?: string | null,
): SkillRecord | null {
  const normOwner = normalizePersonalOwnerId(ownerId);
  const row = normOwner
    ? (db
        .prepare('SELECT * FROM skills WHERE owner_id = ? AND slug = ?')
        .get(normOwner, slug) as Row | undefined)
    : (db
        .prepare('SELECT * FROM skills WHERE owner_id IS NULL AND slug = ?')
        .get(slug) as Row | undefined);
  return row ? attachSkillOwnership(row) : null;
}

/**
 * 运行时按 slug 解析可见技能：优先匹配用户个人项，再回退全站公共项（游客仅可见公共项）。
 */
export function resolveSkillRecordBySlug(
  db: DatabaseSync,
  slug: string,
  ownerId?: string | null,
  onlyEnabled = false,
): SkillRecord | null {
  const normOwner = normalizePersonalOwnerId(ownerId);
  const enabledClause = onlyEnabled ? ' AND enabled = 1' : '';
  const row = normOwner
    ? (db
        .prepare(
          `SELECT * FROM skills
           WHERE slug = ? AND (owner_id = ? OR owner_id IS NULL)${enabledClause}
           ORDER BY enabled DESC, CASE WHEN owner_id = ? THEN 0 ELSE 1 END
           LIMIT 1`,
        )
        .get(slug, normOwner, normOwner) as Row | undefined)
    : (db
        .prepare(
          `SELECT * FROM skills
           WHERE slug = ? AND owner_id IS NULL${enabledClause}
           LIMIT 1`,
        )
        .get(slug) as Row | undefined);
  return row ? attachSkillOwnership(row) : null;
}

export function countPersonalSkillsByOwner(db: DatabaseSync, ownerId: string): number {
  const normOwner = normalizePersonalOwnerId(ownerId);
  if (!normOwner) {
    return 0;
  }
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM skills WHERE owner_id = ?')
    .get(normOwner) as Row | undefined;
  return Number(row?.c ?? 0);
}

export function listSkillRecordsByPluginId(db: DatabaseSync, pluginId: string): SkillRecord[] {
  const rows = db
    .prepare('SELECT * FROM skills WHERE plugin_id = ? ORDER BY slug ASC')
    .all(pluginId) as Row[];
  return rows.map(attachSkillOwnership);
}

export function getSkillById(db: DatabaseSync, id: string): SkillItem | null {
  const record = getSkillRecordById(db, id);
  return record ? toSkillItem(record) : null;
}

export function getSkillBySlug(
  db: DatabaseSync,
  slug: string,
  ownerId?: string | null,
): SkillItem | null {
  const record = getSkillRecordBySlug(db, slug, ownerId);
  return record ? toSkillItem(record) : null;
}

export function createCustomSkill(
  db: DatabaseSync,
  input: {
    id?: string;
    ownerId?: string | null;
    slug: string;
    name: string;
    description: string;
    triggerHint: string;
    contentMd: string;
    stacks: Array<FrontendStack | BackendStack>;
    tags: string[];
    enabled: boolean;
    files?: SkillFileEntry[];
    hasScripts?: boolean;
    storageDir?: string | null;
    pluginId?: string | null;
  },
): SkillItem {
  const id = input.id?.trim() || crypto.randomUUID();
  const ownerId = normalizePersonalOwnerId(input.ownerId);
  const now = Date.now();
  const files = input.files ?? [];
  const hasScripts = input.hasScripts ?? files.some((f) => f.kind === 'script');
  db.prepare(
    `INSERT INTO skills (
      id, owner_id, slug, name, description, trigger_hint, content_md,
      stacks_json, tags_json, source, enabled,
      files_json, has_scripts, storage_dir, plugin_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    ownerId,
    input.slug,
    input.name,
    input.description,
    input.triggerHint,
    input.contentMd,
    JSON.stringify(input.stacks),
    JSON.stringify(input.tags),
    input.enabled ? 1 : 0,
    JSON.stringify(files),
    hasScripts ? 1 : 0,
    input.storageDir ?? null,
    input.pluginId ?? null,
    now,
    now,
  );
  return getSkillById(db, id)!;
}

export function updateSkill(
  db: DatabaseSync,
  id: string,
  patch: {
    name?: string;
    description?: string;
    triggerHint?: string;
    contentMd?: string;
    stacks?: Array<FrontendStack | BackendStack>;
    tags?: string[];
    enabled?: boolean;
    files?: SkillFileEntry[];
    hasScripts?: boolean;
    storageDir?: string | null;
    pluginId?: string | null;
  },
): SkillItem | null {
  const existing = getSkillRecordById(db, id);
  if (!existing) {
    return null;
  }

  const nextFiles = patch.files ?? existing.files ?? [];
  const nextHasScripts =
    patch.hasScripts !== undefined
      ? patch.hasScripts
      : patch.files !== undefined
        ? nextFiles.some((f) => f.kind === 'script')
        : Boolean(existing.hasScripts);
  const nextStorageDir =
    patch.storageDir !== undefined ? patch.storageDir : existing.storageDir;
  const nextPluginId = patch.pluginId !== undefined ? patch.pluginId : (existing.pluginId ?? null);

  const now = Date.now();
  db.prepare(
    `UPDATE skills
     SET name = ?, description = ?, trigger_hint = ?, content_md = ?,
         stacks_json = ?, tags_json = ?, enabled = ?,
         files_json = ?, has_scripts = ?, storage_dir = ?, plugin_id = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name ?? existing.name,
    patch.description ?? existing.description,
    patch.triggerHint ?? existing.triggerHint,
    patch.contentMd ?? existing.contentMd,
    JSON.stringify(patch.stacks ?? existing.stacks),
    JSON.stringify(patch.tags ?? existing.tags),
    (patch.enabled ?? existing.enabled) ? 1 : 0,
    JSON.stringify(nextFiles),
    nextHasScripts ? 1 : 0,
    nextStorageDir,
    nextPluginId,
    now,
    id,
  );
  return getSkillById(db, id);
}

export function setSkillsEnabledByPluginId(
  db: DatabaseSync,
  pluginId: string,
  enabled: boolean,
): void {
  db.prepare('UPDATE skills SET enabled = ?, updated_at = ? WHERE plugin_id = ?').run(
    enabled ? 1 : 0,
    Date.now(),
    pluginId,
  );
}

export function deleteSkillsByPluginId(db: DatabaseSync, pluginId: string): number {
  const res = db.prepare('DELETE FROM skills WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes);
}

export function deleteSkill(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM skills WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

/**
 * 同步内置精选 Skill：
 * - 已有同 slug 的 custom 记录时跳过，绝不覆盖用户自定义技能；
 * - 已有同 slug 的 builtin 记录时仅刷新文案、元数据和附属文件清单，保留用户调整过的 enabled 开关。
 */
export function upsertBuiltinSkill(
  db: DatabaseSync,
  input: {
    slug: string;
    name: string;
    description: string;
    triggerHint: string;
    contentMd: string;
    stacks: Array<FrontendStack | BackendStack>;
    tags: string[];
    defaultEnabled: boolean;
    files?: SkillFileEntry[];
    hasScripts?: boolean;
    storageDir?: string | null;
  },
): { synced: boolean; skill: SkillItem } {
  const existing = getSkillRecordBySlug(db, input.slug, null);
  const now = Date.now();
  const files = input.files ?? [];
  const hasScripts = input.hasScripts ?? files.some((f) => f.kind === 'script');

  if (existing) {
    if (existing.source === 'custom') {
      return { synced: false, skill: toSkillItem(existing) };
    }
    db.prepare(
      `UPDATE skills
       SET name = ?, description = ?, trigger_hint = ?, content_md = ?,
           stacks_json = ?, tags_json = ?,
           files_json = ?, has_scripts = ?, storage_dir = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      input.name,
      input.description,
      input.triggerHint,
      input.contentMd,
      JSON.stringify(input.stacks),
      JSON.stringify(input.tags),
      JSON.stringify(files),
      hasScripts ? 1 : 0,
      input.storageDir ?? null,
      now,
      existing.id,
    );
    return { synced: true, skill: getSkillById(db, existing.id)! };
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO skills (
      id, owner_id, slug, name, description, trigger_hint, content_md,
      stacks_json, tags_json, source, enabled,
      files_json, has_scripts, storage_dir, plugin_id,
      created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 'builtin', ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    input.slug,
    input.name,
    input.description,
    input.triggerHint,
    input.contentMd,
    JSON.stringify(input.stacks),
    JSON.stringify(input.tags),
    input.defaultEnabled ? 1 : 0,
    JSON.stringify(files),
    hasScripts ? 1 : 0,
    input.storageDir ?? null,
    now,
    now,
  );
  return { synced: true, skill: getSkillById(db, id)! };
}


// ========================= Provider Configs =========================

export function listProviderConfigRows(db: DatabaseSync): ProviderConfigRow[] {
  const rows = db.prepare('SELECT * FROM provider_configs').all() as Row[];
  return rows.map(mapProviderConfigRow);
}

export function getProviderConfigRow(
  db: DatabaseSync,
  providerId: string,
): ProviderConfigRow | null {
  const row = db
    .prepare('SELECT * FROM provider_configs WHERE provider_id = ?')
    .get(providerId) as Row | undefined;
  return row ? mapProviderConfigRow(row) : null;
}

export function upsertProviderConfigAtomic(
  db: DatabaseSync,
  input: {
    providerId: string;
    configJson: string;
    encryptedSecrets: string;
    enabled?: boolean;
    setActive?: boolean;
    isCustom?: boolean;
    apiFormat?: ProviderApiFormat | null;
    displayName?: string | null;
    description?: string | null;
  },
): ProviderConfigRow {
  return withTransaction(db, () => {
    const now = Date.now();
    const existing = getProviderConfigRow(db, input.providerId);
    const shouldBeEnabled =
      input.setActive
        ? 1
        : input.enabled !== undefined
          ? input.enabled
            ? 1
            : 0
          : existing
            ? existing.enabled
              ? 1
              : 0
            : 1;
    const shouldBeActive =
      shouldBeEnabled === 0 ? 0 : input.setActive ? 1 : existing?.isActive ? 1 : 0;
    const isCustom =
      input.isCustom !== undefined ? (input.isCustom ? 1 : 0) : existing?.isCustom ? 1 : 0;
    const apiFormat =
      input.apiFormat !== undefined ? input.apiFormat : (existing?.apiFormat ?? null);
    const displayName =
      input.displayName !== undefined ? input.displayName : (existing?.displayName ?? null);
    const description =
      input.description !== undefined ? input.description : (existing?.description ?? null);

    if (input.setActive) {
      db.prepare('UPDATE provider_configs SET is_active = 0').run();
    }

    db.prepare(
      `INSERT INTO provider_configs (
         provider_id, enabled, is_active, config_json, encrypted_secrets,
         is_custom, api_format, display_name, description, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id) DO UPDATE SET
         enabled = excluded.enabled,
         is_active = excluded.is_active,
         config_json = excluded.config_json,
         encrypted_secrets = excluded.encrypted_secrets,
         is_custom = excluded.is_custom,
         api_format = excluded.api_format,
         display_name = excluded.display_name,
         description = excluded.description,
         updated_at = excluded.updated_at`,
    ).run(
      input.providerId,
      shouldBeEnabled,
      shouldBeActive,
      input.configJson,
      input.encryptedSecrets,
      isCustom,
      apiFormat,
      displayName,
      description,
      now,
    );

    return getProviderConfigRow(db, input.providerId)!;
  });
}

export function deleteProviderConfigRow(db: DatabaseSync, providerId: string): boolean {
  const res = db
    .prepare('DELETE FROM provider_configs WHERE provider_id = ?')
    .run(providerId);
  return Number(res.changes ?? 0) > 0;
}


// ========================= MCP Servers =========================

export function listMcpServerRecords(
  db: DatabaseSync,
  options?: CapabilityListOptions,
): McpServerRecord[] {
  const ownerId = normalizePersonalOwnerId(options?.ownerId);
  const scope: CapabilityListScope = options?.scope ?? (ownerId ? 'workspace' : 'global');

  let rows: Row[];
  if (scope === 'all') {
    rows = db
      .prepare(
        `SELECT * FROM mcp_servers
         ORDER BY CASE WHEN owner_id IS NULL THEN 0 ELSE 1 END,
                  created_at ASC, slug ASC`,
      )
      .all() as Row[];
  } else if (scope === 'workspace' && ownerId) {
    rows = db
      .prepare(
        `SELECT * FROM mcp_servers
         WHERE owner_id IS NULL OR owner_id = ?
         ORDER BY CASE WHEN owner_id IS NULL THEN 0 ELSE 1 END,
                  created_at ASC, slug ASC`,
      )
      .all(ownerId) as Row[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM mcp_servers
         WHERE owner_id IS NULL
         ORDER BY created_at ASC, slug ASC`,
      )
      .all() as Row[];
  }
  return rows.map(attachMcpOwnership);
}

export function listMcpServers(
  db: DatabaseSync,
  options?: CapabilityListOptions,
): McpServerItem[] {
  return listMcpServerRecords(db, options).map(toMcpServerItem);
}

export function getMcpServerRecordById(db: DatabaseSync, id: string): McpServerRecord | null {
  const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
  return row ? attachMcpOwnership(row) : null;
}

export function getMcpServerRecordBySlug(
  db: DatabaseSync,
  slug: string,
  ownerId?: string | null,
): McpServerRecord | null {
  const normOwner = normalizePersonalOwnerId(ownerId);
  const row = normOwner
    ? (db
        .prepare('SELECT * FROM mcp_servers WHERE owner_id = ? AND slug = ?')
        .get(normOwner, slug) as Row | undefined)
    : (db
        .prepare('SELECT * FROM mcp_servers WHERE owner_id IS NULL AND slug = ?')
        .get(slug) as Row | undefined);
  return row ? attachMcpOwnership(row) : null;
}

export function countPersonalMcpServersByOwner(db: DatabaseSync, ownerId: string): number {
  const normOwner = normalizePersonalOwnerId(ownerId);
  if (!normOwner) {
    return 0;
  }
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM mcp_servers WHERE owner_id = ?')
    .get(normOwner) as Row | undefined;
  return Number(row?.c ?? 0);
}

export function listMcpServerRecordsByPluginId(
  db: DatabaseSync,
  pluginId: string,
): McpServerRecord[] {
  const rows = db
    .prepare('SELECT * FROM mcp_servers WHERE plugin_id = ? ORDER BY slug ASC')
    .all(pluginId) as Row[];
  return rows.map(attachMcpOwnership);
}

export function createMcpServerRecord(
  db: DatabaseSync,
  input: {
    ownerId?: string | null;
    slug: string;
    name: string;
    description: string;
    transport: McpTransportType;
    endpointUrl: string | null;
    command: string | null;
    args: string[];
    headers: Record<string, string>;
    encryptedSecrets: string;
    approvalPolicy: McpApprovalPolicy;
    enabled: boolean;
    pluginId?: string | null;
  },
): McpServerRecord {
  const id = crypto.randomUUID();
  const ownerId = normalizePersonalOwnerId(input.ownerId);
  const now = Date.now();
  db.prepare(
    `INSERT INTO mcp_servers (
      id, owner_id, slug, name, description, transport, endpoint_url, command,
      args_json, headers_json, encrypted_secrets, approval_policy,
      enabled, cached_tools_json, last_status, last_error, last_checked_at,
      plugin_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'unknown', NULL, NULL, ?, ?, ?)`,
  ).run(
    id,
    ownerId,
    input.slug,
    input.name,
    input.description,
    input.transport,
    input.endpointUrl,
    input.command,
    JSON.stringify(input.args),
    JSON.stringify(input.headers),
    input.encryptedSecrets,
    input.approvalPolicy,
    input.enabled ? 1 : 0,
    input.pluginId ?? null,
    now,
    now,
  );
  return getMcpServerRecordById(db, id)!;
}

export function updateMcpServerRecord(
  db: DatabaseSync,
  id: string,
  patch: {
    name?: string;
    description?: string;
    endpointUrl?: string | null;
    command?: string | null;
    args?: string[];
    headers?: Record<string, string>;
    encryptedSecrets?: string;
    approvalPolicy?: McpApprovalPolicy;
    enabled?: boolean;
  },
): McpServerRecord | null {
  const existing = getMcpServerRecordById(db, id);
  if (!existing) {
    return null;
  }

  const now = Date.now();
  db.prepare(
    `UPDATE mcp_servers
     SET name = ?, description = ?, endpoint_url = ?, command = ?,
         args_json = ?, headers_json = ?, encrypted_secrets = ?,
         approval_policy = ?, enabled = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name ?? existing.name,
    patch.description ?? existing.description,
    patch.endpointUrl !== undefined ? patch.endpointUrl : existing.endpointUrl,
    patch.command !== undefined ? patch.command : existing.command,
    JSON.stringify(patch.args ?? existing.args),
    JSON.stringify(patch.headers ?? existing.headers),
    patch.encryptedSecrets !== undefined ? patch.encryptedSecrets : existing.encryptedSecrets,
    patch.approvalPolicy ?? existing.approvalPolicy,
    (patch.enabled ?? existing.enabled) ? 1 : 0,
    now,
    id,
  );
  return getMcpServerRecordById(db, id);
}

export function updateMcpServerProbeResult(
  db: DatabaseSync,
  id: string,
  probe: {
    cachedTools: McpToolSummary[];
    lastStatus: McpServerStatus;
    lastError: string | null;
    lastCheckedAt: number;
  },
): McpServerRecord | null {
  db.prepare(
    `UPDATE mcp_servers
     SET cached_tools_json = ?, last_status = ?, last_error = ?, last_checked_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    JSON.stringify(probe.cachedTools),
    probe.lastStatus,
    probe.lastError,
    probe.lastCheckedAt,
    Date.now(),
    id,
  );
  return getMcpServerRecordById(db, id);
}

export function setMcpServersEnabledByPluginId(
  db: DatabaseSync,
  pluginId: string,
  enabled: boolean,
): void {
  db.prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE plugin_id = ?').run(
    enabled ? 1 : 0,
    Date.now(),
    pluginId,
  );
}

export function deleteMcpServer(db: DatabaseSync, id: string): boolean {
  const res = db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function deleteMcpServersByPluginId(db: DatabaseSync, pluginId: string): number {
  const res = db.prepare('DELETE FROM mcp_servers WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes);
}


// ========================= Installed Plugins =========================

export function listInstalledPluginRecords(db: DatabaseSync): InstalledPluginRecord[] {
  const rows = db
    .prepare('SELECT * FROM installed_plugins ORDER BY installed_at DESC, plugin_id ASC')
    .all() as Row[];
  return rows.map(mapInstalledPluginRecordRow);
}

export function getInstalledPluginRecord(
  db: DatabaseSync,
  pluginId: string,
): InstalledPluginRecord | null {
  const row = db
    .prepare('SELECT * FROM installed_plugins WHERE plugin_id = ?')
    .get(pluginId) as Row | undefined;
  return row ? mapInstalledPluginRecordRow(row) : null;
}

export function upsertInstalledPluginRecord(
  db: DatabaseSync,
  input: {
    pluginId: string;
    kind: PluginKind;
    sourceType: PluginSourceType;
    version: string;
    enabled: boolean;
    manifest: PluginManifest;
    config: Record<string, string | number | boolean>;
    encryptedSecrets: string;
    codePath: string | null;
    codeSha256: string | null;
    codeApproved: boolean;
    permissions: PluginPermission[];
  },
): InstalledPluginRecord {
  const now = Date.now();
  db.prepare(
    `INSERT INTO installed_plugins (
      plugin_id, kind, source_type, version, enabled, manifest_json,
      config_json, encrypted_secrets, code_path, code_sha256, code_approved,
      permissions_json, installed_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(plugin_id) DO UPDATE SET
      kind = excluded.kind,
      source_type = excluded.source_type,
      version = excluded.version,
      enabled = excluded.enabled,
      manifest_json = excluded.manifest_json,
      config_json = excluded.config_json,
      encrypted_secrets = excluded.encrypted_secrets,
      code_path = excluded.code_path,
      code_sha256 = excluded.code_sha256,
      code_approved = excluded.code_approved,
      permissions_json = excluded.permissions_json,
      updated_at = excluded.updated_at`,
  ).run(
    input.pluginId,
    input.kind,
    input.sourceType,
    input.version,
    input.enabled ? 1 : 0,
    JSON.stringify(input.manifest),
    JSON.stringify(input.config),
    input.encryptedSecrets,
    input.codePath,
    input.codeSha256,
    input.codeApproved ? 1 : 0,
    JSON.stringify(input.permissions),
    now,
    now,
  );
  return getInstalledPluginRecord(db, input.pluginId)!;
}

export function updateInstalledPluginRecord(
  db: DatabaseSync,
  pluginId: string,
  patch: {
    enabled?: boolean;
    config?: Record<string, string | number | boolean>;
    encryptedSecrets?: string;
  },
): InstalledPluginRecord | null {
  const existing = getInstalledPluginRecord(db, pluginId);
  if (!existing) {
    return null;
  }

  db.prepare(
    `UPDATE installed_plugins
     SET enabled = ?, config_json = ?, encrypted_secrets = ?, updated_at = ?
     WHERE plugin_id = ?`,
  ).run(
    (patch.enabled ?? existing.enabled) ? 1 : 0,
    JSON.stringify(patch.config ?? existing.config),
    patch.encryptedSecrets !== undefined ? patch.encryptedSecrets : existing.encryptedSecrets,
    Date.now(),
    pluginId,
  );
  return getInstalledPluginRecord(db, pluginId);
}

export function deleteInstalledPluginRecord(db: DatabaseSync, pluginId: string): boolean {
  const res = db.prepare('DELETE FROM installed_plugins WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes) > 0;
}


// ========================= Custom Templates =========================

export function listCustomTemplates(
  db: DatabaseSync,
  onlyEnabled = false,
): CustomTemplateItem[] {
  const rows = onlyEnabled
    ? (db
        .prepare('SELECT * FROM custom_templates WHERE enabled = 1 ORDER BY updated_at DESC, slug ASC')
        .all() as Row[])
    : (db
        .prepare('SELECT * FROM custom_templates ORDER BY updated_at DESC, slug ASC')
        .all() as Row[]);
  return rows.map(mapCustomTemplateRow);
}

export function getCustomTemplateBySlug(
  db: DatabaseSync,
  slug: string,
): CustomTemplateItem | null {
  const row = db.prepare('SELECT * FROM custom_templates WHERE slug = ?').get(slug) as
    | Row
    | undefined;
  return row ? mapCustomTemplateRow(row) : null;
}

export function upsertCustomTemplate(
  db: DatabaseSync,
  input: {
    slug: string;
    pluginId: string | null;
    title: string;
    description: string;
    prompt: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    tags: string[];
    enabled: boolean;
  },
): CustomTemplateItem {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO custom_templates (
      id, slug, plugin_id, title, description, prompt,
      frontend_stack, backend_stack, tags_json, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      plugin_id = excluded.plugin_id,
      title = excluded.title,
      description = excluded.description,
      prompt = excluded.prompt,
      frontend_stack = excluded.frontend_stack,
      backend_stack = excluded.backend_stack,
      tags_json = excluded.tags_json,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at`,
  ).run(
    id,
    input.slug,
    input.pluginId,
    input.title,
    input.description,
    input.prompt,
    input.frontendStack,
    input.backendStack,
    JSON.stringify(input.tags),
    input.enabled ? 1 : 0,
    now,
    now,
  );
  return getCustomTemplateBySlug(db, input.slug)!;
}

export function setCustomTemplatesEnabledByPluginId(
  db: DatabaseSync,
  pluginId: string,
  enabled: boolean,
): void {
  db.prepare('UPDATE custom_templates SET enabled = ?, updated_at = ? WHERE plugin_id = ?').run(
    enabled ? 1 : 0,
    Date.now(),
    pluginId,
  );
}

export function deleteCustomTemplatesByPluginId(db: DatabaseSync, pluginId: string): number {
  const res = db.prepare('DELETE FROM custom_templates WHERE plugin_id = ?').run(pluginId);
  return Number(res.changes);
}
