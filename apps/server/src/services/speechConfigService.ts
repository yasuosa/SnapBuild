import type { DatabaseSync } from 'node:sqlite';
import type {
  SpeechServiceConfigView,
  SpeechServicePreset,
  TestSpeechServiceConfigRequest,
  UpdateSpeechServiceConfigRequest,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories.js';
import { decryptSecrets, encryptSecrets, maskSecret } from '../security/keyVault.js';
import { AppError } from '../utils/httpError.js';

export const SPEECH_SERVICE_CONFIG_KEY = 'speech_service_config';
export const STANDALONE_SPEECH_PROVIDER_ID = 'standalone-speech';
export const MAX_SPEECH_PROVIDER_NAME_LEN = 80;
export const MAX_SPEECH_MODEL_LEN = 160;
export const MAX_SPEECH_BASE_URL_LEN = 500;
export const MAX_SPEECH_API_KEY_LEN = 512;

const SPEECH_LANGUAGE_RE = /^[a-zA-Z-]{2,16}$/;
const VALID_SPEECH_PRESETS = new Set<SpeechServicePreset>([
  'siliconflow',
  'openai',
  'groq',
  'custom',
]);

const PRESET_DEFAULT_NAMES: Record<SpeechServicePreset, string> = {
  siliconflow: '硅基流动 SenseVoice',
  openai: 'OpenAI Whisper',
  groq: 'Groq Whisper',
  custom: '自定义语音识别服务',
};

export interface StandaloneSpeechRuntime {
  providerId: string; // 固定 'standalone-speech'
  providerName: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  language: string;
  isByok: boolean; // false
}

interface StoredSpeechServiceConfig {
  enabled: boolean;
  preset: SpeechServicePreset;
  providerName: string;
  baseUrl: string;
  model: string;
  language: string;
  encryptedApiKey: string;
  updatedAt: number | null;
}

const DEFAULT_STORED_SPEECH_CONFIG: StoredSpeechServiceConfig = {
  enabled: false,
  preset: 'siliconflow',
  providerName: '硅基流动 SenseVoice',
  baseUrl: 'https://api.siliconflow.cn/v1',
  model: 'FunAudioLLM/SenseVoiceSmall',
  language: 'zh',
  encryptedApiKey: '',
  updatedAt: null,
};

function cloneStoredConfig(cfg: StoredSpeechServiceConfig): StoredSpeechServiceConfig {
  return {
    enabled: cfg.enabled,
    preset: cfg.preset,
    providerName: cfg.providerName,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    language: cfg.language,
    encryptedApiKey: cfg.encryptedApiKey,
    updatedAt: cfg.updatedAt,
  };
}

/**
 * 判别语音服务地址是否指向本机回环地址（用于兼容免 Key 的本地 Whisper / FunASR 网关与隔离测试）。
 */
export function isLoopbackSpeechUrl(urlStr: string): boolean {
  const trimmed = urlStr.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
    if (!host) {
      return false;
    }
    if (host === 'localhost' || host.endsWith('.localhost')) {
      return true;
    }
    if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '0.0.0.0') {
      return true;
    }
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
      return true;
    }
    if (host.startsWith('::ffff:127.')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isValidSpeechHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SPEECH_BASE_URL_LEN) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function validateAndNormalizePatchBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length > MAX_SPEECH_BASE_URL_LEN) {
    throw new AppError(
      400,
      'INVALID_SPEECH_BASE_URL',
      `语音服务接口地址长度不能超过 ${MAX_SPEECH_BASE_URL_LEN} 个字符`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(
      400,
      'INVALID_SPEECH_BASE_URL',
      '语音服务接口地址格式无效，请填写合法的 http:// 或 https:// 地址',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError(
      400,
      'URL_PROTOCOL_FORBIDDEN',
      '语音服务接口地址仅支持 http:// 或 https:// 协议',
    );
  }
  if (!parsed.hostname) {
    throw new AppError(400, 'INVALID_SPEECH_BASE_URL', '语音服务接口地址缺少有效主机名');
  }

  return trimmed.replace(/\/+$/, '');
}

function normalizeLanguageValue(raw: string, strict: boolean): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.toLowerCase() === 'auto') {
    return 'auto';
  }
  if (!SPEECH_LANGUAGE_RE.test(trimmed)) {
    if (strict) {
      throw new AppError(
        400,
        'INVALID_AUDIO_LANGUAGE',
        '默认语言格式无效，仅允许留空、auto 或标准语言代码（如 zh、en、zh-CN）',
      );
    }
    return '';
  }
  return trimmed;
}

function normalizeStoredConfig(raw: unknown): StoredSpeechServiceConfig {
  const base = cloneStoredConfig(DEFAULT_STORED_SPEECH_CONFIG);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.enabled === 'boolean') {
    base.enabled = obj.enabled;
  }
  if (typeof obj.preset === 'string' && VALID_SPEECH_PRESETS.has(obj.preset as SpeechServicePreset)) {
    base.preset = obj.preset as SpeechServicePreset;
  }
  if (typeof obj.providerName === 'string') {
    const name = obj.providerName.trim().slice(0, MAX_SPEECH_PROVIDER_NAME_LEN);
    base.providerName = name || PRESET_DEFAULT_NAMES[base.preset];
  }
  if (typeof obj.baseUrl === 'string') {
    const trimmed = obj.baseUrl.trim().replace(/\/+$/, '');
    base.baseUrl = isValidSpeechHttpUrl(trimmed) ? trimmed : '';
  }
  if (typeof obj.model === 'string') {
    base.model = obj.model.trim().slice(0, MAX_SPEECH_MODEL_LEN);
  }
  if (typeof obj.language === 'string') {
    base.language = normalizeLanguageValue(obj.language, false);
  }
  if (typeof obj.encryptedApiKey === 'string') {
    base.encryptedApiKey = obj.encryptedApiKey;
  }
  if (typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)) {
    base.updatedAt = Math.floor(obj.updatedAt);
  } else if (obj.updatedAt === null) {
    base.updatedAt = null;
  }

  return base;
}

function decryptStoredApiKey(stored: StoredSpeechServiceConfig): string {
  if (!stored.encryptedApiKey) {
    return '';
  }
  const decrypted = decryptSecrets(stored.encryptedApiKey);
  return typeof decrypted.apiKey === 'string' ? decrypted.apiKey.trim() : '';
}

function isSpeechConfigComplete(stored: StoredSpeechServiceConfig, apiKey: string): boolean {
  if (!isValidSpeechHttpUrl(stored.baseUrl)) {
    return false;
  }
  if (!stored.model.trim()) {
    return false;
  }
  if (!isLoopbackSpeechUrl(stored.baseUrl) && !apiKey.trim()) {
    return false;
  }
  return true;
}

function buildConfigView(
  stored: StoredSpeechServiceConfig,
  isAdmin: boolean,
): SpeechServiceConfigView {
  const apiKey = decryptStoredApiKey(stored);
  const hasApiKey = apiKey.length > 0;
  const isConfigured = isSpeechConfigComplete(stored, apiKey);

  // 非管理员严格脱敏：绝不泄露自定义代理地址与密钥片段
  if (!isAdmin) {
    return {
      enabled: stored.enabled,
      preset: stored.preset,
      providerName: stored.providerName,
      baseUrl: '',
      model: stored.model,
      language: stored.language,
      hasApiKey,
      maskedApiKey: '',
      isConfigured,
      updatedAt: stored.updatedAt,
    };
  }

  return {
    enabled: stored.enabled,
    preset: stored.preset,
    providerName: stored.providerName,
    baseUrl: stored.baseUrl,
    model: stored.model,
    language: stored.language,
    hasApiKey,
    maskedApiKey: hasApiKey ? maskSecret(apiKey) : '',
    isConfigured,
    updatedAt: stored.updatedAt,
  };
}

class SpeechConfigService {
  // 按 DatabaseSync 实例隔离写穿内存缓存，兼顾生产单库零 IO 与多库隔离测试
  private readonly cacheByDb = new WeakMap<DatabaseSync, StoredSpeechServiceConfig>();

  private getStoredConfig(db: DatabaseSync = getDb()): StoredSpeechServiceConfig {
    const cached = this.cacheByDb.get(db);
    if (cached) {
      return cloneStoredConfig(cached);
    }
    const raw = getAppSetting<unknown>(db, SPEECH_SERVICE_CONFIG_KEY, null);
    const normalized = normalizeStoredConfig(raw);
    this.cacheByDb.set(db, normalized);
    return cloneStoredConfig(normalized);
  }

  getConfigView(db: DatabaseSync = getDb(), isAdmin = false): SpeechServiceConfigView {
    const stored = this.getStoredConfig(db);
    return buildConfigView(stored, isAdmin);
  }

  getRuntime(db: DatabaseSync = getDb()): StandaloneSpeechRuntime | null {
    const stored = this.getStoredConfig(db);
    if (!stored.enabled) {
      return null;
    }
    const apiKey = decryptStoredApiKey(stored);
    if (!isSpeechConfigComplete(stored, apiKey)) {
      return null;
    }
    return {
      providerId: STANDALONE_SPEECH_PROVIDER_ID,
      providerName: stored.providerName,
      model: stored.model.trim(),
      baseUrl: stored.baseUrl.trim().replace(/\/+$/, ''),
      apiKey,
      language: stored.language,
      isByok: false,
    };
  }

  updateConfig(
    db: DatabaseSync,
    patch: UpdateSpeechServiceConfigRequest,
  ): SpeechServiceConfigView {
    const next = this.getStoredConfig(db);

    if (patch.enabled !== undefined) {
      next.enabled = Boolean(patch.enabled);
    }

    if (patch.preset !== undefined) {
      if (!VALID_SPEECH_PRESETS.has(patch.preset)) {
        throw new AppError(
          400,
          'INVALID_SPEECH_CONFIG',
          '不支持的语音服务预设，仅支持 siliconflow、openai、groq 或 custom',
        );
      }
      next.preset = patch.preset;
    }

    if (patch.providerName !== undefined) {
      if (typeof patch.providerName !== 'string') {
        throw new AppError(400, 'INVALID_SPEECH_CONFIG', '服务名称必须为字符串');
      }
      const trimmedName = patch.providerName.trim();
      if (trimmedName.length > MAX_SPEECH_PROVIDER_NAME_LEN) {
        throw new AppError(
          400,
          'INVALID_SPEECH_CONFIG',
          `服务名称长度不能超过 ${MAX_SPEECH_PROVIDER_NAME_LEN} 个字符`,
        );
      }
      next.providerName = trimmedName || PRESET_DEFAULT_NAMES[next.preset];
    }

    if (patch.baseUrl !== undefined) {
      if (typeof patch.baseUrl !== 'string') {
        throw new AppError(400, 'INVALID_SPEECH_BASE_URL', '接口地址必须为字符串');
      }
      next.baseUrl = validateAndNormalizePatchBaseUrl(patch.baseUrl);
    }

    if (patch.model !== undefined) {
      if (typeof patch.model !== 'string') {
        throw new AppError(400, 'INVALID_SPEECH_CONFIG', '模型名称必须为字符串');
      }
      const trimmedModel = patch.model.trim();
      if (trimmedModel.length > MAX_SPEECH_MODEL_LEN) {
        throw new AppError(
          400,
          'INVALID_SPEECH_CONFIG',
          `模型名称长度不能超过 ${MAX_SPEECH_MODEL_LEN} 个字符`,
        );
      }
      next.model = trimmedModel;
    }

    if (patch.language !== undefined) {
      if (typeof patch.language !== 'string') {
        throw new AppError(400, 'INVALID_AUDIO_LANGUAGE', '默认语言必须为字符串');
      }
      next.language = normalizeLanguageValue(patch.language, true);
    }

    const incomingApiKey = typeof patch.apiKey === 'string' ? patch.apiKey.trim() : '';
    if (incomingApiKey.length > MAX_SPEECH_API_KEY_LEN) {
      throw new AppError(
        400,
        'INVALID_SPEECH_CONFIG',
        `API Key 长度不能超过 ${MAX_SPEECH_API_KEY_LEN} 个字符`,
      );
    }
    if (incomingApiKey.length > 0) {
      next.encryptedApiKey = encryptSecrets({ apiKey: incomingApiKey });
    } else if (patch.clearApiKey === true) {
      next.encryptedApiKey = '';
    }

    next.updatedAt = Date.now();

    setAppSetting(db, SPEECH_SERVICE_CONFIG_KEY, next);
    this.cacheByDb.set(db, cloneStoredConfig(next));
    return buildConfigView(next, true);
  }

  resolveDraftForTest(
    db: DatabaseSync,
    draft?: TestSpeechServiceConfigRequest,
  ): { baseUrl: string; model: string; apiKey: string; providerName: string } {
    const stored = this.getStoredConfig(db);
    const savedApiKey = decryptStoredApiKey(stored);

    const baseUrl =
      draft?.baseUrl !== undefined
        ? draft.baseUrl.trim().replace(/\/+$/, '')
        : stored.baseUrl.trim().replace(/\/+$/, '');

    const model =
      draft?.model !== undefined
        ? draft.model.trim().slice(0, MAX_SPEECH_MODEL_LEN)
        : stored.model.trim();

    const draftApiKey = typeof draft?.apiKey === 'string' ? draft.apiKey.trim() : '';
    let apiKey: string;
    if (draftApiKey.length > 0) {
      apiKey = draftApiKey;
    } else if (draft?.clearApiKey === true) {
      apiKey = '';
    } else {
      apiKey = savedApiKey;
    }

    return {
      baseUrl,
      model,
      apiKey,
      providerName: stored.providerName,
    };
  }
}

export const speechConfigService = new SpeechConfigService();
