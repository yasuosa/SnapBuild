import type {
  AdminAuditLogItem,
  AdminAuthIntegrationsResponse,
  AdminAuthStatusResponse,
  AdminBackupListResponse,
  AdminCreateBackupResponse,
  AdminKickUserResponse,
  AdminOverviewResponse,
  AdminPaginatedResponse,
  AdminPluginHealthResponse,
  AdminRestartPluginResponse,
  AdminRunItem,
  AdminSettingsResponse,
  AdminShareItem,
  AdminSharePreviewResponse,
  AdminShareUpdateRequest,
  AdminTestSmtpRequest,
  AdminTestSmtpResponse,
  AdminUpdateAuthIntegrationsRequest,
  AdminUpdateUserRequest,
  AdminUpdateUserResponse,
  AdminUserItem,
  ApiErrorResponse,
  CreateMcpServerRequest,
  CreateSessionRequest,
  CreateSessionResponse,
  CreateShareRequest,
  CreateSkillRequest,
  CustomTemplateListResponse,
  ForkShareResponse,
  GenerateRequest,
  GenerateSSEEvent,
  HealthResponse,
  ImportSkillZipResponse,
  InstalledPluginDetailResponse,
  InstalledPluginListResponse,
  InstallMarketplacePluginRequest,
  MarketplaceCatalogResponse,
  MarketplaceRegistrySource,
  McpServerDetailResponse,
  McpServerListResponse,
  McpTestResponse,
  PluginKind,
  ProviderSettingsListResponse,
  PublicShareDetail,
  PublicSiteConfigResponse,
  RegistrySyncResponse,
  ReportShareRequest,
  RestoreVersionResponse,
  RunStepsResponse,
  SaveManualVersionRequest,
  SaveManualVersionResponse,
  SessionDetailResponse,
  SessionListResponse,
  SessionRunsResponse,
  ShareDetailResponse,
  ShareListResponse,
  SiteOpsConfig,
  SkillDetailResponse,
  SkillFileDetailResponse,
  SkillItem,
  SkillListResponse,
  SkillRescanResponse,
  StacksResponse,
  SubmitApprovalRequest,
  SubmitApprovalResponse,
  TestProviderResponse,
  UpdateInstalledPluginRequest,
  UpdateMcpServerRequest,
  UpdateProviderConfigRequest,
  UpdateProviderConfigResponse,
  UpdateSessionRequest,
  UpdateSessionResponse,
  UpdateShareRequest,
  UpdateSkillRequest,
  UploadAttachmentsResponse,
  UploadCodePluginRequest,
  UpsertSkillFileRequest,
  UserRole,
  UserStatus,
  VersionDetailResponse,
} from '@snapbuild/shared';

export class ApiClientError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = 'API_ERROR') {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  try {
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as Partial<ApiErrorResponse>;
      if (json.error?.message) {
        return new ApiClientError(json.error.message, res.status, json.error.code ?? 'API_ERROR');
      }
    }
    const text = await res.text();
    return new ApiClientError(text || `请求失败（HTTP ${res.status}）`, res.status);
  } catch {
    return new ApiClientError(`请求失败（HTTP ${res.status}）`, res.status);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health');
  },

  getStacks(): Promise<StacksResponse> {
    return requestJson<StacksResponse>('/api/stacks');
  },

  listSessions(): Promise<SessionListResponse> {
    return requestJson<SessionListResponse>('/api/sessions');
  },

  createSession(body: CreateSessionRequest): Promise<CreateSessionResponse> {
    return requestJson<CreateSessionResponse>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getSessionDetail(sessionId: string): Promise<SessionDetailResponse> {
    return requestJson<SessionDetailResponse>(`/api/sessions/${encodeURIComponent(sessionId)}`);
  },

  updateSession(sessionId: string, body: UpdateSessionRequest): Promise<UpdateSessionResponse> {
    return requestJson<UpdateSessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteSession(sessionId: string): Promise<void> {
    return requestJson<void>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },

  getVersionDetail(sessionId: string, versionId: string): Promise<VersionDetailResponse> {
    return requestJson<VersionDetailResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/versions/${encodeURIComponent(versionId)}`,
    );
  },

  saveManualVersion(
    sessionId: string,
    body: SaveManualVersionRequest,
  ): Promise<SaveManualVersionResponse> {
    return requestJson<SaveManualVersionResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/versions`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  restoreVersion(sessionId: string, versionId: string): Promise<RestoreVersionResponse> {
    return requestJson<RestoreVersionResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/versions/${encodeURIComponent(versionId)}/restore`,
      {
        method: 'POST',
      },
    );
  },

  async exportVersionZip(
    sessionId: string,
    versionId: string,
    fallbackFilename: string,
  ): Promise<void> {
    const res = await fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}/versions/${encodeURIComponent(versionId)}/export`,
      { credentials: 'same-origin' },
    );
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') ?? '';
    let filename = fallbackFilename;
    const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const asciiMatch = /filename="?([^";]+)"?/i.exec(disposition);
    if (utf8Match?.[1]) {
      try {
        filename = decodeURIComponent(utf8Match[1]);
      } catch {
        filename = utf8Match[1];
      }
    } else if (asciiMatch?.[1]) {
      filename = asciiMatch[1];
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  // Agent 运行记录与步骤轨迹
  listSessionRuns(sessionId: string): Promise<SessionRunsResponse> {
    return requestJson<SessionRunsResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/runs`,
    );
  },

  getRunSteps(runId: string): Promise<RunStepsResponse> {
    return requestJson<RunStepsResponse>(`/api/runs/${encodeURIComponent(runId)}/steps`);
  },

  // 人工审批确认（Skill 脚本 / MCP / 第三方工具插件）
  submitApproval(
    runId: string,
    approvalId: string,
    body: SubmitApprovalRequest,
  ): Promise<SubmitApprovalResponse> {
    return requestJson<SubmitApprovalResponse>(
      `/api/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  // Skill 技能库管理
  listSkills(): Promise<SkillListResponse> {
    return requestJson<SkillListResponse>('/api/skills');
  },

  createSkill(body: CreateSkillRequest): Promise<SkillDetailResponse> {
    return requestJson<SkillDetailResponse>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateSkill(id: string, body: UpdateSkillRequest): Promise<SkillDetailResponse> {
    return requestJson<SkillDetailResponse>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  deleteSkill(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  rescanSkills(): Promise<SkillRescanResponse> {
    return requestJson<SkillRescanResponse>('/api/skills/rescan', {
      method: 'POST',
    });
  },

  // Skill Bundle 2.0：.zip 技能包导入与附属脚本/参考文档读写
  async importSkillZip(file: File): Promise<ImportSkillZipResponse> {
    const formData = new FormData();
    formData.append('file', file);
    // 上传 FormData 时不手动设置 Content-Type，交由浏览器自动注入 multipart boundary
    const res = await fetch('/api/skills/import-zip', {
      method: 'POST',
      credentials: 'same-origin',
      body: formData,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    return (await res.json()) as ImportSkillZipResponse;
  },

  getSkillFile(skillId: string, filePath: string): Promise<SkillFileDetailResponse> {
    const encodedPath = filePath
      .split('/')
      .filter((seg) => seg.length > 0)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return requestJson<SkillFileDetailResponse>(
      `/api/skills/${encodeURIComponent(skillId)}/files/${encodedPath}`,
    );
  },

  upsertSkillFile(
    skillId: string,
    body: UpsertSkillFileRequest,
  ): Promise<{ ok?: boolean; skill?: SkillItem; file?: SkillFileDetailResponse }> {
    return requestJson<{ ok?: boolean; skill?: SkillItem; file?: SkillFileDetailResponse }>(
      `/api/skills/${encodeURIComponent(skillId)}/files`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    );
  },

  deleteSkillFile(
    skillId: string,
    filePath: string,
  ): Promise<{ ok: boolean; skill?: SkillItem }> {
    const params = new URLSearchParams({ path: filePath });
    return requestJson<{ ok: boolean; skill?: SkillItem }>(
      `/api/skills/${encodeURIComponent(skillId)}/files?${params.toString()}`,
      {
        method: 'DELETE',
      },
    );
  },

  // MCP 连接器管理
  listMcpServers(): Promise<McpServerListResponse> {
    return requestJson<McpServerListResponse>('/api/mcp/servers');
  },

  createMcpServer(body: CreateMcpServerRequest): Promise<McpServerDetailResponse> {
    return requestJson<McpServerDetailResponse>('/api/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateMcpServer(id: string, body: UpdateMcpServerRequest): Promise<McpServerDetailResponse> {
    return requestJson<McpServerDetailResponse>(`/api/mcp/servers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  deleteMcpServer(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  testMcpServer(id: string): Promise<McpTestResponse> {
    return requestJson<McpTestResponse>(`/api/mcp/servers/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    });
  },

  // 统一插件与功能市场 & 自定义模板
  getMarketplaceCatalog(params?: {
    kind?: PluginKind | 'all';
    q?: string;
  }): Promise<MarketplaceCatalogResponse> {
    const search = new URLSearchParams();
    if (params?.kind && params.kind !== 'all') {
      search.set('kind', params.kind);
    }
    if (params?.q && params.q.trim()) {
      search.set('q', params.q.trim());
    }
    const qs = search.toString();
    return requestJson<MarketplaceCatalogResponse>(
      `/api/marketplace/catalog${qs ? `?${qs}` : ''}`,
    );
  },

  listInstalledPlugins(): Promise<InstalledPluginListResponse> {
    return requestJson<InstalledPluginListResponse>('/api/marketplace/installed');
  },

  installMarketplacePlugin(
    body: InstallMarketplacePluginRequest,
  ): Promise<InstalledPluginDetailResponse> {
    return requestJson<InstalledPluginDetailResponse>('/api/marketplace/install', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  uploadCodePlugin(body: UploadCodePluginRequest): Promise<InstalledPluginDetailResponse> {
    return requestJson<InstalledPluginDetailResponse>('/api/marketplace/upload-code', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateInstalledPlugin(
    pluginId: string,
    body: UpdateInstalledPluginRequest,
  ): Promise<InstalledPluginDetailResponse> {
    return requestJson<InstalledPluginDetailResponse>(
      `/api/marketplace/installed/${encodeURIComponent(pluginId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
  },

  uninstallPlugin(pluginId: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/marketplace/installed/${encodeURIComponent(pluginId)}`,
      {
        method: 'DELETE',
      },
    );
  },

  addMarketplaceRegistry(body: {
    name: string;
    url: string;
  }): Promise<{ registry: MarketplaceRegistrySource }> {
    return requestJson<{ registry: MarketplaceRegistrySource }>('/api/marketplace/registries', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  syncMarketplaceRegistry(id: string): Promise<RegistrySyncResponse> {
    return requestJson<RegistrySyncResponse>(
      `/api/marketplace/registries/${encodeURIComponent(id)}/sync`,
      {
        method: 'POST',
      },
    );
  },

  deleteMarketplaceRegistry(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/marketplace/registries/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      },
    );
  },

  listCustomTemplates(): Promise<CustomTemplateListResponse> {
    return requestJson<CustomTemplateListResponse>('/api/templates');
  },

  // 作品分享管理（创作者侧）
  createShare(
    sessionId: string,
    versionId: string,
    body: CreateShareRequest = {},
  ): Promise<ShareDetailResponse> {
    return requestJson<ShareDetailResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/versions/${encodeURIComponent(versionId)}/share`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  listSessionShares(sessionId: string): Promise<ShareListResponse> {
    return requestJson<ShareListResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/shares`,
    );
  },

  updateShare(shareId: string, body: UpdateShareRequest): Promise<ShareDetailResponse> {
    return requestJson<ShareDetailResponse>(`/api/shares/${encodeURIComponent(shareId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteShare(shareId: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/shares/${encodeURIComponent(shareId)}`, {
      method: 'DELETE',
    });
  },

  // 公开分享预览（访客侧）
  getPublicShare(slug: string, password?: string): Promise<PublicShareDetail> {
    const headers: Record<string, string> = {};
    if (password) {
      headers['X-Share-Password'] = password;
    }
    return requestJson<PublicShareDetail>(
      `/api/public/shares/${encodeURIComponent(slug)}`,
      Object.keys(headers).length > 0 ? { headers } : undefined,
    );
  },

  unlockPublicShare(slug: string, password: string): Promise<PublicShareDetail> {
    return requestJson<PublicShareDetail>(
      `/api/public/shares/${encodeURIComponent(slug)}/unlock`,
      {
        method: 'POST',
        body: JSON.stringify({ password }),
      },
    );
  },

  forkPublicShare(slug: string): Promise<ForkShareResponse> {
    return requestJson<ForkShareResponse>(
      `/api/public/shares/${encodeURIComponent(slug)}/fork`,
      {
        method: 'POST',
      },
    );
  },

  reportPublicShare(slug: string, reason: string): Promise<{ ok: boolean }> {
    const payload: ReportShareRequest = { reason };
    return requestJson<{ ok: boolean }>(
      `/api/public/shares/${encodeURIComponent(slug)}/report`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  // 模型插件配置
  listProviders(): Promise<ProviderSettingsListResponse> {
    return requestJson<ProviderSettingsListResponse>('/api/settings/providers');
  },

  updateProviderConfig(
    providerId: string,
    body: UpdateProviderConfigRequest,
  ): Promise<UpdateProviderConfigResponse> {
    return requestJson<UpdateProviderConfigResponse>(
      `/api/settings/providers/${encodeURIComponent(providerId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    );
  },

  testProvider(
    providerId: string,
    body?: {
      config?: Record<string, string | number | boolean>;
      secrets?: Record<string, string>;
      clearSecrets?: string[];
    },
  ): Promise<TestProviderResponse> {
    return requestJson<TestProviderResponse>(
      `/api/settings/providers/${encodeURIComponent(providerId)}/test`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    );
  },

  // M2.3: 多模态附件与站点公开配置
  async uploadAttachments(
    files: File[],
    relativePaths?: string[],
    sessionId?: string,
  ): Promise<UploadAttachmentsResponse> {
    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file, file.name);
    }
    if (relativePaths && relativePaths.length > 0) {
      formData.append('relativePaths', JSON.stringify(relativePaths));
    }
    if (sessionId) {
      formData.append('sessionId', sessionId);
    }
    // 上传 FormData 时不手动设置 Content-Type，交由浏览器自动注入 multipart boundary
    const res = await fetch('/api/attachments', {
      method: 'POST',
      credentials: 'same-origin',
      body: formData,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    return (await res.json()) as UploadAttachmentsResponse;
  },

  deleteAttachment(id: string): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>(`/api/attachments/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getPublicSiteConfig(): Promise<PublicSiteConfigResponse> {
    return requestJson<PublicSiteConfigResponse>('/api/site/config');
  },

  // M2.3: 独立管理后台 /api/admin/*
  getAdminAuthStatus(): Promise<AdminAuthStatusResponse> {
    return requestJson<AdminAuthStatusResponse>('/api/admin/auth/status');
  },

  setupAdminPassword(password: string): Promise<AdminAuthStatusResponse> {
    return requestJson<AdminAuthStatusResponse>('/api/admin/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  loginAdmin(password: string): Promise<AdminAuthStatusResponse> {
    return requestJson<AdminAuthStatusResponse>('/api/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  logoutAdmin(): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>('/api/admin/auth/logout', {
      method: 'POST',
    });
  },

  changeAdminPassword(currentPassword: string, newPassword: string): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>('/api/admin/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  getAdminOverview(): Promise<AdminOverviewResponse> {
    return requestJson<AdminOverviewResponse>('/api/admin/overview');
  },

  listAdminShares(params?: {
    status?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  }): Promise<AdminPaginatedResponse<AdminShareItem>> {
    const search = new URLSearchParams();
    if (params?.status) search.set('status', params.status);
    if (params?.q && params.q.trim()) search.set('q', params.q.trim());
    if (params?.page) search.set('page', String(params.page));
    if (params?.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return requestJson<AdminPaginatedResponse<AdminShareItem>>(
      `/api/admin/shares${qs ? `?${qs}` : ''}`,
    );
  },

  getAdminSharePreview(id: string): Promise<AdminSharePreviewResponse> {
    return requestJson<AdminSharePreviewResponse>(
      `/api/admin/shares/${encodeURIComponent(id)}/files`,
    );
  },

  updateAdminShare(
    id: string,
    body: AdminShareUpdateRequest,
  ): Promise<{ share: AdminShareItem }> {
    return requestJson<{ share: AdminShareItem }>(`/api/admin/shares/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteAdminShare(id: string): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>(`/api/admin/shares/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getAdminPluginsHealth(): Promise<AdminPluginHealthResponse> {
    return requestJson<AdminPluginHealthResponse>('/api/admin/plugins/health');
  },

  restartAdminPlugin(pluginId: string): Promise<AdminRestartPluginResponse> {
    return requestJson<AdminRestartPluginResponse>(
      `/api/admin/plugins/${encodeURIComponent(pluginId)}/restart`,
      {
        method: 'POST',
      },
    );
  },

  testAdminMcpServer(serverId: string): Promise<McpTestResponse> {
    return requestJson<McpTestResponse>(
      `/api/admin/mcp/${encodeURIComponent(serverId)}/test`,
      {
        method: 'POST',
      },
    );
  },

  listAdminRuns(params?: {
    status?: string;
    mode?: string;
    page?: number;
    pageSize?: number;
  }): Promise<AdminPaginatedResponse<AdminRunItem>> {
    const search = new URLSearchParams();
    if (params?.status) search.set('status', params.status);
    if (params?.mode) search.set('mode', params.mode);
    if (params?.page) search.set('page', String(params.page));
    if (params?.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return requestJson<AdminPaginatedResponse<AdminRunItem>>(
      `/api/admin/runs${qs ? `?${qs}` : ''}`,
    );
  },

  getAdminRunSteps(runId: string): Promise<RunStepsResponse> {
    return requestJson<RunStepsResponse>(`/api/admin/runs/${encodeURIComponent(runId)}/steps`);
  },

  listAdminAuditLogs(params?: {
    action?: string;
    actorType?: string;
    page?: number;
    pageSize?: number;
  }): Promise<AdminPaginatedResponse<AdminAuditLogItem>> {
    const search = new URLSearchParams();
    if (params?.action && params.action.trim()) search.set('action', params.action.trim());
    if (params?.actorType) search.set('actorType', params.actorType);
    if (params?.page) search.set('page', String(params.page));
    if (params?.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return requestJson<AdminPaginatedResponse<AdminAuditLogItem>>(
      `/api/admin/audit-logs${qs ? `?${qs}` : ''}`,
    );
  },

  getAdminSettings(): Promise<AdminSettingsResponse> {
    return requestJson<AdminSettingsResponse>('/api/admin/settings');
  },

  updateAdminSettings(patch: Partial<SiteOpsConfig>): Promise<AdminSettingsResponse> {
    return requestJson<AdminSettingsResponse>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  listAdminBackups(): Promise<AdminBackupListResponse> {
    return requestJson<AdminBackupListResponse>('/api/admin/ops/backups');
  },

  createAdminBackup(): Promise<AdminCreateBackupResponse> {
    return requestJson<AdminCreateBackupResponse>('/api/admin/ops/backup', {
      method: 'POST',
    });
  },

  getAdminBackupDownloadUrl(filename: string): string {
    return `/api/admin/ops/backups/${encodeURIComponent(filename)}`;
  },

  // M3: 用户管理与认证集成热配置（SMTP / OAuth）
  listAdminUsers(params?: {
    page?: number;
    pageSize?: number;
    status?: UserStatus | '';
    role?: UserRole | '';
    q?: string;
  }): Promise<AdminPaginatedResponse<AdminUserItem>> {
    const search = new URLSearchParams();
    if (params?.page) search.set('page', String(params.page));
    if (params?.pageSize) search.set('pageSize', String(params.pageSize));
    if (params?.status) search.set('status', params.status);
    if (params?.role) search.set('role', params.role);
    if (params?.q && params.q.trim()) search.set('q', params.q.trim());
    const qs = search.toString();
    return requestJson<AdminPaginatedResponse<AdminUserItem>>(
      `/api/admin/users${qs ? `?${qs}` : ''}`,
    );
  },

  updateAdminUser(id: string, body: AdminUpdateUserRequest): Promise<AdminUpdateUserResponse> {
    return requestJson<AdminUpdateUserResponse>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  kickAdminUser(id: string): Promise<AdminKickUserResponse> {
    return requestJson<AdminKickUserResponse>(
      `/api/admin/users/${encodeURIComponent(id)}/kick`,
      {
        method: 'POST',
      },
    );
  },

  getAdminAuthIntegrations(): Promise<AdminAuthIntegrationsResponse> {
    return requestJson<AdminAuthIntegrationsResponse>('/api/admin/auth-integrations');
  },

  updateAdminAuthIntegrations(
    body: AdminUpdateAuthIntegrationsRequest,
  ): Promise<AdminAuthIntegrationsResponse> {
    return requestJson<AdminAuthIntegrationsResponse>('/api/admin/auth-integrations', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  testAdminSmtp(body: AdminTestSmtpRequest): Promise<AdminTestSmtpResponse> {
    return requestJson<AdminTestSmtpResponse>('/api/admin/auth-integrations/smtp/test', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};

const KNOWN_SSE_EVENTS = new Set<GenerateSSEEvent['event']>([
  'run_started',
  'step_start',
  'reasoning_delta',
  'text_delta',
  'tool_call',
  'tool_result',
  'approval_required',
  'approval_resolved',
  'verify_result',
  'step_end',
  'file_start',
  'file_delta',
  'file_end',
  'version_created',
  'done',
  'error',
]);

function isKnownSSEEvent(name: string): name is GenerateSSEEvent['event'] {
  return KNOWN_SSE_EVENTS.has(name as GenerateSSEEvent['event']);
}

function parseSSEBlock(block: string): GenerateSSEEvent | null {
  const lines = block.split('\n');
  let eventName = '';
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine || rawLine.startsWith(':')) continue;
    const colonIdx = rawLine.indexOf(':');
    const field = colonIdx === -1 ? rawLine : rawLine.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : rawLine.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') {
      eventName = value.trim();
    } else if (field === 'data') {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) return null;
  const rawData = dataLines.join('\n').trim();
  if (!rawData || rawData === '[DONE]') return null;

  try {
    const parsed = JSON.parse(rawData) as Record<string, unknown>;
    if (eventName && eventName !== 'message') {
      if (!isKnownSSEEvent(eventName)) return null;
      return { event: eventName, data: parsed } as GenerateSSEEvent;
    }
    if (typeof parsed.event === 'string' && 'data' in parsed && isKnownSSEEvent(parsed.event)) {
      return parsed as unknown as GenerateSSEEvent;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * 消费 POST /api/sessions/:id/generate 的 SSE 事件流，支持跨 chunk 边界缓冲与 AbortController 即时中止。
 */
export async function streamGenerate(
  sessionId: string,
  body: GenerateRequest,
  onEvent: (event: GenerateSSEEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/generate`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (!res.body) {
    throw new ApiClientError('服务端未返回流式响应体', 500, 'EMPTY_STREAM');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const flushFrames = (finalFlush: boolean) => {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n\n');
    if (finalFlush) {
      buffer = '';
      for (const block of parts) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        const evt = parseSSEBlock(trimmed);
        if (evt) onEvent(evt);
      }
    } else {
      buffer = parts.pop() ?? '';
      for (const block of parts) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        const evt = parseSSEBlock(trimmed);
        if (evt) onEvent(evt);
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        flushFrames(true);
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      flushFrames(false);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}
