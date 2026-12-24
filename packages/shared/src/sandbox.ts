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
  /** 优先使用独立回环端口/子域的原生根路径预览地址（支持完整 /api 与 /assets 根路径与 HMR） */
  previewUrl: string | null;
  /** 宿主同源反向代理兜底路径（单端口部署场景使用） */
  proxyPreviewUrl: string | null;
  vitePort: number | null;
  backendPort: number | null;
  backendRunning: boolean;
  startedAt: number | null;
  expiresAt: number | null;
  errorMessage: string | null;
  logs: WorkspaceSandboxLogEntry[];
}
