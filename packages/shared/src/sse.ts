import type {
  AgentMode,
  AgentPlanSummary,
  AgentRunCheckpointSummary,
  AgentStopReason,
  AgentTaskItem,
  AgentToolSource,
  ApprovalDecision,
  ApprovalRiskLevel,
  AskUserQuestionItem,
  QuestionResolutionStatus,
  QuestionTimeoutAction,
  StepMediaPreviewItem,
  StyleDirectionCardOption,
} from './agent.js';
import type { TokenUsage, Version, VersionFile } from './models.js';
import type { ModelExecutionPhase, RunModelRoutingSummary } from './providers.js';

export type GenerateSSEEvent =
  | {
      event: 'run_started';
      data: {
        messageId: string;
        baseVersionId: string | null;
        providerId: string;
        model: string;
        runId?: string;
        mode?: AgentMode;
        activeSkills?: string[];
        isByok?: boolean;
        routing?: RunModelRoutingSummary;
      };
    }
  | {
      event: 'model_phase_switched';
      data: {
        runId: string;
        phase: ModelExecutionPhase;
        providerId: string;
        providerName: string;
        model: string;
        fromPhase?: ModelExecutionPhase;
        reason?: string;
        fallback?: boolean;
        durationMs?: number;
        usage?: TokenUsage | null;
      };
    }
  | {
      event: 'step_start';
      data: {
        runId: string;
        stepIndex: number;
        maxSteps: number;
        phase?: ModelExecutionPhase;
        providerId?: string;
        model?: string;
      };
    }
  | { event: 'reasoning_delta'; data: { delta: string } }
  | { event: 'text_delta'; data: { delta: string } }
  | {
      event: 'tool_call';
      data: {
        runId: string;
        stepIndex: number;
        callId: string;
        toolName: string;
        toolSource: AgentToolSource;
        argsPreview: Record<string, unknown>;
      };
    }
  | {
      event: 'tool_result';
      data: {
        runId: string;
        stepIndex: number;
        callId: string;
        toolName: string;
        ok: boolean;
        summary: string;
        durationMs: number;
        mediaPreviews?: StepMediaPreviewItem[];
      };
    }
  | {
      event: 'approval_required';
      data: {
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
      };
    }
  | {
      event: 'approval_resolved';
      data: {
        runId: string;
        approvalId: string;
        callId: string;
        decision: ApprovalDecision;
        reason?: string;
      };
    }
  | {
      event: 'question_required';
      data: {
        runId: string;
        questionId: string;
        stepIndex: number;
        callId: string;
        title?: string;
        questions: AskUserQuestionItem[];
        styleDirections?: StyleDirectionCardOption[];
        expiresAt: number;
        timeoutAction: QuestionTimeoutAction;
      };
    }
  | {
      event: 'question_resolved';
      data: {
        runId: string;
        questionId: string;
        callId: string;
        status: QuestionResolutionStatus;
        summary: string;
        answers?: Array<{
          questionId: string;
          header?: string;
          selectedLabels: string[];
          customText?: string;
        }>;
      };
    }
  | {
      event: 'verify_result';
      data: {
        runId: string;
        stepIndex: number;
        ok: boolean;
        errorCount: number;
        errors?: string[];
        warnings?: string[];
      };
    }
  | {
      event: 'render_critic_result';
      data: {
        runId: string;
        stepIndex: number;
        round: number;
        passed: boolean;
        skipped?: boolean;
        skipReason?: string;
        score: number | null;
        desktopOverflowPx: number;
        mobileOverflowPx: number;
        brokenImagesCount: number;
        axeViolationCount: number;
        p0Issues: string[];
        visionSummary?: string;
        willAutoFix: boolean;
        durationMs: number;
      };
    }
  | { event: 'step_end'; data: { runId: string; stepIndex: number; usage: TokenUsage | null } }
  | { event: 'file_start'; data: { path: string; action: 'upsert' | 'delete' } }
  | { event: 'file_delta'; data: { path: string; delta: string } }
  | { event: 'file_end'; data: { path: string } }
  | { event: 'version_created'; data: { version: Version; files: VersionFile[] } }
  | {
      event: 'plan_ready';
      data: {
        runId: string;
        plan: AgentPlanSummary;
      };
    }
  | {
      event: 'task_list_update';
      data: {
        runId: string;
        tasks: AgentTaskItem[];
      };
    }
  | {
      event: 'context_compacted';
      data: {
        sessionId: string;
        compactedCount: number;
        summaryPreview: string;
        usagePercentBefore: number;
        usagePercentAfter: number;
      };
    }
  | {
      event: 'continuation_started';
      data: {
        runId: string;
        continuationIndex: number;
        maxContinuations: number;
        nextStepIndex: number;
        maxTotalSteps: number;
        reason: 'unfinished_tasks' | 'verify_failed';
        completedTaskCount: number;
        totalTaskCount: number;
        verifyErrorCount: number;
        usedTokens: number;
      };
    }
  | {
      event: 'done';
      data: {
        messageId: string;
        versionId: string | null;
        usage: TokenUsage | null;
        runId?: string;
        durationMs?: number;
        isByok?: boolean;
        stopReason?: AgentStopReason;
        continuationCount?: number;
        canContinue?: boolean;
        checkpointSummary?: AgentRunCheckpointSummary | null;
        followUpSuggestions?: string[];
      };
    }
  | {
      event: 'error';
      data: {
        code: string;
        message: string;
        recoverable: boolean;
        savedVersionId?: string | null;
        stopReason?: AgentStopReason;
        continuationCount?: number;
        canContinue?: boolean;
        checkpointSummary?: AgentRunCheckpointSummary | null;
      };
    };
