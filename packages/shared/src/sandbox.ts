import type { BackendStack, FrontendStack } from './stacks.js';

export type WorkspaceSandboxProviderKind = 'docker' | 'local' | 'remote';
export type WorkspaceSandboxEngineMode = 'workspace' | 'legacy';
export type WorkspaceSandboxStatus = 'stopped' | 'starting' | 'running' | 'error';

export interface WorkspaceSandboxLogEntry {
  ts: number;
  stream: 'stdout' | 'stderr' | 'system';
  source: 'vite' | 'backend' | 'exec' | 'system';
  text: string;
}

export interface WorkspaceSandboxExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  command: string;
}

export interface WorkspaceSandboxCapabilities {
  engineMode: WorkspaceSandboxEngineMode;
  preferredProvider: WorkspaceSandboxProviderKind;
  dockerAvailable: boolean;
  nodeAvailable: boolean;
  pythonAvailable: boolean;
  goAvailable: boolean;
  activeWorkspaces: number;
  maxWorkspaces: number;
}

export interface WorkspaceSandboxStatusResponse {
  engineMode: WorkspaceSandboxEngineMode;
  providerKind: WorkspaceSandboxProviderKind;
  sessionId: string;
  versionId: string | null;
  frontendStack: FrontendStack | null;
  backendStack: BackendStack | null;
  status: WorkspaceSandboxStatus;
  /** 浏览器可直接访问的实时预览地址（配置泛域名时为独立子域 https://<token>.<domain>/，否则为同源反代 /preview/<sessionId>/<token>/） */
  previewUrl: string | null;
  /** 宿主同源反向代理路径（/preview/<sessionId>/<token>/，适用于单域名 HTTPS 与单端口部署） */
  proxyPreviewUrl: string | null;
  /** 仅限服务端内部无头浏览器自检与沙箱命令行直连的本机回环地址（http://127.0.0.1:<vitePort><basePath>） */
  internalPreviewUrl?: string | null;
  vitePort: number | null;
  backendPort: number | null;
  backendRunning: boolean;
  /** 工作区被版本快照整体重写的代数，用于丢弃过期的草稿同步。 */
  workspaceEpoch?: number;
  startedAt: number | null;
  expiresAt: number | null;
  errorMessage: string | null;
  logs: WorkspaceSandboxLogEntry[];
}

export interface SyncWorkspaceDraftsRequest {
  versionId?: string;
  files?: Record<string, string>;
  deletedPaths?: string[];
  restoreBaseVersion?: boolean;
  /** 客户端实例内单调递增的同步序号；服务端丢弃同一客户端的过期序号。 */
  syncSeq?: number;
  /** 发起同步的客户端实例标识，页面刷新后会变化。 */
  syncClientId?: string;
  /** 发起同步时已知的工作区代数；与服务端当前代数不一致时丢弃该写入。 */
  workspaceEpoch?: number;
}

export interface SyncWorkspaceDraftsResponse {
  ok: true;
  appliedCount: number;
  deletedCount: number;
  restored: boolean;
  /** 请求因过期序号或过期工作区代数被丢弃。 */
  skipped?: boolean;
  workspaceEpoch?: number;
}
