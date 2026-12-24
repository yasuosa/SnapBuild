export type AgentMode = 'agent' | 'fast' | 'plan';
export type AgentToolSource = 'builtin' | 'skill' | 'mcp' | 'plugin';
export type GenerationRunStatus = 'running' | 'completed' | 'aborted' | 'error';
export type AgentStopReason =
  | 'completed'
  | 'awaiting_question'
  | 'max_steps'
  | 'max_duration'
  | 'stuck_loop'
  | 'verify_failed'
  | 'quota_exhausted'
  | 'server_restarted'
  | 'aborted'
  | 'error';
export type GenerationStepKind = 'tool_call' | 'verify' | 'fallback' | 'approval' | 'question';
export type ApprovalDecision = 'approve_once' | 'approve_session' | 'reject' | 'timeout' | 'aborted';
export type ApprovalRiskLevel = 'low' | 'medium' | 'high';
export type QuestionTimeoutAction = 'auto_proceed' | 'pause_wait';
export type QuestionResolutionStatus =
  | 'answered'
  | 'skipped'
  | 'timeout_auto_proceed'
  | 'timeout_paused'
  | 'aborted';

export interface AskUserQuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export type StyleDirectionLayoutVariant =
  | 'editorial_split'
  | 'dark_bento'
  | 'dashboard_sidebar'
  | 'consumer_gallery'
  | 'neo_brutalist'
  | 'minimal_hero';

export type StyleDirectionSurfaceStyle =
  | 'flat_hairline'
  | 'soft_shadow'
  | 'glass_glow'
  | 'hard_brutal';

export interface StyleDirectionTokens {
  background: string;
  foreground: string;
  card: string;
  primary: string;
  primaryForeground: string;
  muted: string;
  mutedForeground: string;
  border: string;
  accent?: string;
  radius: string;
}

export interface StyleDirectionPreviewContent {
  brandName: string;
  navItems: string[];
  badge: string;
  headline: string;
  subheadline: string;
  ctaPrimary: string;
  ctaSecondary?: string;
  metrics?: Array<{ label: string; value: string }>;
  cards: Array<{ title: string; subtitle: string; tag?: string }>;
}

export interface StyleDirectionMediaPlanItem {
  slot: string;
  mode: 'generate' | 'stock';
  promptOrQuery: string;
  aspectRatio: '1:1' | '16:9' | '4:3' | '3:4';
  style?: string;
}

export interface StyleDirectionCardOption {
  id: string;
  name: string;
  tagline: string;
  recommended?: boolean;
  themeMode: 'light' | 'dark';
  layoutVariant: StyleDirectionLayoutVariant;
  surfaceStyle: StyleDirectionSurfaceStyle;
  tokens: StyleDirectionTokens;
  typography: {
    display: 'serif' | 'display' | 'sans' | 'mono';
    body: 'sans' | 'serif' | 'mono';
  };
  preview: StyleDirectionPreviewContent;
  styleSkillSlug?: string;
  motionPrimitives?: string[];
  mediaPlan?: StyleDirectionMediaPlanItem[];
}

export interface StyleDirectionSelectionOverride {
  optionId: string;
  themeMode?: 'light' | 'dark';
  primaryColor?: string;
  note?: string;
}

export interface AskUserQuestionItem {
  id: string;
  header: string;
  question: string;
  selectionMode: 'single' | 'multi';
  options: AskUserQuestionOption[];
  allowCustomText?: boolean;
}

export interface QuestionAnswerItem {
  questionId: string;
  selectedLabels: string[];
  customText?: string;
}

export interface SubmitQuestionAnswerRequest {
  action: 'submit' | 'skip';
  answers?: QuestionAnswerItem[];
  freeformReply?: string;
}

export interface SubmitQuestionAnswerResponse {
  ok: true;
  questionId: string;
  action: 'submit' | 'skip';
}

export interface PendingApprovalSnapshot {
  runId: string;
  approvalId: string;
  stepIndex: number;
  callId: string;
  toolSource: AgentToolSource;
  toolName: string;
  title: string;
  summary: string;
  riskLevel: ApprovalRiskLevel;
  argsPreview: Record<string, unknown>;
  codePreview?: string;
  expiresAt: number;
}

export interface PendingQuestionSnapshot {
  runId: string;
  questionId: string;
  stepIndex: number;
  callId: string;
  title?: string;
  questions: AskUserQuestionItem[];
  /** 当非空时表示风格方向预选卡片阶段，前端渲染 3 列高保真微缩 Demo 卡片并支持实时调色与跳过 */
  styleDirections?: StyleDirectionCardOption[];
  expiresAt: number;
  timeoutAction: QuestionTimeoutAction;
}

export interface PausedQuestionPayload {
  questionId: string;
  title?: string;
  questions: AskUserQuestionItem[];
  styleDirections?: StyleDirectionCardOption[];
  createdAt: number;
}

export interface StepMediaPreviewItem {
  id: string;
  name: string;
  url: string;
  mimeType?: string;
  sizeBytes?: number;
  width?: number | null;
  height?: number | null;
  alt?: string;
}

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
  pausedQuestion?: PausedQuestionPayload | null;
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
  pausedQuestion?: PausedQuestionPayload | null;
}

export interface ContinueRunRequest {
  userHint?: string;
  questionAction?: 'submit' | 'skip';
  questionAnswers?: QuestionAnswerItem[];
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
  pendingApproval?: PendingApprovalSnapshot | null;
  pendingQuestion?: PendingQuestionSnapshot | null;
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
  visualDirection?: string;
  styleSkills?: string[];
  styleSpecPaths?: string[];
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
