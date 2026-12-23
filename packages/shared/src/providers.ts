export type ConfigFieldType = 'text' | 'password' | 'url' | 'select' | 'number' | 'boolean';
export type ProviderApiFormat = 'openai' | 'anthropic' | 'gemini';

export interface ProviderConfigFieldOption {
  label: string;
  value: string;
  // 选中下拉预设后，前端自动回填表单内其他字段（如选 DeepSeek 自动填充 baseUrl 和 model）
  presets?: Record<string, string>;
}

export interface ProviderConfigField {
  key: string;
  label: string;
  type: ConfigFieldType;
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  defaultValue?: string | number | boolean;
  description?: string;
  options?: ProviderConfigFieldOption[];
}

export interface ProviderPluginMeta {
  id: string;
  name: string;
  description: string;
  isBuiltin: boolean;
  isCustom?: boolean;
  apiFormat?: ProviderApiFormat;
  requiresApiKey: boolean;
  supportsStreaming: boolean;
  supportsToolCalling?: boolean;
  configSchema: ProviderConfigField[];
  defaultModels: Array<{ id: string; label: string }>;
}

export interface ProviderSettingsItem {
  meta: ProviderPluginMeta;
  /** 管理员是否启用该模型渠道；停用后不再向 C 端暴露，且自动退出全站默认与路由调度 */
  enabled: boolean;
  isActive: boolean;
  isConfigured: boolean;
  /** 该渠道当前是否声明支持多模态（视觉图片理解） */
  supportsVision?: boolean;
  config: Record<string, string | number | boolean>;
  maskedSecrets: Record<string, string>;
  updatedAt: number | null;
}

export interface UserByokProviderItem {
  providerId: string;
  name: string;
  isConfigured: boolean;
  isActive: boolean;
  config: Record<string, string | number | boolean>;
  maskedSecrets: Record<string, string>;
  updatedAt: number | null;
}

export interface UserByokSettingsResponse {
  allowUserByok: boolean;
  usePersonalKey: boolean;
  activeProviderId: string | null;
  providers: UserByokProviderItem[];
}

export interface UpdateUserByokRequest {
  config?: Record<string, string | number | boolean>;
  secrets?: Record<string, string>;
  clearSecrets?: string[];
  setActive?: boolean;
  usePersonalKey?: boolean;
}

export type ModelRole = 'thinking' | 'execution' | 'vision' | 'speech';
export type ModelExecutionPhase = 'vision' | 'thinking' | 'execution' | 'consult' | 'critic';

export interface ModelRoleSlotConfig {
  /** 指向已配置的 providerId；为空或 null 表示回落到默认激活模型 */
  providerId: string | null;
  /** 可选模型名覆盖；为空或 null 表示沿用该 provider 默认模型 */
  model?: string | null;
}

export interface ModelRoutingConfig {
  /** 是否在构建 (agent) 模式下启用「思考模型出简报 -> 执行模型写码」双阶段接力 */
  enableDualAgent: boolean;
  /** 连续同类报错卡壳时，是否触发 1 次思考模型纯文本架构会诊 */
  enableStuckConsult: boolean;
  /** 当前模型不支持多模态且附带图片时，是否自动组合视觉模型先解析图片 */
  enableVisionBridge: boolean;
  /** 思考/规划模型槽位 */
  thinking: ModelRoleSlotConfig;
  /** 执行/写码模型槽位 */
  execution: ModelRoleSlotConfig;
  /** 视觉/多模态组合模型槽位（用于为不支持多模态的纯文本模型提供看图解析） */
  vision: ModelRoleSlotConfig;
  /** 旧版兼容：指向对话渠道的语音槽位（新版本推荐使用独立语音识别配置 speech_service_config） */
  speech: ModelRoleSlotConfig;
}

export interface ResolvedModelTargetSummary {
  providerId: string;
  providerName: string;
  model: string;
  apiFormat?: ProviderApiFormat;
  supportsVision?: boolean;
  isFallback?: boolean;
}

export interface RunModelRoutingSummary {
  dualAgentEnabled: boolean;
  visionBridgeEnabled?: boolean;
  thinking?: ResolvedModelTargetSummary;
  execution: ResolvedModelTargetSummary;
  vision?: ResolvedModelTargetSummary;
}

export interface SessionModelRoutingOverride {
  thinkingProviderId?: string | null;
  thinkingModel?: string | null;
  executionProviderId?: string | null;
  executionModel?: string | null;
  visionProviderId?: string | null;
  visionModel?: string | null;
  enableDualAgent?: boolean;
  enableVisionBridge?: boolean;
}

export type SpeechServicePreset = 'siliconflow' | 'openai' | 'groq' | 'custom';

export interface SpeechServiceConfigView {
  enabled: boolean;
  preset: SpeechServicePreset;
  providerName: string;
  baseUrl: string;
  model: string;
  language: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  isConfigured: boolean;
  updatedAt: number | null;
}

export interface UpdateSpeechServiceConfigRequest {
  enabled?: boolean;
  preset?: SpeechServicePreset;
  providerName?: string;
  baseUrl?: string;
  model?: string;
  language?: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface TestSpeechServiceConfigRequest {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface AudioTranscriptionCapabilities {
  serverEnabled: boolean;
  providerId: string | null;
  providerName: string | null;
  model: string | null;
  maxDurationSec: number;
  maxFileSizeBytes: number;
}

export interface AudioTranscribeResponse {
  text: string;
  providerId: string;
  model: string;
  durationMs: number;
  language?: string;
}

export type ImageServicePreset = 'openai' | 'siliconflow' | 'custom';
export type StockImageProvider = 'none' | 'unsplash' | 'pexels';

export interface ImageServiceConfigView {
  enabled: boolean;
  preset: ImageServicePreset;
  providerName: string;
  baseUrl: string;
  model: string;
  defaultSize: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  isConfigured: boolean;
  stockProvider: StockImageProvider;
  hasStockApiKey: boolean;
  maskedStockApiKey: string;
  isStockConfigured: boolean;
  updatedAt: number | null;
}

export interface UpdateImageServiceConfigRequest {
  enabled?: boolean;
  preset?: ImageServicePreset;
  providerName?: string;
  baseUrl?: string;
  model?: string;
  defaultSize?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  stockProvider?: StockImageProvider;
  stockApiKey?: string;
  clearStockApiKey?: boolean;
}

export interface TestImageServiceConfigRequest {
  target?: 'image' | 'stock';
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  stockProvider?: StockImageProvider;
  stockApiKey?: string;
  clearStockApiKey?: boolean;
}

export interface MediaServiceCapabilities {
  imageGenerationEnabled: boolean;
  imageProviderName: string | null;
  imageModel: string | null;
  stockSearchEnabled: boolean;
  stockProvider: StockImageProvider;
  maxImagesPerRun: number;
}
