import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CreateCustomProviderRequest,
  DeleteCustomProviderResponse,
  ProviderApiFormat,
  ProviderConfigField,
  ProviderSettingsItem,
  TestCustomProviderRequest,
  TestProviderResponse,
  UpdateProviderConfigRequest,
} from '@snapbuild/shared';
import {
  deleteProviderConfigRow,
  getProviderConfigRow,
  listProviderConfigRows,
  upsertProviderConfigAtomic,
  type ProviderConfigRow,
} from '../db/repositories.js';
import { decryptSecrets, encryptSecrets, maskSecret } from '../security/keyVault.js';
import { modelRoutingService } from '../services/modelRoutingService.js';
import { AppError } from '../utils/httpError.js';
import { getPluginsDir } from '../utils/paths.js';
import type { LLMProviderPlugin } from './plugin.js';
import { claudePlugin } from './providers/claude.js';
import { geminiPlugin } from './providers/gemini.js';
import { openaiCompatiblePlugin } from './providers/openaiCompatible.js';
import { isLocalhostUrl } from './providers/streamHelpers.js';

type ConfigMap = Record<string, string | number | boolean>;

const CUSTOM_PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;
const MAX_CUSTOM_PROVIDERS = 50;

const BUILTIN_FORMAT_MAP: Record<string, ProviderApiFormat | undefined> = {
  'openai-compatible': 'openai',
  claude: 'anthropic',
  gemini: 'gemini',
};

const BUILTIN_PLUGINS: LLMProviderPlugin[] = [
  {
    ...openaiCompatiblePlugin,
    meta: { ...openaiCompatiblePlugin.meta, apiFormat: 'openai' },
  },
  {
    ...claudePlugin,
    meta: { ...claudePlugin.meta, apiFormat: 'anthropic' },
  },
  {
    ...geminiPlugin,
    meta: { ...geminiPlugin.meta, apiFormat: 'gemini' },
  },
];

function getProtocolDelegatePlugin(apiFormat: ProviderApiFormat): LLMProviderPlugin {
  if (apiFormat === 'anthropic') {
    return claudePlugin;
  }
  if (apiFormat === 'gemini') {
    return geminiPlugin;
  }
  return openaiCompatiblePlugin;
}

const SUPPORTS_VISION_CONFIG_FIELD: ProviderConfigField = {
  key: 'supportsVision',
  label: '支持多模态（视觉看图）',
  type: 'boolean',
  defaultValue: true,
  description: '勾选表示可直接读取上传图片；取消勾选后上传图片时将跳过直传，并可自动交由视觉组合模型解析',
};

export function resolveProviderSupportsVision(
  plugin: LLMProviderPlugin,
  config: Record<string, string | number | boolean>,
): boolean {
  if (typeof config.supportsVision === 'boolean') {
    return config.supportsVision;
  }
  return true;
}

function getCustomProtocolConfigSchema(apiFormat: ProviderApiFormat): ProviderConfigField[] {
  if (apiFormat === 'anthropic') {
    return [
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: 'https://api.anthropic.com',
        placeholder: 'https://api.anthropic.com（或 Anthropic / A格式中转地址）',
        description: '支持官方地址或第三方 Claude / A格式中转代理（自动拼接 /v1/messages）',
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        secret: true,
        required: true,
        placeholder: 'sk-ant-...',
        description: '通过 x-api-key 请求头鉴权，密钥加密落盘',
      },
      {
        key: 'model',
        label: '默认模型名称',
        type: 'text',
        required: true,
        defaultValue: 'claude-sonnet-4-20250514',
        placeholder: 'claude-sonnet-4-20250514 / claude-3-7-sonnet-latest',
      },
      { ...SUPPORTS_VISION_CONFIG_FIELD },
    ];
  }

  if (apiFormat === 'gemini') {
    return [
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: 'https://generativelanguage.googleapis.com',
        placeholder: 'https://generativelanguage.googleapis.com',
        description: '支持官方 Gemini 地址或兼容代理网关',
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        secret: true,
        required: true,
        placeholder: 'AIza...',
      },
      {
        key: 'model',
        label: '默认模型名称',
        type: 'text',
        required: true,
        defaultValue: 'gemini-2.5-flash',
        placeholder: 'gemini-2.5-flash / gemini-2.5-pro',
      },
      { ...SUPPORTS_VISION_CONFIG_FIELD },
    ];
  }

  return [
    {
      key: 'baseUrl',
      label: '接口 Base URL',
      type: 'url',
      required: true,
      defaultValue: 'https://api.openai.com/v1',
      placeholder: 'https://api.openai.com/v1（或 DeepSeek / Grok / 中转 / Ollama 地址）',
      description: 'OpenAI 兼容接口根地址（自动请求 /chat/completions，本机 Ollama 可免填 Key）',
    },
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      required: false,
      placeholder: 'sk-...',
      description: '云端模型必填；使用本机回环地址（如 Ollama / vLLM）时可留空',
    },
    {
      key: 'model',
      label: '默认模型名称',
      type: 'text',
      required: true,
      defaultValue: 'gpt-4o',
      placeholder: 'gpt-4o / deepseek-chat / grok-4.7',
    },
    {
      key: 'reasoningEffort',
      label: '思考深度（推理模型）',
      type: 'select',
      defaultValue: 'low',
      description: '针对 Grok / o3 / 推理模型控制思维链时长；不支持该参数的普通模型会自动兼容忽略',
      options: [
        { label: '快速模式（low · 推荐，秒级出代码）', value: 'low' },
        { label: '均衡模式（medium）', value: 'medium' },
        { label: '深度推理（high · 耗时较长）', value: 'high' },
        { label: '不传该参数（由模型默认决定）', value: 'off' },
      ],
    },
    { ...SUPPORTS_VISION_CONFIG_FIELD },
  ];
}

function getCustomProtocolDefaultModels(
  apiFormat: ProviderApiFormat,
): Array<{ id: string; label: string }> {
  if (apiFormat === 'anthropic') {
    return [
      { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
      { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet' },
      { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku' },
    ];
  }
  if (apiFormat === 'gemini') {
    return [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
    ];
  }
  return [
    { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-4.1', label: 'GPT-4.1' },
    { id: 'grok-4.7', label: 'Grok 4.7' },
  ];
}

function getDefaultCustomDescription(apiFormat: ProviderApiFormat): string {
  if (apiFormat === 'anthropic') {
    return '自定义 Anthropic (Claude / A格式) 协议接口，支持原生流式与工具调用';
  }
  if (apiFormat === 'gemini') {
    return '自定义 Google Gemini 原生协议接口，支持流式输出与工具调用';
  }
  return '自定义 OpenAI 兼容协议接口，支持流式输出、视觉图片与工具调用';
}

function createCustomProtocolPlugin(opts: {
  id: string;
  name: string;
  description?: string | null;
  apiFormat: ProviderApiFormat;
}): LLMProviderPlugin {
  const delegate = getProtocolDelegatePlugin(opts.apiFormat);
  const desc = opts.description?.trim() || getDefaultCustomDescription(opts.apiFormat);
  return {
    meta: {
      id: opts.id,
      name: opts.name.trim(),
      description: desc,
      isBuiltin: false,
      isCustom: true,
      apiFormat: opts.apiFormat,
      requiresApiKey: true,
      supportsStreaming: delegate.meta.supportsStreaming,
      supportsToolCalling: delegate.meta.supportsToolCalling,
      configSchema: getCustomProtocolConfigSchema(opts.apiFormat),
      defaultModels: getCustomProtocolDefaultModels(opts.apiFormat),
    },
    testConnection: (config, signal) => delegate.testConnection(config, signal),
    streamGenerate: (req) => delegate.streamGenerate(req),
    ...(delegate.streamAgentTurn
      ? { streamAgentTurn: (req) => delegate.streamAgentTurn!(req) }
      : {}),
  };
}

function slugifyProviderName(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = crypto.randomBytes(3).toString('hex');
  return ascii ? `custom-${ascii}-${suffix}` : `custom-${suffix}`;
}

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
  enabled: boolean;
}

class ProviderPluginRegistry {
  private readonly plugins = new Map<string, LLMProviderPlugin>();
  private readonly builtinIds = new Set<string>();
  private readonly customIds = new Set<string>();
  private db: DatabaseSync | null = null;
  private initialized = false;

  async init(db: DatabaseSync, customPluginsDir?: string): Promise<void> {
    this.db = db;
    this.plugins.clear();
    this.builtinIds.clear();
    this.customIds.clear();

    for (const plugin of BUILTIN_PLUGINS) {
      this.plugins.set(plugin.meta.id, plugin);
      this.builtinIds.add(plugin.meta.id);
    }

    const pluginsDir = customPluginsDir ?? getPluginsDir();
    await this.scanExternalPlugins(pluginsDir);
    this.loadCustomProvidersFromDb();
    this.cleanupLegacyDemoProvider();
    this.ensureDefaultActiveProvider();
    this.initialized = true;
  }

  private loadCustomProvidersFromDb(): void {
    const db = this.requireDb();
    const rows = listProviderConfigRows(db);
    for (const row of rows) {
      if (!row.isCustom) {
        continue;
      }
      if (this.builtinIds.has(row.providerId) || this.plugins.has(row.providerId)) {
        continue;
      }
      const apiFormat: ProviderApiFormat = row.apiFormat ?? 'openai';
      const displayName = row.displayName?.trim() || row.providerId;
      const adapter = createCustomProtocolPlugin({
        id: row.providerId,
        name: displayName,
        description: row.description,
        apiFormat,
      });
      this.plugins.set(row.providerId, adapter);
      this.customIds.add(row.providerId);
    }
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

  private cleanupLegacyDemoProvider(): void {
    const db = this.requireDb();
    const existing = getProviderConfigRow(db, 'demo');
    if (existing) {
      deleteProviderConfigRow(db, 'demo');
    }
    modelRoutingService.clearDeletedProviderReferences(db, 'demo');
  }

  private ensureDefaultActiveProvider(): void {
    const db = this.requireDb();
    const rows = listProviderConfigRows(db);
    const hasValidActive = rows.some(
      (row) => row.isActive && row.enabled && this.plugins.has(row.providerId),
    );
    if (hasValidActive) {
      return;
    }
    for (const row of rows) {
      if (!row.enabled) continue;
      const plugin = this.plugins.get(row.providerId);
      if (!plugin) continue;
      const resolved = this.buildResolvedState(plugin, row);
      if (resolved.isConfigured) {
        upsertProviderConfigAtomic(db, {
          providerId: row.providerId,
          configJson: row.configJson,
          encryptedSecrets: row.encryptedSecrets,
          enabled: true,
          setActive: true,
          ...(row.isCustom
            ? {
                isCustom: true,
                apiFormat: row.apiFormat ?? undefined,
                displayName: row.displayName ?? undefined,
                description: row.description ?? undefined,
              }
            : {}),
        });
        return;
      }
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

  isCustomProvider(providerId: string): boolean {
    return this.customIds.has(providerId);
  }

  isProviderEnabled(providerId: string): boolean {
    if (!this.plugins.has(providerId)) {
      return false;
    }
    const db = this.requireDb();
    const row = getProviderConfigRow(db, providerId);
    return row ? row.enabled : true;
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
   * 动态热注销第三方或市场 Provider 插件；若当前正处于激活状态则尝试回退至其他已配置的可用提供方。
   */
  unregisterDynamicPlugin(providerId: string): void {
    if (this.builtinIds.has(providerId)) {
      return;
    }
    this.plugins.delete(providerId);
    if (this.db) {
      this.ensureDefaultActiveProvider();
      modelRoutingService.clearDeletedProviderReferences(this.db, providerId);
    }
  }

  getActiveProviderId(): string {
    const db = this.requireDb();
    const rows = listProviderConfigRows(db);
    const active = rows.find(
      (row) => row.isActive && row.enabled && this.plugins.has(row.providerId),
    );
    return active ? active.providerId : '';
  }

  private computeIsConfigured(
    plugin: LLMProviderPlugin,
    config: ConfigMap,
    secrets: Record<string, string>,
  ): boolean {
    if (!plugin.meta.requiresApiKey) {
      return true;
    }

    if (plugin.meta.id === 'openai-compatible' || plugin.meta.apiFormat === 'openai') {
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

    const enabled = row ? row.enabled : true;
    return {
      meta: {
        ...plugin.meta,
        ...(plugin.meta.apiFormat
          ? { apiFormat: plugin.meta.apiFormat }
          : BUILTIN_FORMAT_MAP[plugin.meta.id]
            ? { apiFormat: BUILTIN_FORMAT_MAP[plugin.meta.id] }
            : {}),
      },
      enabled,
      isActive: enabled && activeProviderId === providerId,
      isConfigured: resolved.isConfigured,
      supportsVision: resolveProviderSupportsVision(plugin, resolved.config),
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
    if (!providerId || !providerId.trim()) {
      throw new AppError(
        400,
        'NO_ACTIVE_PROVIDER',
        '当前尚未配置默认 AI 模型提供方，请先在「管理后台 → 模型配置」中配置并启用至少一个可用的模型渠道（或开启个人自带 Key）。',
      );
    }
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
      enabled: row ? row.enabled : true,
    };
  }

  createCustomProvider(
    req: CreateCustomProviderRequest,
  ): { provider: ProviderSettingsItem; activeProviderId: string } {
    const db = this.requireDb();
    const name = req.name.trim();
    if (!name || name.length > 80) {
      throw new AppError(400, 'INVALID_PROVIDER_NAME', '模型配置名称需为 1~80 个字符');
    }
    const apiFormat = req.apiFormat;
    if (apiFormat !== 'openai' && apiFormat !== 'anthropic' && apiFormat !== 'gemini') {
      throw new AppError(400, 'INVALID_API_FORMAT', '仅支持 openai、anthropic 或 gemini 协议格式');
    }
    if (this.customIds.size >= MAX_CUSTOM_PROVIDERS) {
      throw new AppError(
        400,
        'CUSTOM_PROVIDER_LIMIT_EXCEEDED',
        `自定义平台模型配置数量已达上限（最多 ${MAX_CUSTOM_PROVIDERS} 个）`,
      );
    }

    let providerId = typeof req.id === 'string' && req.id.trim() ? req.id.trim().toLowerCase() : '';
    if (providerId) {
      if (!CUSTOM_PROVIDER_ID_RE.test(providerId)) {
        throw new AppError(
          400,
          'INVALID_PROVIDER_ID',
          '自定义 ID 须以小写字母或数字开头，长度 2~60，仅允许小写字母、数字和连字符',
        );
      }
      if (this.plugins.has(providerId) || getProviderConfigRow(db, providerId)) {
        throw new AppError(409, 'PROVIDER_ID_CONFLICT', `已存在相同标识的模型配置：${providerId}`);
      }
    } else {
      let candidate = slugifyProviderName(name);
      while (this.plugins.has(candidate) || getProviderConfigRow(db, candidate)) {
        candidate = slugifyProviderName(name);
      }
      providerId = candidate;
    }

    const description =
      typeof req.description === 'string' && req.description.trim()
        ? req.description.trim().slice(0, 300)
        : null;

    const adapter = createCustomProtocolPlugin({
      id: providerId,
      name,
      description,
      apiFormat,
    });

    const secretFieldKeys = new Set(
      adapter.meta.configSchema.filter((f) => f.secret).map((f) => f.key),
    );
    const nextConfig: ConfigMap = { ...getSchemaDefaults(adapter) };
    if (req.config) {
      for (const [k, v] of Object.entries(req.config)) {
        if (secretFieldKeys.has(k)) {
          continue;
        }
        nextConfig[k] = v;
      }
    }

    const nextSecrets: Record<string, string> = {};
    if (req.secrets) {
      for (const [k, v] of Object.entries(req.secrets)) {
        const trimmed = v.trim();
        if (trimmed) {
          nextSecrets[k] = trimmed;
        }
      }
    }

    if (req.setActive && req.enabled === false) {
      throw new AppError(400, 'CANNOT_ACTIVATE_DISABLED_PROVIDER', '停用状态的模型渠道不能设为全站默认');
    }

    upsertProviderConfigAtomic(db, {
      providerId,
      configJson: JSON.stringify(nextConfig),
      encryptedSecrets: encryptSecrets(nextSecrets),
      enabled: req.enabled ?? true,
      setActive: req.setActive,
      isCustom: true,
      apiFormat,
      displayName: name,
      description,
    });

    this.plugins.set(providerId, adapter);
    this.customIds.add(providerId);

    const activeProviderId = this.getActiveProviderId();
    return {
      provider: this.getProviderSettingsItem(providerId),
      activeProviderId,
    };
  }

  updateProviderConfig(
    providerId: string,
    req: UpdateProviderConfigRequest,
  ): { provider: ProviderSettingsItem; activeProviderId: string } {
    const db = this.requireDb();
    let plugin = this.plugins.get(providerId);
    if (!plugin) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `未找到 AI 模型插件：${providerId}`);
    }

    const existingRow = getProviderConfigRow(db, providerId);
    const isCustom = this.customIds.has(providerId) || Boolean(existingRow?.isCustom);

    let nextApiFormat: ProviderApiFormat | null | undefined = undefined;
    let nextDisplayName: string | null | undefined = undefined;
    let nextDescription: string | null | undefined = undefined;

    if (isCustom) {
      const currentFormat: ProviderApiFormat =
        plugin.meta.apiFormat ?? existingRow?.apiFormat ?? 'openai';
      const resolvedFormat = req.apiFormat ?? currentFormat;
      if (
        resolvedFormat !== 'openai' &&
        resolvedFormat !== 'anthropic' &&
        resolvedFormat !== 'gemini'
      ) {
        throw new AppError(400, 'INVALID_API_FORMAT', '仅支持 openai、anthropic 或 gemini 协议格式');
      }
      const resolvedName =
        req.name !== undefined ? req.name.trim() : (existingRow?.displayName ?? plugin.meta.name);
      if (!resolvedName || resolvedName.length > 80) {
        throw new AppError(400, 'INVALID_PROVIDER_NAME', '模型配置名称需为 1~80 个字符');
      }
      const resolvedDesc =
        req.description !== undefined
          ? req.description.trim().slice(0, 300) || null
          : (existingRow?.description ?? null);

      nextApiFormat = resolvedFormat;
      nextDisplayName = resolvedName;
      nextDescription = resolvedDesc;

      plugin = createCustomProtocolPlugin({
        id: providerId,
        name: resolvedName,
        description: resolvedDesc,
        apiFormat: resolvedFormat,
      });
    }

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

    const existingEnabled = existingRow ? existingRow.enabled : true;
    const nextEnabled = req.enabled !== undefined ? req.enabled : existingEnabled;
    if (req.setActive && !nextEnabled) {
      throw new AppError(400, 'CANNOT_ACTIVATE_DISABLED_PROVIDER', '已停用的模型渠道不能设为全站默认，请先启用');
    }

    upsertProviderConfigAtomic(db, {
      providerId,
      configJson: JSON.stringify(nextConfig),
      encryptedSecrets: encryptSecrets(nextSecrets),
      enabled: nextEnabled,
      setActive: req.setActive,
      ...(isCustom
        ? {
            isCustom: true,
            apiFormat: nextApiFormat,
            displayName: nextDisplayName,
            description: nextDescription,
          }
        : {}),
    });

    if (isCustom) {
      this.plugins.set(providerId, plugin);
      this.customIds.add(providerId);
    }

    // 停用原默认渠道时自动切换到其他已启用且已配置的渠道，或启用后若站点无默认渠道则自动兜底激活
    if (req.enabled === false || (req.enabled === true && !this.getActiveProviderId())) {
      this.ensureDefaultActiveProvider();
    }

    const activeProviderId = this.getActiveProviderId();
    return {
      provider: this.getProviderSettingsItem(providerId),
      activeProviderId,
    };
  }

  deleteCustomProvider(providerId: string): DeleteCustomProviderResponse {
    const db = this.requireDb();
    if (!this.plugins.has(providerId)) {
      throw new AppError(404, 'PROVIDER_NOT_FOUND', `未找到模型配置：${providerId}`);
    }
    if (!this.customIds.has(providerId)) {
      throw new AppError(400, 'CANNOT_DELETE_BUILTIN_PROVIDER', '仅支持删除自定义平台模型配置');
    }

    deleteProviderConfigRow(db, providerId);
    this.plugins.delete(providerId);
    this.customIds.delete(providerId);
    this.ensureDefaultActiveProvider();
    modelRoutingService.clearDeletedProviderReferences(db, providerId);

    return {
      ok: true,
      deletedId: providerId,
      activeProviderId: this.getActiveProviderId(),
    };
  }

  async testProviderConnection(
    providerId: string,
    overrides?: {
      apiFormat?: ProviderApiFormat;
      config?: ConfigMap;
      secrets?: Record<string, string>;
      clearSecrets?: string[];
    },
    signal?: AbortSignal,
  ): Promise<TestProviderResponse> {
    const start = Date.now();
    const runtime = this.getResolvedRuntimeConfig(providerId, overrides);
    const mergedForPlugin: Record<string, unknown> = {
      ...runtime.config,
      ...runtime.secrets,
    };
    const testPlugin =
      this.customIds.has(providerId) && overrides?.apiFormat
        ? getProtocolDelegatePlugin(overrides.apiFormat)
        : runtime.plugin;
    try {
      return await testPlugin.testConnection(mergedForPlugin, signal);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接探测失败';
      return {
        ok: false,
        message: msg,
        latencyMs: Date.now() - start,
      };
    }
  }

  async testAdhocCustomProvider(
    req: TestCustomProviderRequest,
    signal?: AbortSignal,
  ): Promise<TestProviderResponse> {
    const start = Date.now();
    const delegate = getProtocolDelegatePlugin(req.apiFormat);
    const mergedForPlugin: Record<string, unknown> = {
      ...(req.config ?? {}),
      ...(req.secrets ?? {}),
    };
    try {
      return await delegate.testConnection(mergedForPlugin, signal);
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
