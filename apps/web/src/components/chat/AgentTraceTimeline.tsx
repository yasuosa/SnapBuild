import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ClipboardList,
  Clock,
  Cpu,
  ExternalLink,
  Eye,
  FastForward,
  FileCode2,
  FolderSearch,
  ListChecks,
  Loader2,
  MessageCircleQuestion,
  Pause,
  Plug,
  Puzzle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Sparkles,
  Terminal,
  XCircle,
} from 'lucide-react';
import type {
  AgentMode,
  AgentStopReason,
  AgentTaskItem,
  ApprovalDecision,
  AskUserQuestionItem,
  GenerationRunStatus,
  GenerationStep,
  MessageAttachment,
  ModelExecutionPhase,
  QuestionResolutionStatus,
  SkillItem,
  StepMediaPreviewItem,
} from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { useStreamStore } from '../../stores/useStreamStore';
import type { LiveContinuationInfo } from '../../stores/useWorkspaceStore';
import { ImageLightboxModal } from './ImageLightboxModal';
import { QuestionAnswerDetailList, type ArchivedQuestionAnswer } from './UserQuestionCard';

interface AgentTraceTimelineProps {
  isStreaming: boolean;
  steps: GenerationStep[];
  runningCallIds?: Record<string, boolean>;
  activeSkills: string[];
  skillsCatalog: SkillItem[];
  reasoningText: string;
  stepIndex?: number;
  maxSteps?: number;
  elapsedSec?: number;
  runDurationMs?: number;
  runStatus?: GenerationRunStatus;
  stopReason?: AgentStopReason;
  liveContinuation?: LiveContinuationInfo | null;
  liveContinuationEvents?: LiveContinuationInfo[];
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  isByok?: boolean;
  versionNumber?: number;
  isNoCodeCompleted?: boolean;
  defaultCollapsed?: boolean;
  archivedTasks?: AgentTaskItem[];
  runMode?: AgentMode;
  onSelectFile?: (path: string, preferDiff?: boolean) => void;
  onRetryGenerateCode?: () => void;
  onPauseAndSave?: () => void;
}

type RenderNode =
  | { type: 'single'; step: GenerationStep }
  | { type: 'readonly_group'; id: string; steps: GenerationStep[] }
  | { type: 'continuation_divider'; info: LiveContinuationInfo };

const READ_ONLY_TOOLS = new Set(['list_files', 'read_file', 'search_files', 'read_attachment']);
const WRITE_TOOLS = new Set([
  'write_file',
  'patch_file',
  'multi_patch_file',
  'replace_lines',
  'delete_file',
  'import_attachment',
]);
const FALLBACK_TOOL_NAMES = new Set(['fallback', 'fallback_fast', 'protocol_extract']);

function formatStreamBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function isPhaseSwitchStep(step: GenerationStep): boolean {
  return step.toolName === 'model_phase_switch';
}

function isFallbackStep(step: GenerationStep): boolean {
  return !isPhaseSwitchStep(step) && (step.kind === 'fallback' || FALLBACK_TOOL_NAMES.has(step.toolName));
}

interface ParsedPhaseSwitchMeta {
  phase: ModelExecutionPhase;
  fromPhase?: ModelExecutionPhase;
  providerId?: string;
  providerName?: string;
  model?: string;
  visionProviderName?: string;
  visionModel?: string;
  thinkingProviderName?: string;
  thinkingModel?: string;
  executionProviderName?: string;
  executionModel?: string;
  imageCount?: number;
  briefPreview?: string;
  errorText?: string;
  reason?: string;
  fallback: boolean;
  durationMs: number;
}

function isModelPhase(val: unknown): val is ModelExecutionPhase {
  return (
    val === 'vision' ||
    val === 'thinking' ||
    val === 'execution' ||
    val === 'consult' ||
    val === 'critic'
  );
}

function parsePhaseSwitchMeta(step: GenerationStep): ParsedPhaseSwitchMeta {
  const args = step.argsPreview ?? {};
  const summary = step.resultSummary || '';
  const phase: ModelExecutionPhase = isModelPhase(args.phase)
    ? args.phase
    : summary.includes('视觉') && !summary.includes('移交') && !summary.includes('交由')
      ? 'vision'
      : summary.includes('会诊') && !summary.includes('交由')
        ? 'consult'
        : summary.includes('思考') && !summary.includes('交由') && !summary.includes('降级')
          ? 'thinking'
          : 'execution';
  const fromPhase = isModelPhase(args.fromPhase) ? args.fromPhase : undefined;
  const visionProviderName = getStringArg(args, ['visionProviderName']) ?? undefined;
  const visionModel = getStringArg(args, ['visionModel']) ?? undefined;
  const thinkingProviderName = getStringArg(args, ['thinkingProviderName']) ?? undefined;
  const thinkingModel = getStringArg(args, ['thinkingModel']) ?? undefined;
  const executionProviderName =
    getStringArg(args, ['executionProviderName', 'targetProviderName']) ?? undefined;
  const executionModel = getStringArg(args, ['executionModel', 'targetModel']) ?? undefined;
  const imageCount =
    typeof args.imageCount === 'number' && Number.isFinite(args.imageCount) && args.imageCount > 0
      ? Math.round(args.imageCount)
      : undefined;
  const isTargetVision = phase === 'vision';
  const isTargetThinking = phase === 'thinking' || phase === 'consult';
  const providerId =
    getStringArg(args, [
      'providerId',
      isTargetVision
        ? 'visionProviderId'
        : isTargetThinking
          ? 'thinkingProviderId'
          : 'executionProviderId',
      'targetProviderId',
    ]) ?? undefined;
  const providerName =
    getStringArg(args, [
      'providerName',
      'provider',
      isTargetVision
        ? 'visionProviderName'
        : isTargetThinking
          ? 'thinkingProviderName'
          : 'executionProviderName',
      'targetProviderName',
    ]) ?? undefined;
  const model =
    getStringArg(args, [
      'model',
      'modelName',
      isTargetVision
        ? 'visionModel'
        : isTargetThinking
          ? 'thinkingModel'
          : 'executionModel',
      'targetModel',
    ]) ?? undefined;
  const reason = getStringArg(args, ['reason']) ?? undefined;
  const briefPreview = getStringArg(args, ['briefPreview']) ?? undefined;
  const errorText = getStringArg(args, ['error']) ?? undefined;
  const fallback = Boolean(args.fallback) || summary.includes('降级');
  const rawDur =
    step.durationMs > 0
      ? step.durationMs
      : typeof args.durationMs === 'number' && Number.isFinite(args.durationMs)
        ? args.durationMs
        : 0;
  return {
    phase,
    fromPhase,
    providerId,
    providerName,
    model,
    visionProviderName,
    visionModel,
    thinkingProviderName,
    thinkingModel,
    executionProviderName,
    executionModel,
    imageCount,
    briefPreview,
    errorText,
    reason,
    fallback,
    durationMs: Math.max(0, rawDur),
  };
}

function getFallbackBadgeText(toolName: string): string {
  if (toolName === 'protocol_extract') return '兼容协议提取';
  return '降级快速模式';
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

function getStringArg(args: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

function getVerifyErrorCount(step: GenerationStep): number {
  const fromArgs = step.argsPreview?.errorCount;
  if (typeof fromArgs === 'number' && Number.isFinite(fromArgs) && fromArgs > 0) {
    return fromArgs;
  }
  const errorsArr = step.argsPreview?.errors;
  if (Array.isArray(errorsArr) && errorsArr.length > 0) {
    return errorsArr.length;
  }
  const m = /(\d+)\s*处/.exec(step.resultSummary);
  if (m?.[1]) {
    const parsed = Number(m[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 1;
}

function getApprovalDecision(step: GenerationStep): ApprovalDecision | null {
  const raw = step.argsPreview?.decision;
  if (
    raw === 'approve_once' ||
    raw === 'approve_session' ||
    raw === 'reject' ||
    raw === 'timeout' ||
    raw === 'aborted'
  ) {
    return raw;
  }
  const summary = step.resultSummary || '';
  if (summary.includes('始终允许') || summary.includes('本会话')) return 'approve_session';
  if (summary.includes('允许')) return 'approve_once';
  if (summary.includes('超时')) return 'timeout';
  if (summary.includes('中止') || summary.includes('取消')) return 'aborted';
  if (summary.includes('拒绝') || step.isError) return 'reject';
  return null;
}

function getApprovalAuditLabel(decision: ApprovalDecision | null, running: boolean): string {
  if (running) return '等待人工确认';
  switch (decision) {
    case 'approve_once':
      return '已允许一次';
    case 'approve_session':
      return '本会话信任';
    case 'reject':
      return '已拒绝';
    case 'timeout':
      return '确认超时';
    case 'aborted':
      return '已中止';
    default:
      return '已处理审批';
  }
}

interface ParsedQuestionStepMeta {
  status: QuestionResolutionStatus | 'pending' | null;
  title?: string;
  questions: AskUserQuestionItem[];
  answers: ArchivedQuestionAnswer[];
  freeformReply?: string;
}

function parseQuestionStepMeta(step: GenerationStep): ParsedQuestionStepMeta {
  const args = step.argsPreview ?? {};
  const rawStatus = args.questionStatus ?? args.status;
  let status: QuestionResolutionStatus | 'pending' | null =
    rawStatus === 'pending' ||
    rawStatus === 'answered' ||
    rawStatus === 'skipped' ||
    rawStatus === 'timeout_auto_proceed' ||
    rawStatus === 'timeout_paused' ||
    rawStatus === 'aborted'
      ? rawStatus
      : null;

  if (!status) {
    const summary = step.resultSummary || '';
    if (summary.includes('跳过')) status = 'skipped';
    else if (summary.includes('暂停')) status = 'timeout_paused';
    else if (summary.includes('超时')) status = 'timeout_auto_proceed';
    else if (summary.includes('中止') || summary.includes('取消')) status = 'aborted';
    else if (summary.includes('等待')) status = 'pending';
    else if (summary) status = 'answered';
  }

  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
  const questions = Array.isArray(args.questions)
    ? (args.questions as AskUserQuestionItem[])
    : [];
  const answers = Array.isArray(args.answers)
    ? (args.answers as ArchivedQuestionAnswer[])
    : [];
  const freeformReply =
    typeof args.freeformReply === 'string' && args.freeformReply.trim()
      ? args.freeformReply.trim()
      : undefined;

  return { status, title, questions, answers, freeformReply };
}

function getQuestionStepBadge(
  status: QuestionResolutionStatus | 'pending' | null,
  running: boolean,
  count: number,
): string {
  if (running || status === 'pending') return '等待回答';
  switch (status) {
    case 'answered':
      return count > 0 ? `已确认 ${count} 项` : '已确认细节';
    case 'skipped':
      return '已跳过提问';
    case 'timeout_auto_proceed':
      return '超时按推荐继续';
    case 'timeout_paused':
      return '超时已暂停';
    case 'aborted':
      return '已中止';
    default:
      return '需求确认';
  }
}

function extractStepMediaPreviews(step: GenerationStep): StepMediaPreviewItem[] {
  const raw = step.argsPreview?.mediaPreviews;
  if (!Array.isArray(raw)) return [];
  const out: StepMediaPreviewItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
    const url = typeof obj.url === 'string' && obj.url.trim() ? obj.url.trim() : '';
    if (!id || !url) continue;
    out.push({
      id,
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : `${id}.png`,
      url,
      mimeType: typeof obj.mimeType === 'string' ? obj.mimeType : 'image/png',
      sizeBytes: typeof obj.sizeBytes === 'number' ? obj.sizeBytes : 0,
      width: typeof obj.width === 'number' ? obj.width : null,
      height: typeof obj.height === 'number' ? obj.height : null,
      alt: typeof obj.alt === 'string' ? obj.alt : undefined,
    });
  }
  return out;
}

function formatArgsPreview(args: Record<string, unknown>): string | null {
  if (!args) return null;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    // 过滤服务端内部注入的 _model 与 mediaPreviews 元字段，避免污染工具入参 JSON 展示
    if (key === '_model' || key === 'mediaPreviews') continue;
    cleaned[key] = value;
  }
  if (Object.keys(cleaned).length === 0) return null;
  try {
    return JSON.stringify(cleaned, null, 2);
  } catch {
    return String(cleaned);
  }
}

export function AgentTraceTimeline({
  isStreaming,
  steps,
  runningCallIds,
  activeSkills,
  skillsCatalog,
  reasoningText,
  stepIndex = 0,
  maxSteps = 0,
  elapsedSec = 0,
  runDurationMs,
  runStatus,
  stopReason,
  liveContinuation,
  liveContinuationEvents,
  inputTokens = 0,
  outputTokens = 0,
  cachedInputTokens = 0,
  isByok = false,
  versionNumber,
  isNoCodeCompleted = false,
  defaultCollapsed,
  archivedTasks,
  runMode,
  onSelectFile,
  onRetryGenerateCode,
  onPauseAndSave,
}: AgentTraceTimelineProps) {
  const shouldDefaultCollapse =
    defaultCollapsed !== undefined ? defaultCollapsed : !isStreaming && steps.length > 4;
  const [collapsed, setCollapsed] = useState(shouldDefaultCollapse);
  const userToggledCollapseRef = useRef(false);

  const activeRunningCount = isStreaming ? Object.keys(runningCallIds ?? {}).length : 0;
  const activeInFlightCount = useMemo(() => {
    if (!isStreaming) return 0;
    return steps.filter(
      (s) =>
        Boolean(s.callId && runningCallIds?.[s.callId]) &&
        s.argsPreview?.streamCompleted !== true,
    ).length;
  }, [isStreaming, steps, runningCallIds]);
  const isThinkingPhase =
    isStreaming && activeInFlightCount === 0 && Boolean(reasoningText);
  const [reasoningOpen, setReasoningOpen] = useState(isThinkingPhase);
  const userToggledReasoningRef = useRef(false);
  const reasoningScrollRef = useRef<HTMLDivElement | null>(null);

  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [archivedTasksOpen, setArchivedTasksOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const { allRunMediaPreviews, mediaIndexById, lightboxImages } = useMemo(() => {
    const items: StepMediaPreviewItem[] = [];
    const indexById = new Map<string, number>();
    for (const s of steps) {
      for (const m of extractStepMediaPreviews(s)) {
        if (!indexById.has(m.id)) {
          indexById.set(m.id, items.length);
          items.push(m);
        }
      }
    }
    const attachments: MessageAttachment[] = items.map((m) => ({
      id: m.id,
      kind: 'image',
      name: m.name,
      relativePath: m.name,
      mimeType: m.mimeType || 'image/png',
      sizeBytes: m.sizeBytes ?? 0,
      width: m.width ?? null,
      height: m.height ?? null,
      contentUrl: m.url,
      assetUrl: m.url,
      createdAt: 0,
    }));
    return {
      allRunMediaPreviews: items,
      mediaIndexById: indexById,
      lightboxImages: attachments,
    };
  }, [steps]);

  // 仅在当前消息流式生成时订阅阶段接力状态，历史消息返回 null 避免无关重渲染
  const liveCurrentPhase = useStreamStore((s) => (isStreaming ? s.liveCurrentPhase : null));
  const liveCurrentModel = useStreamStore((s) => (isStreaming ? s.liveCurrentModel : null));
  const liveRouting = useStreamStore((s) => (isStreaming ? s.liveRouting : null));

  const archivedTaskStats = useMemo(() => {
    if (!archivedTasks || archivedTasks.length === 0) return null;
    const completed = archivedTasks.filter((t) => t.status === 'completed').length;
    return {
      completed,
      total: archivedTasks.length,
      allDone: completed === archivedTasks.length,
    };
  }, [archivedTasks]);

  const isPlanMode = runMode === 'plan';

  // 流式完成后若步数 > 4 且用户未手动切换折叠态，智能收拢为摘要胶囊
  useEffect(() => {
    if (userToggledCollapseRef.current) return;
    if (defaultCollapsed !== undefined) {
      setCollapsed(defaultCollapsed);
      return;
    }
    setCollapsed(!isStreaming && steps.length > 4);
  }, [isStreaming, steps.length, defaultCollapsed]);

  useEffect(() => {
    if (!userToggledReasoningRef.current) {
      setReasoningOpen(isThinkingPhase);
    }
  }, [isThinkingPhase]);

  useEffect(() => {
    if (reasoningOpen && isStreaming && reasoningScrollRef.current) {
      reasoningScrollRef.current.scrollTop = reasoningScrollRef.current.scrollHeight;
    }
  }, [reasoningText, reasoningOpen, isStreaming]);

  const skillNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const skill of skillsCatalog) {
      map.set(skill.slug, skill.name);
    }
    return map;
  }, [skillsCatalog]);

  const isStepRunning = (step: GenerationStep): boolean => {
    if (!isStreaming) return false;
    return Boolean(step.callId && runningCallIds?.[step.callId]);
  };

  // 将连续 3 步及以上已完成的无错只读探索自动聚合降噪，并按步号穿插自动续跑阶段分隔条
  const renderNodes = useMemo<RenderNode[]>(() => {
    const result: RenderNode[] = [];
    let buffer: GenerationStep[] = [];
    const sortedContinuations =
      liveContinuationEvents && liveContinuationEvents.length > 0
        ? [...liveContinuationEvents].sort((a, b) => a.continuationIndex - b.continuationIndex)
        : liveContinuation
          ? [liveContinuation]
          : [];
    let nextContIdx = 0;

    const flushBuffer = () => {
      if (buffer.length >= 3) {
        result.push({
          type: 'readonly_group',
          id: `group-${buffer[0].id}-${buffer.length}`,
          steps: buffer,
        });
      } else {
        for (const item of buffer) {
          result.push({ type: 'single', step: item });
        }
      }
      buffer = [];
    };

    const emitDueContinuations = (stepNum: number) => {
      while (
        nextContIdx < sortedContinuations.length &&
        stepNum >= sortedContinuations[nextContIdx].nextStepIndex
      ) {
        flushBuffer();
        result.push({
          type: 'continuation_divider',
          info: sortedContinuations[nextContIdx],
        });
        nextContIdx += 1;
      }
    };

    for (const step of steps) {
      emitDueContinuations(step.stepIndex);
      const running = isStreaming && Boolean(step.callId && runningCallIds?.[step.callId]);
      const canGroup =
        step.kind === 'tool_call' &&
        step.toolSource === 'builtin' &&
        READ_ONLY_TOOLS.has(step.toolName) &&
        !running &&
        !step.isError;

      if (canGroup) {
        buffer.push(step);
      } else {
        flushBuffer();
        result.push({ type: 'single', step });
      }
    }
    flushBuffer();
    while (nextContIdx < sortedContinuations.length) {
      result.push({
        type: 'continuation_divider',
        info: sortedContinuations[nextContIdx],
      });
      nextContIdx += 1;
    }
    return result;
  }, [steps, isStreaming, runningCallIds, liveContinuation, liveContinuationEvents]);

  const toggleStepDetail = (stepId: string) => {
    setExpandedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] }));
  };

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  // 计算摘要状态文案
  const summaryInfo = useMemo(() => {
    const verifySteps = steps.filter((s) => s.kind === 'verify' || s.toolName === 'verify_build');
    const lastVerify = verifySteps[verifySteps.length - 1];
    const fallbackSteps = steps.filter((s) => isFallbackStep(s));
    const lastFallback = fallbackSteps[fallbackSteps.length - 1];
    const phaseSteps = steps.filter((s) => isPhaseSwitchStep(s));
    const toolCount = steps.filter(
      (s) => !isPhaseSwitchStep(s) && !isFallbackStep(s) && s.kind !== 'approval',
    ).length;

    const phaseTooltip =
      phaseSteps.length > 0
        ? phaseSteps
            .map((ps) => {
              const meta = parsePhaseSwitchMeta(ps);
              const label = meta.model || meta.providerName || meta.providerId || '默认模型';
              const dur = formatDuration(meta.durationMs);
              const prefix = meta.fallback
                ? meta.fromPhase === 'vision'
                  ? '视觉解析降级'
                  : '降级执行'
                : meta.phase === 'vision'
                  ? '视觉解析'
                  : meta.phase === 'thinking'
                    ? '架构思考'
                    : meta.phase === 'consult'
                      ? '卡壳会诊'
                      : meta.fromPhase === 'vision'
                        ? '视觉移交'
                        : '执行写码';
              return `${prefix}：${label}${dur ? ` (${dur})` : ''}`;
            })
            .join('\n')
        : '';

    let verifyLabel = '';
    let tone: 'success' | 'warning' | 'danger' | 'neutral' = 'neutral';

    if (stopReason && stopReason !== 'completed') {
      switch (stopReason) {
        case 'awaiting_question':
          verifyLabel = '等待回答 · 已暂停';
          tone = 'warning';
          break;
        case 'max_steps':
        case 'max_duration':
          if (lastVerify?.isError) {
            verifyLabel = '阶段暂停 · 编译待修复';
            tone = 'danger';
          } else {
            verifyLabel = '阶段已完成 · 待续做';
            tone = 'warning';
          }
          break;
        case 'verify_failed':
          verifyLabel = '阶段暂停 · 编译待修复';
          tone = 'danger';
          break;
        case 'stuck_loop':
          verifyLabel = lastVerify?.isError ? '重复编译报错 · 已止损' : '停滞无推进 · 已止损';
          tone = 'warning';
          break;
        case 'quota_exhausted':
          verifyLabel = '今日额度不足 · 已保存进度';
          tone = 'warning';
          break;
        case 'server_restarted':
          verifyLabel = '服务重启中断';
          tone = 'warning';
          break;
        case 'aborted':
          verifyLabel = '已中止';
          tone = 'warning';
          break;
        case 'error':
          verifyLabel = '执行异常';
          tone = 'danger';
          break;
      }
    } else if (runStatus === 'error') {
      verifyLabel = '执行异常';
      tone = 'danger';
    } else if (runStatus === 'aborted') {
      verifyLabel = '已中止';
      tone = 'warning';
    } else if (lastFallback) {
      verifyLabel =
        lastFallback.toolName === 'protocol_extract' ? '已通过协议提取代码' : '已降级快速模式';
      tone = 'warning';
    } else if (lastVerify) {
      if (lastVerify.isError) {
        verifyLabel = `校验发现 ${getVerifyErrorCount(lastVerify)} 处错误`;
        tone = 'danger';
      } else {
        verifyLabel = '校验通过';
        tone = 'success';
      }
    } else if (versionNumber) {
      verifyLabel = `已生成 v${versionNumber}`;
      tone = 'success';
    }

    const totalMs =
      runDurationMs && runDurationMs > 0
        ? runDurationMs
        : steps.reduce((acc, s) => acc + Math.max(0, s.durationMs), 0);

    return {
      toolCount,
      verifyLabel,
      tone,
      durationText: formatDuration(totalMs),
      hasPhaseSwitch: phaseSteps.length > 0,
      phaseTooltip,
    };
  }, [steps, runStatus, stopReason, versionNumber, runDurationMs]);

  // 紧凑耗时 / Token / 缓存命中 / BYOK 性能微标与明细 tooltip
  const metricsInfo = useMemo(() => {
    const safeIn = Math.max(0, inputTokens || 0);
    const safeOut = Math.max(0, outputTokens || 0);
    const safeCached = Math.max(0, cachedInputTokens || 0);
    const totalTokens = safeIn + safeOut;
    const tokenText = totalTokens > 0 ? `${formatCompactTokens(totalTokens)} tok` : '';
    const primaryLabel = [summaryInfo.durationText, tokenText].filter(Boolean).join(' · ');

    const cacheRate =
      safeIn > 0 && safeCached > 0
        ? Math.min(100, Math.round((safeCached / safeIn) * 100))
        : 0;
    const cacheBadgeText =
      safeCached > 0
        ? cacheRate > 0
          ? `缓存 ${cacheRate}%`
          : `缓存 ${formatCompactTokens(safeCached)}`
        : '';

    const lines: string[] = [];
    if (safeIn > 0 || safeOut > 0) {
      lines.push(`输入：${safeIn.toLocaleString()} tok`);
      lines.push(`输出：${safeOut.toLocaleString()} tok`);
    }
    if (safeCached > 0) {
      lines.push(
        `缓存命中：${safeCached.toLocaleString()} tok${cacheRate > 0 ? ` (${cacheRate}%)` : ''}`,
      );
    }
    if (summaryInfo.durationText) {
      lines.push(`耗时：${summaryInfo.durationText}`);
    }
    if (isByok) {
      lines.push('密钥来源：个人自带 Key (BYOK)');
    }

    return {
      primaryLabel,
      cacheBadgeText,
      tooltip: lines.join('\n'),
    };
  }, [inputTokens, outputTokens, cachedInputTokens, isByok, summaryInfo.durationText]);

  const renderStepRow = (step: GenerationStep, nested = false) => {
    const running = isStepRunning(step);
    const expanded = Boolean(expandedSteps[step.id]);

    // 多模型阶段接力 / 卡壳会诊 / 降级分隔条（统一兼容实时 SSE 与刷新后持久化步骤）
    if (isPhaseSwitchStep(step)) {
      const meta = parsePhaseSwitchMeta(step);
      const targetModel = meta.model || meta.providerName || meta.providerId || '默认模型';
      const phaseDuration = formatDuration(meta.durationMs);

      let headline = `切换执行模型 · ${targetModel}`;
      let hintText = '';
      let containerTone =
        'border border-[var(--border-default)] bg-[var(--bg-surface)]/95 text-[var(--text-primary)]';
      let badgeTone =
        'border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
      let badgeText = '阶段切换';

      if (meta.fallback) {
        if (meta.fromPhase === 'vision') {
          headline = `视觉解析降级 → 由 ${targetModel} 纯文本继续`;
          hintText = meta.reason || '视觉组合模型调用受阻，已平滑退回下游模型继续构建';
          badgeText = '视觉解析降级';
        } else {
          headline = `已自动降级为执行模型 · ${targetModel}`;
          hintText = meta.reason || '思考阶段不可用或超时，已平滑回退至执行模型继续完成';
          badgeText = '已自动降级为执行模型';
        }
        containerTone =
          'border border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)]/55 text-[var(--status-warning)]';
        badgeTone =
          'border border-[var(--status-warning)]/35 bg-[var(--bg-surface)] text-[var(--status-warning)]';
      } else if (meta.phase === 'vision') {
        headline = `视觉解析 · ${targetModel}`;
        hintText = meta.reason || '当前模型不支持多模态，正在由视觉组合模型解析上传图片';
        containerTone =
          'border border-indigo-500/30 bg-indigo-500/10 text-indigo-400';
        badgeTone =
          'border border-indigo-500/35 bg-[var(--bg-surface)] text-indigo-500 dark:text-indigo-300';
        badgeText = '视觉解析';
      } else if (meta.fromPhase === 'vision') {
        const imgSuffix = meta.imageCount ? `（${meta.imageCount} 张图片）` : '';
        headline = `视觉解析完成${imgSuffix} → 交由 ${targetModel} 继续处理`;
        hintText = meta.reason || '已提取页面结构与视觉描述，交由下游模型继续处理';
        containerTone =
          'border border-[var(--status-success)]/30 bg-[var(--status-success-soft)]/55 text-[var(--text-primary)]';
        badgeTone =
          'border border-[var(--status-success)]/30 bg-[var(--bg-surface)] text-[var(--status-success)]';
        badgeText = '视觉移交';
      } else if (meta.phase === 'thinking') {
        headline = `架构思考 · ${targetModel}`;
        hintText = meta.reason || '思考模型正在分析需求并产出架构简报';
        containerTone =
          'border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)]/50 text-[var(--accent-focus)]';
        badgeTone =
          'border border-[var(--accent-focus)]/30 bg-[var(--bg-surface)] text-[var(--accent-focus)]';
        badgeText = '思考阶段';
      } else if (meta.phase === 'consult') {
        headline = `卡壳会诊 · ${targetModel}`;
        hintText = meta.reason || '连续构建校验失败，请思考模型诊断根因';
        containerTone =
          'border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)]/55 text-[var(--status-warning)]';
        badgeTone =
          'border border-[var(--status-warning)]/35 bg-[var(--bg-surface)] text-[var(--status-warning)]';
        badgeText = '架构会诊';
      } else if (meta.fromPhase === 'thinking') {
        headline = `思考完成 → 交由 ${targetModel} 执行`;
        hintText = meta.reason || '架构简报已移交执行模型开始编写代码';
        containerTone =
          'border border-[var(--status-success)]/30 bg-[var(--status-success-soft)]/55 text-[var(--text-primary)]';
        badgeTone =
          'border border-[var(--status-success)]/30 bg-[var(--bg-surface)] text-[var(--status-success)]';
        badgeText = '接力执行';
      } else if (meta.fromPhase === 'consult') {
        headline = `会诊完成 → 交由 ${targetModel} 继续修复`;
        hintText = meta.reason || '已注入会诊诊断建议，交回执行模型修复';
        containerTone =
          'border border-[var(--status-success)]/30 bg-[var(--status-success-soft)]/55 text-[var(--text-primary)]';
        badgeTone =
          'border border-[var(--status-success)]/30 bg-[var(--bg-surface)] text-[var(--status-success)]';
        badgeText = '继续执行';
      }

      const detailLines = [
        meta.visionModel && (meta.executionModel || meta.model)
          ? `视觉组合：${meta.visionProviderName ? `${meta.visionProviderName} (${meta.visionModel})` : meta.visionModel} → ${meta.executionProviderName ? `${meta.executionProviderName} (${meta.executionModel || meta.model})` : meta.executionModel || meta.model}`
          : meta.thinkingModel && meta.executionModel
            ? `模型接力：${meta.thinkingProviderName ? `${meta.thinkingProviderName} (${meta.thinkingModel})` : meta.thinkingModel} → ${meta.executionProviderName ? `${meta.executionProviderName} (${meta.executionModel})` : meta.executionModel}`
            : meta.providerName && meta.model
              ? `模型渠道：${meta.providerName} (${meta.model})`
              : null,
        meta.reason ? `说明：${meta.reason}` : null,
        meta.errorText ? `降级原因：${meta.errorText}` : null,
        step.resultSummary && step.resultSummary !== meta.reason ? step.resultSummary : null,
        meta.briefPreview ? `阶段简报摘要：${meta.briefPreview}` : null,
      ].filter((line): line is string => Boolean(line));
      const hasPhaseDetail = detailLines.length > 0;

      return (
        <div key={step.id} className={cn('relative my-1', nested && 'pl-3')}>
          <div
            role={hasPhaseDetail ? 'button' : undefined}
            tabIndex={hasPhaseDetail ? 0 : undefined}
            onClick={() => {
              if (hasPhaseDetail) toggleStepDetail(step.id);
            }}
            onKeyDown={(e) => {
              if (hasPhaseDetail && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                toggleStepDetail(step.id);
              }
            }}
            className={cn(
              'flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-[11.5px] transition-colors',
              containerTone,
              hasPhaseDetail && 'cursor-pointer hover:brightness-[0.98]',
            )}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                {meta.fallback ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
                ) : meta.phase === 'vision' ? (
                  <Eye className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-300" />
                ) : meta.phase === 'thinking' ? (
                  <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                ) : meta.phase === 'consult' ? (
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
                ) : (
                  <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                )}
              </span>

              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none',
                    badgeTone,
                  )}
                >
                  {badgeText}
                </span>
                <span className="truncate font-medium text-[var(--text-primary)]">{headline}</span>
                {hintText && !meta.fallback && (
                  <span className="hidden sm:inline truncate text-[10.5px] text-[var(--text-muted)]">
                    · {hintText}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {phaseDuration && (
                <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                  {phaseDuration}
                </span>
              )}
              {hasPhaseDetail && (
                <span className="text-[var(--text-muted)]">
                  {expanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </span>
              )}
            </div>
          </div>

          {expanded && hasPhaseDetail && (
            <div className="ml-6 mt-1 mb-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)] space-y-1">
              {detailLines.map((line, idx) => (
                <div key={idx} className="whitespace-pre-wrap break-words">
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }

    const isApproval = step.kind === 'approval';
    const isQuestion = !isApproval && (step.kind === 'question' || step.toolName === 'ask_user_question');
    const isVerify =
      !isApproval && !isQuestion && (step.kind === 'verify' || step.toolName === 'verify_build');
    const isFallback = !isApproval && !isQuestion && isFallbackStep(step);
    const isReadOnly =
      !isApproval &&
      !isQuestion &&
      !isFallback &&
      step.kind === 'tool_call' &&
      step.toolSource === 'builtin' &&
      READ_ONLY_TOOLS.has(step.toolName);
    const isWrite =
      !isApproval &&
      !isQuestion &&
      !isFallback &&
      step.kind === 'tool_call' &&
      step.toolSource === 'builtin' &&
      WRITE_TOOLS.has(step.toolName);
    const isSkillLoad =
      !isApproval &&
      !isQuestion &&
      !isFallback &&
      step.kind === 'tool_call' &&
      step.toolName === 'load_skill';
    const isSkillResource =
      !isApproval &&
      !isQuestion &&
      !isFallback &&
      step.kind === 'tool_call' &&
      step.toolName === 'read_skill_resource';
    const isSkillScript =
      !isApproval &&
      !isQuestion &&
      !isFallback &&
      step.kind === 'tool_call' &&
      step.toolName === 'run_skill_script';
    const isTaskUpdate =
      !isApproval &&
      !isQuestion &&
      !isFallback &&
      step.kind === 'tool_call' &&
      step.toolName === 'update_task_list';
    const isSubmitPlan =
      !isApproval &&
      !isQuestion &&
      !isFallback &&
      step.kind === 'tool_call' &&
      step.toolName === 'submit_plan';
    const isMcpTool = !isApproval && !isQuestion && !isFallback && step.toolSource === 'mcp';
    const isPluginTool = !isApproval && !isQuestion && !isFallback && step.toolSource === 'plugin';

    const questionMeta = isQuestion ? parseQuestionStepMeta(step) : null;
    const questionCount = questionMeta
      ? Math.max(questionMeta.answers.length, questionMeta.questions.length)
      : 0;
    const argsJson = isQuestion ? null : formatArgsPreview(step.argsPreview);
    const hasQuestionDetails = Boolean(
      questionMeta &&
        (questionMeta.questions.length > 0 ||
          questionMeta.answers.length > 0 ||
          questionMeta.freeformReply ||
          step.resultSummary),
    );
    const stepMediaPreviews = extractStepMediaPreviews(step);
    const hasDetails = isQuestion
      ? hasQuestionDetails
      : Boolean(argsJson || step.resultSummary || stepMediaPreviews.length > 0);
    const durationLabel = !running ? formatDuration(step.durationMs) : '';

    // 工具参数实时流式传输状态（如模型正在逐行输出 write_file 代码内容）
    const isArgStreaming = running && step.argsPreview?.streaming === true;
    const isArgStreamCompleted = isArgStreaming && step.argsPreview?.streamCompleted === true;
    const streamLines =
      typeof step.argsPreview?.streamLines === 'number' ? step.argsPreview.streamLines : 0;
    const streamBytes =
      typeof step.argsPreview?.streamBytes === 'number' ? step.argsPreview.streamBytes : 0;
    const liveProgressLabel = !running
      ? ''
      : isArgStreamCompleted
        ? streamLines > 0
          ? `待落盘 · ${streamLines} 行`
          : '已生成待执行'
        : isArgStreaming
          ? streamLines > 0
            ? `写入中 · ${streamLines} 行`
            : streamBytes > 0
              ? `生成中 · ${formatStreamBytes(streamBytes)}`
              : '准备中…'
          : '执行中…';

    // 提取展示用目标参数
    const filePath = isWrite
      ? getStringArg(step.argsPreview, ['target_path', 'path', 'filePath', 'file', 'attachment_path'])
      : null;
    const readTarget = isReadOnly
      ? getStringArg(step.argsPreview, ['path', 'query', 'pattern', 'dir', 'directory', 'glob'])
      : null;
    const loadedSlug =
      isSkillLoad || isSkillResource || isSkillScript
        ? getStringArg(step.argsPreview, ['slug', 'skill', 'skillSlug', 'name'])
        : null;
    const loadedSkillLabel = loadedSlug ? skillNameMap.get(loadedSlug) ?? loadedSlug : null;
    const skillSubPath = isSkillResource
      ? getStringArg(step.argsPreview, ['path', 'resource', 'file'])
      : isSkillScript
        ? getStringArg(step.argsPreview, ['script', 'path', 'file'])
        : null;
    const planTitleArg = isSubmitPlan ? getStringArg(step.argsPreview, ['title']) : null;

    const approvalDecision = isApproval ? getApprovalDecision(step) : null;
    const approvalApproved =
      approvalDecision === 'approve_once' || approvalDecision === 'approve_session';
    const approvalTimedOutOrAborted =
      approvalDecision === 'timeout' || approvalDecision === 'aborted';

    // 动词标签与样式（区分 builtin / skill / mcp / plugin 四类来源）
    let verbLabel = step.toolName;
    let verbClass =
      'border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]';

    if (step.toolName === 'list_files') {
      verbLabel = 'List';
      verbClass = 'bg-[var(--bg-subtle)] text-[var(--text-muted)]';
    } else if (step.toolName === 'read_file') {
      verbLabel = 'Read';
      verbClass = 'bg-[var(--bg-subtle)] text-[var(--text-muted)]';
    } else if (step.toolName === 'search_files') {
      verbLabel = 'Search';
      verbClass = 'bg-[var(--bg-subtle)] text-[var(--text-muted)]';
    } else if (step.toolName === 'read_attachment') {
      verbLabel = '附件';
      verbClass = 'bg-[var(--bg-subtle)] text-[var(--text-muted)]';
    } else if (step.toolName === 'import_attachment') {
      verbLabel = '导入附件';
      verbClass =
        'border border-[var(--border-default)] bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]';
    } else if (step.toolName === 'write_file') {
      verbLabel = 'Write';
      verbClass =
        'border border-[var(--border-default)] bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]';
    } else if (step.toolName === 'patch_file') {
      verbLabel = 'Patch';
      verbClass = 'bg-[var(--accent-soft)] font-semibold text-[var(--accent-focus)]';
    } else if (step.toolName === 'delete_file') {
      verbLabel = 'Delete';
      verbClass = 'bg-[var(--status-danger-soft)] font-semibold text-[var(--status-danger)]';
    } else if (isTaskUpdate) {
      verbLabel = '更新任务清单';
      verbClass =
        'border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]';
    } else if (isSubmitPlan) {
      verbLabel = '提交执行计划';
      verbClass =
        'border border-[var(--status-success)]/35 bg-[var(--status-success-soft)] font-medium text-[var(--status-success)]';
    } else if (isSkillLoad) {
      verbLabel = 'Skill';
      verbClass =
        'border border-[var(--border-default)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]';
    } else if (isSkillResource) {
      verbLabel = 'Skill 资源';
      verbClass =
        'border border-[var(--border-default)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]';
    } else if (isSkillScript) {
      verbLabel = 'Skill 脚本';
      verbClass =
        'border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] font-medium text-[var(--status-warning)]';
    } else if (isMcpTool) {
      verbLabel = 'MCP';
      verbClass =
        'border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]';
    } else if (isPluginTool) {
      verbLabel = '插件';
      verbClass =
        'border border-[var(--border-strong)] bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]';
    } else if (step.toolSource === 'skill') {
      verbLabel = 'Skill';
      verbClass =
        'border border-[var(--border-default)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)]';
    }

    // 导轨节点圆点/图标
    const renderRailDot = () => {
      if (isApproval) {
        if (running) {
          return <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />;
        }
        if (approvalApproved) {
          return <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />;
        }
        if (approvalTimedOutOrAborted) {
          return <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
        }
        return <ShieldX className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />;
      }
      if (isQuestion) {
        if (running || questionMeta?.status === 'pending') {
          return (
            <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          );
        }
        if (questionMeta?.status === 'answered') {
          return (
            <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
          );
        }
        if (
          questionMeta?.status === 'timeout_paused' ||
          questionMeta?.status === 'timeout_auto_proceed' ||
          questionMeta?.status === 'skipped'
        ) {
          return (
            <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
          );
        }
        return <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
      }
      if (running) {
        if (isArgStreamCompleted) {
          return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)] opacity-75" />;
        }
        return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />;
      }
      if (isVerify) {
        return step.isError ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
        );
      }
      if (isFallback) {
        return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />;
      }
      if (step.isError) {
        return <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />;
      }
      if (isSkillScript) {
        return <Terminal className="h-3 w-3 shrink-0 text-[var(--status-warning)]" />;
      }
      if (isTaskUpdate) {
        return <ListChecks className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />;
      }
      if (isSubmitPlan) {
        return <ClipboardList className="h-3 w-3 shrink-0 text-[var(--status-success)]" />;
      }
      if (isSkillResource) {
        return <FileCode2 className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />;
      }
      if (isSkillLoad || step.toolSource === 'skill') {
        return <Sparkles className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />;
      }
      if (isMcpTool) {
        return <Plug className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />;
      }
      if (isPluginTool) {
        return <Puzzle className="h-3 w-3 shrink-0 text-[var(--text-primary)]" />;
      }
      return (
        <span
          className={cn(
            'h-1.5 w-1.5 shrink-0 rounded-full',
            isWrite ? 'bg-[var(--text-primary)]' : 'bg-[var(--border-strong)]',
          )}
        />
      );
    };

    const approvalSourceTag =
      step.toolSource === 'mcp'
        ? 'MCP'
        : step.toolSource === 'skill'
          ? 'Skill'
          : step.toolSource === 'plugin'
            ? '插件'
            : null;

    return (
      <div key={step.id} className={cn('relative', nested && 'pl-3')}>
        <div
          role={hasDetails ? 'button' : undefined}
          tabIndex={hasDetails ? 0 : undefined}
          onClick={() => {
            if (hasDetails) toggleStepDetail(step.id);
          }}
          onKeyDown={(e) => {
            if (hasDetails && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              toggleStepDetail(step.id);
            }
          }}
          className={cn(
            'group flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11.5px] transition-colors',
            hasDetails && 'cursor-pointer hover:bg-[var(--bg-hover)]/75',
            isApproval &&
              (running
                ? 'border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)]/50'
                : approvalApproved
                  ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70'
                  : approvalTimedOutOrAborted
                    ? 'border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55'
                    : 'border border-[var(--status-danger)]/25 bg-[var(--status-danger-soft)]/50'),
            isQuestion &&
              (running || questionMeta?.status === 'pending'
                ? 'border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)]/45'
                : questionMeta?.status === 'answered'
                  ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75'
                  : questionMeta?.status === 'timeout_paused'
                    ? 'border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)]/45'
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55'),
            isVerify &&
              !running &&
              (step.isError
                ? 'border border-[var(--status-danger)]/25 bg-[var(--status-danger-soft)]/70'
                : 'border border-[var(--status-success)]/25 bg-[var(--status-success-soft)]/70'),
            isFallback &&
              'border border-[var(--status-warning)]/25 bg-[var(--status-warning-soft)]/70',
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
              {renderRailDot()}
            </span>

            {isApproval ? (
              <span className="flex min-w-0 items-center gap-1.5 truncate text-[11.5px]">
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none',
                    running
                      ? 'bg-[var(--status-warning-soft)] text-[var(--status-warning)] border border-[var(--status-warning)]/35'
                      : approvalApproved
                        ? 'bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[var(--status-success)]/25'
                        : approvalTimedOutOrAborted
                          ? 'bg-[var(--bg-subtle)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                          : 'bg-[var(--status-danger-soft)] text-[var(--status-danger)] border border-[var(--status-danger)]/25',
                  )}
                >
                  {getApprovalAuditLabel(approvalDecision, running)}
                </span>
                {approvalSourceTag && (
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center rounded px-1 py-0.5 text-[9.5px] font-medium leading-none',
                      step.toolSource === 'mcp'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                    )}
                  >
                    {approvalSourceTag}
                  </span>
                )}
                <span className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                  {step.toolName}
                </span>
              </span>
            ) : isQuestion ? (
              <span className="flex min-w-0 items-center gap-1.5 truncate text-[11.5px]">
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none',
                    running || questionMeta?.status === 'pending'
                      ? 'border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                      : questionMeta?.status === 'answered'
                        ? 'border border-[var(--status-success)]/25 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                        : questionMeta?.status === 'timeout_paused' ||
                            questionMeta?.status === 'timeout_auto_proceed' ||
                            questionMeta?.status === 'skipped'
                          ? 'border border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                  )}
                >
                  {getQuestionStepBadge(questionMeta?.status ?? null, running, questionCount)}
                </span>
                <span className="truncate text-[11px] text-[var(--text-secondary)]">
                  {step.resultSummary
                    ? step.resultSummary.split('\n')[0]
                    : questionMeta?.title || '确认需求细节'}
                </span>
              </span>
            ) : isVerify ? (
              <span
                className={cn(
                  'truncate font-mono text-[11.5px] font-medium',
                  running
                    ? 'text-[var(--text-primary)]'
                    : step.isError
                      ? 'text-[var(--status-danger)]'
                      : 'text-[var(--status-success)]',
                )}
              >
                {running
                  ? 'Verify Build · 正在校验代码与依赖…'
                  : step.isError
                    ? `Verify Build ✗ · ${getVerifyErrorCount(step)} 处错误`
                    : 'Verify Build ✓'}
              </span>
            ) : isFallback ? (
              <span className="flex min-w-0 items-center gap-1.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                <span className="inline-flex shrink-0 items-center rounded-full border border-[var(--status-warning)]/35 bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--status-warning)]">
                  {getFallbackBadgeText(step.toolName)}
                </span>
                {step.resultSummary && (
                  <span className="truncate text-[11px] text-[var(--text-secondary)]">
                    {step.resultSummary.split('\n')[0]}
                  </span>
                )}
              </span>
            ) : (
              <>
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center rounded px-1.5 py-0.5 font-mono text-[10px] leading-none',
                    verbClass,
                  )}
                >
                  {verbLabel}
                </span>

                {isWrite && filePath ? (
                  <span className="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectFile?.(filePath, step.toolName === 'patch_file' && !isStreaming);
                      }}
                      title={`在右侧查看 ${filePath}`}
                      className="truncate font-mono text-[11.5px] text-[var(--text-primary)] underline-offset-2 hover:text-[var(--accent-focus)] hover:underline cursor-pointer"
                    >
                      {filePath}
                    </button>
                    <ExternalLink className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
                  </span>
                ) : isWrite && running ? (
                  <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                    正在规划目标文件路径…
                  </span>
                ) : isSkillResource || isSkillScript ? (
                  <span className="flex min-w-0 items-baseline gap-1.5 truncate">
                    {loadedSlug && (
                      <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                        /{loadedSlug}
                      </span>
                    )}
                    <span className="truncate font-mono text-[11.5px] text-[var(--text-primary)]">
                      {skillSubPath ?? step.toolName}
                    </span>
                  </span>
                ) : isSkillLoad && loadedSkillLabel ? (
                  <span className="flex min-w-0 items-baseline gap-1.5 truncate">
                    <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                      {loadedSkillLabel}
                    </span>
                    {loadedSlug && loadedSlug !== loadedSkillLabel && (
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                        /{loadedSlug}
                      </span>
                    )}
                  </span>
                ) : isSubmitPlan ? (
                  <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                    {planTitleArg ?? (step.resultSummary ? step.resultSummary.split('\n')[0] : '只读执行计划')}
                  </span>
                ) : isTaskUpdate ? (
                  <span className="truncate text-[11px] text-[var(--text-secondary)]">
                    {step.resultSummary ? step.resultSummary.split('\n')[0] : '同步当前任务进度'}
                  </span>
                ) : isMcpTool || isPluginTool ? (
                  <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                    {step.toolName}
                  </span>
                ) : (
                  <span className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                    {readTarget ?? (step.resultSummary ? step.resultSummary.split('\n')[0] : '工作区')}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {liveProgressLabel && (
              <span
                className={cn(
                  'font-mono tabular-nums text-[10px]',
                  isArgStreamCompleted
                    ? 'text-[var(--status-success)]'
                    : 'text-[var(--accent-focus)]',
                )}
              >
                {liveProgressLabel}
              </span>
            )}
            {durationLabel && (
              <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                {durationLabel}
              </span>
            )}
            {hasDetails && (
              <span className="text-[var(--text-muted)]">
                {expanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </span>
            )}
          </div>
        </div>

        {/* 生图/图库/素材工具返回的图片缩略图直展，无需展开详情即可看到成图并点击放大 */}
        {stepMediaPreviews.length > 0 && (
          <div className="ml-6 mt-1.5 mb-1 flex flex-wrap items-center gap-2">
            {stepMediaPreviews.map((media) => {
              const globalIdx = mediaIndexById.get(media.id) ?? 0;
              const dimsText =
                media.width && media.height ? `${media.width}×${media.height}` : null;
              return (
                <button
                  key={media.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightboxIndex(globalIdx);
                  }}
                  title={`点击查看大图：${media.name}${dimsText ? ` (${dimsText})` : ''}`}
                  className="group/thumb relative h-16 w-24 shrink-0 overflow-hidden rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-xs hover:border-[var(--accent-focus)]/60 transition-all cursor-pointer"
                >
                  <img
                    src={media.url}
                    alt={media.alt || media.name}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-200 group-hover/thumb:scale-105"
                  />
                  {media.alt && (
                    <span className="pointer-events-none absolute top-1 left-1 max-w-[82%] truncate rounded bg-black/65 px-1 py-0.5 text-[9px] font-medium leading-none text-white/95 backdrop-blur-[2px]">
                      {media.alt}
                    </span>
                  )}
                  {dimsText && (
                    <span className="pointer-events-none absolute right-1 bottom-1 rounded bg-black/65 px-1 py-0.5 font-mono tabular-nums text-[9px] leading-none text-white/95 backdrop-blur-[2px]">
                      {dimsText}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* 单步入参 / 出参详情面板（提问步骤展示结构化问答明细） */}
        {expanded && hasDetails && (
          isQuestion && questionMeta ? (
            <div className="ml-6 mt-1 mb-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <QuestionAnswerDetailList
                questions={questionMeta.questions}
                answers={questionMeta.answers}
                freeformReply={questionMeta.freeformReply}
                summary={step.resultSummary}
              />
            </div>
          ) : (
            <div className="ml-6 mt-1 mb-1.5 space-y-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px] leading-[1.5]">
              {argsJson && (
                <div>
                  <div className="mb-1 text-[10px] font-sans font-medium uppercase tracking-wider text-[var(--text-muted)]">
                    入参
                  </div>
                  <pre className="max-h-32 overflow-auto rounded bg-[var(--bg-canvas)] px-2 py-1.5 text-[10.5px] text-[var(--text-secondary)] whitespace-pre-wrap break-all">
                    {argsJson}
                  </pre>
                </div>
              )}
              {step.resultSummary && (
                <div>
                  <div className="mb-1 text-[10px] font-sans font-medium uppercase tracking-wider text-[var(--text-muted)]">
                    {step.isError ? '错误与输出' : '执行结果'}
                  </div>
                  <div
                    className={cn(
                      'max-h-40 overflow-y-auto rounded px-2 py-1.5 text-[11px] whitespace-pre-wrap break-words',
                      step.isError
                        ? 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                    )}
                  >
                    {step.resultSummary}
                  </div>
                </div>
              )}
            </div>
          )
        )}
      </div>
    );
  };

  // 完成后自动折叠为一行摘要胶囊
  if (collapsed && !isStreaming) {
    return (
      <div className="mb-2.5 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
        <button
          type="button"
          onClick={() => {
            userToggledCollapseRef.current = true;
            setCollapsed(false);
          }}
          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] hover:bg-[var(--bg-hover)]/70 transition-colors cursor-pointer"
        >
          <div className="flex min-w-0 items-center gap-2">
            {summaryInfo.tone === 'success' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
            ) : summaryInfo.tone === 'danger' ? (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
            ) : summaryInfo.tone === 'warning' ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
            ) : (
              <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            )}

            <span className="truncate font-medium text-[var(--text-primary)]">
              {isPlanMode ? '规划模式' : 'Agent 模式'} · 完成{' '}
              <span className="font-mono tabular-nums">{summaryInfo.toolCount}</span> 步
              {isPlanMode ? '分析' : '工具调用'}
              {summaryInfo.verifyLabel && (
                <span
                  className={cn(
                    stopReason && stopReason !== 'completed'
                      ? summaryInfo.tone === 'danger'
                        ? 'text-[var(--status-danger)]'
                        : 'text-[var(--status-warning)]'
                      : '',
                  )}
                >
                  {' '}
                  · {summaryInfo.verifyLabel}
                </span>
              )}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {archivedTaskStats && (
              <span
                title={`本轮任务清单：已完成 ${archivedTaskStats.completed}/${archivedTaskStats.total} 项`}
                className={cn(
                  'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none',
                  archivedTaskStats.allDone
                    ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]',
                )}
              >
                <ListChecks className="h-2.5 w-2.5" />
                <span>
                  {archivedTaskStats.completed}/{archivedTaskStats.total}
                </span>
              </span>
            )}
            {summaryInfo.hasPhaseSwitch && (
              <span
                title={summaryInfo.phaseTooltip || '本次运行启用了思考/执行双模型接力'}
                className="hidden md:inline-flex items-center gap-1 rounded border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)]/70 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-focus)]"
              >
                <ArrowRightLeft className="h-2.5 w-2.5" />
                <span>双模型</span>
              </span>
            )}
            {activeSkills.length > 0 && (
              <span className="hidden lg:inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                ✦ {activeSkills.length} Skill
              </span>
            )}
            {isByok && (
              <span
                title="本次生成使用个人自带 Key，不消耗站点额度"
                className="inline-flex items-center rounded border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono text-[9.5px] font-medium leading-none text-[var(--status-success)]"
              >
                BYOK
              </span>
            )}
            {metricsInfo.primaryLabel && (
              <span
                title={metricsInfo.tooltip || undefined}
                className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]"
              >
                {metricsInfo.primaryLabel}
              </span>
            )}
            {metricsInfo.cacheBadgeText && (
              <span
                title={metricsInfo.tooltip || undefined}
                className="inline-flex items-center rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none text-[var(--status-success)]"
              >
                {metricsInfo.cacheBadgeText}
              </span>
            )}
            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          </div>
        </button>

        {allRunMediaPreviews.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 px-3 py-2">
            {allRunMediaPreviews.slice(0, 4).map((media) => {
              const globalIdx = mediaIndexById.get(media.id) ?? 0;
              const dimsText =
                media.width && media.height ? `${media.width}×${media.height}` : null;
              return (
                <button
                  key={media.id}
                  type="button"
                  onClick={() => setLightboxIndex(globalIdx)}
                  title={`点击查看大图：${media.name}${dimsText ? ` (${dimsText})` : ''}`}
                  className="group/thumb relative h-12 w-18 shrink-0 overflow-hidden rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] hover:border-[var(--accent-focus)]/60 transition-all cursor-pointer"
                >
                  <img
                    src={media.url}
                    alt={media.alt || media.name}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-200 group-hover/thumb:scale-105"
                  />
                </button>
              );
            })}
            {allRunMediaPreviews.length > 4 && (
              <button
                type="button"
                onClick={() => setLightboxIndex(4)}
                className="flex h-12 min-w-10 items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono tabular-nums text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                +{allRunMediaPreviews.length - 4}
              </button>
            )}
          </div>
        )}

        <ImageLightboxModal
          images={lightboxImages}
          activeIndex={lightboxIndex}
          onChangeIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      </div>
    );
  }

  return (
    <div className="mb-2.5 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
      {/* 顶栏状态条 */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-[11.5px]">
          {isStreaming ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />
          ) : summaryInfo.tone === 'success' ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
          ) : summaryInfo.tone === 'danger' ? (
            <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
          ) : summaryInfo.tone === 'warning' ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
          ) : (
            <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}

          <span className="truncate font-medium text-[var(--text-primary)]">
            {isStreaming
              ? liveCurrentPhase === 'thinking'
                ? `架构思考中${liveCurrentModel ? ` · ${liveCurrentModel}` : ''}…`
                : liveCurrentPhase === 'consult'
                  ? `卡壳会诊中${liveCurrentModel ? ` · ${liveCurrentModel}` : ''}…`
                  : liveCurrentPhase === 'critic'
                    ? `双视口视觉自审中${liveCurrentModel ? ` · ${liveCurrentModel}` : ''}…`
                    : liveContinuation
                    ? `第 ${liveContinuation.continuationIndex + 1} 阶段自动续跑中 · 第 ${Math.max(stepIndex, liveContinuation.nextStepIndex)}/${liveContinuation.maxTotalSteps || maxSteps} 轮`
                    : stepIndex > 0 && maxSteps > 0
                      ? `${isPlanMode ? '只读规划中' : 'Agent 执行中'} · 第 ${stepIndex}/${maxSteps} 轮`
                      : isPlanMode
                        ? '正在只读分析项目并制定执行计划…'
                        : 'Agent 正在规划与调用工具…'
              : `${isPlanMode ? '规划轨迹' : 'Agent 轨迹'} · ${summaryInfo.toolCount} 步${isPlanMode ? '分析' : '调用'}${
                  summaryInfo.verifyLabel ? ` · ${summaryInfo.verifyLabel}` : ''
                }`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isStreaming && liveRouting?.dualAgentEnabled && liveCurrentModel && liveCurrentPhase === 'execution' && (
            <span
              title={`当前执行模型：${liveCurrentModel}`}
              className="hidden sm:inline-flex max-w-[130px] items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]"
            >
              <Cpu className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{liveCurrentModel}</span>
            </span>
          )}
          {isStreaming && liveContinuation && onPauseAndSave && (
            <button
              type="button"
              onClick={onPauseAndSave}
              title="暂停自动续跑并保留当前阶段进度"
              className="inline-flex h-5.5 items-center gap-1 rounded border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)]/70 px-1.5 text-[10.5px] font-medium text-[var(--status-warning)] hover:bg-[var(--status-warning-soft)] transition-colors cursor-pointer"
            >
              <Pause className="h-2.5 w-2.5" />
              <span>暂停并保存</span>
            </button>
          )}
          {isStreaming && elapsedSec > 0 && (
            <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
              {elapsedSec}s
            </span>
          )}
          {!isStreaming && isByok && (
            <span
              title="本次生成使用个人自带 Key，不消耗站点额度"
              className="inline-flex items-center rounded border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono text-[9.5px] font-medium leading-none text-[var(--status-success)]"
            >
              BYOK
            </span>
          )}
          {!isStreaming && metricsInfo.primaryLabel && (
            <span
              title={metricsInfo.tooltip || undefined}
              className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]"
            >
              {metricsInfo.primaryLabel}
            </span>
          )}
          {!isStreaming && metricsInfo.cacheBadgeText && (
            <span
              title={metricsInfo.tooltip || undefined}
              className="inline-flex items-center rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-medium leading-none text-[var(--status-success)]"
            >
              {metricsInfo.cacheBadgeText}
            </span>
          )}
          {!isStreaming && steps.length > 0 && (
            <button
              type="button"
              onClick={() => {
                userToggledCollapseRef.current = true;
                setCollapsed(true);
              }}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <span>收起</span>
              <ChevronDown className="h-3 w-3 rotate-180" />
            </button>
          )}
        </div>
      </div>

      {/* 已归档任务完成摘要条（存在 completedTasksByRunId 时展示） */}
      {!isStreaming && archivedTasks && archivedTasks.length > 0 && archivedTaskStats && (
        <div className="border-b border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/45">
          <button
            type="button"
            onClick={() => setArchivedTasksOpen((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11px] hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--text-secondary)]">
              <ListChecks
                className={cn(
                  'h-3.5 w-3.5 shrink-0',
                  archivedTaskStats.allDone
                    ? 'text-[var(--status-success)]'
                    : 'text-[var(--accent-focus)]',
                )}
              />
              <span className="truncate">
                任务清单归档 · 已完成 {archivedTaskStats.completed}/{archivedTaskStats.total} 项
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="h-1 w-12 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <span
                  style={{
                    width: `${Math.round((archivedTaskStats.completed / archivedTaskStats.total) * 100)}%`,
                  }}
                  className={cn(
                    'block h-full rounded-full transition-all',
                    archivedTaskStats.allDone
                      ? 'bg-[var(--status-success)]'
                      : 'bg-[var(--accent-focus)]',
                  )}
                />
              </span>
              {archivedTasksOpen ? (
                <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-3 w-3 text-[var(--text-muted)]" />
              )}
            </span>
          </button>

          {archivedTasksOpen && (
            <div className="space-y-1 border-t border-[var(--border-subtle)]/60 px-3 py-2">
              {archivedTasks.map((task) => (
                <div
                  key={task.id}
                  className="flex items-start gap-2 text-[11.5px] leading-snug"
                >
                  {task.status === 'completed' ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                  ) : task.status === 'in_progress' ? (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  ) : (
                    <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )}
                  <span
                    className={cn(
                      'min-w-0 flex-1 break-words',
                      task.status === 'completed'
                        ? 'text-[var(--text-muted)] line-through decoration-[var(--border-strong)]'
                        : 'text-[var(--text-secondary)]',
                    )}
                  >
                    {task.title}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 顶部激活技能微标行 */}
      {activeSkills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/40 px-3 py-1.5">
          <span className="text-[10.5px] text-[var(--text-muted)]">已激活技能</span>
          {activeSkills.map((slug) => (
            <span
              key={slug}
              title={`/${slug}`}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]"
            >
              <span className="text-[var(--text-primary)]">✦</span>
              <span>{skillNameMap.get(slug) ?? slug}</span>
            </span>
          ))}
        </div>
      )}

      {/* 垂直 1px 导轨时间线主体 */}
      <div className="relative px-2.5 py-2">
        {/* 左侧连续 1px 导轨线 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-3 left-[21px] top-3 w-px bg-[var(--border-subtle)]"
        />

        <div className="relative space-y-1">
          {/* 思考过程节点 */}
          {reasoningText && (
            <div>
              <button
                type="button"
                onClick={() => {
                  userToggledReasoningRef.current = true;
                  setReasoningOpen((prev) => !prev);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11.5px] hover:bg-[var(--bg-hover)]/75 transition-colors cursor-pointer"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--bg-canvas)]">
                    <Brain className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  </span>
                  <span className="font-medium text-[var(--text-secondary)]">
                    {isThinkingPhase ? '正在深度思考与规划…' : '模型思考过程'}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                  <span>{reasoningText.length.toLocaleString()} 字</span>
                  {reasoningOpen ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </div>
              </button>

              {reasoningOpen && (
                <div
                  ref={reasoningScrollRef}
                  className="ml-6 mt-1 mb-1.5 max-h-36 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-2 text-[11.5px] leading-[1.55] text-[var(--text-muted)] whitespace-pre-wrap break-words"
                >
                  {reasoningText}
                </div>
              )}
            </div>
          )}

          {/* 工具调用与预检节点 */}
          {renderNodes.map((node) => {
            if (node.type === 'continuation_divider') {
              const { info } = node;
              const tokenText =
                info.usedTokens > 0 ? `（已耗 ${formatCompactTokens(info.usedTokens)} tok）` : '';
              const dividerLabel =
                info.totalTaskCount > 0
                  ? `第 ${info.continuationIndex} 阶段已完成 ${info.completedTaskCount}/${info.totalTaskCount} 项任务，正在自动续跑收尾${tokenText}`
                  : info.reason === 'verify_failed'
                    ? `第 ${info.continuationIndex} 阶段检测到 ${info.verifyErrorCount || 1} 处编译错误，正在自动续跑修复${tokenText}`
                    : `第 ${info.continuationIndex} 阶段已完成，正在自动续跑收尾${tokenText}`;
              return (
                <div
                  key={`continuation-${info.continuationIndex}`}
                  className="my-1.5 flex items-center gap-2 rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)]/55 px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]"
                >
                  <FastForward className="h-3 w-3 shrink-0" />
                  <span className="min-w-0 flex-1 break-words font-medium">{dividerLabel}</span>
                </div>
              );
            }
            if (node.type === 'single') {
              return renderStepRow(node.step, false);
            }

            const groupExpanded = Boolean(expandedGroups[node.id]);
            const groupMs = node.steps.reduce((acc, s) => acc + Math.max(0, s.durationMs), 0);
            const groupDuration = formatDuration(groupMs);

            return (
              <div key={node.id}>
                <button
                  type="button"
                  onClick={() => toggleGroup(node.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11.5px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]/75 hover:text-[var(--text-secondary)] transition-colors cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--bg-canvas)]">
                      <FolderSearch className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    </span>
                    <span className="truncate">
                      已探索{' '}
                      <span className="font-mono tabular-nums font-medium text-[var(--text-secondary)]">
                        {node.steps.length}
                      </span>{' '}
                      次文件与代码检索
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {groupDuration && (
                      <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                        {groupDuration}
                      </span>
                    )}
                    {groupExpanded ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </div>
                </button>

                {groupExpanded && (
                  <div className="mt-0.5 space-y-0.5 border-l border-[var(--border-subtle)] ml-4">
                    {node.steps.map((subStep) => renderStepRow(subStep, true))}
                  </div>
                )}
              </div>
            );
          })}

          {/* 当前轮次实时等待行：当没有正在流式吐字的工具时（含已收完前面文件、正等待模型生成下一个并行文件），始终提示当前动作 */}
          {isStreaming && activeInFlightCount === 0 && (
            <div className="flex items-center gap-2 px-2 py-1 text-[11.5px] text-[var(--text-muted)]">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
              </span>
              <span className="truncate">
                {liveCurrentPhase === 'thinking'
                  ? `思考模型（${liveCurrentModel || liveRouting?.thinking?.model || '思考模型'}）正在分析项目并输出架构简报…`
                  : liveCurrentPhase === 'consult'
                    ? `思考模型（${liveCurrentModel || liveRouting?.thinking?.model || '思考模型'}）正在会诊定位根因…`
                    : liveCurrentPhase === 'critic'
                      ? `双视口真机渲染与视觉验收模型（${liveCurrentModel || 'Render Critic'}）正在评审桌面与移动画面…`
                      : activeRunningCount > 0
                      ? `第 ${stepIndex || 1} 轮 · 已生成 ${activeRunningCount} 个文件，模型正在继续编写下一个文件…`
                      : stepIndex > 1
                        ? `第 ${stepIndex} 轮 · 模型正在构思并生成下一组代码与操作…`
                        : steps.length > 0
                          ? '正在整理工具结果并规划下一步…'
                          : reasoningText
                            ? '模型正在深度思考，即将开始调用工具…'
                            : '正在分析项目上下文并规划操作步骤…'}
              </span>
            </div>
          )}

          {/* 0 代码完成时的快捷重试按钮 */}
          {isNoCodeCompleted && onRetryGenerateCode && (
            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--status-warning)]">
              <span>本次回复未产生代码文件变更</span>
              <button
                type="button"
                onClick={onRetryGenerateCode}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-[var(--status-warning)]/40 bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--status-warning)] hover:opacity-90 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                <span>立即生成代码</span>
              </button>
            </div>
          )}
        </div>
      </div>

      <ImageLightboxModal
        images={lightboxImages}
        activeIndex={lightboxIndex}
        onChangeIndex={setLightboxIndex}
        onClose={() => setLightboxIndex(null)}
      />
    </div>
  );
}
