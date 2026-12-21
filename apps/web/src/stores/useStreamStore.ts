import { create } from 'zustand';
import type {
  AgentMode,
  AgentTaskItem,
  GenerationStep,
  ModelExecutionPhase,
  RunModelRoutingSummary,
  TokenUsage,
} from '@snapbuild/shared';
import { readInitialAgentMode } from './workspaceHelpers';

export type LiveBuildOverlayMode = 'auto' | 'live' | 'preview';

export interface LiveContinuationInfo {
  continuationIndex: number;
  maxContinuations: number;
  nextStepIndex: number;
  maxTotalSteps: number;
  reason: 'unfinished_tasks' | 'verify_failed';
  completedTaskCount: number;
  totalTaskCount: number;
  verifyErrorCount: number;
  usedTokens: number;
}

export interface LiveModelPhaseEvent {
  id: string;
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
  stepIndex: number;
  createdAt: number;
}

export interface StreamingFileState {
  path: string;
  action: 'upsert' | 'delete';
  content: string;
  lineCount: number;
  completed: boolean;
}

export interface StreamDataState {
  streamingMessageId: string | null;
  streamingStartedAt: number | null;
  streamingReasoning: string;
  streamingText: string;
  streamingBaseFiles: Record<string, string>;
  streamingFiles: Record<string, StreamingFileState>;
  streamingFileOrder: string[];
  streamingActiveFilePath: string | null;
  streamingBaseVersionId: string | null;
  liveBuildOverlayMode: LiveBuildOverlayMode;
  liveTraceSteps: GenerationStep[];
  liveRunningCallIds: Record<string, boolean>;
  liveStepIndex: number;
  liveMaxSteps: number;
  liveActiveSkills: string[];
  liveContinuation: LiveContinuationInfo | null;
  liveContinuationEvents: LiveContinuationInfo[];
  liveTasks: AgentTaskItem[];
  liveRunMode: AgentMode;
  liveRunId: string | null;
  liveRouting: RunModelRoutingSummary | null;
  livePhaseEvents: LiveModelPhaseEvent[];
  liveCurrentPhase: ModelExecutionPhase | null;
  liveCurrentProviderId: string | null;
  liveCurrentModel: string | null;
}

export interface StreamStoreState extends StreamDataState {
  initStreamSession: (patch?: Partial<StreamDataState>) => void;
  resetStreamState: () => void;
  setLiveBuildOverlayMode: (mode: LiveBuildOverlayMode) => void;
}

function createEmptyStreamData(): StreamDataState {
  return {
    streamingMessageId: null,
    streamingStartedAt: null,
    streamingReasoning: '',
    streamingText: '',
    streamingBaseFiles: {},
    streamingFiles: {},
    streamingFileOrder: [],
    streamingActiveFilePath: null,
    streamingBaseVersionId: null,
    liveBuildOverlayMode: 'auto',
    liveTraceSteps: [],
    liveRunningCallIds: {},
    liveStepIndex: 0,
    liveMaxSteps: 0,
    liveActiveSkills: [],
    liveContinuation: null,
    liveContinuationEvents: [],
    liveTasks: [],
    liveRunMode: readInitialAgentMode(),
    liveRunId: null,
    liveRouting: null,
    livePhaseEvents: [],
    liveCurrentPhase: null,
    liveCurrentProviderId: null,
    liveCurrentModel: null,
  };
}

/**
 * 独立高频流式状态库：承载 SSE delta（思考、文本、文件流、工具轨迹、实时任务）的高频变更，
 * 与主工作台 useWorkspaceStore 彻底解耦，避免每条 delta 引发无关面板重渲染。
 */
export const useStreamStore = create<StreamStoreState>((set) => ({
  ...createEmptyStreamData(),

  initStreamSession: (patch) => {
    set({
      ...createEmptyStreamData(),
      ...(patch ?? {}),
    });
  },

  resetStreamState: () => {
    set(createEmptyStreamData());
  },

  setLiveBuildOverlayMode: (mode) => {
    set({ liveBuildOverlayMode: mode });
  },
}));
