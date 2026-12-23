import type { DatabaseSync } from 'node:sqlite';
import type {
  AudioTranscriptionCapabilities,
  ModelRole,
  ModelRoleSlotConfig,
  ModelRoutingConfig,
  ModelRoutingResponse,
  ProviderApiFormat,
  ResolvedModelTargetSummary,
  UpdateModelRoutingRequest,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories.js';
import type { LLMProviderPlugin } from '../llm/plugin.js';
import {
  providerRegistry,
  resolveProviderSupportsVision,
  type ResolvedProviderRuntime,
} from '../llm/registry.js';
import { AppError } from '../utils/httpError.js';
import { hasActiveUserByok, resolveRuntimeProviderForOwner } from './byokService.js';
import { speechConfigService } from './speechConfigService.js';

export const MODEL_ROUTING_CONFIG_KEY = 'model_routing_config';
export const MAX_AUDIO_DURATION_SEC = 60;
export const MAX_AUDIO_FILE_SIZE_BYTES = 10 * 1024 * 1024;
export const MAX_ROUTING_MODEL_LEN = 160;
export const MAX_ROUTING_PROVIDER_ID_LEN = 80;

export const DEFAULT_MODEL_ROUTING_CONFIG: ModelRoutingConfig = {
  enableDualAgent: true,
  enableStuckConsult: true,
  enableVisionBridge: true,
  thinking: { providerId: null, model: null },
  execution: { providerId: null, model: null },
  vision: { providerId: null, model: null },
  speech: { providerId: null, model: null },
};

export interface ResolvedSpeechRuntime {
  providerId: string;
  providerName: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  language?: string;
  isByok: boolean;
}

export interface ResolveRoleTargetOptions {
  overrideProviderId?: string | null;
  overrideModel?: string | null;
  sessionProviderId?: string | null;
  sessionModel?: string | null;
}

export interface ResolvedRoleTarget {
  providerId: string;
  model: string;
  runtime: ResolvedProviderRuntime;
  isByok: boolean;
  isFallback: boolean;
  summary: ResolvedModelTargetSummary;
}

const ROLE_SLOTS: readonly ModelRole[] = ['thinking', 'execution', 'vision', 'speech'];

function cloneSlot(slot: ModelRoleSlotConfig): ModelRoleSlotConfig {
  return {
    providerId: slot.providerId ?? null,
    model: slot.model ?? null,
  };
}

function cloneRoutingConfig(cfg: ModelRoutingConfig): ModelRoutingConfig {
  return {
    enableDualAgent: cfg.enableDualAgent,
    enableStuckConsult: cfg.enableStuckConsult,
    enableVisionBridge: cfg.enableVisionBridge,
    thinking: cloneSlot(cfg.thinking),
    execution: cloneSlot(cfg.execution),
    vision: cloneSlot(cfg.vision),
    speech: cloneSlot(cfg.speech),
  };
}

function normalizeStoredSlot(raw: unknown): ModelRoleSlotConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { providerId: null, model: null };
  }
  const obj = raw as Record<string, unknown>;
  const providerId =
    typeof obj.providerId === 'string' && obj.providerId.trim()
      ? obj.providerId.trim().slice(0, MAX_ROUTING_PROVIDER_ID_LEN)
      : null;
  const model =
    typeof obj.model === 'string' && obj.model.trim()
      ? obj.model.trim().slice(0, MAX_ROUTING_MODEL_LEN)
      : null;
  return { providerId, model };
}

function normalizeStoredConfig(raw: unknown): ModelRoutingConfig {
  const base = cloneRoutingConfig(DEFAULT_MODEL_ROUTING_CONFIG);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.enableDualAgent === 'boolean') {
    base.enableDualAgent = obj.enableDualAgent;
  }
  if (typeof obj.enableStuckConsult === 'boolean') {
    base.enableStuckConsult = obj.enableStuckConsult;
  }
  if (typeof obj.enableVisionBridge === 'boolean') {
    base.enableVisionBridge = obj.enableVisionBridge;
  }
  base.thinking = normalizeStoredSlot(obj.thinking);
  base.execution = normalizeStoredSlot(obj.execution);
  base.vision = normalizeStoredSlot(obj.vision);
  base.speech = normalizeStoredSlot(obj.speech);
  return base;
}

function resolvePluginApiFormat(plugin: LLMProviderPlugin): ProviderApiFormat | undefined {
  if (plugin.meta.apiFormat) {
    return plugin.meta.apiFormat;
  }
  if (plugin.meta.id === 'openai-compatible') {
    return 'openai';
  }
  if (plugin.meta.id === 'claude') {
    return 'anthropic';
  }
  if (plugin.meta.id === 'gemini') {
    return 'gemini';
  }
  return undefined;
}

function isOpenAiCompatiblePlugin(plugin: LLMProviderPlugin): boolean {
  return plugin.meta.id === 'openai-compatible' || plugin.meta.apiFormat === 'openai';
}

function parseValidSpeechBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  return trimmed
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/audio\/transcriptions$/i, '');
}

function buildTargetSummary(
  providerId: string,
  runtime: ResolvedProviderRuntime,
  model: string,
  isFallback: boolean,
): ResolvedModelTargetSummary {
  const apiFormat = resolvePluginApiFormat(runtime.plugin);
  const supportsVision = resolveProviderSupportsVision(runtime.plugin, runtime.config);
  return {
    providerId,
    providerName: runtime.plugin.meta.name,
    model,
    ...(apiFormat ? { apiFormat } : {}),
    supportsVision,
    ...(isFallback ? { isFallback: true } : {}),
  };
}

function validateAndNormalizePatchSlot(
  role: ModelRole,
  rawSlot: ModelRoleSlotConfig,
): ModelRoleSlotConfig {
  const providerId =
    typeof rawSlot.providerId === 'string' && rawSlot.providerId.trim()
      ? rawSlot.providerId.trim()
      : null;

  if (providerId && providerId.length > MAX_ROUTING_PROVIDER_ID_LEN) {
    throw new AppError(
      400,
      'INVALID_PROVIDER_ID',
      `模型提供方标识长度不能超过 ${MAX_ROUTING_PROVIDER_ID_LEN} 个字符`,
    );
  }

  let model: string | null = null;
  if (rawSlot.model !== undefined && rawSlot.model !== null) {
    if (typeof rawSlot.model !== 'string') {
      throw new AppError(400, 'INVALID_MODEL_NAME', '模型名称必须为字符串或 null');
    }
    const trimmedModel = rawSlot.model.trim();
    if (trimmedModel.length > MAX_ROUTING_MODEL_LEN) {
      throw new AppError(
        400,
        'INVALID_MODEL_NAME',
        `模型名称长度不能超过 ${MAX_ROUTING_MODEL_LEN} 个字符`,
      );
    }
    model = trimmedModel || null;
  }

  if (providerId) {
    const plugin = providerRegistry.getPlugin(providerId);
    if (!plugin) {
      throw new AppError(400, 'PROVIDER_NOT_FOUND', `未找到 AI 模型插件：${providerId}`);
    }
    if (!providerRegistry.isProviderEnabled(providerId)) {
      throw new AppError(
        400,
        'PROVIDER_DISABLED',
        `模型渠道「${plugin.meta.name}」已停用，请先启用后再指派`,
      );
    }
    if (role === 'speech' && !isOpenAiCompatiblePlugin(plugin)) {
      throw new AppError(
        400,
        'INVALID_SPEECH_PROVIDER',
        `语音转写槽位仅支持 OpenAI 兼容协议的模型提供方，当前「${plugin.meta.name}」不兼容 /audio/transcriptions 接口`,
      );
    }
    if (role === 'vision') {
      const runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
      if (!resolveProviderSupportsVision(plugin, runtime.config)) {
        throw new AppError(
          400,
          'INVALID_VISION_PROVIDER',
          '视觉组合模型仅支持已勾选「支持多模态」的渠道，请先勾选或更换渠道',
        );
      }
    }
  } else {
    // 槽位清空为回落默认时，避免残留原提供方的模型覆盖名导致跨协议错配
    model = null;
  }

  return { providerId, model };
}

class ModelRoutingService {
  // 按 DatabaseSync 实例隔离写穿内存缓存，兼顾单库零 IO 与测试多库隔离
  private readonly cacheByDb = new WeakMap<DatabaseSync, ModelRoutingConfig>();

  getConfig(db: DatabaseSync = getDb()): ModelRoutingConfig {
    const cached = this.cacheByDb.get(db);
    if (cached) {
      return cloneRoutingConfig(cached);
    }
    const raw = getAppSetting<unknown>(db, MODEL_ROUTING_CONFIG_KEY, null);
    const normalized = normalizeStoredConfig(raw);
    this.cacheByDb.set(db, normalized);
    return cloneRoutingConfig(normalized);
  }

  updateConfig(db: DatabaseSync, patch: UpdateModelRoutingRequest): ModelRoutingConfig {
    const next = this.getConfig(db);

    if (patch.enableDualAgent !== undefined) {
      next.enableDualAgent = Boolean(patch.enableDualAgent);
    }
    if (patch.enableStuckConsult !== undefined) {
      next.enableStuckConsult = Boolean(patch.enableStuckConsult);
    }
    if (patch.enableVisionBridge !== undefined) {
      next.enableVisionBridge = Boolean(patch.enableVisionBridge);
    }
    if (patch.thinking !== undefined) {
      next.thinking = validateAndNormalizePatchSlot('thinking', patch.thinking);
    }
    if (patch.execution !== undefined) {
      next.execution = validateAndNormalizePatchSlot('execution', patch.execution);
    }
    if (patch.vision !== undefined) {
      next.vision = validateAndNormalizePatchSlot('vision', patch.vision);
    }
    if (patch.speech !== undefined) {
      next.speech = validateAndNormalizePatchSlot('speech', patch.speech);
    }

    setAppSetting(db, MODEL_ROUTING_CONFIG_KEY, next);
    this.cacheByDb.set(db, cloneRoutingConfig(next));
    return cloneRoutingConfig(next);
  }

  clearDeletedProviderReferences(db: DatabaseSync, deletedProviderId: string): void {
    const targetId = deletedProviderId.trim();
    if (!targetId) {
      return;
    }
    const current = this.getConfig(db);
    let changed = false;
    for (const role of ROLE_SLOTS) {
      if (current[role].providerId === targetId) {
        current[role] = { providerId: null, model: null };
        changed = true;
      }
    }
    if (changed) {
      setAppSetting(db, MODEL_ROUTING_CONFIG_KEY, current);
      this.cacheByDb.set(db, cloneRoutingConfig(current));
    }
  }

  resolveSpeechRuntime(db: DatabaseSync = getDb()): ResolvedSpeechRuntime | null {
    // 优先读取独立语音识别服务配置，未启用或未配置时平滑兼容旧版 routing.speech 槽位
    const dedicatedSpeech = speechConfigService.getRuntime(db);
    if (dedicatedSpeech) {
      return {
        providerId: dedicatedSpeech.providerId,
        providerName: dedicatedSpeech.providerName,
        model: dedicatedSpeech.model,
        baseUrl: dedicatedSpeech.baseUrl,
        apiKey: dedicatedSpeech.apiKey,
        ...(dedicatedSpeech.language ? { language: dedicatedSpeech.language } : {}),
        isByok: dedicatedSpeech.isByok,
      };
    }

    const routing = this.getConfig(db);
    const speechProviderId = routing.speech.providerId?.trim() || null;
    if (!speechProviderId) {
      return null;
    }

    const plugin = providerRegistry.getPlugin(speechProviderId);
    if (!plugin || !isOpenAiCompatiblePlugin(plugin)) {
      return null;
    }

    let runtime: ResolvedProviderRuntime;
    try {
      runtime = providerRegistry.getResolvedRuntimeConfig(speechProviderId);
    } catch {
      return null;
    }

    const baseUrl = parseValidSpeechBaseUrl(runtime.config.baseUrl);
    const apiKey = typeof runtime.secrets.apiKey === 'string' ? runtime.secrets.apiKey.trim() : '';
    if (!baseUrl || !apiKey) {
      return null;
    }

    const slotModel = routing.speech.model?.trim() || '';
    const configModel =
      typeof runtime.config.model === 'string' ? runtime.config.model.trim() : '';
    const model = slotModel || configModel || 'whisper-1';

    return {
      providerId: speechProviderId,
      providerName: plugin.meta.name,
      model,
      baseUrl,
      apiKey,
      isByok: false,
    };
  }

  resolveSpeechCapabilities(db: DatabaseSync = getDb()): AudioTranscriptionCapabilities {
    const speechRuntime = this.resolveSpeechRuntime(db);
    if (!speechRuntime) {
      return {
        serverEnabled: false,
        providerId: null,
        providerName: null,
        model: null,
        maxDurationSec: MAX_AUDIO_DURATION_SEC,
        maxFileSizeBytes: MAX_AUDIO_FILE_SIZE_BYTES,
      };
    }

    return {
      serverEnabled: true,
      providerId: speechRuntime.providerId,
      providerName: speechRuntime.providerName,
      model: speechRuntime.model,
      maxDurationSec: MAX_AUDIO_DURATION_SEC,
      maxFileSizeBytes: MAX_AUDIO_FILE_SIZE_BYTES,
    };
  }

  private resolvePlatformRoleSummary(
    db: DatabaseSync,
    role: 'thinking' | 'execution',
  ): ResolvedModelTargetSummary | null {
    try {
      const routing = this.getConfig(db);
      const slot = routing[role];
      let providerId: string;
      let runtime: ResolvedProviderRuntime;
      let isFallback = false;

      if (slot.providerId) {
        const plugin = providerRegistry.getPlugin(slot.providerId);
        if (plugin) {
          const candidateRuntime = providerRegistry.getResolvedRuntimeConfig(slot.providerId);
          if (candidateRuntime.enabled && candidateRuntime.isConfigured) {
            providerId = slot.providerId;
            runtime = candidateRuntime;
          } else {
            providerId = providerRegistry.getActiveProviderId();
            runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
            isFallback = true;
          }
        } else {
          providerId = providerRegistry.getActiveProviderId();
          runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
          isFallback = true;
        }
      } else {
        providerId = providerRegistry.getActiveProviderId();
        runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
      }

      const model =
        (!isFallback && slot.providerId && slot.providerId === providerId && slot.model?.trim()) ||
        runtime.model;
      return buildTargetSummary(providerId, runtime, model, isFallback);
    } catch {
      return null;
    }
  }

  private resolvePlatformVisionSummary(db: DatabaseSync): ResolvedModelTargetSummary | null {
    try {
      const routing = this.getConfig(db);
      const providerId = routing.vision.providerId?.trim() || null;
      if (!providerId) {
        return null;
      }
      const plugin = providerRegistry.getPlugin(providerId);
      if (!plugin) {
        return null;
      }
      const runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
      if (
        !runtime.enabled ||
        !runtime.isConfigured ||
        !resolveProviderSupportsVision(runtime.plugin, runtime.config)
      ) {
        return null;
      }
      const model = routing.vision.model?.trim() || runtime.model;
      return buildTargetSummary(providerId, runtime, model, false);
    } catch {
      return null;
    }
  }

  getModelRoutingResponse(db: DatabaseSync, isAdmin: boolean): ModelRoutingResponse {
    const routing = this.getConfig(db);
    const speechCapabilities = this.resolveSpeechCapabilities(db);
    let speechSummary: ResolvedModelTargetSummary | null = null;
    if (
      speechCapabilities.serverEnabled &&
      speechCapabilities.providerId &&
      speechCapabilities.providerName &&
      speechCapabilities.model
    ) {
      const plugin = providerRegistry.getPlugin(speechCapabilities.providerId);
      const apiFormat = plugin ? resolvePluginApiFormat(plugin) : 'openai';
      speechSummary = {
        providerId: speechCapabilities.providerId,
        providerName: speechCapabilities.providerName,
        model: speechCapabilities.model,
        ...(apiFormat ? { apiFormat } : {}),
      };
    }

    return {
      routing,
      resolved: {
        thinking: this.resolvePlatformRoleSummary(db, 'thinking'),
        execution: this.resolvePlatformRoleSummary(db, 'execution'),
        vision: this.resolvePlatformVisionSummary(db),
        speech: speechSummary,
      },
      speechCapabilities,
      canEditGlobal: isAdmin,
    };
  }

  /**
   * 解析视觉组合（Vision Bridge）模型运行时配置：
   * - 仅返回已配置且已勾选多模态（supportsVision === true）的渠道，否则返回 null；
   * - BYOK 严格隔离：用户启用个人 BYOK 时仅按 overrideProviderId 在用户个人已配置的 BYOK 渠道中解析，绝不混用平台密钥；
   * - 平台托管模式：按 overrideProviderId -> routing.vision.providerId 解析。
   */
  resolveVisionTarget(
    db: DatabaseSync,
    ownerId: string,
    options: { overrideProviderId?: string | null; overrideModel?: string | null } = {},
  ): ResolvedRoleTarget | null {
    const overrideProviderId = options.overrideProviderId?.trim() || null;
    const overrideModel = options.overrideModel?.trim() || null;

    if (hasActiveUserByok(db, ownerId)) {
      if (!overrideProviderId) {
        return null;
      }
      const resolved = resolveRuntimeProviderForOwner(db, ownerId, overrideProviderId);
      // 严禁在 BYOK 模式下回落到未指定的其他渠道或平台密钥
      if (
        !resolved.isByok ||
        resolved.providerId !== overrideProviderId ||
        !resolved.runtime.isConfigured
      ) {
        return null;
      }
      if (!resolveProviderSupportsVision(resolved.runtime.plugin, resolved.runtime.config)) {
        return null;
      }
      const model = overrideModel || resolved.runtime.model;
      return {
        providerId: resolved.providerId,
        model,
        runtime: resolved.runtime,
        isByok: true,
        isFallback: false,
        summary: buildTargetSummary(resolved.providerId, resolved.runtime, model, false),
      };
    }

    const routing = this.getConfig(db);
    const targetProviderId = overrideProviderId || routing.vision.providerId?.trim() || null;
    if (!targetProviderId) {
      return null;
    }

    const plugin = providerRegistry.getPlugin(targetProviderId);
    if (!plugin) {
      return null;
    }

    let runtime: ResolvedProviderRuntime;
    try {
      runtime = providerRegistry.getResolvedRuntimeConfig(targetProviderId);
    } catch {
      return null;
    }

    if (
      !runtime.enabled ||
      !runtime.isConfigured ||
      !resolveProviderSupportsVision(runtime.plugin, runtime.config)
    ) {
      return null;
    }

    const slotScopedModel =
      routing.vision.providerId && routing.vision.providerId === targetProviderId
        ? routing.vision.model?.trim() || null
        : null;
    const model = overrideModel || slotScopedModel || runtime.model;

    return {
      providerId: targetProviderId,
      model,
      runtime,
      isByok: false,
      isFallback: false,
      summary: buildTargetSummary(targetProviderId, runtime, model, false),
    };
  }

  /**
   * 解析思考 / 执行角色的最终模型运行时配置：
   * - 个人 BYOK 严格隔离：开启个人 Key 时仅在用户个人已配置的 BYOK 提供商内解析与回落，绝不混用平台 Key；
   * - 平台托管模式：overrideProviderId -> routing[role].providerId -> sessionProviderId -> 平台默认激活模型，
   *   槽位指向已删除或未配置插件时安全降级到平台默认激活模型并标记 isFallback: true。
   */
  resolveRoleTarget(
    db: DatabaseSync,
    ownerId: string,
    role: 'thinking' | 'execution',
    options: ResolveRoleTargetOptions = {},
  ): ResolvedRoleTarget {
    const routing = this.getConfig(db);
    const slot = routing[role];

    const overrideProviderId = options.overrideProviderId?.trim() || null;
    const overrideModel = options.overrideModel?.trim() || null;
    const sessionProviderId = options.sessionProviderId?.trim() || null;
    const sessionModel = options.sessionModel?.trim() || null;

    // 1. 个人 BYOK 严格隔离分支
    if (hasActiveUserByok(db, ownerId)) {
      const preferredProviderId =
        overrideProviderId ||
        slot.providerId ||
        sessionProviderId ||
        undefined;

      const resolved = resolveRuntimeProviderForOwner(db, ownerId, preferredProviderId);
      const isFallback = Boolean(
        preferredProviderId && resolved.providerId !== preferredProviderId,
      );

      // BYOK 用户的 Base URL 与模型由个人自行配置，不套用平台槽位模型名以免跨端点 404
      const sessionScopedModel =
        sessionProviderId && sessionProviderId === resolved.providerId ? sessionModel : null;
      const model = overrideModel || sessionScopedModel || resolved.runtime.model;

      return {
        providerId: resolved.providerId,
        model,
        runtime: resolved.runtime,
        isByok: resolved.isByok,
        isFallback,
        summary: buildTargetSummary(resolved.providerId, resolved.runtime, model, isFallback),
      };
    }

    // 2. 平台托管模型解析分支
    let providerId: string;
    let runtime: ResolvedProviderRuntime;
    let isFallback = false;

    if (overrideProviderId) {
      const overridePlugin = providerRegistry.getPlugin(overrideProviderId);
      if (overridePlugin) {
        const overrideRuntime = providerRegistry.getResolvedRuntimeConfig(overrideProviderId);
        if (overrideRuntime.enabled && overrideRuntime.isConfigured) {
          providerId = overrideProviderId;
          runtime = overrideRuntime;
        } else {
          providerId = providerRegistry.getActiveProviderId();
          runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
          isFallback = true;
        }
      } else {
        providerId = providerRegistry.getActiveProviderId();
        runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
        isFallback = true;
      }
    } else if (slot.providerId) {
      const slotPlugin = providerRegistry.getPlugin(slot.providerId);
      if (slotPlugin) {
        const slotRuntime = providerRegistry.getResolvedRuntimeConfig(slot.providerId);
        if (slotRuntime.enabled && slotRuntime.isConfigured) {
          providerId = slot.providerId;
          runtime = slotRuntime;
        } else {
          providerId = providerRegistry.getActiveProviderId();
          runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
          isFallback = true;
        }
      } else {
        providerId = providerRegistry.getActiveProviderId();
        runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
        isFallback = true;
      }
    } else if (sessionProviderId) {
      const sessionPlugin = providerRegistry.getPlugin(sessionProviderId);
      if (sessionPlugin) {
        const sessionRuntime = providerRegistry.getResolvedRuntimeConfig(sessionProviderId);
        if (sessionRuntime.enabled && sessionRuntime.isConfigured) {
          providerId = sessionProviderId;
          runtime = sessionRuntime;
        } else {
          providerId = providerRegistry.getActiveProviderId();
          runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
          isFallback = true;
        }
      } else {
        providerId = providerRegistry.getActiveProviderId();
        runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
        isFallback = true;
      }
    } else {
      providerId = providerRegistry.getActiveProviderId();
      runtime = providerRegistry.getResolvedRuntimeConfig(providerId);
    }

    const slotScopedModel =
      !isFallback && slot.providerId && slot.providerId === providerId
        ? slot.model?.trim() || null
        : null;
    const sessionScopedModel =
      sessionProviderId && sessionProviderId === providerId ? sessionModel : null;
    const model = overrideModel || slotScopedModel || sessionScopedModel || runtime.model;

    return {
      providerId,
      model,
      runtime,
      isByok: false,
      isFallback,
      summary: buildTargetSummary(providerId, runtime, model, isFallback),
    };
  }
}

export const modelRoutingService = new ModelRoutingService();
