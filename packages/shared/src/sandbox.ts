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
}

export interface SyncWorkspaceDraftsResponse {
  ok: true;
  appliedCount: number;
  deletedCount: number;
  restored: boolean;
}
