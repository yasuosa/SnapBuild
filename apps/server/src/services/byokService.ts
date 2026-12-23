import type { DatabaseSync } from 'node:sqlite';
import type {
  TestProviderResponse,
  UpdateUserByokRequest,
  UserByokProviderItem,
  UserByokSettingsResponse,
} from '@snapbuild/shared';
import {
  deleteUserProviderConfigRow,
  getUserByokPref,
  getUserProviderConfigRow,
  listUserProviderConfigRows,
  upsertUserByokPref,
  upsertUserProviderConfigAtomic,
  type UserProviderConfigRow,
} from '../db/repositories.js';
import type { LLMProviderPlugin } from '../llm/plugin.js';
import { providerRegistry, type ResolvedProviderRuntime } from '../llm/registry.js';
import { decryptSecrets, encryptSecrets, maskSecret } from '../security/keyVault.js';
import { validateExternalUrl } from '../security/urlGuard.js';
import { AppError } from '../utils/httpError.js';
import { siteConfigService } from './siteConfigService.js';

type ConfigMap = Record<string, string | number | boolean>;

const OFFICIAL_BYOK_BASE_URLS = new Set([
  'https://api.deepseek.com/v1',
  'https://api.openai.com/v1',
  'https://openrouter.ai/api/v1',
  'https://api.anthropic.com',
  'https://api.anthropic.com/v1',
  'https://generativelanguage.googleapis.com',
  'https://generativelanguage.googleapis.com/v1beta',
]);

function normalizeUrlForCompare(raw: string): string {
  return raw.trim().replace(/\/+$/, '').toLowerCase();
}

function getEligibleByokPlugins(): LLMProviderPlugin[] {
  const plugins: LLMProviderPlugin[] = [];
  for (const id of providerRegistry.getLoadedPluginIds()) {
    const plugin = providerRegistry.getPlugin(id);
    // 个人 BYOK 仅展示标准协议与外部插件，不泄露管理员在后台创建的自定义平台渠道名
    if (plugin && plugin.meta.requiresApiKey && !plugin.meta.isCustom) {
      plugins.push(plugin);
    }
  }
  return plugins;
}

function requireEligibleByokPlugin(providerId: string): LLMProviderPlugin {
  const plugin = providerRegistry.getPlugin(providerId);
  if (!plugin) {
    throw new AppError(404, 'PROVIDER_NOT_FOUND', `未找到 AI 模型插件：${providerId}`);
  }
  if (!plugin.meta.requiresApiKey) {
    throw new AppError(
      400,
      'BYOK_PROVIDER_NOT_SUPPORTED',
      `模型插件「${plugin.meta.name}」不支持配置个人 API Key`,
    );
  }
  return plugin;
}

function getSchemaDefaults(plugin: LLMProviderPlugin): ConfigMap {
  const defaults: ConfigMap = {};
  for (const field of plugin.meta.configSchema) {
    if (!field.secret && field.defaultValue !== undefined) {
      defaults[field.key] = field.defaultValue;
    }
  }
  return defaults;
}

function parseSavedConfigJson(raw: string | null | undefined): ConfigMap {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: ConfigMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function getOfficialUrlsForPlugin(plugin: LLMProviderPlugin): Set<string> {
  const urls = new Set<string>(OFFICIAL_BYOK_BASE_URLS);
  const addIfOfficialHttps = (candidate: unknown) => {
    if (typeof candidate !== 'string' || !candidate.trim()) return;
    try {
      const parsed = new URL(candidate.trim());
      const host = parsed.hostname.toLowerCase();
      if (
        parsed.protocol === 'https:' &&
        host !== 'localhost' &&
        !host.endsWith('.localhost') &&
        host !== '127.0.0.1' &&
        host !== '::1'
      ) {
        urls.add(normalizeUrlForCompare(parsed.href));
      }
    } catch {
      // 忽略无效默认 URL
    }
  };

  for (const field of plugin.meta.configSchema) {
    if (field.type === 'url' || field.key === 'baseUrl') {
      addIfOfficialHttps(field.defaultValue);
    }
    if (field.options) {
      for (const opt of field.options) {
        if (opt.presets?.baseUrl) {
          addIfOfficialHttps(opt.presets.baseUrl);
        }
      }
    }
  }
  return urls;
}

/**
 * 个人 BYOK 自定义端点 SSRF 防护：除官方内置云端默认地址外，
 * 一律通过 DNS 全量解析校验禁止访问本机回环、私网网段及云元数据地址。
 */
export async function assertSafeByokUrls(
  plugin: LLMProviderPlugin,
  config: ConfigMap,
): Promise<void> {
  const officialUrls = getOfficialUrlsForPlugin(plugin);
  const urlKeys = new Set<string>(['baseUrl']);
  for (const field of plugin.meta.configSchema) {
    if (field.type === 'url') {
      urlKeys.add(field.key);
    }
  }

  for (const key of urlKeys) {
    const rawVal = config[key];
    if (typeof rawVal !== 'string') {
      continue;
    }
    const trimmed = rawVal.trim();
    if (!trimmed) {
      continue;
    }
    if (officialUrls.has(normalizeUrlForCompare(trimmed))) {
      continue;
    }
    await validateExternalUrl(trimmed, { allowLoopback: false, strictNoLoopback: true });
  }
}

function computeByokIsConfigured(
  plugin: LLMProviderPlugin,
  config: ConfigMap,
  secrets: Record<string, string>,
): boolean {
  if (plugin.meta.id === 'openai-compatible') {
    const baseUrl = String(config.baseUrl ?? '').trim();
    const model = String(config.model ?? '').trim();
    return Boolean(baseUrl && model && secrets.apiKey?.trim());
  }

  for (const field of plugin.meta.configSchema) {
    if (!field.required) {
      continue;
    }
    if (field.secret) {
      if (!secrets[field.key]?.trim()) {
        return false;
      }
    } else {
      const val = config[field.key];
      if (val === undefined || val === null || String(val).trim() === '') {
        return false;
      }
    }
  }

  const secretFields = plugin.meta.configSchema.filter((f) => f.secret);
  if (secretFields.length > 0) {
    return secretFields.some((f) => Boolean(secrets[f.key]?.trim()));
  }
  return false;
}

function resolveUserPluginState(
  plugin: LLMProviderPlugin,
  row: UserProviderConfigRow | null,
  overrides?: { config?: ConfigMap; secrets?: Record<string, string>; clearSecrets?: string[] },
): {
  config: ConfigMap;
  secrets: Record<string, string>;
  isConfigured: boolean;
  updatedAt: number | null;
} {
  const secretFieldKeys = new Set(
    plugin.meta.configSchema.filter((f) => f.secret).map((f) => f.key),
  );
  secretFieldKeys.add('apiKey');

  const defaults = getSchemaDefaults(plugin);
  const savedConfig = parseSavedConfigJson(row?.configJson);
  const savedSecrets = decryptSecrets(row?.encryptedSecrets);

  const mergedConfig: ConfigMap = {
    ...defaults,
    ...savedConfig,
  };
  if (overrides?.config) {
    for (const [k, v] of Object.entries(overrides.config)) {
      if (!secretFieldKeys.has(k)) {
        mergedConfig[k] = v;
      }
    }
  }

  const mergedSecrets: Record<string, string> = { ...savedSecrets };
  if (overrides?.clearSecrets) {
    for (const key of overrides.clearSecrets) {
      delete mergedSecrets[key];
    }
  }
  if (overrides?.secrets) {
    for (const [k, v] of Object.entries(overrides.secrets)) {
      if (typeof v === 'string' && v.trim()) {
        mergedSecrets[k] = v.trim();
      }
    }
  }

  const isConfigured = computeByokIsConfigured(plugin, mergedConfig, mergedSecrets);
  return {
    config: mergedConfig,
    secrets: mergedSecrets,
    isConfigured,
    updatedAt: row?.updatedAt ?? null,
  };
}

function buildMaskedSecrets(secrets: Record<string, string>): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(secrets)) {
    if (v) {
      masked[k] = maskSecret(v);
    }
  }
  return masked;
}

export function getUserByokSettings(
  db: DatabaseSync,
  ownerId: string,
): UserByokSettingsResponse {
  const allowUserByok = siteConfigService.getConfig(db).allowUserByok;
  const pref = getUserByokPref(db, ownerId);
  const rows = listUserProviderConfigRows(db, ownerId);
  const rowMap = new Map<string, UserProviderConfigRow>();
  for (const row of rows) {
    rowMap.set(row.providerId, row);
  }

  const plugins = getEligibleByokPlugins();
  const resolvedStates = plugins.map((plugin) => {
    const row = rowMap.get(plugin.meta.id) ?? null;
    const state = resolveUserPluginState(plugin, row);
    return { plugin, row, state };
  });

  const configuredIds = new Set(
    resolvedStates.filter((s) => s.state.isConfigured).map((s) => s.plugin.meta.id),
  );

  let activeProviderId: string | null = null;
  if (pref?.activeProviderId && configuredIds.has(pref.activeProviderId)) {
    activeProviderId = pref.activeProviderId;
  } else {
    const activeRow = resolvedStates.find((s) => s.row?.isActive && s.state.isConfigured);
    if (activeRow) {
      activeProviderId = activeRow.plugin.meta.id;
    } else {
      const firstConfigured = resolvedStates.find((s) => s.state.isConfigured);
      activeProviderId = firstConfigured ? firstConfigured.plugin.meta.id : null;
    }
  }

  const providers: UserByokProviderItem[] = resolvedStates.map(({ plugin, state }) => ({
    providerId: plugin.meta.id,
    name: plugin.meta.name,
    isConfigured: state.isConfigured,
    isActive: activeProviderId === plugin.meta.id,
    config: state.config,
    maskedSecrets: buildMaskedSecrets(state.secrets),
    updatedAt: state.updatedAt,
  }));

  return {
    allowUserByok,
    usePersonalKey: Boolean(pref?.usePersonalKey && activeProviderId),
    activeProviderId,
    providers,
  };
}

export function hasActiveUserByok(db: DatabaseSync, ownerId: string): boolean {
  if (!siteConfigService.getConfig(db).allowUserByok) {
    return false;
  }
  const pref = getUserByokPref(db, ownerId);
  if (!pref?.usePersonalKey) {
    return false;
  }
  const rows = listUserProviderConfigRows(db, ownerId);
  for (const row of rows) {
    const plugin = providerRegistry.getPlugin(row.providerId);
    if (!plugin || !plugin.meta.requiresApiKey) {
      continue;
    }
    const state = resolveUserPluginState(plugin, row);
    if (state.isConfigured) {
      return true;
    }
  }
  return false;
}

export async function updateUserByokProvider(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
  req: UpdateUserByokRequest,
): Promise<UserByokSettingsResponse> {
  if (!siteConfigService.getConfig(db).allowUserByok) {
    throw new AppError(403, 'BYOK_DISABLED', '当前站点管理员已关闭个人 API Key（BYOK）功能');
  }

  const plugin = requireEligibleByokPlugin(providerId);
  const existingRow = getUserProviderConfigRow(db, ownerId, providerId);
  const existingState = resolveUserPluginState(plugin, existingRow, {
    config: req.config,
    secrets: req.secrets,
    clearSecrets: req.clearSecrets,
  });

  // 禁止将个人自定义 Base URL 指向私网、回环地址或云元数据接口
  await assertSafeByokUrls(plugin, existingState.config);

  const pref = getUserByokPref(db, ownerId);
  const shouldSetActive =
    req.setActive === true || (!pref?.activeProviderId && existingState.isConfigured);

  upsertUserProviderConfigAtomic(db, {
    ownerId,
    providerId,
    enabled: existingState.isConfigured,
    configJson: JSON.stringify(existingState.config),
    encryptedSecrets: encryptSecrets(existingState.secrets),
    setActive: shouldSetActive,
  });

  const nextActiveProviderId = shouldSetActive
    ? providerId
    : (pref?.activeProviderId ?? (existingState.isConfigured ? providerId : null));
  const nextUsePersonalKey =
    req.usePersonalKey !== undefined ? req.usePersonalKey : (pref?.usePersonalKey ?? false);

  upsertUserByokPref(db, {
    ownerId,
    usePersonalKey: nextUsePersonalKey && Boolean(nextActiveProviderId),
    activeProviderId: nextActiveProviderId,
  });

  return getUserByokSettings(db, ownerId);
}

export function deleteUserByokProvider(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
): UserByokSettingsResponse {
  requireEligibleByokPlugin(providerId);
  deleteUserProviderConfigRow(db, ownerId, providerId);

  const pref = getUserByokPref(db, ownerId);
  const remaining = getUserByokSettings(db, ownerId);
  const fallbackActive = remaining.providers.find((p) => p.isConfigured)?.providerId ?? null;

  if (pref) {
    const nextActive =
      pref.activeProviderId === providerId ? fallbackActive : (pref.activeProviderId ?? fallbackActive);
    upsertUserByokPref(db, {
      ownerId,
      activeProviderId: nextActive,
      usePersonalKey: nextActive ? pref.usePersonalKey : false,
    });
  }

  return getUserByokSettings(db, ownerId);
}

export function toggleUserByokMode(
  db: DatabaseSync,
  ownerId: string,
  usePersonalKey: boolean,
): UserByokSettingsResponse {
  if (usePersonalKey && !siteConfigService.getConfig(db).allowUserByok) {
    throw new AppError(403, 'BYOK_DISABLED', '当前站点管理员已关闭个人 API Key（BYOK）功能');
  }

  const current = getUserByokSettings(db, ownerId);
  if (usePersonalKey && !current.activeProviderId) {
    throw new AppError(
      400,
      'BYOK_NOT_CONFIGURED',
      '请先配置至少一个可用的个人模型 API Key 后再开启个人 Key 模式',
    );
  }

  upsertUserByokPref(db, {
    ownerId,
    usePersonalKey,
    activeProviderId: current.activeProviderId,
  });

  return getUserByokSettings(db, ownerId);
}

export async function testUserByokProvider(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
  overrides?: {
    config?: Record<string, string | number | boolean>;
    secrets?: Record<string, string>;
    clearSecrets?: string[];
  },
  signal?: AbortSignal,
): Promise<TestProviderResponse> {
  if (!siteConfigService.getConfig(db).allowUserByok) {
    throw new AppError(403, 'BYOK_DISABLED', '当前站点管理员已关闭个人 API Key（BYOK）功能');
  }

  const start = Date.now();
  const plugin = requireEligibleByokPlugin(providerId);
  const existingRow = getUserProviderConfigRow(db, ownerId, providerId);
  const resolved = resolveUserPluginState(plugin, existingRow, overrides);

  await assertSafeByokUrls(plugin, resolved.config);

  if (!resolved.isConfigured) {
    return {
      ok: false,
      message: '请先填写完整的个人 API Key 与必填配置后再测试连接',
      latencyMs: Date.now() - start,
    };
  }

  const mergedForPlugin: Record<string, unknown> = {
    ...resolved.config,
    ...resolved.secrets,
  };
  try {
    return await plugin.testConnection(mergedForPlugin, signal);
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : '连接探测失败',
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 为指定归属主体解析本次代码生成实际使用的模型运行时配置：
 * - 当站点开启 allowUserByok、用户开启 usePersonalKey 且存在已配置的个人 BYOK
 *   （优先匹配 requestedProviderId，其次个人激活项）时，返回个人加密 BYOK 配置及 isByok: true；
 * - 否则回落到平台托管模型配置，返回 isByok: false。
 */
export function resolveRuntimeProviderForOwner(
  db: DatabaseSync,
  ownerId: string,
  requestedProviderId?: string,
): {
  providerId: string;
  runtime: ResolvedProviderRuntime;
  isByok: boolean;
} {
  const allowUserByok = siteConfigService.getConfig(db).allowUserByok;
  const pref = allowUserByok ? getUserByokPref(db, ownerId) : null;

  if (allowUserByok && pref?.usePersonalKey) {
    const rows = listUserProviderConfigRows(db, ownerId);
    const configuredCandidates: Array<{
      providerId: string;
      isActive: boolean;
      plugin: LLMProviderPlugin;
      config: ConfigMap;
      secrets: Record<string, string>;
    }> = [];

    for (const row of rows) {
      const plugin = providerRegistry.getPlugin(row.providerId);
      if (!plugin || !plugin.meta.requiresApiKey) {
        continue;
      }
      const state = resolveUserPluginState(plugin, row);
      if (state.isConfigured) {
        configuredCandidates.push({
          providerId: row.providerId,
          isActive: row.isActive,
          plugin,
          config: state.config,
          secrets: state.secrets,
        });
      }
    }

    const chosen =
      (requestedProviderId
        ? configuredCandidates.find((c) => c.providerId === requestedProviderId)
        : undefined) ??
      (pref.activeProviderId
        ? configuredCandidates.find((c) => c.providerId === pref.activeProviderId)
        : undefined) ??
      configuredCandidates.find((c) => c.isActive) ??
      configuredCandidates[0];

    if (chosen) {
      const model =
        (typeof chosen.config.model === 'string' && chosen.config.model.trim()) ||
        chosen.plugin.meta.defaultModels[0]?.id ||
        'default';
      return {
        providerId: chosen.providerId,
        runtime: {
          plugin: chosen.plugin,
          config: chosen.config,
          secrets: chosen.secrets,
          model,
          isConfigured: true,
          enabled: true,
        },
        isByok: true,
      };
    }
  }

  const canUseRequested =
    requestedProviderId && providerRegistry.isProviderEnabled(requestedProviderId);
  const effectiveProviderId = canUseRequested
    ? requestedProviderId
    : providerRegistry.getActiveProviderId();
  const runtime = providerRegistry.getResolvedRuntimeConfig(effectiveProviderId);
  return {
    providerId: effectiveProviderId,
    runtime,
    isByok: false,
  };
}
