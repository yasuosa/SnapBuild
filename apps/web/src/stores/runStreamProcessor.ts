import type {
  AgentMode,
  AgentStopReason,
  BackendStack,
  FrontendStack,
  GenerateSSEEvent,
  GenerationRun,
  GenerationRunStatus,
  GenerationStep,
  Session,
  TokenUsage,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../lib/api';
import { savePendingAction, useAuthStore } from './useAuthStore';
import {
  useStreamStore,
  type LiveContinuationInfo,
  type StreamDataState,
} from './useStreamStore';
import { toast } from './useToastStore';
import type { WorkspaceState } from './useWorkspaceStore';
import {
  computeStreamingDiffs,
  countLines,
  encodeSuggestionsCommentForClient,
  extractPlansByMessage,
  extractRunOutcomes,
  extractSkillSlugFromArgs,
  FALLBACK_TOOL_NAMES,
  formatApprovalDecisionSummary,
  formatQuestionResolutionSummary,
  formatVerifySummary,
  handleQuotaOrTrialError,
  pickInitialFilePath,
  stripPlanCommentFromContent,
  toSessionSummary,
  upsertSessionSummary,
  upsertVersion,
  type RunOutcomeInfo,
} from './workspaceHelpers';

export interface RunStreamMeta {
  runId: string;
  mode: AgentMode;
  providerId: string;
  modelName: string;
  activeSkills: string[];
  stepCount: number;
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  isByok: boolean;
  continuationCount: number;
  durationMs: number | null;
  startedAt: number;
}

export type WorkspaceSetFn = (
  partial:
    | Partial<WorkspaceState>
    | ((state: WorkspaceState) => Partial<WorkspaceState>),
) => void;

export type WorkspaceGetFn = () => WorkspaceState;

export function createRunStreamProcessor(params: {
  sessionId: string;
  initialAssistantMsgId: string;
  baseVersionId: string | null;
  abortController: AbortController;
  runMeta: RunStreamMeta;
  set: WorkspaceSetFn;
  get: WorkspaceGetFn;
  syncSessionTitleOnStart?: boolean;
  pendingAuthGenerate?: {
    prompt: string;
    frontendStack: FrontendStack;
    backendStack: BackendStack;
    mode: AgentMode;
    skillSlugs?: string[];
    sessionId: string;
    baseVersionId: string | null;
  };
}) {
  const {
    sessionId,
    baseVersionId,
    abortController,
    runMeta,
    set,
    get,
    syncSessionTitleOnStart = true,
    pendingAuthGenerate,
  } = params;

  let assistantMsgId = params.initialAssistantMsgId;
  let createdVersionId: string | null = null;
  let receivedTerminalEvent = false;
  let receivedRunStarted = false;
  let sawContextCompacted = false;

  const isStillActiveRun = () =>
    !abortController.signal.aborted &&
    get().currentSession?.id === sessionId &&
    get().abortController === abortController;

  const buildFinalizedRun = (
    state: WorkspaceState,
    status: GenerationRunStatus,
    finalVersionId: string | null,
    errorCode: string | null = null,
    errorMessage: string | null = null,
    outcome?: Partial<RunOutcomeInfo>,
    streamSnap: StreamDataState = useStreamStore.getState(),
  ): GenerationRun | null => {
    const steps = streamSnap.liveTraceSteps.map((step) => ({
      ...step,
      durationMs: Math.max(0, step.durationMs),
    }));
    const hasOutcome = Boolean(
      outcome &&
        ((outcome.stopReason && outcome.stopReason !== 'completed') ||
          outcome.canContinue ||
          (outcome.continuationCount ?? 0) > 0 ||
          outcome.checkpointSummary),
    );
    const hasMetrics =
      runMeta.inputTokens > 0 ||
      runMeta.outputTokens > 0 ||
      runMeta.cachedInputTokens > 0 ||
      runMeta.isByok ||
      runMeta.continuationCount > 0 ||
      hasOutcome ||
      (runMeta.durationMs !== null && runMeta.durationMs > 0);
    if (
      steps.length === 0 &&
      runMeta.mode !== 'agent' &&
      runMeta.mode !== 'plan' &&
      runMeta.activeSkills.length === 0 &&
      !hasMetrics
    ) {
      return null;
    }
    const finishedAt = Date.now();
    const resolvedDuration =
      runMeta.durationMs !== null && runMeta.durationMs > 0
        ? runMeta.durationMs
        : Math.max(0, finishedAt - runMeta.startedAt);
    const resolvedContinuationCount =
      outcome?.continuationCount !== undefined
        ? outcome.continuationCount
        : runMeta.continuationCount;
    return {
      id: state.activeRunId || streamSnap.liveRunId || runMeta.runId,
      sessionId,
      messageId: assistantMsgId,
      baseVersionId,
      resultVersionId: finalVersionId,
      mode: streamSnap.liveRunMode || runMeta.mode,
      providerId: runMeta.providerId,
      modelName: runMeta.modelName,
      activeSkills:
        streamSnap.liveActiveSkills.length > 0 ? streamSnap.liveActiveSkills : runMeta.activeSkills,
      status,
      stepCount: Math.max(runMeta.stepCount, streamSnap.liveStepIndex, steps.length > 0 ? 1 : 0),
      toolCallCount: Math.max(
        runMeta.toolCallCount,
        steps.filter((s) => s.kind === 'tool_call').length,
      ),
      inputTokens: runMeta.inputTokens,
      outputTokens: runMeta.outputTokens,
      ...(runMeta.cachedInputTokens > 0 ? { cachedInputTokens: runMeta.cachedInputTokens } : {}),
      ...(runMeta.isByok ? { isByok: true } : {}),
      ...(outcome?.stopReason ? { stopReason: outcome.stopReason } : {}),
      ...(resolvedContinuationCount > 0 ? { continuationCount: resolvedContinuationCount } : {}),
      ...(outcome?.canContinue !== undefined ? { canContinue: outcome.canContinue } : {}),
      ...(outcome?.checkpointSummary !== undefined
        ? { checkpointSummary: outcome.checkpointSummary }
        : {}),
      durationMs: resolvedDuration,
      errorCode,
      errorMessage,
      createdAt: runMeta.startedAt,
      finishedAt,
      steps,
    };
  };

  const handleEvent = (evt: GenerateSSEEvent) => {
    if (!isStillActiveRun()) return;
    switch (evt.event) {
      case 'run_started': {
        receivedRunStarted = true;
        const nextId = evt.data.messageId || assistantMsgId;
        if (evt.data.runId) runMeta.runId = evt.data.runId;
        if (evt.data.mode) runMeta.mode = evt.data.mode;
        if (evt.data.providerId) runMeta.providerId = evt.data.providerId;
        if (evt.data.model) runMeta.modelName = evt.data.model;
        if (evt.data.activeSkills) runMeta.activeSkills = [...evt.data.activeSkills];
        if (evt.data.isByok !== undefined) runMeta.isByok = Boolean(evt.data.isByok);

        const resolvedRunId =
          evt.data.runId ?? get().activeRunId ?? useStreamStore.getState().liveRunId;

        useStreamStore.setState((stream) => ({
          streamingMessageId: nextId,
          liveRunId: resolvedRunId,
          liveRunMode: evt.data.mode ?? stream.liveRunMode,
          liveActiveSkills: evt.data.activeSkills ?? stream.liveActiveSkills,
        }));

        set((state) => {
          const nextReasoningMap = { ...state.reasoningByMessage };
          if (nextId !== assistantMsgId && nextReasoningMap[assistantMsgId]) {
            nextReasoningMap[nextId] = nextReasoningMap[assistantMsgId];
            delete nextReasoningMap[assistantMsgId];
          }
          const nextRunsMap = { ...state.runsByMessageId };
          if (nextId !== assistantMsgId && nextRunsMap[assistantMsgId]) {
            nextRunsMap[nextId] = { ...nextRunsMap[assistantMsgId], messageId: nextId };
            delete nextRunsMap[assistantMsgId];
          }
          const nextPlansMap = { ...state.planByMessageId };
          if (nextId !== assistantMsgId && nextPlansMap[assistantMsgId]) {
            nextPlansMap[nextId] = nextPlansMap[assistantMsgId];
            delete nextPlansMap[assistantMsgId];
          }
          return {
            reasoningByMessage: nextReasoningMap,
            runsByMessageId: nextRunsMap,
            planByMessageId: nextPlansMap,
            activeRunId: resolvedRunId,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId
                ? { ...m, id: nextId, runId: evt.data.runId ?? m.runId }
                : m,
            ),
          };
        });
        assistantMsgId = nextId;

        if (syncSessionTitleOnStart) {
          // 后端在 run_started 前已完成首轮自动命名，静默同步侧栏与顶栏标题
          void api
            .listSessions()
            .then((res) => {
              const sorted = [...res.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
              set((state) => {
                const updatedCurrent = sorted.find((s) => s.id === state.currentSession?.id);
                return {
                  sessions: sorted,
                  currentSession:
                    state.currentSession && updatedCurrent
                      ? {
                          ...state.currentSession,
                          title: updatedCurrent.title,
                          updatedAt: updatedCurrent.updatedAt,
                        }
                      : state.currentSession,
                };
              });
            })
            .catch(() => {});
        }
        break;
      }
      case 'step_start': {
        const { runId, stepIndex, maxSteps } = evt.data;
        if (runId) runMeta.runId = runId;
        runMeta.stepCount = Math.max(runMeta.stepCount, stepIndex);
        useStreamStore.setState((stream) => ({
          liveRunId: runId || stream.liveRunId,
          liveStepIndex: stepIndex,
          liveMaxSteps: stream.liveContinuation
            ? Math.max(maxSteps, stream.liveContinuation.maxTotalSteps)
            : maxSteps,
        }));
        if (runId && get().activeRunId !== runId) {
          set({ activeRunId: runId });
        }
        break;
      }
      case 'tool_call': {
        const { runId, stepIndex, callId, toolName, toolSource, argsPreview } = evt.data;
        if (runId) runMeta.runId = runId;
        const kind: GenerationStep['kind'] =
          toolName === 'verify_build'
            ? 'verify'
            : toolName === 'ask_user_question'
              ? 'question'
              : FALLBACK_TOOL_NAMES.has(toolName)
                ? 'fallback'
                : 'tool_call';

        let isNewCall = true;
        useStreamStore.setState((stream) => {
          const existingIdx = callId
            ? stream.liveTraceSteps.findIndex((s) => s.callId === callId)
            : -1;

          const nextRunning = callId
            ? { ...stream.liveRunningCallIds, [callId]: true }
            : stream.liveRunningCallIds;

          if (existingIdx !== -1) {
            isNewCall = false;
            const prev = stream.liveTraceSteps[existingIdx];
            const steps = [...stream.liveTraceSteps];
            steps[existingIdx] = {
              ...prev,
              kind,
              toolName,
              toolSource,
              argsPreview: argsPreview ?? prev.argsPreview,
            };
            return {
              liveRunId: runId || stream.liveRunId,
              liveTraceSteps: steps,
              liveRunningCallIds: nextRunning,
            };
          }

          const newStep: GenerationStep = {
            id: `live-step-${callId || `${stepIndex}-${stream.liveTraceSteps.length}`}`,
            runId: runId || stream.liveRunId || runMeta.runId,
            stepIndex,
            callId: callId || null,
            kind,
            toolName,
            toolSource,
            argsPreview: argsPreview ?? {},
            resultSummary: '',
            isError: false,
            durationMs: 0,
            createdAt: Date.now(),
          };
          return {
            liveRunId: runId || stream.liveRunId,
            liveTraceSteps: [...stream.liveTraceSteps, newStep],
            liveRunningCallIds: nextRunning,
          };
        });
        if (runId && get().activeRunId !== runId) {
          set({ activeRunId: runId });
        }
        if (isNewCall) {
          runMeta.toolCallCount += 1;
        }
        break;
      }
      case 'tool_result': {
        const { runId, stepIndex, callId, toolName, ok, summary, durationMs, mediaPreviews } =
          evt.data;
        useStreamStore.setState((stream) => {
          const steps = [...stream.liveTraceSteps];
          let matchedIdx = -1;
          if (callId) {
            for (let i = steps.length - 1; i >= 0; i--) {
              if (steps[i].callId === callId) {
                matchedIdx = i;
                break;
              }
            }
          }

          let loadedSkillSlug: string | null = null;

          if (matchedIdx !== -1) {
            const target = steps[matchedIdx];
            const preserveVerifySummary =
              target.kind === 'verify' && Boolean(target.resultSummary);
            const preserveQuestionSummary =
              target.kind === 'question' && Boolean(target.argsPreview?.questionStatus);
            steps[matchedIdx] = {
              ...target,
              ...(mediaPreviews && mediaPreviews.length > 0
                ? { argsPreview: { ...target.argsPreview, mediaPreviews } }
                : {}),
              isError: preserveQuestionSummary ? target.isError : !ok,
              durationMs: Math.max(0, durationMs),
              resultSummary:
                preserveVerifySummary || preserveQuestionSummary ? target.resultSummary : summary,
            };
            if (toolName === 'load_skill' && ok) {
              loadedSkillSlug = extractSkillSlugFromArgs(target.argsPreview);
            }
          } else {
            const kind: GenerationStep['kind'] =
              toolName === 'verify_build'
                ? 'verify'
                : toolName === 'ask_user_question'
                  ? 'question'
                  : FALLBACK_TOOL_NAMES.has(toolName)
                    ? 'fallback'
                    : 'tool_call';
            steps.push({
              id: `live-result-${callId || `${stepIndex}-${steps.length}`}`,
              runId: runId || stream.liveRunId || runMeta.runId,
              stepIndex,
              callId: callId || null,
              kind,
              toolName,
              toolSource: 'builtin',
              argsPreview:
                mediaPreviews && mediaPreviews.length > 0 ? { mediaPreviews } : {},
              resultSummary: summary,
              isError: !ok,
              durationMs: Math.max(0, durationMs),
              createdAt: Date.now(),
            });
          }

          const nextRunning = { ...stream.liveRunningCallIds };
          if (callId) {
            delete nextRunning[callId];
          }

          let nextActiveSkills = stream.liveActiveSkills;
          if (loadedSkillSlug && !nextActiveSkills.includes(loadedSkillSlug)) {
            nextActiveSkills = [...nextActiveSkills, loadedSkillSlug];
            if (!runMeta.activeSkills.includes(loadedSkillSlug)) {
              runMeta.activeSkills.push(loadedSkillSlug);
            }
          }

          return {
            liveTraceSteps: steps,
            liveRunningCallIds: nextRunning,
            liveActiveSkills: nextActiveSkills,
          };
        });
        break;
      }
      case 'approval_required': {
        const approval = evt.data;
        if (approval.runId) runMeta.runId = approval.runId;
        const approvalCallKey = `approval:${approval.approvalId}`;
        useStreamStore.setState((stream) => {
          const steps = [...stream.liveTraceSteps];
          const existingIdx = steps.findIndex(
            (s) =>
              s.kind === 'approval' &&
              (s.callId === approvalCallKey ||
                s.id === `live-approval-${approval.approvalId}` ||
                s.argsPreview?.approvalId === approval.approvalId),
          );
          const nextStep: GenerationStep = {
            id: `live-approval-${approval.approvalId}`,
            runId: approval.runId || stream.liveRunId || runMeta.runId,
            stepIndex: approval.stepIndex,
            callId: approvalCallKey,
            kind: 'approval',
            toolName: approval.toolName,
            toolSource: approval.toolSource,
            argsPreview: {
              approvalId: approval.approvalId,
              title: approval.title,
              summary: approval.summary,
              riskLevel: approval.riskLevel,
              ...(approval.argsPreview ?? {}),
            },
            resultSummary: `等待确认：${approval.title || approval.summary || approval.toolName}`,
            isError: false,
            durationMs: 0,
            createdAt: existingIdx !== -1 ? steps[existingIdx].createdAt : Date.now(),
          };
          if (existingIdx !== -1) {
            steps[existingIdx] = nextStep;
          } else {
            steps.push(nextStep);
          }
          return {
            liveRunId: approval.runId || stream.liveRunId,
            liveTraceSteps: steps,
            liveRunningCallIds: {
              ...stream.liveRunningCallIds,
              [approvalCallKey]: true,
            },
          };
        });
        set((state) => ({
          activeRunId: approval.runId || state.activeRunId,
          pendingApproval: approval,
          submittingApprovalId: null,
        }));
        break;
      }
      case 'approval_resolved': {
        const { approvalId, decision, reason } = evt.data;
        const approvalCallKey = `approval:${approvalId}`;
        const decisionText = formatApprovalDecisionSummary(decision, reason);
        const isRejected =
          decision === 'reject' || decision === 'timeout' || decision === 'aborted';
        useStreamStore.setState((stream) => {
          const steps = [...stream.liveTraceSteps];
          let matchedIdx = -1;
          for (let i = steps.length - 1; i >= 0; i--) {
            const s = steps[i];
            if (
              s.kind === 'approval' &&
              (s.callId === approvalCallKey ||
                s.id === `live-approval-${approvalId}` ||
                s.argsPreview?.approvalId === approvalId)
            ) {
              matchedIdx = i;
              break;
            }
          }
          if (matchedIdx !== -1) {
            const target = steps[matchedIdx];
            steps[matchedIdx] = {
              ...target,
              argsPreview: {
                ...target.argsPreview,
                decision,
                ...(reason ? { reason } : {}),
              },
              resultSummary: decisionText,
              isError: isRejected,
              durationMs:
                target.durationMs > 0
                  ? target.durationMs
                  : Math.max(0, Date.now() - target.createdAt),
            };
          }
          const nextRunning = { ...stream.liveRunningCallIds };
          delete nextRunning[approvalCallKey];
          return {
            liveTraceSteps: steps,
            liveRunningCallIds: nextRunning,
          };
        });
        set((state) => ({
          pendingApproval:
            state.pendingApproval?.approvalId === approvalId ? null : state.pendingApproval,
          submittingApprovalId:
            state.submittingApprovalId === approvalId ? null : state.submittingApprovalId,
        }));
        break;
      }
      case 'question_required': {
        const question = evt.data;
        if (question.runId) runMeta.runId = question.runId;
        const questionCallKey = question.callId || `question:${question.questionId}`;
        const prevPendingId = get().pendingQuestion?.questionId ?? null;
        const questionCount = question.questions.length;
        const waitingSummary = `等待回答（${questionCount} 项）${question.title ? `：${question.title}` : ''}`;

        useStreamStore.setState((stream) => {
          const steps = [...stream.liveTraceSteps];
          let matchedIdx = -1;
          for (let i = steps.length - 1; i >= 0; i--) {
            const s = steps[i];
            if (
              (question.callId && s.callId === question.callId) ||
              s.callId === `question:${question.questionId}` ||
              s.id === `live-question-${question.questionId}` ||
              s.argsPreview?.questionId === question.questionId
            ) {
              matchedIdx = i;
              break;
            }
          }

          const questionArgsPreview: Record<string, unknown> = {
            ...(matchedIdx !== -1 ? steps[matchedIdx].argsPreview : {}),
            questionId: question.questionId,
            ...(question.title ? { title: question.title } : {}),
            questions: question.questions,
            timeoutAction: question.timeoutAction,
            questionStatus: 'pending',
          };

          if (matchedIdx !== -1) {
            const prev = steps[matchedIdx];
            steps[matchedIdx] = {
              ...prev,
              kind: 'question',
              toolName: prev.toolName || 'ask_user_question',
              toolSource: prev.toolSource || 'builtin',
              argsPreview: questionArgsPreview,
              resultSummary: waitingSummary,
              isError: false,
            };
          } else {
            steps.push({
              id: `live-question-${question.questionId}`,
              runId: question.runId || stream.liveRunId || runMeta.runId,
              stepIndex: question.stepIndex,
              callId: questionCallKey,
              kind: 'question',
              toolName: 'ask_user_question',
              toolSource: 'builtin',
              argsPreview: questionArgsPreview,
              resultSummary: waitingSummary,
              isError: false,
              durationMs: 0,
              createdAt: Date.now(),
            });
          }

          return {
            liveRunId: question.runId || stream.liveRunId,
            liveTraceSteps: steps,
            liveRunningCallIds: {
              ...stream.liveRunningCallIds,
              [questionCallKey]: true,
              [`question:${question.questionId}`]: true,
            },
          };
        });

        set((state) => ({
          activeRunId: question.runId || state.activeRunId,
          pendingQuestion: question,
          submittingQuestion: false,
        }));

        // 移动端用户停留在预览/代码画布时弹出轻量提示，支持一键跳转对话作答
        if (
          prevPendingId !== question.questionId &&
          typeof window !== 'undefined' &&
          window.innerWidth < 768 &&
          get().mobilePane !== 'chat'
        ) {
          toast.info(
            question.title || 'Agent 需要确认几个细节',
            '点击前往对话界面选择或补充回答',
            {
              label: '前往回答',
              onClick: () => set({ mobilePane: 'chat' }),
            },
          );
        }
        break;
      }
      case 'question_resolved': {
        const { questionId, callId, status, summary, answers } = evt.data;
        const questionCallKey = `question:${questionId}`;
        const resolvedText = formatQuestionResolutionSummary(status, summary);
        const isErrorStatus = status === 'aborted';

        useStreamStore.setState((stream) => {
          const steps = [...stream.liveTraceSteps];
          let matchedIdx = -1;
          for (let i = steps.length - 1; i >= 0; i--) {
            const s = steps[i];
            if (
              s.argsPreview?.questionId === questionId ||
              s.id === `live-question-${questionId}` ||
              s.callId === questionCallKey ||
              (callId && s.callId === callId && s.kind === 'question')
            ) {
              matchedIdx = i;
              break;
            }
          }

          if (matchedIdx !== -1) {
            const target = steps[matchedIdx];
            steps[matchedIdx] = {
              ...target,
              kind: 'question',
              argsPreview: {
                ...target.argsPreview,
                questionId,
                questionStatus: status,
                status,
                ...(answers && answers.length > 0 ? { answers } : {}),
              },
              resultSummary: resolvedText,
              isError: isErrorStatus,
              durationMs:
                target.durationMs > 0
                  ? target.durationMs
                  : Math.max(0, Date.now() - target.createdAt),
            };
          } else {
            steps.push({
              id: `live-question-${questionId}`,
              runId: evt.data.runId || stream.liveRunId || runMeta.runId,
              stepIndex: stream.liveStepIndex || 1,
              callId: callId || questionCallKey,
              kind: 'question',
              toolName: 'ask_user_question',
              toolSource: 'builtin',
              argsPreview: {
                questionId,
                questionStatus: status,
                status,
                ...(answers && answers.length > 0 ? { answers } : {}),
              },
              resultSummary: resolvedText,
              isError: isErrorStatus,
              durationMs: 0,
              createdAt: Date.now(),
            });
          }

          const nextRunning = { ...stream.liveRunningCallIds };
          delete nextRunning[questionCallKey];
          if (callId) {
            delete nextRunning[callId];
          }

          return {
            liveTraceSteps: steps,
            liveRunningCallIds: nextRunning,
          };
        });

        set((state) => ({
          pendingQuestion:
            state.pendingQuestion?.questionId === questionId ? null : state.pendingQuestion,
          submittingQuestion:
            state.pendingQuestion?.questionId === questionId ? false : state.submittingQuestion,
        }));
        break;
      }
      case 'verify_result': {
        const { runId, stepIndex, ok, errorCount, errors, warnings } = evt.data;
        const summary = formatVerifySummary({ ok, errorCount, errors, warnings });
        const verifyPayload: Record<string, unknown> = {
          ok,
          errorCount,
          ...(errors && errors.length > 0 ? { errors } : {}),
          ...(warnings && warnings.length > 0 ? { warnings } : {}),
        };

        useStreamStore.setState((stream) => {
          const steps = [...stream.liveTraceSteps];
          // 优先匹配同一 stepIndex 内尚未补充详情的 verify_build 节点，避免重复展示两条校验行
          let matchedIdx = -1;
          for (let i = steps.length - 1; i >= 0; i--) {
            const s = steps[i];
            if (
              s.kind === 'verify' &&
              s.stepIndex === stepIndex &&
              !('errorCount' in s.argsPreview)
            ) {
              matchedIdx = i;
              break;
            }
          }

          if (matchedIdx !== -1) {
            const existing = steps[matchedIdx];
            steps[matchedIdx] = {
              ...existing,
              kind: 'verify',
              argsPreview: { ...existing.argsPreview, ...verifyPayload },
              resultSummary: summary,
              isError: !ok,
            };
          } else {
            steps.push({
              id: `live-verify-${stepIndex}-${steps.length}`,
              runId: runId || stream.liveRunId || runMeta.runId,
              stepIndex,
              callId: null,
              kind: 'verify',
              toolName: 'verify_build',
              toolSource: 'builtin',
              argsPreview: verifyPayload,
              resultSummary: summary,
              isError: !ok,
              durationMs: 0,
              createdAt: Date.now(),
            });
          }

          return { liveTraceSteps: steps };
        });
        break;
      }
      case 'render_critic_result': {
        const d = evt.data;
        const summary = d.passed
          ? `双视口视觉验收通过${d.score !== null ? `（${d.score}/5）` : ''} · 溢出 ${d.desktopOverflowPx}/${d.mobileOverflowPx}px · WCAG 违规 ${d.axeViolationCount}`
          : `双视口视觉验收发现 ${d.p0Issues.length} 处问题${d.score !== null ? `（${d.score}/5）` : ''}${d.willAutoFix ? '，自动定向修补中' : ''}`;
        useStreamStore.setState((stream) => ({
          liveTraceSteps: [
            ...stream.liveTraceSteps,
            {
              id: `live-critic-${d.stepIndex}-${d.round}-${stream.liveTraceSteps.length}`,
              runId: d.runId || stream.liveRunId || runMeta.runId,
              stepIndex: d.stepIndex,
              callId: `render_critic_round_${d.round}`,
              kind: 'verify',
              toolName: 'render_critic',
              toolSource: 'builtin',
              argsPreview: {
                round: d.round,
                passed: d.passed,
                score: d.score,
                desktopOverflowPx: d.desktopOverflowPx,
                mobileOverflowPx: d.mobileOverflowPx,
                brokenImagesCount: d.brokenImagesCount,
                axeViolationCount: d.axeViolationCount,
                p0Issues: d.p0Issues,
                willAutoFix: d.willAutoFix,
              },
              resultSummary: summary,
              isError: !d.passed,
              durationMs: d.durationMs,
              createdAt: Date.now(),
            },
          ],
        }));
        break;
      }
      case 'step_end': {
        const usage = evt.data.usage;
        if (usage?.inputTokens) runMeta.inputTokens += usage.inputTokens;
        if (usage?.outputTokens) runMeta.outputTokens += usage.outputTokens;
        if (usage?.cachedInputTokens) runMeta.cachedInputTokens += usage.cachedInputTokens;
        break;
      }
      case 'reasoning_delta': {
        // 高频思考增量仅写 useStreamStore，严禁触发 useWorkspaceStore 更新
        const delta = evt.data.delta;
        useStreamStore.setState((stream) => ({
          streamingReasoning: stream.streamingReasoning + delta,
        }));
        break;
      }
      case 'text_delta': {
        // 高频文本增量仅写 useStreamStore，流收敛时再统一持久化回 messages
        const delta = evt.data.delta;
        useStreamStore.setState((stream) => ({
          streamingText: stream.streamingText + delta,
        }));
        break;
      }
      case 'file_start': {
        const { path, action } = evt.data;
        useStreamStore.setState((stream) => {
          const exists = stream.streamingFileOrder.includes(path);
          return {
            streamingActiveFilePath: path,
            streamingFileOrder: exists
              ? stream.streamingFileOrder
              : [...stream.streamingFileOrder, path],
            streamingFiles: {
              ...stream.streamingFiles,
              [path]: {
                path,
                action,
                content: '',
                lineCount: 0,
                completed: false,
              },
            },
          };
        });
        if (get().rightTab === 'code' && get().selectedFilePath !== path) {
          set({ selectedFilePath: path });
        }
        break;
      }
      case 'file_delta': {
        // 高频代码增量仅写 useStreamStore，严禁触发 useWorkspaceStore 更新
        const { path, delta } = evt.data;
        useStreamStore.setState((stream) => {
          const prev = stream.streamingFiles[path] ?? {
            path,
            action: 'upsert' as const,
            content: '',
            lineCount: 0,
            completed: false,
          };
          const nextContent = prev.content + delta;
          return {
            streamingFiles: {
              ...stream.streamingFiles,
              [path]: {
                ...prev,
                content: nextContent,
                lineCount: countLines(nextContent),
              },
            },
          };
        });
        break;
      }
      case 'file_end': {
        const { path } = evt.data;
        useStreamStore.setState((stream) => {
          const prev = stream.streamingFiles[path];
          if (!prev) return {};
          return {
            streamingFiles: {
              ...stream.streamingFiles,
              [path]: {
                ...prev,
                completed: true,
              },
            },
          };
        });
        break;
      }
      case 'version_created': {
        const { version, files } = evt.data;
        createdVersionId = version.id;
        const streamSnap = useStreamStore.getState();
        const changeSummaries = computeStreamingDiffs({
          baseFiles: streamSnap.streamingBaseFiles,
          newFiles: files,
          streamingFileOrder: streamSnap.streamingFileOrder,
          streamingFiles: streamSnap.streamingFiles,
        });

        set((state) => {
          const updatedSession: Session | null = state.currentSession
            ? {
                ...state.currentSession,
                activeVersionId: version.id,
                latestVersionNumber: Math.max(
                  state.currentSession.latestVersionNumber,
                  version.versionNumber,
                ),
                updatedAt: version.createdAt,
              }
            : null;

          return {
            currentSession: updatedSession,
            versions: upsertVersion(state.versions, version),
            activeVersionId: version.id,
            viewingVersionId: version.id,
            versionFilesCache: {
              ...state.versionFilesCache,
              [version.id]: files,
            },
            ...(version.source === 'ai'
              ? {
                  freshAiVersionAtById: {
                    ...state.freshAiVersionAtById,
                    [version.id]: Date.now(),
                  },
                }
              : {}),
            fileChangesByMessage: {
              ...state.fileChangesByMessage,
              [assistantMsgId]: changeSummaries,
            },
            selectedFilePath: pickInitialFilePath(files, version.entryFile),
            draftFiles: {},
            draftDeletedPaths: [],
            previewError: null,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, resultVersionId: version.id } : m,
            ),
            sessions: updatedSession
              ? upsertSessionSummary(
                  state.sessions,
                  toSessionSummary(updatedSession, version.versionNumber),
                )
              : state.sessions,
          };
        });
        break;
      }
      case 'plan_ready': {
        const { runId, plan } = evt.data;
        if (runId) {
          runMeta.runId = runId;
          useStreamStore.setState((stream) => ({
            liveRunId: runId || stream.liveRunId,
          }));
        }
        set((state) => ({
          activeRunId: runId || state.activeRunId,
          planByMessageId: {
            ...state.planByMessageId,
            [assistantMsgId]: plan,
          },
        }));
        break;
      }
      case 'task_list_update': {
        const { runId, tasks } = evt.data;
        if (runId) runMeta.runId = runId;
        useStreamStore.setState((stream) => ({
          liveRunId: runId || stream.liveRunId,
          liveTasks: Array.isArray(tasks) ? tasks : [],
        }));
        if (runId && get().activeRunId !== runId) {
          set({ activeRunId: runId });
        }
        break;
      }
      case 'context_compacted': {
        sawContextCompacted = true;
        const { compactedCount, summaryPreview, usagePercentBefore, usagePercentAfter } = evt.data;
        set((state) => {
          const prev = state.contextStatus;
          const budget = prev?.contextBudgetTokens ?? 100_000;
          return {
            contextStatus: {
              hasSummary: Boolean(summaryPreview || prev?.summaryText),
              summaryText: summaryPreview || prev?.summaryText || null,
              compactedMessageCount: compactedCount,
              estimatedTokens: Math.round((budget * usagePercentAfter) / 100),
              contextBudgetTokens: budget,
              usagePercent: usagePercentAfter,
              updatedAt: Date.now(),
            },
          };
        });
        toast.info(
          '已自动压缩长对话上下文',
          `已归档 ${compactedCount} 条早期消息（上下文占比 ${usagePercentBefore}% → ${usagePercentAfter}%）`,
        );
        break;
      }
      case 'continuation_started': {
        const {
          runId,
          continuationIndex,
          maxContinuations,
          nextStepIndex,
          maxTotalSteps,
          reason,
          completedTaskCount,
          totalTaskCount,
          verifyErrorCount,
          usedTokens,
        } = evt.data;
        if (runId) runMeta.runId = runId;
        runMeta.continuationCount = Math.max(runMeta.continuationCount, continuationIndex);
        const info: LiveContinuationInfo = {
          continuationIndex,
          maxContinuations,
          nextStepIndex,
          maxTotalSteps,
          reason,
          completedTaskCount,
          totalTaskCount,
          verifyErrorCount,
          usedTokens,
        };
        useStreamStore.setState((stream) => {
          const exists = stream.liveContinuationEvents.some(
            (item) => item.continuationIndex === continuationIndex,
          );
          const nextEvents = exists
            ? stream.liveContinuationEvents.map((item) =>
                item.continuationIndex === continuationIndex ? info : item,
              )
            : [...stream.liveContinuationEvents, info];
          return {
            liveRunId: runId || stream.liveRunId,
            liveContinuation: info,
            liveContinuationEvents: nextEvents,
            liveMaxSteps: maxTotalSteps > 0 ? maxTotalSteps : stream.liveMaxSteps,
          };
        });
        if (runId && get().activeRunId !== runId) {
          set({ activeRunId: runId });
        }
        break;
      }
      case 'done': {
        receivedTerminalEvent = true;
        if (evt.data.runId) runMeta.runId = evt.data.runId;
        if (evt.data.usage?.inputTokens) {
          runMeta.inputTokens = Math.max(runMeta.inputTokens, evt.data.usage.inputTokens);
        }
        if (evt.data.usage?.outputTokens) {
          runMeta.outputTokens = Math.max(runMeta.outputTokens, evt.data.usage.outputTokens);
        }
        if (evt.data.usage?.cachedInputTokens) {
          runMeta.cachedInputTokens = Math.max(
            runMeta.cachedInputTokens,
            evt.data.usage.cachedInputTokens,
          );
        }
        if (evt.data.durationMs !== undefined && Number.isFinite(evt.data.durationMs)) {
          runMeta.durationMs = Math.max(0, evt.data.durationMs);
        }
        if (evt.data.isByok !== undefined) {
          runMeta.isByok = Boolean(evt.data.isByok);
        }

        const mergedUsage: TokenUsage | null =
          evt.data.usage || runMeta.inputTokens > 0 || runMeta.outputTokens > 0
            ? {
                ...(evt.data.usage ?? {}),
                ...(runMeta.inputTokens > 0 ? { inputTokens: runMeta.inputTokens } : {}),
                ...(runMeta.outputTokens > 0 ? { outputTokens: runMeta.outputTokens } : {}),
                ...(runMeta.cachedInputTokens > 0
                  ? { cachedInputTokens: runMeta.cachedInputTokens }
                  : {}),
              }
            : null;

        const finalVersionId = evt.data.versionId ?? createdVersionId;
        const resolvedDurationMs =
          runMeta.durationMs !== null && runMeta.durationMs > 0
            ? runMeta.durationMs
            : Math.max(0, Date.now() - runMeta.startedAt);
        const resolvedIsByok = Boolean(runMeta.isByok);
        const resolvedStopReason: AgentStopReason = evt.data.stopReason ?? 'completed';
        const resolvedContinuationCount =
          evt.data.continuationCount !== undefined
            ? evt.data.continuationCount
            : runMeta.continuationCount;
        const resolvedCanContinue = Boolean(evt.data.canContinue);
        const resolvedCheckpointSummary = evt.data.checkpointSummary ?? null;
        const runOutcome: RunOutcomeInfo = {
          stopReason: resolvedStopReason,
          continuationCount: resolvedContinuationCount,
          canContinue: resolvedCanContinue,
          checkpointSummary: resolvedCheckpointSummary,
        };

        const streamSnap = useStreamStore.getState();

        set((state) => {
          const finalizedRun = buildFinalizedRun(
            state,
            'completed',
            finalVersionId,
            null,
            null,
            runOutcome,
            streamSnap,
          );
          const resolvedRunId =
            evt.data.runId ??
            finalizedRun?.id ??
            state.activeRunId ??
            streamSnap.liveRunId ??
            runMeta.runId;
          const nextCompletedTasks =
            streamSnap.liveTasks.length > 0 && resolvedRunId
              ? {
                  ...state.completedTasksByRunId,
                  [resolvedRunId]: [...streamSnap.liveTasks],
                }
              : state.completedTasksByRunId;

          const nextRunsByMessage: Record<string, GenerationRun> = { ...state.runsByMessageId };
          for (const [msgKey, existingRun] of Object.entries(nextRunsByMessage)) {
            if (resolvedRunId && existingRun.id === resolvedRunId) {
              nextRunsByMessage[msgKey] = {
                ...existingRun,
                stopReason: resolvedStopReason,
                continuationCount: resolvedContinuationCount,
                canContinue: resolvedCanContinue,
                checkpointSummary: resolvedCheckpointSummary,
              };
            }
          }
          if (finalizedRun) {
            nextRunsByMessage[assistantMsgId] = finalizedRun;
          }

          const nextReasoningByMessage = streamSnap.streamingReasoning
            ? {
                ...state.reasoningByMessage,
                [assistantMsgId]: streamSnap.streamingReasoning,
              }
            : state.reasoningByMessage;

          return {
            isGenerating: false,
            abortController: null,
            completedTasksByRunId: nextCompletedTasks,
            activeRunId: null,
            lastRunDurationMs: resolvedDurationMs,
            lastRunIsByok: resolvedIsByok,
            pendingApproval: null,
            submittingApprovalId: null,
            pendingQuestion: null,
            submittingQuestion: false,
            reasoningByMessage: nextReasoningByMessage,
            runOutcomeByRunId: resolvedRunId
              ? { ...state.runOutcomeByRunId, [resolvedRunId]: runOutcome }
              : state.runOutcomeByRunId,
            runsByMessageId: nextRunsByMessage,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: (() => {
                      const raw = streamSnap.streamingText || m.content;
                      const sugComment =
                        evt.data.followUpSuggestions && evt.data.followUpSuggestions.length > 0
                          ? encodeSuggestionsCommentForClient(evt.data.followUpSuggestions)
                          : '';
                      if (!sugComment) return raw;
                      const cleaned = stripPlanCommentFromContent(raw);
                      return cleaned ? `${cleaned}\n\n${sugComment}` : sugComment;
                    })(),
                    status: 'completed',
                    resultVersionId: finalVersionId ?? m.resultVersionId,
                    runId: evt.data.runId ?? finalizedRun?.id ?? m.runId,
                    tokenUsage: mergedUsage,
                  }
                : m,
            ),
          };
        });
        useStreamStore.getState().resetStreamState();

        // 静默同步最新上下文占比（以及本轮触发自动压缩时落库的系统分隔消息）
        const shouldSyncCompactMessages = sawContextCompacted;
        void api
          .getSessionDetail(sessionId)
          .then((detail) => {
            if (get().currentSession?.id !== sessionId || get().isGenerating) return;
            set((state) => {
              const patch: Partial<WorkspaceState> = {
                contextStatus: detail.contextStatus ?? state.contextStatus,
                runOutcomeByRunId: {
                  ...extractRunOutcomes(detail.runs),
                  ...state.runOutcomeByRunId,
                },
              };
              if (shouldSyncCompactMessages) {
                patch.messages = detail.messages;
                patch.planByMessageId = {
                  ...extractPlansByMessage(detail.messages),
                  ...state.planByMessageId,
                };
              }
              return patch;
            });
          })
          .catch(() => {
            // 静默忽略非关键上下文状态同步失败
          });

        // 生成结束后同步刷新登录用户额度或游客剩余试玩次数
        const authState = useAuthStore.getState();
        if (authState.authenticated) {
          void authState.refreshQuota();
        } else {
          void authState.fetchMe();
        }
        break;
      }
      case 'error': {
        receivedTerminalEvent = true;
        const errMsg = evt.data.message || '模型生成过程中发生错误';
        const savedVersionId = evt.data.savedVersionId ?? createdVersionId;
        const hasErrorRecovery =
          evt.data.canContinue !== undefined ||
          evt.data.checkpointSummary !== undefined ||
          evt.data.stopReason !== undefined;
        const errorRunOutcome: RunOutcomeInfo | undefined = hasErrorRecovery
          ? {
              stopReason: evt.data.stopReason ?? 'error',
              continuationCount:
                evt.data.continuationCount !== undefined
                  ? evt.data.continuationCount
                  : runMeta.continuationCount,
              canContinue: Boolean(evt.data.canContinue),
              checkpointSummary: evt.data.checkpointSummary ?? null,
            }
          : undefined;
        const streamSnap = useStreamStore.getState();
        set((state) => {
          const finalizedRun = buildFinalizedRun(
            state,
            'error',
            savedVersionId,
            evt.data.code,
            errMsg,
            errorRunOutcome,
            streamSnap,
          );
          const nextReasoningByMessage = streamSnap.streamingReasoning
            ? {
                ...state.reasoningByMessage,
                [assistantMsgId]: streamSnap.streamingReasoning,
              }
            : state.reasoningByMessage;
          const resolvedRunId =
            finalizedRun?.id ?? state.activeRunId ?? streamSnap.liveRunId ?? runMeta.runId;
          const nextCompletedTasks =
            streamSnap.liveTasks.length > 0 && resolvedRunId
              ? {
                  ...state.completedTasksByRunId,
                  [resolvedRunId]: [...streamSnap.liveTasks],
                }
              : state.completedTasksByRunId;
          return {
            isGenerating: false,
            abortController: null,
            activeRunId: null,
            pendingApproval: null,
            submittingApprovalId: null,
            pendingQuestion: null,
            submittingQuestion: false,
            completedTasksByRunId: nextCompletedTasks,
            reasoningByMessage: nextReasoningByMessage,
            ...(errorRunOutcome && resolvedRunId
              ? {
                  runOutcomeByRunId: {
                    ...state.runOutcomeByRunId,
                    [resolvedRunId]: errorRunOutcome,
                  },
                }
              : {}),
            runsByMessageId: finalizedRun
              ? { ...state.runsByMessageId, [assistantMsgId]: finalizedRun }
              : state.runsByMessageId,
            messages: state.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: streamSnap.streamingText || m.content,
                    status: 'error',
                    resultVersionId: savedVersionId ?? m.resultVersionId,
                    errorMessage: errMsg,
                  }
                : m,
            ),
          };
        });
        useStreamStore.getState().resetStreamState();
        if (
          evt.data.code === 'AUTH_REQUIRED' ||
          evt.data.code === 'GUEST_TRIAL_EXCEEDED' ||
          evt.data.code === 'GUEST_QUOTA_EXCEEDED' ||
          evt.data.code === 'USER_BANNED'
        ) {
          if (evt.data.code !== 'USER_BANNED' && pendingAuthGenerate?.prompt) {
            savePendingAction({
              type: 'generate',
              ...pendingAuthGenerate,
            });
          }
          useAuthStore
            .getState()
            .handleAuthError(
              new ApiClientError(
                errMsg,
                evt.data.code === 'USER_BANNED' ? 403 : 401,
                evt.data.code,
              ),
            );
        } else if (
          !handleQuotaOrTrialError(
            evt.data.code,
            errMsg,
            () => get().openByokSettings(),
            get().allowUserByok,
          )
        ) {
          if (savedVersionId && errorRunOutcome?.canContinue) {
            toast.warning('生成中途中断，已自动保存阶段版本', errMsg);
          } else {
            toast.error('生成失败', errMsg);
          }
        }
        break;
      }
    }
  };

  return {
    handleEvent,
    buildFinalizedRun,
    isStillActiveRun,
    getAssistantMsgId: () => assistantMsgId,
    getCreatedVersionId: () => createdVersionId,
    hasReceivedTerminal: () => receivedTerminalEvent,
    hasReceivedRunStarted: () => receivedRunStarted,
  };
}
