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
