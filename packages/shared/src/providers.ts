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
  isActive: boolean;
  isConfigured: boolean;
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

export type ModelRole = 'thinking' | 'execution' | 'speech';
export type ModelExecutionPhase = 'thinking' | 'execution' | 'consult';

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
  /** 思考/规划模型槽位 */
  thinking: ModelRoleSlotConfig;
  /** 执行/写码模型槽位 */
  execution: ModelRoleSlotConfig;
  /** 语音转写模型槽位（需兼容 OpenAI /audio/transcriptions） */
  speech: ModelRoleSlotConfig;
}

export interface ResolvedModelTargetSummary {
  providerId: string;
  providerName: string;
  model: string;
  apiFormat?: ProviderApiFormat;
  isFallback?: boolean;
}

export interface RunModelRoutingSummary {
  dualAgentEnabled: boolean;
  thinking?: ResolvedModelTargetSummary;
  execution: ResolvedModelTargetSummary;
}

export interface SessionModelRoutingOverride {
  thinkingProviderId?: string | null;
  thinkingModel?: string | null;
  executionProviderId?: string | null;
  executionModel?: string | null;
  enableDualAgent?: boolean;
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
