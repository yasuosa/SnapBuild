import type { DatabaseSync } from 'node:sqlite';
import type {
  ImageServiceConfigView,
  ImageServicePreset,
  MediaServiceCapabilities,
  StockImageProvider,
  TestImageServiceConfigRequest,
  UpdateImageServiceConfigRequest,
} from '@snapbuild/shared';
import { getDb } from '../db/index.js';
import { getAppSetting, setAppSetting } from '../db/repositories.js';
import { decryptSecrets, encryptSecrets, maskSecret } from '../security/keyVault.js';
import { AppError } from '../utils/httpError.js';

export const IMAGE_SERVICE_CONFIG_KEY = 'image_service_config';
export const STANDALONE_IMAGE_PROVIDER_ID = 'standalone-image';
export const MAX_MEDIA_IMAGES_PER_RUN = 6;

export const MAX_IMAGE_PROVIDER_NAME_LEN = 80;
export const MAX_IMAGE_MODEL_LEN = 160;
export const MAX_IMAGE_BASE_URL_LEN = 500;
export const MAX_IMAGE_API_KEY_LEN = 512;
export const MAX_IMAGE_SIZE_LEN = 32;

const IMAGE_SIZE_RE = /^\d{3,4}x\d{3,4}$/i;

const VALID_IMAGE_PRESETS = new Set<ImageServicePreset>(['openai', 'siliconflow', 'custom']);
const VALID_STOCK_PROVIDERS = new Set<StockImageProvider>(['none', 'unsplash', 'pexels']);

export const IMAGE_SERVICE_PRESET_DEFAULTS: Record<
  ImageServicePreset,
  { providerName: string; baseUrl: string; model: string; defaultSize: string }
> = {
  openai: {
    providerName: 'OpenAI Images',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-image-1',
    defaultSize: '1536x1024',
  },
  siliconflow: {
    providerName: '硅基流动 Flux',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'black-forest-labs/FLUX.1-schnell',
    defaultSize: '1024x1024',
  },
  custom: {
    providerName: '自定义生图服务',
    baseUrl: '',
    model: '',
    defaultSize: '1024x1024',
  },
};

export interface StandaloneImageRuntime {
  providerId: string;
  preset: ImageServicePreset;
  providerName: string;
  baseUrl: string;
  model: string;
  defaultSize: string;
  apiKey: string;
}

export interface StockImageRuntime {
  provider: Exclude<StockImageProvider, 'none'>;
  apiKey: string;
}

interface StoredImageServiceConfig {
  enabled: boolean;
  preset: ImageServicePreset;
  providerName: string;
  baseUrl: string;
  model: string;
  defaultSize: string;
  encryptedApiKey: string;
  stockProvider: StockImageProvider;
  encryptedStockApiKey: string;
  updatedAt: number | null;
}

const DEFAULT_STORED_IMAGE_CONFIG: StoredImageServiceConfig = {
  enabled: false,
  preset: 'openai',
  providerName: IMAGE_SERVICE_PRESET_DEFAULTS.openai.providerName,
  baseUrl: IMAGE_SERVICE_PRESET_DEFAULTS.openai.baseUrl,
  model: IMAGE_SERVICE_PRESET_DEFAULTS.openai.model,
  defaultSize: IMAGE_SERVICE_PRESET_DEFAULTS.openai.defaultSize,
  encryptedApiKey: '',
  stockProvider: 'none',
  encryptedStockApiKey: '',
  updatedAt: null,
};

function cloneStoredConfig(cfg: StoredImageServiceConfig): StoredImageServiceConfig {
  return {
    enabled: cfg.enabled,
    preset: cfg.preset,
    providerName: cfg.providerName,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    defaultSize: cfg.defaultSize,
    encryptedApiKey: cfg.encryptedApiKey,
    stockProvider: cfg.stockProvider,
    encryptedStockApiKey: cfg.encryptedStockApiKey,
    updatedAt: cfg.updatedAt,
  };
}

/**
 * 判别生图服务地址是否指向本机回环地址（用于兼容免 Key 的本地生图网关或隔离测试）。
 */
export function isLoopbackImageUrl(urlStr: string): boolean {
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

function isValidImageHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_IMAGE_BASE_URL_LEN) {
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
  if (trimmed.length > MAX_IMAGE_BASE_URL_LEN) {
    throw new AppError(
      400,
      'INVALID_IMAGE_BASE_URL',
      `生图服务接口地址长度不能超过 ${MAX_IMAGE_BASE_URL_LEN} 个字符`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(
      400,
      'INVALID_IMAGE_BASE_URL',
      '生图服务接口地址格式无效，请填写合法的 http:// 或 https:// 地址',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError(
      400,
      'URL_PROTOCOL_FORBIDDEN',
      '生图服务接口地址仅支持 http:// 或 https:// 协议',
    );
  }
  if (!parsed.hostname) {
    throw new AppError(400, 'INVALID_IMAGE_BASE_URL', '生图服务接口地址缺少有效主机名');
  }

  return trimmed.replace(/\/+$/, '');
}

function normalizeDefaultSize(raw: string, fallback: string, strict: boolean): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return fallback;
  }
  if (trimmed.length > MAX_IMAGE_SIZE_LEN || !IMAGE_SIZE_RE.test(trimmed)) {
    if (strict) {
      throw new AppError(
        400,
        'INVALID_IMAGE_SIZE',
        '默认尺寸格式无效，请使用 宽x高 格式（如 1536x1024 或 1024x1024）',
      );
    }
    return fallback;
  }
  return trimmed;
}

function normalizeStoredConfig(raw: unknown): StoredImageServiceConfig {
  const base = cloneStoredConfig(DEFAULT_STORED_IMAGE_CONFIG);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.enabled === 'boolean') {
    base.enabled = obj.enabled;
  }
  if (typeof obj.preset === 'string' && VALID_IMAGE_PRESETS.has(obj.preset as ImageServicePreset)) {
    base.preset = obj.preset as ImageServicePreset;
  }
  const presetDef = IMAGE_SERVICE_PRESET_DEFAULTS[base.preset];
  if (typeof obj.providerName === 'string') {
    const name = obj.providerName.trim().slice(0, MAX_IMAGE_PROVIDER_NAME_LEN);
    base.providerName = name || presetDef.providerName;
  } else {
    base.providerName = presetDef.providerName;
  }
  if (typeof obj.baseUrl === 'string') {
    const trimmed = obj.baseUrl.trim().replace(/\/+$/, '');
    base.baseUrl = isValidImageHttpUrl(trimmed) ? trimmed : '';
  }
  if (typeof obj.model === 'string') {
    base.model = obj.model.trim().slice(0, MAX_IMAGE_MODEL_LEN);
  }
  if (typeof obj.defaultSize === 'string') {
    base.defaultSize = normalizeDefaultSize(obj.defaultSize, presetDef.defaultSize, false);
  }
  if (typeof obj.encryptedApiKey === 'string') {
    base.encryptedApiKey = obj.encryptedApiKey;
  }
  if (
    typeof obj.stockProvider === 'string' &&
    VALID_STOCK_PROVIDERS.has(obj.stockProvider as StockImageProvider)
  ) {
    base.stockProvider = obj.stockProvider as StockImageProvider;
  }
  if (typeof obj.encryptedStockApiKey === 'string') {
    base.encryptedStockApiKey = obj.encryptedStockApiKey;
  }
  if (typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)) {
    base.updatedAt = Math.floor(obj.updatedAt);
  } else if (obj.updatedAt === null) {
    base.updatedAt = null;
  }

  return base;
}

function decryptStoredKey(encrypted: string, keyName: 'apiKey' | 'stockApiKey'): string {
  if (!encrypted) {
    return '';
  }
  const decrypted = decryptSecrets(encrypted);
  const val = decrypted[keyName];
  return typeof val === 'string' ? val.trim() : '';
}

function isImageConfigComplete(stored: StoredImageServiceConfig, apiKey: string): boolean {
  if (!isValidImageHttpUrl(stored.baseUrl)) {
    return false;
  }
  if (!stored.model.trim()) {
    return false;
  }
  if (!isLoopbackImageUrl(stored.baseUrl) && !apiKey.trim()) {
    return false;
  }
  return true;
}

function isStockConfigComplete(stored: StoredImageServiceConfig, stockApiKey: string): boolean {
  return stored.stockProvider !== 'none' && stockApiKey.trim().length > 0;
}

function buildConfigView(
  stored: StoredImageServiceConfig,
  isAdmin: boolean,
): ImageServiceConfigView {
  const apiKey = decryptStoredKey(stored.encryptedApiKey, 'apiKey');
  const stockApiKey = decryptStoredKey(stored.encryptedStockApiKey, 'stockApiKey');
  const hasApiKey = apiKey.length > 0;
  const hasStockApiKey = stockApiKey.length > 0;
  const isConfigured = isImageConfigComplete(stored, apiKey);
  const isStockConfigured = isStockConfigComplete(stored, stockApiKey);

  // 非管理员严格脱敏：隐藏自定义生图代理地址与全部密钥掩码片段
  if (!isAdmin) {
    return {
      enabled: stored.enabled,
      preset: stored.preset,
      providerName: stored.providerName,
      baseUrl: '',
      model: stored.model,
      defaultSize: stored.defaultSize,
      hasApiKey,
      maskedApiKey: '',
      isConfigured,
      stockProvider: stored.stockProvider,
      hasStockApiKey,
      maskedStockApiKey: '',
      isStockConfigured,
      updatedAt: stored.updatedAt,
    };
  }

  return {
    enabled: stored.enabled,
    preset: stored.preset,
    providerName: stored.providerName,
    baseUrl: stored.baseUrl,
    model: stored.model,
    defaultSize: stored.defaultSize,
    hasApiKey,
    maskedApiKey: hasApiKey ? maskSecret(apiKey) : '',
    isConfigured,
    stockProvider: stored.stockProvider,
    hasStockApiKey,
    maskedStockApiKey: hasStockApiKey ? maskSecret(stockApiKey) : '',
    isStockConfigured,
    updatedAt: stored.updatedAt,
  };
}

class ImageConfigService {
  // 按 DatabaseSync 实例隔离写穿内存缓存，兼顾生产单库零 IO 与多库隔离测试
  private readonly cacheByDb = new WeakMap<DatabaseSync, StoredImageServiceConfig>();

  private getStoredConfig(db: DatabaseSync = getDb()): StoredImageServiceConfig {
    const cached = this.cacheByDb.get(db);
    if (cached) {
      return cloneStoredConfig(cached);
    }
    const raw = getAppSetting<unknown>(db, IMAGE_SERVICE_CONFIG_KEY, null);
    const normalized = normalizeStoredConfig(raw);
    this.cacheByDb.set(db, normalized);
    return cloneStoredConfig(normalized);
  }

  getConfigView(db: DatabaseSync = getDb(), isAdmin = false): ImageServiceConfigView {
    const stored = this.getStoredConfig(db);
    return buildConfigView(stored, isAdmin);
  }

  getCapabilities(db: DatabaseSync = getDb()): MediaServiceCapabilities {
    const imageRt = this.getImageRuntime(db);
    const stockRt = this.getStockRuntime(db);
    return {
      imageGenerationEnabled: Boolean(imageRt),
      imageProviderName: imageRt ? imageRt.providerName : null,
      imageModel: imageRt ? imageRt.model : null,
      stockSearchEnabled: Boolean(stockRt),
      stockProvider: stockRt ? stockRt.provider : 'none',
      maxImagesPerRun: MAX_MEDIA_IMAGES_PER_RUN,
    };
  }

  getImageRuntime(db: DatabaseSync = getDb()): StandaloneImageRuntime | null {
    const stored = this.getStoredConfig(db);
    if (!stored.enabled) {
      return null;
    }
    const apiKey = decryptStoredKey(stored.encryptedApiKey, 'apiKey');
    if (!isImageConfigComplete(stored, apiKey)) {
      return null;
    }
    return {
      providerId: STANDALONE_IMAGE_PROVIDER_ID,
      preset: stored.preset,
      providerName: stored.providerName,
      baseUrl: stored.baseUrl.trim().replace(/\/+$/, ''),
      model: stored.model.trim(),
      defaultSize: stored.defaultSize || IMAGE_SERVICE_PRESET_DEFAULTS[stored.preset].defaultSize,
      apiKey,
    };
  }

  getStockRuntime(db: DatabaseSync = getDb()): StockImageRuntime | null {
    const stored = this.getStoredConfig(db);
    if (stored.stockProvider === 'none') {
      return null;
    }
    const apiKey = decryptStoredKey(stored.encryptedStockApiKey, 'stockApiKey');
    if (!apiKey) {
      return null;
    }
    return {
      provider: stored.stockProvider,
      apiKey,
    };
  }

  updateConfig(
    db: DatabaseSync,
    patch: UpdateImageServiceConfigRequest,
  ): ImageServiceConfigView {
    const next = this.getStoredConfig(db);

    if (patch.enabled !== undefined) {
      next.enabled = Boolean(patch.enabled);
    }

    if (patch.preset !== undefined) {
      if (!VALID_IMAGE_PRESETS.has(patch.preset)) {
        throw new AppError(
          400,
          'INVALID_IMAGE_CONFIG',
          '不支持的生图服务预设，仅支持 openai、siliconflow 或 custom',
        );
      }
      next.preset = patch.preset;
    }

    const presetDef = IMAGE_SERVICE_PRESET_DEFAULTS[next.preset];

    if (patch.providerName !== undefined) {
      if (typeof patch.providerName !== 'string') {
        throw new AppError(400, 'INVALID_IMAGE_CONFIG', '生图服务名称必须为字符串');
      }
      const trimmedName = patch.providerName.trim();
      if (trimmedName.length > MAX_IMAGE_PROVIDER_NAME_LEN) {
        throw new AppError(
          400,
          'INVALID_IMAGE_CONFIG',
          `生图服务名称长度不能超过 ${MAX_IMAGE_PROVIDER_NAME_LEN} 个字符`,
        );
      }
      next.providerName = trimmedName || presetDef.providerName;
    }

    if (patch.baseUrl !== undefined) {
      if (typeof patch.baseUrl !== 'string') {
        throw new AppError(400, 'INVALID_IMAGE_BASE_URL', '接口地址必须为字符串');
      }
      next.baseUrl = validateAndNormalizePatchBaseUrl(patch.baseUrl);
    }

    if (patch.model !== undefined) {
      if (typeof patch.model !== 'string') {
        throw new AppError(400, 'INVALID_IMAGE_CONFIG', '模型名称必须为字符串');
      }
      const trimmedModel = patch.model.trim();
      if (trimmedModel.length > MAX_IMAGE_MODEL_LEN) {
        throw new AppError(
          400,
          'INVALID_IMAGE_CONFIG',
          `模型名称长度不能超过 ${MAX_IMAGE_MODEL_LEN} 个字符`,
        );
      }
      next.model = trimmedModel;
    }

    if (patch.defaultSize !== undefined) {
      if (typeof patch.defaultSize !== 'string') {
        throw new AppError(400, 'INVALID_IMAGE_SIZE', '默认尺寸必须为字符串');
      }
      next.defaultSize = normalizeDefaultSize(patch.defaultSize, presetDef.defaultSize, true);
    }

    const incomingApiKey = typeof patch.apiKey === 'string' ? patch.apiKey.trim() : '';
    if (incomingApiKey.length > MAX_IMAGE_API_KEY_LEN) {
      throw new AppError(
        400,
        'INVALID_IMAGE_CONFIG',
        `API Key 长度不能超过 ${MAX_IMAGE_API_KEY_LEN} 个字符`,
      );
    }
    if (incomingApiKey.length > 0) {
      next.encryptedApiKey = encryptSecrets({ apiKey: incomingApiKey });
    } else if (patch.clearApiKey === true) {
      next.encryptedApiKey = '';
    }

    if (patch.stockProvider !== undefined) {
      if (!VALID_STOCK_PROVIDERS.has(patch.stockProvider)) {
        throw new AppError(
          400,
          'INVALID_IMAGE_CONFIG',
          '不支持的图库服务商，仅支持 none、unsplash 或 pexels',
        );
      }
      next.stockProvider = patch.stockProvider;
    }

    const incomingStockKey = typeof patch.stockApiKey === 'string' ? patch.stockApiKey.trim() : '';
    if (incomingStockKey.length > MAX_IMAGE_API_KEY_LEN) {
      throw new AppError(
        400,
        'INVALID_IMAGE_CONFIG',
        `图库 API Key 长度不能超过 ${MAX_IMAGE_API_KEY_LEN} 个字符`,
      );
    }
    if (incomingStockKey.length > 0) {
      next.encryptedStockApiKey = encryptSecrets({ stockApiKey: incomingStockKey });
    } else if (patch.clearStockApiKey === true) {
      next.encryptedStockApiKey = '';
    }

    next.updatedAt = Date.now();

    setAppSetting(db, IMAGE_SERVICE_CONFIG_KEY, next);
    this.cacheByDb.set(db, cloneStoredConfig(next));
    return buildConfigView(next, true);
  }

  resolveDraftForTest(
    db: DatabaseSync,
    draft?: TestImageServiceConfigRequest,
  ): {
    target: 'image' | 'stock';
    baseUrl: string;
    model: string;
    apiKey: string;
    providerName: string;
    stockProvider: StockImageProvider;
    stockApiKey: string;
  } {
    const stored = this.getStoredConfig(db);
    const savedApiKey = decryptStoredKey(stored.encryptedApiKey, 'apiKey');
    const savedStockKey = decryptStoredKey(stored.encryptedStockApiKey, 'stockApiKey');

    const target: 'image' | 'stock' = draft?.target === 'stock' ? 'stock' : 'image';
    const baseUrl =
      draft?.baseUrl !== undefined
        ? draft.baseUrl.trim().replace(/\/+$/, '')
        : stored.baseUrl.trim().replace(/\/+$/, '');

    const model =
      draft?.model !== undefined
        ? draft.model.trim().slice(0, MAX_IMAGE_MODEL_LEN)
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

    const stockProvider: StockImageProvider =
      draft?.stockProvider !== undefined && VALID_STOCK_PROVIDERS.has(draft.stockProvider)
        ? draft.stockProvider
        : stored.stockProvider;

    const draftStockKey = typeof draft?.stockApiKey === 'string' ? draft.stockApiKey.trim() : '';
    let stockApiKey: string;
    if (draftStockKey.length > 0) {
      stockApiKey = draftStockKey;
    } else if (draft?.clearStockApiKey === true) {
      stockApiKey = '';
    } else {
      stockApiKey = savedStockKey;
    }

    return {
      target,
      baseUrl,
      model,
      apiKey,
      providerName: stored.providerName,
      stockProvider,
      stockApiKey,
    };
  }
}

export const imageConfigService = new ImageConfigService();
