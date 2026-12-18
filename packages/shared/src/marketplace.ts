import type { McpApprovalPolicy, McpTransportType } from './mcp.js';
import type { ProviderConfigField } from './providers.js';
import type { BackendStack, FrontendStack } from './stacks.js';

export type PluginKind = 'provider' | 'tool' | 'mcp' | 'skill' | 'template';
export type PluginSourceType = 'builtin_catalog' | 'remote_registry' | 'uploaded_code';
export type PluginPermission = 'network' | 'env' | 'workspace_read';

export interface PluginRuntimeToolSummary {
  name: string;
  exposedName: string;
  description: string;
  readOnly?: boolean;
}

export interface PluginManifest {
  id: string;
  kind: PluginKind;
  name: string;
  description: string;
  version: string;
  author: string;
  tags: string[];
  homepage?: string;
  permissions?: PluginPermission[];
  configSchema?: ProviderConfigField[];
  codeUrl?: string;
  sha256?: string;
  requiresCodeExecution?: boolean;
  mcpPreset?: {
    slug: string;
    transport: McpTransportType;
    endpointUrl?: string;
    command?: string;
    args?: string[];
    headers?: Record<string, string>;
    approvalPolicy?: McpApprovalPolicy;
  };
  skillBundle?: {
    slug: string;
    skillMd: string;
    files?: Array<{ path: string; content: string }>;
  };
  templates?: Array<{
    slug: string;
    title: string;
    description: string;
    prompt: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    tags: string[];
  }>;
}

export interface InstalledPluginItem {
  pluginId: string;
  kind: PluginKind;
  sourceType: PluginSourceType;
  version: string;
  enabled: boolean;
  manifest: PluginManifest;
  config: Record<string, string | number | boolean>;
  maskedSecrets: Record<string, string>;
  hasCode: boolean;
  codeSha256: string | null;
  codeApproved: boolean;
  permissions: PluginPermission[];
  runtimeTools?: PluginRuntimeToolSummary[];
  installedAt: number;
  updatedAt: number;
}

export interface MarketplaceCatalogItem {
  manifest: PluginManifest;
  sourceType: 'builtin_catalog' | 'remote_registry';
  registryName: string;
  installed: boolean;
  installedPlugin: InstalledPluginItem | null;
}

export interface CustomTemplateItem {
  id: string;
  slug: string;
  pluginId: string | null;
  title: string;
  description: string;
  prompt: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  tags: string[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MarketplaceRegistrySource {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  lastSyncedAt: number | null;
  lastError: string | null;
}

export interface InstallMarketplacePluginRequest {
  pluginId: string;
  confirmCodeExecution?: boolean;
  config?: Record<string, string | number | boolean>;
  secrets?: Record<string, string>;
}

export interface UploadCodePluginRequest {
  id: string;
  kind: 'provider' | 'tool';
  name: string;
  description: string;
  version?: string;
  author?: string;
  tags?: string[];
  permissions?: PluginPermission[];
  code: string;
  sha256?: string;
  confirmCodeExecution: true;
}

export interface UpdateInstalledPluginRequest {
  enabled?: boolean;
  config?: Record<string, string | number | boolean>;
  secrets?: Record<string, string>;
  clearSecrets?: string[];
}
