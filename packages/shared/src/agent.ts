export type AgentMode = 'agent' | 'fast';
export type AgentToolSource = 'builtin' | 'skill' | 'mcp' | 'plugin';
export type GenerationRunStatus = 'running' | 'completed' | 'aborted' | 'error';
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
  durationMs: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: number;
  finishedAt: number | null;
  steps?: GenerationStep[];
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
