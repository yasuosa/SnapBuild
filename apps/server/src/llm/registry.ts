import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ProviderSettingsItem,
  TestProviderResponse,
  UpdateProviderConfigRequest,
} from '@snapbuild/shared';
import {
  getProviderConfigRow,
  listProviderConfigRows,
  upsertProviderConfigAtomic,
  type ProviderConfigRow,
} from '../db/repositories.js';
import { decryptSecrets, encryptSecrets, maskSecret } from '../security/keyVault.js';
import { AppError } from '../utils/httpError.js';
import { getPluginsDir } from '../utils/paths.js';
import type { LLMProviderPlugin } from './plugin.js';
import { claudePlugin } from './providers/claude.js';
import { demoPlugin } from './providers/demo.js';
import { geminiPlugin } from './providers/gemini.js';
import { openaiCompatiblePlugin } from './providers/openaiCompatible.js';
import { isLocalhostUrl } from './providers/streamHelpers.js';

type ConfigMap = Record<string, string | number | boolean>;

const BUILTIN_PLUGINS: LLMProviderPlugin[] = [
  demoPlugin,
  openaiCompatiblePlugin,
  claudePlugin,
  geminiPlugin,
];

function isValidPlugin(candidate: unknown): candidate is LLMProviderPlugin {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  const obj = candidate as Record<string, unknown>;
  const meta = obj.meta as Record<string, unknown> | undefined;
  if (!meta || typeof meta !== 'object') {
    return false;
  }
  if (
    typeof meta.id !== 'string' ||
    !meta.id.trim() ||
    typeof meta.name !== 'string' ||
    typeof meta.description !== 'string' ||
    !Array.isArray(meta.configSchema) ||
    !Array.isArray(meta.defaultModels)
  ) {
    return false;
  }
  if (typeof obj.testConnection !== 'function' || typeof obj.streamGenerate !== 'function') {
    return false;
  }
  return true;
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

function getEnvFallback(providerId: string): {
  config: ConfigMap;
  secrets: Record<string, string>;
} {
  const config: ConfigMap = {};
  const secrets: Record<string, string> = {};

  if (providerId === 'openai-compatible') {
    if (process.env.DEEPSEEK_API_KEY?.trim()) {
      secrets.apiKey = process.env.DEEPSEEK_API_KEY.trim();
      config.preset = 'deepseek';
      config.baseUrl = 'https://api.deepseek.com/v1';
      config.model = 'deepseek-chat';
    } else if (process.env.OPENAI_API_KEY?.trim()) {
      secrets.apiKey = process.env.OPENAI_API_KEY.trim();
      config.preset = 'openai';
      config.baseUrl = process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1';
      config.model = 'gpt-4o';
    } else if (process.env.OPENAI_BASE_URL?.trim()) {
      config.baseUrl = process.env.OPENAI_BASE_URL.trim();
    }
  } else if (providerId === 'claude') {
    if (process.env.ANTHROPIC_API_KEY?.trim()) {
      secrets.apiKey = process.env.ANTHROPIC_API_KEY.trim();
    }
  } else if (providerId === 'gemini') {
    if (process.env.GEMINI_API_KEY?.trim()) {
      secrets.apiKey = process.env.GEMINI_API_KEY.trim();
    }
  }

  return { config, secrets };
}

function parseSavedConfigJson(raw: string | null | undefined): ConfigMap {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const result: ConfigMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        result[k] = v;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export interface ResolvedProviderRuntime {
  plugin: LLMProviderPlugin;
  config: ConfigMap;
  secrets: Record<string, string>;
  model: string;
  isConfigured: boolean;
}

class ProviderPluginRegistry {
  private readonly plugins = new Map<string, LLMProviderPlugin>();
  private readonly builtinIds = new Set<string>();
  private db: DatabaseSync | null = null;
  private initialized = false;

  async init(db: DatabaseSync, customPluginsDir?: string): Promise<void> {
    this.db = db;
    this.plugins.clear();
    this.builtinIds.clear();

    for (const plugin of BUILTIN_PLUGINS) {
      this.plugins.set(plugin.meta.id, plugin);
      this.builtinIds.add(plugin.meta.id);
    }

    const pluginsDir = customPluginsDir ?? getPluginsDir();
    await this.scanExternalPlugins(pluginsDir);
    this.ensureDefaultActiveProvider();
    this.initialized = true;
  }

  private async scanExternalPlugins(pluginsDir: string): Promise<void> {
    if (!fs.existsSync(pluginsDir)) {
      return;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
    } catch (err) {
      console.warn('[registry] 扫描外部插件目录失败:', err instanceof Error ? err.message : err);
      return;
    }

    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const name = entry.name;
      if (
        name.startsWith('_') ||
        name.includes('.example.') ||
        (!name.endsWith('.mjs') && !name.endsWith('.js'))
      ) {
        continue;
      }

      const fullPath = path.join(pluginsDir, name);
      try {
        const imported = (await import(pathToFileURL(fullPath).href)) as { default?: unknown };
        const candidate = imported?.default;
        if (!isValidPlugin(candidate)) {
          console.warn(`[registry] 外部插件 ${name} 缺少必选字段或方法，已跳过`);
          continue;
        }
        if (this.builtinIds.has(candidate.meta.id)) {
          console.warn(
            `[registry] 外部插件 ${name} 尝试覆盖内置插件 id="${candidate.meta.id}"，已拒绝并跳过`,
          );
          continue;
        }
        if (this.plugins.has(candidate.meta.id)) {
          console.warn(
            `[registry] 外部插件 ${name} 与已加载插件 id="${candidate.meta.id}" 重复，已跳过`,
          );
          continue;
        }

        const normalizedPlugin: LLMProviderPlugin = {
          ...candidate,
          meta: {
            ...candidate.meta,
            isBuiltin: false,
          },
        };
        this.plugins.set(normalizedPlugin.meta.id, normalizedPlugin);
        console.log(`[registry] 已加载外部 AI 插件: ${normalizedPlugin.meta.id} (${name})`);
      } catch (err) {
        console.warn(
          `[registry] 加载外部插件 ${name} 异常，已跳过:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  private ensureDefaultActiveProvider(): void {
    const db = this.requireDb();
    const rows = listProviderConfigRows(db);
    const hasValidActive = rows.some((row) => row.isActive && this.plugins.has(row.providerId));
    if (!hasValidActive) {
      upsertProviderConfigAtomic(db, {
        providerId: 'demo',
        configJson: JSON.stringify(getSchemaDefaults(demoPlugin)),
        encryptedSecrets: '',
        setActive: true,
      });
    }
  }

  private requireDb(): DatabaseSync {
    if (!this.db) {
      throw new AppError(500, 'REGISTRY_NOT_INITIALIZED', 'Provider 注册中心尚未初始化');
    }
    return this.db;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  getLoadedPluginIds(): string[] {
    return Array.from(this.plugins.keys());
  }

  getPlugin(providerId: string): LLMProviderPlugin | undefined {
    return this.plugins.get(providerId);
  }

  isBuiltinPlugin(providerId: string): boolean {
    return this.builtinIds.has(providerId);
  }

  /**
   * 动态热注册第三方或市场 Provider 插件（禁止覆盖内置插件）。
   */
  registerDynamicPlugin(plugin: LLMProviderPlugin): void {
    const id = plugin.meta.id.trim();
    if (!id) {
      throw new AppError(400, 'INVALID_PROVIDER_PLUGIN', 'Provider 插件缺少有效 meta.id');
    }
    if (this.builtinIds.has(id)) {
      throw new AppError(400, 'BUILTIN_PROVIDER_CONFLICT', `禁止覆盖内置模型插件：${id}`);
    }
    this.plugins.set(id, {
      ...plugin,
      meta: {
        ...plugin.meta,
        id,
        isBuiltin: false,
      },
    });
  }

  /**
   * 动态热注销第三方或市场 Provider 插件；若当前正处于激活状态则自动回退到 demo。
   */
  unregisterDynamicPlugin(providerId: string): void {
    if (this.builtinIds.has(providerId)) {
      return;
    }
    this.plugins.delete(providerId);
    if (this.db) {
      this.ensureDefaultActiveProvider();
    }
  }

  getActiveProviderId(): string {
    const db = this.requireDb();
    const rows = listProviderConfigRows(db);
    const active = rows.find((row) => row.isActive && this.plugins.has(row.providerId));
    return active ? active.providerId : 'demo';
  }

  private computeIsConfigured(
    plugin: LLMProviderPlugin,
    config: ConfigMap,
    secrets: Record<string, string>,
  ): boolean {
    if (!plugin.meta.requiresApiKey) {
      return true;
    }

    if (plugin.meta.id === 'openai-compatible') {
      const baseUrl = String(config.baseUrl ?? '').trim();
      const model = String(config.model ?? '').trim();
      const isLocal = isLocalhostUrl(baseUrl) || config.preset === 'ollama';
      if (isLocal) {
        return Boolean(baseUrl && model);
      }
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
    return true;
  }

  private buildResolvedState(
    plugin: LLMProviderPlugin,
    row: ProviderConfigRow | null,
    overrides?: { config?: ConfigMap; secrets?: Record<string, string>; clearSecrets?: string[] },
  ): {
    config: ConfigMap;
    secrets: Record<string, string>;
    isConfigured: boolean;
    updatedAt: number | null;
  } {
    const defaults = getSchemaDefaults(plugin);
    const envFallback = getEnvFallback(plugin.meta.id);
    const savedConfig = parseSavedConfigJson(row?.configJson);
    const savedSecrets = decryptSecrets(row?.encryptedSecrets);

    const mergedConfig: ConfigMap = {
      ...defaults,
      ...envFallback.config,
      ...savedConfig,
      ...(overrides?.config ?? {}),
    };

    const mergedSecrets: Record<string, string> = {
      ...envFallback.secrets,
      ...savedSecrets,
    };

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

    const isConfigured = this.computeIsConfigured(plugin, mergedConfig, mergedSecrets);
    return {
      config: mergedConfig,
      secrets: mergedSecrets,
      isConfigured,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  getProviderSettingsItem(providerId: string): ProviderSettingsItem {
    const db = this.requireDb();
    const plugin = this.plugins.get(providerId);
    if (!plugin) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `未找到 AI 模型插件：${providerId}`);
    }

    const row = getProviderConfigRow(db, providerId);
    const activeProviderId = this.getActiveProviderId();
    const resolved = this.buildResolvedState(plugin, row);

    const maskedSecrets: Record<string, string> = {};
    for (const [k, v] of Object.entries(resolved.secrets)) {
      if (v) {
        maskedSecrets[k] = maskSecret(v);
      }
    }

    return {
      meta: plugin.meta,
      isActive: activeProviderId === providerId,
      isConfigured: resolved.isConfigured,
      config: resolved.config,
      maskedSecrets,
      updatedAt: resolved.updatedAt,
    };
  }

  getProviderSettingsList(): ProviderSettingsItem[] {
    return Array.from(this.plugins.keys()).map((id) => this.getProviderSettingsItem(id));
  }

  /**
   * 仅供后端内部模型调用使用，返回解密后的完整运行时配置。
   */
  getResolvedRuntimeConfig(
    providerId: string,
    overrides?: { config?: ConfigMap; secrets?: Record<string, string>; clearSecrets?: string[] },
  ): ResolvedProviderRuntime {
    const db = this.requireDb();
    const plugin = this.plugins.get(providerId);
    if (!plugin) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `未找到 AI 模型插件：${providerId}`);
    }

    const row = getProviderConfigRow(db, providerId);
    const resolved = this.buildResolvedState(plugin, row, overrides);
    const model =
      (typeof resolved.config.model === 'string' && resolved.config.model.trim()) ||
      plugin.meta.defaultModels[0]?.id ||
      'default';

    return {
      plugin,
      config: resolved.config,
      secrets: resolved.secrets,
      model,
      isConfigured: resolved.isConfigured,
    };
  }

  updateProviderConfig(
    providerId: string,
    req: UpdateProviderConfigRequest,
  ): { provider: ProviderSettingsItem; activeProviderId: string } {
    const db = this.requireDb();
    const plugin = this.plugins.get(providerId);
    if (!plugin) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `未找到 AI 模型插件：${providerId}`);
    }

    const existingRow = getProviderConfigRow(db, providerId);
    const existingConfig = parseSavedConfigJson(existingRow?.configJson);
    const existingSecrets = decryptSecrets(existingRow?.encryptedSecrets);

    const secretFieldKeys = new Set(
      plugin.meta.configSchema.filter((f) => f.secret).map((f) => f.key),
    );

    const nextConfig: ConfigMap = {
      ...getSchemaDefaults(plugin),
      ...existingConfig,
    };
    if (req.config) {
      for (const [k, v] of Object.entries(req.config)) {
        // 避免密钥字段误落入明文 config_json
        if (secretFieldKeys.has(k)) {
          continue;
        }
        nextConfig[k] = v;
      }
    }

    const nextSecrets: Record<string, string> = { ...existingSecrets };
    if (req.clearSecrets) {
      for (const key of req.clearSecrets) {
        delete nextSecrets[key];
      }
    }
    if (req.secrets) {
      for (const [k, v] of Object.entries(req.secrets)) {
        const trimmed = v.trim();
        if (trimmed) {
          nextSecrets[k] = trimmed;
        }
      }
    }

    upsertProviderConfigAtomic(db, {
      providerId,
      configJson: JSON.stringify(nextConfig),
      encryptedSecrets: encryptSecrets(nextSecrets),
      setActive: req.setActive,
    });

    const activeProviderId = this.getActiveProviderId();
    return {
      provider: this.getProviderSettingsItem(providerId),
      activeProviderId,
    };
  }

  async testProviderConnection(
    providerId: string,
    overrides?: { config?: ConfigMap; secrets?: Record<string, string>; clearSecrets?: string[] },
    signal?: AbortSignal,
  ): Promise<TestProviderResponse> {
    const start = Date.now();
    const runtime = this.getResolvedRuntimeConfig(providerId, overrides);
    const mergedForPlugin: Record<string, unknown> = {
      ...runtime.config,
      ...runtime.secrets,
    };
    try {
      return await runtime.plugin.testConnection(mergedForPlugin, signal);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接探测失败';
      return {
        ok: false,
        message: msg,
        latencyMs: Date.now() - start,
      };
    }
  }
}

export const providerRegistry = new ProviderPluginRegistry();
