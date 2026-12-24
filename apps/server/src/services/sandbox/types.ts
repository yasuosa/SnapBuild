import type {
  BackendStack,
  FrontendStack,
  WorkspaceSandboxExecResult,
  WorkspaceSandboxLogEntry,
  WorkspaceSandboxProviderKind,
  WorkspaceSandboxStatus,
} from '@snapbuild/shared';

export interface SandboxExecOptions {
  cwdSubdir?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SandboxWorkspaceSpec {
  sessionId: string;
  ownerId: string;
  versionId?: string | null;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile?: string | null;
  title?: string;
}

export interface SandboxStartResult {
  providerKind: WorkspaceSandboxProviderKind;
  status: WorkspaceSandboxStatus;
  vitePort: number | null;
  backendPort: number | null;
  backendRunning: boolean;
  previewUrl: string | null;
  proxyPreviewUrl: string | null;
  errorMessage: string | null;
}

export interface SandboxBuildCheckResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  typecheckOutput: string;
  buildOutput: string;
  backendOutput: string;
  durationMs: number;
}

/**
 * 统一沙箱运行时抽象接口：
 * 上层 Agent、预览路由与构建校验仅依赖此契约，底层可无缝切换
 * LocalProcess / Docker 容器 / 远端云沙箱（E2B、Daytona、K8s Pod）。
 */
export interface SandboxProvider {
  readonly kind: WorkspaceSandboxProviderKind;
  isAvailable(): boolean;
  execInWorkspace(
    workDir: string,
    sessionId: string,
    command: string,
    options?: SandboxExecOptions,
  ): Promise<WorkspaceSandboxExecResult>;
  startDevProcesses(params: {
    sessionId: string;
    workDir: string;
    frontendDir: string;
    backendDir: string | null;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    vitePort: number;
    backendPort: number | null;
    basePath?: string;
    onLog: (entry: WorkspaceSandboxLogEntry) => void;
  }): Promise<{
    stop: () => Promise<void>;
    isBackendAlive: () => boolean;
    isViteAlive: () => boolean;
  }>;
}
