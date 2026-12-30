import type {
  ActiveRunStatusResponse,
  AdminAuditLogItem,
  AdminAuthIntegrationsResponse,
  AdminAuthStatusResponse,
  AdminBackupListResponse,
  AdminCreateBackupResponse,
  AdminKickUserResponse,
  AdminOverviewResponse,
  AdminPaginatedResponse,
  AdminPluginHealthResponse,
  AdminPruneSandboxesResponse,
  AdminRestartPluginResponse,
  AdminRunItem,
  AdminSandboxesResponse,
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
  AudioTranscribeResponse,
  AudioTranscriptionCapabilities,
  CancelRunResponse,
  CompactSessionResponse,
  ContinueRunRequest,
  CreateCustomProviderRequest,
  CreateMcpServerRequest,
  CreateSessionRequest,
  CreateSessionResponse,
  CreateShareRequest,
  CreateSkillRequest,
  CustomTemplateListResponse,
  DeleteCustomProviderResponse,
  ExportGitHubRepoRequest,
  ExportGitHubRepoResponse,
  ForkShareResponse,
  GenerateRequest,
  GenerateSSEEvent,
  HealthResponse,
  ImageServiceConfigResponse,
  ImportSkillZipResponse,
  InstalledPluginDetailResponse,
  InstalledPluginListResponse,
  InstallMarketplacePluginRequest,
  MarketplaceCatalogResponse,
  MarketplaceRegistrySource,
  McpServerDetailResponse,
  McpServerListResponse,
  McpTestResponse,
  MediaServiceCapabilities,
  ModelRoutingResponse,
  PluginKind,
  ProviderApiFormat,
  ProviderSettingsListResponse,
  PublicExploreResponse,
  PublicShareDetail,
  PublicShowcaseResponse,
  PublicSiteConfigResponse,
  RecoverWorkspaceResponse,
  RegistrySyncResponse,
  ReportShareRequest,
  RestoreVersionResponse,
  RewindSessionRequest,
  RewindSessionResponse,
  RunStepsResponse,
  RuntimeCapabilitiesResponse,
  RuntimeStatusResponse,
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
  SpeechServiceConfigResponse,
  StacksResponse,
  StartRuntimeRequest,
  SubmitApprovalRequest,
  SubmitApprovalResponse,
  SubmitQuestionAnswerRequest,
  SubmitQuestionAnswerResponse,
  SyncWorkspaceDraftsRequest,
  SyncWorkspaceDraftsResponse,
  TestCustomProviderRequest,
  TestImageServiceConfigRequest,
  TestProviderResponse,
  TestSpeechServiceConfigRequest,
  ToggleShareLikeResponse,
  WorkspaceEnvEntry,
  WorkspaceEnvResponse,
  WorkspaceSqliteDatabasesResponse,
  WorkspaceSqliteTablePreview,
  UpdateImageServiceConfigRequest,
  UpdateInstalledPluginRequest,
  UpdateMcpServerRequest,
  UpdateModelRoutingRequest,
  UpdateProviderConfigRequest,
  UpdateProviderConfigResponse,
  UpdateSessionRequest,
  UpdateSessionResponse,
  UpdateShareRequest,
  UpdateSkillRequest,
  UpdateSpeechServiceConfigRequest,
  UpdateUserByokRequest,
  UploadAttachmentsResponse,
  UploadCodePluginRequest,
  UpsertSkillFileRequest,
  UserByokSettingsResponse,
  UserRole,
  UserStatus,
  VersionDetailResponse,
  WorkspaceSandboxCapabilities,
  WorkspaceSandboxExecResult,
  WorkspaceSandboxStatusResponse,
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

function buildAdminConsoleHeader(): Record<string, string> {
  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')) {
    return { 'X-SnapBuild-Admin-Console': '1' };
  }
  return {};
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...buildAdminConsoleHeader(),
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

let liveDraftSyncChain: Promise<void> = Promise.resolve();
let liveDraftSyncSeq = 0;
let liveDraftSyncClientId = '';

function getLiveDraftSyncClientId(): string {
  if (!liveDraftSyncClientId) {
    liveDraftSyncClientId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
  return liveDraftSyncClientId;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health');
  },

  getWorkspaceSandboxCapabilities(): Promise<WorkspaceSandboxCapabilities> {
    return requestJson<WorkspaceSandboxCapabilities>('/api/sandbox/capabilities');
  },

  getWorkspaceSandboxStatus(sessionId: string): Promise<WorkspaceSandboxStatusResponse> {
    return requestJson<WorkspaceSandboxStatusResponse>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/status`,
    );
  },

  startWorkspaceSandbox(
    sessionId: string,
    versionId?: string,
  ): Promise<WorkspaceSandboxStatusResponse> {
    return requestJson<WorkspaceSandboxStatusResponse>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/start`,
      {
        method: 'POST',
        body: JSON.stringify(versionId ? { versionId } : {}),
      },
    );
  },

  stopWorkspaceSandbox(sessionId: string): Promise<WorkspaceSandboxStatusResponse> {
    return requestJson<WorkspaceSandboxStatusResponse>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/stop`,
      {
        method: 'POST',
      },
    );
  },

  syncWorkspaceSandboxDrafts(
    sessionId: string,
    body: SyncWorkspaceDraftsRequest,
  ): Promise<SyncWorkspaceDraftsResponse> {
    // 同一页面内的草稿同步与恢复按发出顺序串行执行，避免旧请求最后落盘覆盖新状态。
    const run = liveDraftSyncChain.then(() => {
      liveDraftSyncSeq += 1;
      const payload: SyncWorkspaceDraftsRequest = {
        ...body,
        syncSeq: liveDraftSyncSeq,
        syncClientId: getLiveDraftSyncClientId(),
      };
      return requestJson<SyncWorkspaceDraftsResponse>(
        `/api/sandbox/${encodeURIComponent(sessionId)}/sync-drafts`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
    });
    liveDraftSyncChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  },

  execWorkspaceSandboxCommand(
    sessionId: string,
    body: { command: string; cwdSubdir?: string; timeoutMs?: number },
  ): Promise<WorkspaceSandboxExecResult> {
    return requestJson<WorkspaceSandboxExecResult>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/exec`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  getWorkspaceEnv(sessionId: string): Promise<WorkspaceEnvResponse> {
    return requestJson<WorkspaceEnvResponse>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/env`,
    );
  },

  updateWorkspaceEnv(
    sessionId: string,
    entries: WorkspaceEnvEntry[],
  ): Promise<WorkspaceEnvResponse> {
    return requestJson<WorkspaceEnvResponse>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/env`,
      {
        method: 'PUT',
        body: JSON.stringify({ entries }),
      },
    );
  },

  listWorkspaceDatabases(sessionId: string): Promise<WorkspaceSqliteDatabasesResponse> {
    return requestJson<WorkspaceSqliteDatabasesResponse>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/databases`,
    );
  },

  queryWorkspaceDatabaseTable(
    sessionId: string,
    file: string,
    table: string,
    limit = 50,
  ): Promise<WorkspaceSqliteTablePreview> {
    const qs = new URLSearchParams({ file, table, limit: String(limit) }).toString();
    return requestJson<WorkspaceSqliteTablePreview>(
      `/api/sandbox/${encodeURIComponent(sessionId)}/databases/table?${qs}`,
    );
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

  rewindSession(
    sessionId: string,
    body: RewindSessionRequest,
  ): Promise<RewindSessionResponse> {
    return requestJson<RewindSessionResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/rewind`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
  },

  recoverWorkspace(sessionId: string): Promise<RecoverWorkspaceResponse> {
    return requestJson<RecoverWorkspaceResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/recover-workspace`,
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

  getSessionActiveRun(sessionId: string): Promise<ActiveRunStatusResponse> {
    return requestJson<ActiveRunStatusResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/active-run`,
    );
  },

  cancelSessionActiveRun(sessionId: string): Promise<CancelRunResponse> {
    return requestJson<CancelRunResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/active-run/cancel`,
      {
        method: 'POST',
      },
    );
  },

  cancelRun(runId: string): Promise<CancelRunResponse> {
    return requestJson<CancelRunResponse>(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    });
  },

  compactSession(sessionId: string): Promise<CompactSessionResponse> {
    return requestJson<CompactSessionResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/compact`,
      {
        method: 'POST',
      },
    );
  },

  getPublicExplore(params?: {
    q?: string;
    category?: string;
    stack?: string;
    sort?: 'featured' | 'popular' | 'newest';
    page?: number;
    pageSize?: number;
  }): Promise<PublicExploreResponse> {
    const search = new URLSearchParams();
    if (params?.q && params.q.trim()) search.set('q', params.q.trim());
    if (params?.category) search.set('category', params.category);
    if (params?.stack) search.set('stack', params.stack);
    if (params?.sort) search.set('sort', params.sort);
    if (params?.page) search.set('page', String(params.page));
    if (params?.pageSize) search.set('pageSize', String(params.pageSize));
    const qs = search.toString();
    return requestJson<PublicExploreResponse>(`/api/public/explore${qs ? `?${qs}` : ''}`);
  },

  toggleShareLike(slug: string): Promise<ToggleShareLikeResponse> {
    return requestJson<ToggleShareLikeResponse>(
      `/api/public/shares/${encodeURIComponent(slug)}/like`,
      { method: 'POST' },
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

  // Agent 反问澄清回复（支持单选 / 多选 / 自定义文本 / 跳过）
  submitQuestionAnswer(
    runId: string,
    questionId: string,
    body: SubmitQuestionAnswerRequest,
  ): Promise<SubmitQuestionAnswerResponse> {
    return requestJson<SubmitQuestionAnswerResponse>(
      `/api/runs/${encodeURIComponent(runId)}/questions/${encodeURIComponent(questionId)}`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  // Skill 技能库管理
  listSkills(scope?: 'workspace' | 'global' | 'all'): Promise<SkillListResponse> {
    const qs = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    return requestJson<SkillListResponse>(`/api/skills${qs}`);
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
  async importSkillZip(
    file: File,
    scope?: 'global' | 'personal',
  ): Promise<ImportSkillZipResponse> {
    const formData = new FormData();
    formData.append('file', file);
    if (scope) {
      formData.append('scope', scope);
    }
    const qs = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    // 上传 FormData 时不手动设置 Content-Type，交由浏览器自动注入 multipart boundary
    const res = await fetch(`/api/skills/import-zip${qs}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: buildAdminConsoleHeader(),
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
  listMcpServers(scope?: 'workspace' | 'global' | 'all'): Promise<McpServerListResponse> {
    const qs = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    return requestJson<McpServerListResponse>(`/api/mcp/servers${qs}`);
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

  // 公开分享预览与精选展廊（访客侧）
  getPublicShowcase(limit = 6): Promise<PublicShowcaseResponse> {
    const params = new URLSearchParams({ limit: String(limit) });
    return requestJson<PublicShowcaseResponse>(`/api/public/showcase?${params.toString()}`);
  },

  getPublicShare(
    slug: string,
    password?: string,
    options?: { trackView?: boolean },
  ): Promise<PublicShareDetail> {
    const headers: Record<string, string> = {};
    if (password) {
      headers['X-Share-Password'] = password;
    }
    // trackView: false 用于作品广场卡片缩略图等非真实浏览场景，不累加 view_count
    const query = options?.trackView === false ? '?track=0' : '';
    return requestJson<PublicShareDetail>(
      `/api/public/shares/${encodeURIComponent(slug)}${query}`,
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

  createCustomProvider(
    body: CreateCustomProviderRequest,
  ): Promise<UpdateProviderConfigResponse> {
    return requestJson<UpdateProviderConfigResponse>('/api/settings/providers', {
      method: 'POST',
      body: JSON.stringify(body),
    });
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

  deleteCustomProvider(providerId: string): Promise<DeleteCustomProviderResponse> {
    return requestJson<DeleteCustomProviderResponse>(
      `/api/settings/providers/${encodeURIComponent(providerId)}`,
      {
        method: 'DELETE',
      },
    );
  },

  testProvider(
    providerId: string,
    body?: {
      apiFormat?: ProviderApiFormat;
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

  testCustomProvider(body: TestCustomProviderRequest): Promise<TestProviderResponse> {
    return requestJson<TestProviderResponse>('/api/settings/providers/test-custom', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  // M4.1: 个人自带密钥 (BYOK) 配置
  getMyByokSettings(): Promise<UserByokSettingsResponse> {
    return requestJson<UserByokSettingsResponse>('/api/settings/my-providers');
  },

  updateMyByokProvider(
    providerId: string,
    body: UpdateUserByokRequest,
  ): Promise<UserByokSettingsResponse> {
    return requestJson<UserByokSettingsResponse>(
      `/api/settings/my-providers/${encodeURIComponent(providerId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    );
  },

  deleteMyByokProvider(providerId: string): Promise<UserByokSettingsResponse> {
    return requestJson<UserByokSettingsResponse>(
      `/api/settings/my-providers/${encodeURIComponent(providerId)}`,
      {
        method: 'DELETE',
      },
    );
  },

  testMyByokProvider(
    providerId: string,
    body?: {
      config?: Record<string, string | number | boolean>;
      secrets?: Record<string, string>;
      clearSecrets?: string[];
    },
  ): Promise<TestProviderResponse> {
    return requestJson<TestProviderResponse>(
      `/api/settings/my-providers/${encodeURIComponent(providerId)}/test`,
      {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      },
    );
  },

  toggleMyByok(usePersonalKey: boolean): Promise<UserByokSettingsResponse> {
    return requestJson<UserByokSettingsResponse>('/api/settings/my-byok/toggle', {
      method: 'POST',
      body: JSON.stringify({ usePersonalKey }),
    });
  },

  // v0.10.0: 多模型角色分工路由（思考 / 执行 / 语音）与服务端语音转写
  getModelRouting(): Promise<ModelRoutingResponse> {
    return requestJson<ModelRoutingResponse>('/api/settings/model-routing');
  },

  updateModelRouting(payload: UpdateModelRoutingRequest): Promise<ModelRoutingResponse> {
    return requestJson<ModelRoutingResponse>('/api/settings/model-routing', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getAudioCapabilities(): Promise<AudioTranscriptionCapabilities> {
    return requestJson<AudioTranscriptionCapabilities>('/api/audio/capabilities');
  },

  // v0.11.0: 独立语音识别服务配置（ASR / STT）
  getSpeechConfig(): Promise<SpeechServiceConfigResponse> {
    return requestJson<SpeechServiceConfigResponse>('/api/audio/config');
  },

  updateSpeechConfig(
    payload: UpdateSpeechServiceConfigRequest,
  ): Promise<SpeechServiceConfigResponse> {
    return requestJson<SpeechServiceConfigResponse>('/api/audio/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  testSpeechConfig(payload?: TestSpeechServiceConfigRequest): Promise<TestProviderResponse> {
    return requestJson<TestProviderResponse>('/api/audio/test', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  // v0.14.0: 独立 AI 图片生成与图库检索服务配置
  getMediaCapabilities(): Promise<MediaServiceCapabilities> {
    return requestJson<MediaServiceCapabilities>('/api/media/capabilities');
  },

  getMediaConfig(): Promise<ImageServiceConfigResponse> {
    return requestJson<ImageServiceConfigResponse>('/api/media/config');
  },

  updateMediaConfig(
    payload: UpdateImageServiceConfigRequest,
  ): Promise<ImageServiceConfigResponse> {
    return requestJson<ImageServiceConfigResponse>('/api/media/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  testMediaConfig(payload?: TestImageServiceConfigRequest): Promise<TestProviderResponse> {
    return requestJson<TestProviderResponse>('/api/media/test', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  async transcribeAudio(
    file: Blob,
    options?: {
      filename?: string;
      language?: string;
      prompt?: string;
      signal?: AbortSignal;
    },
  ): Promise<AudioTranscribeResponse> {
    const formData = new FormData();
    const fallbackName = (() => {
      if (file instanceof File && file.name) return file.name;
      const mime = (file.type || '').toLowerCase();
      if (mime.includes('mp4') || mime.includes('m4a')) return 'voice.m4a';
      if (mime.includes('ogg')) return 'voice.ogg';
      if (mime.includes('wav')) return 'voice.wav';
      if (mime.includes('mpeg') || mime.includes('mp3')) return 'voice.mp3';
      return 'voice.webm';
    })();
    const filename = options?.filename?.trim() || fallbackName;
    formData.append('file', file, filename);
    if (options?.language?.trim()) {
      formData.append('language', options.language.trim());
    }
    if (options?.prompt?.trim()) {
      formData.append('prompt', options.prompt.trim());
    }
    // 上传 FormData 时不手动设置 Content-Type，交由浏览器自动注入 multipart boundary
    const res = await fetch('/api/audio/transcribe', {
      method: 'POST',
      credentials: 'same-origin',
      body: formData,
      signal: options?.signal,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    return (await res.json()) as AudioTranscribeResponse;
  },

  // v0.17.0: L2 全栈后端实时运行态与 L3 一键推送 GitHub
  getRuntimeCapabilities(): Promise<RuntimeCapabilitiesResponse> {
    return requestJson<RuntimeCapabilitiesResponse>('/api/runtime/capabilities');
  },

  getRuntimeStatus(sessionId: string): Promise<RuntimeStatusResponse> {
    return requestJson<RuntimeStatusResponse>(
      `/api/runtime/${encodeURIComponent(sessionId)}/status`,
    );
  },

  startRuntime(
    sessionId: string,
    payload: StartRuntimeRequest = {},
  ): Promise<RuntimeStatusResponse> {
    return requestJson<RuntimeStatusResponse>(
      `/api/runtime/${encodeURIComponent(sessionId)}/start`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  stopRuntime(sessionId: string): Promise<RuntimeStatusResponse> {
    return requestJson<RuntimeStatusResponse>(
      `/api/runtime/${encodeURIComponent(sessionId)}/stop`,
      {
        method: 'POST',
      },
    );
  },

  exportVersionToGitHub(
    sessionId: string,
    versionId: string,
    payload: ExportGitHubRepoRequest,
  ): Promise<ExportGitHubRepoResponse> {
    return requestJson<ExportGitHubRepoResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/versions/${encodeURIComponent(versionId)}/export-github`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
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
    exploreStatus?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  }): Promise<AdminPaginatedResponse<AdminShareItem>> {
    const search = new URLSearchParams();
    if (params?.status) search.set('status', params.status);
    if (params?.exploreStatus) search.set('exploreStatus', params.exploreStatus);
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

  getAdminSandboxes(): Promise<AdminSandboxesResponse> {
    return requestJson<AdminSandboxesResponse>('/api/admin/sandboxes');
  },

  stopAdminSandbox(sessionId: string): Promise<{ ok: true; sessionId: string }> {
    return requestJson<{ ok: true; sessionId: string }>(
      `/api/admin/sandboxes/${encodeURIComponent(sessionId)}/stop`,
      { method: 'POST' },
    );
  },

  pruneAdminSandboxes(): Promise<AdminPruneSandboxesResponse> {
    return requestJson<AdminPruneSandboxesResponse>('/api/admin/sandboxes/prune', {
      method: 'POST',
    });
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

  streamRunReconnect(
    runId: string,
    afterSeq: number,
    onEvent: (event: GenerateSSEEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    return streamRunReconnect(runId, afterSeq, onEvent, signal);
  },
};

const KNOWN_SSE_EVENTS = new Set<GenerateSSEEvent['event']>([
  'run_started',
  'model_phase_switched',
  'step_start',
  'reasoning_delta',
  'text_delta',
  'tool_call',
  'tool_result',
  'approval_required',
  'approval_resolved',
  'question_required',
  'question_resolved',
  'verify_result',
  'render_critic_result',
  'step_end',
  'file_start',
  'file_delta',
  'file_end',
  'version_created',
  'plan_ready',
  'task_list_update',
  'context_compacted',
  'continuation_started',
  'done',
  'error',
]);

// 断线自动续传指数退避序列：800ms -> 1.5s -> 3s（最多重试 4 次）
const SSE_RECONNECT_BACKOFF_MS = [800, 1500, 3000, 3000] as const;

interface ParsedSSEFrame {
  event: GenerateSSEEvent;
  seq: number | null;
}

function isKnownSSEEvent(name: string): name is GenerateSSEEvent['event'] {
  return KNOWN_SSE_EVENTS.has(name as GenerateSSEEvent['event']);
}

function parseSSEBlock(block: string): ParsedSSEFrame | null {
  const lines = block.split('\n');
  let eventName = '';
  let seq: number | null = null;
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine || rawLine.startsWith(':')) continue;
    const colonIdx = rawLine.indexOf(':');
    const field = colonIdx === -1 ? rawLine : rawLine.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : rawLine.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') {
      eventName = value.trim();
    } else if (field === 'id') {
      const parsed = Number.parseInt(value.trim(), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        seq = parsed;
      }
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
      return {
        event: { event: eventName, data: parsed } as GenerateSSEEvent,
        seq,
      };
    }
    if (typeof parsed.event === 'string' && 'data' in parsed && isKnownSSEEvent(parsed.event)) {
      return {
        event: parsed as unknown as GenerateSSEEvent,
        seq,
      };
    }
  } catch {
    return null;
  }

  return null;
}

function waitAbortable(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function consumeSSEResponse(
  res: Response,
  onFrame: (frame: ParsedSSEFrame) => void,
): Promise<void> {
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
        const parsed = parseSSEBlock(trimmed);
        if (parsed) onFrame(parsed);
      }
    } else {
      buffer = parts.pop() ?? '';
      for (const block of parts) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        const parsed = parseSSEBlock(trimmed);
        if (parsed) onFrame(parsed);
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

interface SSEReconnectTracker {
  runId: string | null;
  lastSeq: number;
  receivedTerminal: boolean;
  dispatch: (frame: ParsedSSEFrame) => void;
}

function createSSETracker(
  initialRunId: string | null,
  initialSeq: number,
  onEvent: (event: GenerateSSEEvent) => void,
): SSEReconnectTracker {
  const tracker: SSEReconnectTracker = {
    runId: initialRunId,
    lastSeq: Math.max(0, initialSeq),
    receivedTerminal: false,
    dispatch(frame) {
      // 按 SSE 帧 id 序号去重，防止重连缓冲重放边界产生重复文本或重复步骤
      if (frame.seq !== null) {
        if (frame.seq <= tracker.lastSeq) {
          return;
        }
        tracker.lastSeq = frame.seq;
      }

      const evt = frame.event;
      if (evt.event === 'run_started' && evt.data.runId) {
        tracker.runId = evt.data.runId;
      } else if (
        (evt.event === 'model_phase_switched' ||
          evt.event === 'step_start' ||
          evt.event === 'tool_call' ||
          evt.event === 'tool_result' ||
          evt.event === 'approval_required' ||
          evt.event === 'approval_resolved' ||
          evt.event === 'question_required' ||
          evt.event === 'question_resolved' ||
          evt.event === 'verify_result' ||
          evt.event === 'render_critic_result' ||
          evt.event === 'step_end' ||
          evt.event === 'plan_ready' ||
          evt.event === 'task_list_update' ||
          evt.event === 'continuation_started') &&
        evt.data.runId
      ) {
        tracker.runId = evt.data.runId;
      } else if (evt.event === 'done' || evt.event === 'error') {
        tracker.receivedTerminal = true;
      }

      onEvent(evt);
    },
  };
  return tracker;
}

async function fetchRunStreamOnce(
  runId: string,
  afterSeq: number,
  tracker: SSEReconnectTracker,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(
    `/api/runs/${encodeURIComponent(runId)}/stream?afterSeq=${encodeURIComponent(String(Math.max(0, afterSeq)))}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        Accept: 'text/event-stream',
      },
      signal,
    },
  );

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  await consumeSSEResponse(res, tracker.dispatch);
}

async function reconnectRunStreamWithBackoff(
  tracker: SSEReconnectTracker,
  signal: AbortSignal,
  initialError?: unknown,
): Promise<void> {
  let lastError: unknown = initialError;

  for (let attempt = 0; attempt < SSE_RECONNECT_BACKOFF_MS.length; attempt++) {
    if (tracker.receivedTerminal || signal.aborted || !tracker.runId) {
      return;
    }

    await waitAbortable(SSE_RECONNECT_BACKOFF_MS[attempt], signal);
    if (tracker.receivedTerminal || signal.aborted || !tracker.runId) {
      return;
    }

    try {
      await fetchRunStreamOnce(tracker.runId, tracker.lastSeq, tracker, signal);
      if (tracker.receivedTerminal || signal.aborted) {
        return;
      }
      // 重连后流提前 EOF 但未收到终态事件，继续尝试下一次退避重连
      lastError = new ApiClientError('生成事件流中断，续传尚未收到结束信号', 503, 'STREAM_INTERRUPTED');
    } catch (err) {
      if (signal.aborted) {
        throw err;
      }
      if (
        err instanceof ApiClientError &&
        (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 410)
      ) {
        throw err;
      }
      lastError = err;
    }
  }

  if (!tracker.receivedTerminal && !signal.aborted && lastError) {
    throw lastError;
  }
}

/**
 * 消费 POST /api/sessions/:id/generate 的 SSE 事件流，支持跨 chunk 边界缓冲、AbortController 即时中止，
 * 以及收到 runId 后网络异常中断时的指数退避自动续传（800ms -> 1.5s -> 3s，最多 4 次）。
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

  const tracker = createSSETracker(null, 0, onEvent);

  try {
    await consumeSSEResponse(res, tracker.dispatch);
  } catch (err) {
    if (signal.aborted || tracker.receivedTerminal) {
      throw err;
    }
    if (!tracker.runId) {
      throw err;
    }
    await reconnectRunStreamWithBackoff(tracker, signal, err);
    return;
  }

  // 流提前正常 EOF 但未收到 done / error 且已持有 runId 时，同样尝试无缝续传
  if (!tracker.receivedTerminal && !signal.aborted && tracker.runId) {
    await reconnectRunStreamWithBackoff(tracker, signal);
  }
}

/**
 * 消费 POST /api/sessions/:id/runs/:runId/continue 的 SSE 事件流，
 * 复用与 streamGenerate 完全一致的去重追踪与指数退避断线续传能力。
 */
export async function streamContinueRun(
  sessionId: string,
  runId: string,
  body: ContinueRunRequest,
  onEvent: (event: GenerateSSEEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/continue`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal,
    },
  );

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  // 续跑会由服务端分配全新的 runId，初始 tracker.runId 置空，等待新流 run_started 绑定后再允许断线重连
  const tracker = createSSETracker(null, 0, onEvent);

  try {
    await consumeSSEResponse(res, tracker.dispatch);
  } catch (err) {
    if (signal.aborted || tracker.receivedTerminal) {
      throw err;
    }
    if (!tracker.runId) {
      throw err;
    }
    await reconnectRunStreamWithBackoff(tracker, signal, err);
    return;
  }

  if (!tracker.receivedTerminal && !signal.aborted && tracker.runId) {
    await reconnectRunStreamWithBackoff(tracker, signal);
  }
}

/**
 * 接回正在后台运行的生成任务事件流（用于页面刷新或会话重进后恢复实时轨迹与代码流），
 * 中途断流时同样自动触发指数退避续传。
 */
export async function streamRunReconnect(
  runId: string,
  afterSeq: number,
  onEvent: (event: GenerateSSEEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const tracker = createSSETracker(runId, afterSeq, onEvent);

  try {
    await fetchRunStreamOnce(runId, tracker.lastSeq, tracker, signal);
  } catch (err) {
    if (signal.aborted || tracker.receivedTerminal) {
      throw err;
    }
    if (
      err instanceof ApiClientError &&
      (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 410)
    ) {
      throw err;
    }
    await reconnectRunStreamWithBackoff(tracker, signal, err);
    return;
  }

  if (!tracker.receivedTerminal && !signal.aborted) {
    await reconnectRunStreamWithBackoff(tracker, signal);
  }
}
