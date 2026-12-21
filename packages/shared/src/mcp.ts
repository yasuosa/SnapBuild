export type McpTransportType = 'streamable-http' | 'sse' | 'stdio';
export type McpApprovalPolicy = 'always' | 'write_only' | 'never';
export type McpServerStatus = 'unknown' | 'connected' | 'error';

export interface McpToolSummary {
  name: string;
  exposedName: string;
  description: string;
  readOnlyHint?: boolean;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  transport: McpTransportType;
  endpointUrl: string | null;
  command: string | null;
  args: string[];
  headers: Record<string, string>;
  maskedSecrets: Record<string, string>;
  approvalPolicy: McpApprovalPolicy;
  enabled: boolean;
  cachedTools: McpToolSummary[];
  lastStatus: McpServerStatus;
  lastError: string | null;
  lastCheckedAt: number | null;
  pluginId: string | null;
  ownerId?: string | null;
  scope?: 'global' | 'personal';
  canEdit?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CreateMcpServerRequest {
  slug: string;
  name: string;
  description?: string;
  transport: McpTransportType;
  endpointUrl?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  secrets?: Record<string, string>;
  approvalPolicy?: McpApprovalPolicy;
  enabled?: boolean;
  scope?: 'global' | 'personal';
}

export interface UpdateMcpServerRequest {
  name?: string;
  description?: string;
  endpointUrl?: string | null;
  command?: string | null;
  args?: string[];
  headers?: Record<string, string>;
  secrets?: Record<string, string>;
  clearSecrets?: string[];
  approvalPolicy?: McpApprovalPolicy;
  enabled?: boolean;
}

export interface McpTestResponse {
  ok: boolean;
  message: string;
  latencyMs: number;
  tools: McpToolSummary[];
}
