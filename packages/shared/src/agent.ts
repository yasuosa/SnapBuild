export type AgentMode = 'agent' | 'fast' | 'plan';
export type AgentToolSource = 'builtin' | 'skill' | 'mcp' | 'plugin';
export type GenerationRunStatus = 'running' | 'completed' | 'aborted' | 'error';
export type AgentStopReason =
  | 'completed'
  | 'max_steps'
  | 'max_duration'
  | 'stuck_loop'
  | 'verify_failed'
  | 'quota_exhausted'
  | 'aborted'
  | 'error';
export type GenerationStepKind = 'tool_call' | 'verify' | 'fallback' | 'approval';
export type ApprovalDecision = 'approve_once' | 'approve_session' | 'reject' | 'timeout' | 'aborted';
export type ApprovalRiskLevel = 'low' | 'medium' | 'high';

export interface GenerationStep {
  id: string;
  runId: string;
  stepIndex: number;
  callId: string | null;
  kind: GenerationStepKind;
  toolName: string;
  toolSource: AgentToolSource;
  argsPreview: Record<string, unknown>;
  resultSummary: string;
  isError: boolean;
  durationMs: number;
  createdAt: number;
}

export interface GenerationRun {
  id: string;
  sessionId: string;
  messageId: string | null;
  baseVersionId: string | null;
  resultVersionId: string | null;
  mode: AgentMode;
  providerId: string;
  modelName: string;
  activeSkills: string[];
  status: GenerationRunStatus;
  stepCount: number;
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  isByok?: boolean;
  durationMs: number;
  stopReason?: AgentStopReason;
  continuationCount?: number;
  parentRunId?: string | null;
  canContinue?: boolean;
  checkpointSummary?: AgentRunCheckpointSummary | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: number;
  finishedAt: number | null;
  steps?: GenerationStep[];
}

export interface AgentRunCheckpointSummary {
  completedTaskCount: number;
  totalTaskCount: number;
  remainingTasks: AgentTaskItem[];
  lastVerifyOk: boolean | null;
  lastVerifyErrors: string[];
  changedFilesCount: number;
  continuationDepth: number;
  stuckHint?: string;
}

export interface AgentRunCheckpoint {
  version: 1;
  originalPrompt: string;
  baseVersionId: string | null;
  completedTasks: AgentTaskItem[];
  remainingTasks: AgentTaskItem[];
  lastVerifyOk: boolean | null;
  lastVerifyErrors: string[];
  changedFiles: string[];
  continuationDepth: number;
  stuckHint?: string;
}

export interface ContinueRunRequest {
  userHint?: string;
}

export interface ActiveRunSnapshot {
  runId: string;
  sessionId: string;
  messageId: string;
  mode: AgentMode;
  providerId: string;
  model: string;
  status: GenerationRunStatus;
  lastSeq: number;
  startedAt: number;
  isByok?: boolean;
}

export interface ActiveRunStatusResponse {
  activeRun: ActiveRunSnapshot | null;
}

export interface CancelRunResponse {
  ok: true;
  runId: string;
  cancelled: boolean;
}

export interface AgentPlanFileItem {
  path: string;
  action: 'create' | 'modify' | 'delete';
  description: string;
}

export interface AgentPlanSummary {
  title: string;
  goal: string;
  files: AgentPlanFileItem[];
  steps: string[];
  risks?: string[];
}

export type AgentTaskStatus = 'pending' | 'in_progress' | 'completed';

export interface AgentTaskItem {
  id: string;
  title: string;
  status: AgentTaskStatus;
}

export interface VisualInspectAnchor {
  id: string;
  tagName: string;
  sourceLoc?: string | null;
  textPreview?: string;
  selectorHint?: string;
  classPreview?: string;
}

export interface ContextCompactionStatus {
  hasSummary: boolean;
  summaryText: string | null;
  compactedMessageCount: number;
  estimatedTokens: number;
  contextBudgetTokens: number;
  usagePercent: number;
  updatedAt: number | null;
}

export interface SubmitApprovalRequest {
  decision: 'approve_once' | 'approve_session' | 'reject';
  reason?: string;
}

export interface SubmitApprovalResponse {
  ok: true;
  approvalId: string;
  decision: 'approve_once' | 'approve_session' | 'reject';
}
