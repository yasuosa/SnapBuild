import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  getDefaultEntryFile,
  type AgentMode,
  type AgentPlanSummary,
  type AgentRunCheckpoint,
  type AgentRunCheckpointSummary,
  type AgentStopReason,
  type AgentTaskItem,
  type BackendStack,
  type ContinueRunRequest,
  type FrontendStack,
  type GenerateRequest,
  type GenerateSSEEvent,
  type GenerationRunStatus,
  type Session,
  type TokenUsage,
  type Version,
  type VersionFile,
  type VisualInspectAnchor,
} from '@snapbuild/shared';
import { approvalCoordinator } from '../agent/approvalCoordinator.js';
import {
  readScriptCodePreview,
  validateSkillScriptArgs,
} from '../agent/skillScriptRunner.js';
import {
  AGENT_TOOLS,
  PLAN_MODE_READONLY_TOOLS,
  executeAgentTool,
  getPlanModeTools,
  getToolSource,
  sanitizeArgsPreview,
  type AgentToolExecutionResult,
} from '../agent/tools.js';
import {
  ToolCallStreamTracker,
  type StreamedFileRecord,
} from '../agent/toolCallStreamTracker.js';
import { VirtualWorkspace } from '../agent/virtualWorkspace.js';
import {
  MAX_CONTINUATION_DEPTH,
  createAiVersionAtomic,
  createGenerationMessagesAtomic,
  createGenerationStep,
  getGenerationRun,
  getGenerationRunCheckpoint,
  getSession,
  getSessionContextSummary,
  getVersion,
  getVersionFiles,
  listMessages,
  serializeCheckpointBounded,
  toCheckpointSummary,
  updateGenerationRun,
  updateMessageStatus,
  type UserRecord,
} from '../db/repositories.js';
import type {
  LLMAgentMessage,
  LLMAttachmentImage,
  LLMAttachmentTextFile,
  LLMGenerateRequest,
  LLMSessionImageAsset,
  LLMToolCall,
  LLMToolDefinition,
} from '../llm/plugin.js';
import {
  buildAgentInitialMessages,
  buildAgentSystemPrompt,
  buildLLMMessages,
  buildPlanSystemPrompt,
  buildSystemPrompt,
} from '../llm/prompts.js';
import { ProviderRequestError } from '../llm/providers/streamHelpers.js';
import type { ResolvedProviderRuntime } from '../llm/registry.js';
import {
  mcpManager,
  needsMcpToolApproval,
  type AgentMcpToolRoute,
} from '../mcp/mcpManager.js';
import {
  pluginWorkerRunner,
  type AgentPluginToolRoute,
} from '../plugins/pluginWorkerRunner.js';
import { sanitizeFilePath } from '../security/pathSanitizer.js';
import { sessionLock } from '../security/sessionLock.js';
import { AppError } from '../utils/httpError.js';
import {
  MAX_ACTIVE_RUNS_PER_OWNER,
  activeRunRegistry,
} from './activeRunRegistry.js';
import {
  collectSessionAttachmentContext,
  resolveAndValidateGenerationAttachments,
} from './attachmentService.js';
import { assertSafeByokUrls, resolveRuntimeProviderForOwner } from './byokService.js';
import {
  AUTO_COMPACT_MESSAGE_THRESHOLD,
  AUTO_COMPACT_USAGE_PERCENT_THRESHOLD,
  COMPACT_SYSTEM_PREFIX,
  compactSessionContext,
  computeSessionContextStatus,
} from './contextCompactionService.js';
import { ProtocolStreamParser } from './protocolParser.js';
import {
  assertAndReserveDailyQuota,
  checkMidRunTokenBudget,
  recordRunTokenUsage,
  releaseReservedRunQuota,
} from './quotaService.js';
import { siteConfigService } from './siteConfigService.js';
import { MAX_EXPLICIT_SKILLS, resolveSkillsForGeneration } from './skillService.js';
import { verifyBuild } from './verifyBuild.js';

const MAX_TOOL_CALLS_PER_STEP = 8;
const CONTEXT_FOLD_TOKEN_THRESHOLD = 80_000;
const CONTINUATION_CONTEXT_FOLD_TOKEN_THRESHOLD = 65_000;
const TOOL_OUTPUT_COMPRESS_THRESHOLD = 1200;
const AGENT_SOFT_TOKEN_BUDGET = 120_000;
const STAGE_WRAPUP_REMAINING_SEC = 45;
const AUTO_CONTINUE_MIN_REMAINING_SEC = 20;
const MAX_EXTERNAL_AGENT_TOOLS = 40;

// 严格限定的无副作用只读内置工具集合，允许同一 Agent 步内相邻调用通过 Promise.all 并行执行
const READ_ONLY_TOOLS = new Set([
  'list_files',
  'read_file',
  'search_files',
  'load_skill',
  'read_skill_resource',
  'read_attachment',
]);

/**
 * 合并内置工具与动态外部工具（MCP / 插件）：保留全部内置工具，按 name 去重防止覆盖，
 * 并限制外部工具最多 40 个，同时同步过滤路由表与提示词外部工具列表。
 */
export function mergeAgentTurnTools(
  builtinTools: LLMToolDefinition[],
  mcpTools: LLMToolDefinition[],
  mcpRouteMap: Map<string, AgentMcpToolRoute>,
  pluginTools: LLMToolDefinition[],
  pluginRouteMap: Map<string, AgentPluginToolRoute>,
): {
  activeTurnTools: LLMToolDefinition[];
  externalToolsForPrompt: Array<{
    name: string;
    source: 'mcp' | 'plugin';
    description: string;
  }>;
  activeMcpRouteMap: Map<string, AgentMcpToolRoute>;
  activePluginRouteMap: Map<string, AgentPluginToolRoute>;
} {
  const activeTurnTools: LLMToolDefinition[] = [...builtinTools];
  const seenNames = new Set<string>(builtinTools.map((t) => t.name));
  const externalToolsForPrompt: Array<{
    name: string;
    source: 'mcp' | 'plugin';
    description: string;
  }> = [];
  const activeMcpRouteMap = new Map<string, AgentMcpToolRoute>();
  const activePluginRouteMap = new Map<string, AgentPluginToolRoute>();

  let externalAdded = 0;
  let duplicateSkipped = 0;
  let truncatedCount = 0;

  const appendExternal = (source: 'mcp' | 'plugin', defs: LLMToolDefinition[]) => {
    // 按名称字典序注入，确保多轮发送给 LLM 的 tools 定义顺序 100% 确定性以命中前缀缓存
    const sortedDefs = [...defs].sort((a, b) => a.name.localeCompare(b.name));
    for (const def of sortedDefs) {
      if (seenNames.has(def.name)) {
        duplicateSkipped += 1;
        continue;
      }
      if (externalAdded >= MAX_EXTERNAL_AGENT_TOOLS) {
        truncatedCount += 1;
        continue;
      }
      seenNames.add(def.name);
      activeTurnTools.push(def);
      externalToolsForPrompt.push({
        name: def.name,
        source,
        description: def.description,
      });
      if (source === 'mcp') {
        const route = mcpRouteMap.get(def.name);
        if (route) {
          activeMcpRouteMap.set(def.name, route);
        }
      } else {
        const route = pluginRouteMap.get(def.name);
        if (route) {
          activePluginRouteMap.set(def.name, route);
        }
      }
      externalAdded += 1;
    }
  };

  appendExternal('mcp', mcpTools);
  appendExternal('plugin', pluginTools);

  if (duplicateSkipped > 0) {
    console.warn(
      `[agent] 动态外部工具注入发现 ${duplicateSkipped} 个重名工具（与内置或已注入工具冲突），已自动去重跳过`,
    );
  }
  if (truncatedCount > 0) {
    console.warn(
      `[agent] 动态外部工具总数超出上限（上限 ${MAX_EXTERNAL_AGENT_TOOLS} 个），已保留全部 ${builtinTools.length} 个内置工具及前 ${externalAdded} 个外部工具，截断 ${truncatedCount} 个超出工具`,
    );
  }

  return {
    activeTurnTools,
    externalToolsForPrompt,
    activeMcpRouteMap,
    activePluginRouteMap,
  };
}

export interface PreparedGenerationContext {
  runId: string;
  session: Session;
  ownerId: string;
  currentUser: UserRecord | null;
  parentRunId: string | null;
  initialContinuationDepth: number;
  originalPromptForCheckpoint: string;
  displayUserPrompt?: string;
  runtime: ResolvedProviderRuntime;
  providerId: string;
  model: string;
  isByok: boolean;
  quotaYmd: string;
  clientIpHash?: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  mode: AgentMode;
  skillSlugs: string[];
  enabledMcpSlugs?: string[];
  attachmentIds: string[];
  attachmentImages: LLMAttachmentImage[];
  sessionImageAssets: LLMSessionImageAsset[];
  attachmentTextFiles: LLMAttachmentTextFile[];
  baseVersion: Version | null;
  baseFiles: VersionFile[];
  inspectAnchors: VisualInspectAnchor[];
  mentionedFiles: string[];
  approvedPlanText?: string;
  abortController: AbortController;
  request: GenerateRequest;
}

function computeWorkspaceHash(fileMap: Map<string, string>): string {
  const hash = crypto.createHash('sha256');
  const sortedPaths = Array.from(fileMap.keys()).sort((a, b) => a.localeCompare(b));
  for (const filePath of sortedPaths) {
    hash.update(filePath);
    hash.update('\0');
    hash.update(fileMap.get(filePath) ?? '');
    hash.update('\0');
  }
  return hash.digest('hex');
}

function computeVerifyErrorHash(errors: string[]): string | null {
  const normalized = errors
    .slice(0, 8)
    .map((e) => e.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort()
    .join('\n');
  if (!normalized) {
    return null;
  }
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

/**
 * 追踪 Agent 多步执行期间的任务清单、构建校验状态、工作区哈希变化与打转指纹，
 * 驱动事中节奏纠偏、恶性打转熔断、同 Run 有界自动续跑与结构化断点保存。
 */
class ProgressTracker {
  latestTasks: AgentTaskItem[] = [];
  lastVerifyOk: boolean | null = null;
  lastVerifyErrors: string[] = [];
  lastWorkspaceHash: string;
  noProgressSteps = 0;
  lastVerifyErrorHash: string | null = null;
  sameVerifyErrorStreak = 0;
  stuckNudgeInjected = false;
  stuckNudgeSource: 'verify' | 'no_progress' | null = null;

  private lastCompletedTaskCount = 0;
  private stageStartWorkspaceHash: string;
  private stageStartCompletedTaskCount = 0;
  private stageVerifyImproved = false;
  private prevVerifyErrorCount: number | null = null;

  constructor(initialFileMap: Map<string, string>) {
    this.lastWorkspaceHash = computeWorkspaceHash(initialFileMap);
    this.stageStartWorkspaceHash = this.lastWorkspaceHash;
  }

  updateTasks(tasks: AgentTaskItem[]): void {
    this.latestTasks = tasks.map((t) => ({
      id: String(t.id),
      title: String(t.title),
      status: t.status,
    }));
  }

  recordVerifyResult(ok: boolean, errors: string[]): { hitSameErrorFingerprint: boolean } {
    this.lastVerifyOk = ok;
    this.lastVerifyErrors = errors
      .map((e) => String(e).trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 8);

    if (ok) {
      if (this.prevVerifyErrorCount !== null && this.prevVerifyErrorCount > 0) {
        this.stageVerifyImproved = true;
      }
      this.prevVerifyErrorCount = 0;
      this.lastVerifyErrorHash = null;
      this.sameVerifyErrorStreak = 0;
      return { hitSameErrorFingerprint: false };
    }

    const errHash = computeVerifyErrorHash(
      this.lastVerifyErrors.length > 0 ? this.lastVerifyErrors : ['verify_failed_empty'],
    );
    let hitSameErrorFingerprint = false;
    if (errHash && errHash === this.lastVerifyErrorHash) {
      this.sameVerifyErrorStreak += 1;
      hitSameErrorFingerprint = this.sameVerifyErrorStreak >= 2;
    } else {
      this.lastVerifyErrorHash = errHash;
      this.sameVerifyErrorStreak = errHash ? 1 : 0;
    }

    if (
      this.prevVerifyErrorCount !== null &&
      this.lastVerifyErrors.length < this.prevVerifyErrorCount
    ) {
      this.stageVerifyImproved = true;
    }
    this.prevVerifyErrorCount = this.lastVerifyErrors.length;
    return { hitSameErrorFingerprint };
  }

  getCompletedTasks(): AgentTaskItem[] {
    return this.latestTasks.filter((t) => t.status === 'completed');
  }

  getRemainingTasks(): AgentTaskItem[] {
    return this.latestTasks.filter((t) => t.status !== 'completed');
  }

  hasUnfinishedTasks(): boolean {
    return this.latestTasks.some((t) => t.status === 'pending' || t.status === 'in_progress');
  }

  recordStepEnd(currentFileMap: Map<string, string>): {
    madeProgress: boolean;
    workspaceChanged: boolean;
    completedTaskCount: number;
  } {
    const nextHash = computeWorkspaceHash(currentFileMap);
    const workspaceChanged = nextHash !== this.lastWorkspaceHash;
    const completedTaskCount = this.getCompletedTasks().length;
    const taskProgressed = completedTaskCount > this.lastCompletedTaskCount;

    this.lastWorkspaceHash = nextHash;
    this.lastCompletedTaskCount = completedTaskCount;

    const madeProgress = workspaceChanged || taskProgressed;
    if (madeProgress) {
      this.noProgressSteps = 0;
    } else {
      this.noProgressSteps += 1;
    }

    return { madeProgress, workspaceChanged, completedTaskCount };
  }

  hasPositiveProgressInStage(currentFileMap: Map<string, string>): boolean {
    const currentHash = computeWorkspaceHash(currentFileMap);
    return (
      currentHash !== this.stageStartWorkspaceHash ||
      this.getCompletedTasks().length > this.stageStartCompletedTaskCount ||
      this.stageVerifyImproved
    );
  }

  markNewStage(currentFileMap: Map<string, string>): void {
    this.stageStartWorkspaceHash = computeWorkspaceHash(currentFileMap);
    this.stageStartCompletedTaskCount = this.getCompletedTasks().length;
    this.stageVerifyImproved = false;
  }
}

function buildContinuePromptFromCheckpoint(
  checkpoint: AgentRunCheckpoint,
  userHint: string,
): string {
  const nextDepth = checkpoint.continuationDepth + 1;
  const sections: string[] = [
    `【断点续做任务（第 ${nextDepth}/${MAX_CONTINUATION_DEPTH} 次续做）】`,
    '请基于当前工作区已有代码继续完成未收尾部分，不要重写已经完成且正常工作的模块。',
  ];

  const promptSummary = checkpoint.originalPrompt.trim().slice(0, 800);
  if (promptSummary) {
    sections.push('', `【原始核心需求摘要】\n${promptSummary}`);
  }

  if (checkpoint.changedFiles.length > 0) {
    sections.push(
      '',
      `【当前工作区已变更文件（共 ${checkpoint.changedFiles.length} 个）】\n${checkpoint.changedFiles
        .slice(0, 20)
        .map((p) => `- ${p}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.completedTasks.length > 0) {
    sections.push(
      '',
      `【已完成任务（请勿重复实现）】\n${checkpoint.completedTasks
        .slice(0, 12)
        .map((t) => `- [x] ${t.title}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.remainingTasks.length > 0) {
    sections.push(
      '',
      `【剩余未完成任务（请优先逐项完成）】\n${checkpoint.remainingTasks
        .slice(0, 12)
        .map((t) => `- [${t.status}] ${t.title}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.lastVerifyOk === false && checkpoint.lastVerifyErrors.length > 0) {
    sections.push(
      '',
      `【末次 verify_build 编译报错清单（请优先修复）】\n${checkpoint.lastVerifyErrors
        .slice(0, 8)
        .map((err, idx) => `${idx + 1}. ${err}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.stuckHint) {
    sections.push(
      '',
      `【上次运行止损诊断（请更换策略规避）】\n${checkpoint.stuckHint}`,
    );
  }

  if (userHint) {
    sections.push('', `【用户补充指示】\n${userHint}`);
  }

  sections.push(
    '',
    '请先按需核对当前工作区关键文件，然后直接续写剩余功能与修复报错，调用 update_task_list 同步最新任务进度，并在完成后运行 verify_build 确认编译无错。',
  );

  return sections.join('\n');
}

function sanitizeSourceLoc(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 260);
  if (!trimmed) return null;
  const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(trimmed);
  const rawPath = match ? match[1] : trimmed;
  const line = match ? Number(match[2]) : null;
  try {
    const safePath = sanitizeFilePath(rawPath);
    return line && Number.isFinite(line) && line > 0 ? `${safePath}:${line}` : safePath;
  } catch {
    return null;
  }
}

function sanitizeInspectAnchors(raw: VisualInspectAnchor[] | undefined): VisualInspectAnchor[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: VisualInspectAnchor[] = [];
  for (const item of raw) {
    if (out.length >= 3) break;
    if (!item || typeof item !== 'object') continue;
    const tagName =
      String(item.tagName ?? 'element')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 32) || 'element';
    const id = String(item.id ?? `anchor_${out.length + 1}`).slice(0, 48);
    const sourceLoc = sanitizeSourceLoc(item.sourceLoc);
    const textPreview =
      typeof item.textPreview === 'string'
        ? item.textPreview.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
        : undefined;
    const selectorHint =
      typeof item.selectorHint === 'string'
        ? item.selectorHint.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160)
        : undefined;
    const classPreview =
      typeof item.classPreview === 'string'
        ? item.classPreview.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
        : undefined;
    out.push({
      id,
      tagName,
      sourceLoc,
      ...(textPreview ? { textPreview } : {}),
      ...(selectorHint ? { selectorHint } : {}),
      ...(classPreview ? { classPreview } : {}),
    });
  }
  return out;
}

function sanitizeMentionedFiles(raw: string[] | undefined): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= 10) break;
    if (typeof item !== 'string') continue;
    try {
      const safe = sanitizeFilePath(item.trim());
      if (!seen.has(safe)) {
        seen.add(safe);
        out.push(safe);
      }
    } catch {
      // 忽略非法路径穿越或越界文件名
    }
  }
  return out;
}

function serializePlanComment(plan: AgentPlanSummary): string {
  // 转义 < 与 >，防止计划文本包含 "-->" 时提前截断 HTML 注释导致持久化计划解析失败
  const escapedJson = JSON.stringify(plan).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<!-- SNAPBUILD_PLAN_JSON:${escapedJson} -->`;
}

function buildFallbackPlanFromText(
  prompt: string,
  text: string,
  baseFiles: Array<{ path: string }>,
  defaultEntry: string,
): AgentPlanSummary {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const bulletSteps = lines
    .filter((l) => /^(\d+[.、)]|[-*•])\s+/.test(l))
    .map((l) => l.replace(/^(\d+[.、)]|[-*•])\s+/, '').trim().slice(0, 200))
    .slice(0, 8);
  const goalLine =
    lines.find((l) => !/^(\d+[.、)]|[-*•#])/.test(l))?.slice(0, 320) ||
    `围绕「${prompt.slice(0, 120)}」完成分步设计与代码实现`;

  const files =
    baseFiles.length > 0
      ? baseFiles.slice(0, 6).map((f) => ({
          path: f.path,
          action: 'modify' as const,
          description: '按本轮需求调整结构与交互实现',
        }))
      : [
          {
            path: defaultEntry,
            action: 'create' as const,
            description: '构建核心页面布局与主交互逻辑',
          },
        ];

  return {
    title: prompt.trim().slice(0, 36) || '实现执行计划',
    goal: goalLine,
    files,
    steps:
      bulletSteps.length > 0
        ? bulletSteps
        : ['梳理页面结构与核心数据模型', '拆分并实现前端组件与交互状态', '执行服务端编译预检并交付预览'],
  };
}

function buildAutoSessionTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^(请帮我|帮我|请|做一个|创建一个|生成一个|设计一个|开发一个|写一个)/, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!cleaned) {
    return '新建应用项目';
  }
  return cleaned.length > 24 ? `${cleaned.slice(0, 24)}...` : cleaned;
}

function resolveEntryFile(
  candidateFromArtifact: string | null,
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  baseVersion: Version | null,
  mergedFiles: Array<{ path: string; content: string }>,
): string {
  const pathSet = new Set(mergedFiles.map((f) => f.path));

  if (candidateFromArtifact) {
    try {
      const clean = sanitizeFilePath(candidateFromArtifact);
      if (pathSet.has(clean)) {
        return clean;
      }
    } catch {
      // 忽略模型返回的非法 entry 路径，回退至默认入口
    }
  }

  const stackDefault = getDefaultEntryFile(frontendStack, backendStack);
  if (pathSet.has(stackDefault)) {
    return stackDefault;
  }

  if (baseVersion && pathSet.has(baseVersion.entryFile)) {
    return baseVersion.entryFile;
  }

  const preferred = mergedFiles.find((f) =>
    /(?:^|\/)(?:App\.(?:tsx|jsx|ts|js|vue)|index\.html)$/i.test(f.path),
  );
  return preferred ? preferred.path : mergedFiles[0].path;
}

function isToolCallingUnsupportedError(err: unknown): boolean {
  if (!(err instanceof ProviderRequestError)) {
    return false;
  }
  if (err.status !== 400 && err.status !== 422) {
    return false;
  }
  return /(tool|function|tool_choice|function_call|not\s+support|unsupported)/i.test(err.message);
}

function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount += 1;
    }
  }
  const otherCount = text.length - cjkCount;
  return Math.ceil(cjkCount / 1.4 + otherCount / 3.5);
}

function estimateAgentContextTokens(
  systemPrompt: string,
  messages: LLMAgentMessage[],
  toolCount: number,
): number {
  let total = estimateTextTokens(systemPrompt) + toolCount * 140;
  for (const msg of messages) {
    total += estimateTextTokens(msg.content) + 12;
    if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      total += msg.images.length * 1000;
    } else if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      for (const tc of msg.toolCalls) {
        total += estimateTextTokens(tc.rawArguments ?? JSON.stringify(tc.arguments ?? {})) + 24;
      }
    }
  }
  return total;
}

/**
 * 仅在累计上下文超过 80k Token 阈值时执行一次安全折叠，保留前 2 轮与最近 4 轮完整，
 * 仅折叠中间旧轮次中超过阈值的工具输出，避免日常多步任务原地改写早期消息击穿 Prompt Cache。
 */
function foldMiddleToolOutputsInPlace(messages: LLMAgentMessage[]): boolean {
  const turns: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'tool' && turns.length > 0) {
      turns[turns.length - 1].end = i;
    } else {
      turns.push({ start: i, end: i });
    }
  }

  let headKeep = 2;
  let tailKeep = 4;
  if (turns.length <= headKeep + tailKeep) {
    if (turns.length <= 3) {
      return false;
    }
    headKeep = 1;
    tailKeep = 2;
  }

  const foldStartTurn = headKeep;
  const foldEndTurn = turns.length - tailKeep;
  let changed = false;

  for (let t = foldStartTurn; t < foldEndTurn; t++) {
    const { start, end } = turns[t];
    for (let i = start; i <= end; i++) {
      const msg = messages[i];
      if (msg.role !== 'tool' || msg.content.length <= TOOL_OUTPUT_COMPRESS_THRESHOLD) {
        continue;
      }
      const head = msg.content.slice(0, 600);
      messages[i] = {
        ...msg,
        content: `${head}\n...[上下文超出 80k Token 阈值，已安全折叠该中间轮次工具输出（原长 ${msg.content.length} 字符）；如需完整内容请重新调用 read_file]...`,
      };
      changed = true;
    }
  }

  return changed;
}

function addTokenUsage(target: TokenUsage, incoming: TokenUsage | null): boolean {
  if (!incoming) return false;
  let updated = false;
  if (typeof incoming.inputTokens === 'number') {
    target.inputTokens = (target.inputTokens ?? 0) + incoming.inputTokens;
    updated = true;
  }
  if (typeof incoming.outputTokens === 'number') {
    target.outputTokens = (target.outputTokens ?? 0) + incoming.outputTokens;
    updated = true;
  }
  if (typeof incoming.cachedInputTokens === 'number') {
    target.cachedInputTokens = (target.cachedInputTokens ?? 0) + incoming.cachedInputTokens;
    updated = true;
  }
  if (typeof incoming.cacheCreationTokens === 'number') {
    target.cacheCreationTokens = (target.cacheCreationTokens ?? 0) + incoming.cacheCreationTokens;
    updated = true;
  }
  return updated;
}

/**
 * 流打开前的同步预检、BYOK 解析、配额预扣与会话加锁，保证参数/鉴权/配额/并发冲突直接返回标准 HTTP JSON 错误。
 */
export function prepareGeneration(
  db: DatabaseSync,
  sessionId: string,
  request: GenerateRequest,
  ownerId?: string,
  currentUser?: UserRecord | null,
  clientIpHash?: string,
): PreparedGenerationContext {
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  const session = getSession(db, sessionId, ownerId, strictOwner);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
  }

  const effectiveOwnerId = ownerId || session.ownerId || 'anon:local';
  const requestedProviderId = request.providerId?.trim() || session.providerId || undefined;
  const { providerId, runtime, isByok } = resolveRuntimeProviderForOwner(
    db,
    effectiveOwnerId,
    requestedProviderId,
  );

  if (!runtime.isConfigured) {
    throw new AppError(
      400,
      'PROVIDER_NOT_CONFIGURED',
      `当前模型提供方「${runtime.plugin.meta.name}」尚未完成配置，请先在右上角模型设置中填写 API Key`,
    );
  }

  // 仅当会话显式绑定且与本次选中的插件一致时才继承会话级 modelName，防止跨插件误带旧模型名
  const sessionScopedModel =
    session.providerId && session.providerId === providerId ? session.modelName : null;
  const model = request.model?.trim() || sessionScopedModel || runtime.model;
  const frontendStack = request.frontendStack ?? session.frontendStack;
  const backendStack = request.backendStack ?? session.backendStack;
  const mode: AgentMode =
    request.mode === 'fast' ? 'fast' : request.mode === 'plan' ? 'plan' : 'agent';
  const inspectAnchors = sanitizeInspectAnchors(request.inspectAnchors);
  const mentionedFiles = sanitizeMentionedFiles(request.mentionedFiles);
  const approvedPlanText =
    typeof request.approvedPlanText === 'string' && request.approvedPlanText.trim()
      ? request.approvedPlanText.trim().slice(0, 4000)
      : undefined;
  const skillSlugs = Array.isArray(request.skillSlugs)
    ? Array.from(
        new Set(request.skillSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
      ).slice(0, MAX_EXPLICIT_SKILLS)
    : [];
  const enabledMcpSlugs = Array.isArray(request.enabledMcpSlugs)
    ? Array.from(
        new Set(request.enabledMcpSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
      )
    : undefined;

  const baseVersionId =
    request.baseVersionId !== undefined ? request.baseVersionId : session.activeVersionId;

  let baseVersion: Version | null = null;
  let baseFiles: VersionFile[] = [];
  if (baseVersionId) {
    baseVersion = getVersion(db, sessionId, baseVersionId);
    if (!baseVersion) {
      throw new AppError(404, 'BASE_VERSION_NOT_FOUND', '指定的基准版本不存在');
    }
    baseFiles = getVersionFiles(db, baseVersion.id);
  }

  const resolvedAttachments = resolveAndValidateGenerationAttachments(
    db,
    request.attachmentIds,
    ownerId,
    sessionId,
  );
  const sessionAttachmentCtx = collectSessionAttachmentContext(db, sessionId, resolvedAttachments);

  // 先检查并发上限与会话锁，确认可进入执行后再原子预扣每日配额，避免冲突请求误扣次数
  if (activeRunRegistry.countActiveRunsForOwner(effectiveOwnerId) >= MAX_ACTIVE_RUNS_PER_OWNER) {
    throw new AppError(
      429,
      'TOO_MANY_ACTIVE_RUNS',
      `当前已有 ${MAX_ACTIVE_RUNS_PER_OWNER} 个正在运行的后台生成任务，请等待任一任务完成或手动取消后再发起新任务`,
    );
  }

  const abortController = sessionLock.acquire(sessionId);
  if (!abortController) {
    throw new AppError(409, 'SESSION_BUSY', '当前会话已有正在进行的生成任务，请稍候或先中止');
  }

  let quotaYmd: string;
  try {
    const reserved = assertAndReserveDailyQuota(db, effectiveOwnerId, {
      isByok,
      user: currentUser ?? null,
      clientIpHash,
    });
    quotaYmd = reserved.quotaYmd;
  } catch (err) {
    sessionLock.release(sessionId, abortController);
    throw err;
  }

  return {
    runId: crypto.randomUUID(),
    session,
    ownerId: effectiveOwnerId,
    currentUser: currentUser ?? null,
    parentRunId: null,
    initialContinuationDepth: 0,
    originalPromptForCheckpoint: request.prompt,
    runtime,
    providerId,
    model,
    isByok,
    quotaYmd,
    clientIpHash,
    frontendStack,
    backendStack,
    mode,
    skillSlugs,
    enabledMcpSlugs,
    attachmentIds: resolvedAttachments.attachmentIds,
    attachmentImages: sessionAttachmentCtx.visionImages,
    sessionImageAssets: sessionAttachmentCtx.imageAssets,
    attachmentTextFiles: sessionAttachmentCtx.textFiles,
    baseVersion,
    baseFiles,
    inspectAnchors,
    mentionedFiles,
    approvedPlanText,
    abortController,
    request,
  };
}

/**
 * 校验并准备一次基于服务端持久化 checkpoint_json 的手动断点续做任务：
 * 严禁信任客户端传入的断点状态，强制从 SQLite 读取 prevRun 断点并锁定基准版本，
 * 复用 prepareGeneration 的 BYOK 解析、并发锁与日配额预扣流程。
 */
export function prepareContinueGeneration(
  db: DatabaseSync,
  sessionId: string,
  prevRunId: string,
  req: ContinueRunRequest = {},
  ownerId?: string,
  currentUser?: UserRecord | null,
  clientIpHash?: string,
): PreparedGenerationContext {
  const strictOwner = siteConfigService.getConfig(db).requireLogin;
  const session = getSession(db, sessionId, ownerId, strictOwner);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', '会话不存在');
  }

  const prevRun = getGenerationRun(db, prevRunId);
  if (!prevRun || prevRun.sessionId !== sessionId) {
    throw new AppError(404, 'RUN_NOT_FOUND', '指定的运行记录不存在或不属于当前会话');
  }
  if (prevRun.status === 'running') {
    throw new AppError(409, 'RUN_STILL_RUNNING', '该运行任务仍在执行中，请待结束后再续做');
  }

  const checkpoint = getGenerationRunCheckpoint(db, prevRunId);
  if (!checkpoint || prevRun.stopReason === 'completed' || prevRun.mode === 'plan') {
    throw new AppError(400, 'RUN_NOT_CONTINUABLE', '该运行记录不支持断点续做或已正常完成');
  }
  if (checkpoint.continuationDepth >= MAX_CONTINUATION_DEPTH) {
    throw new AppError(
      400,
      'MAX_CONTINUATION_DEPTH_EXCEEDED',
      `已达到断点续做最大深度上限（${MAX_CONTINUATION_DEPTH} 次），建议拆分为新的具体需求继续迭代`,
    );
  }

  const lockedBaseVersionId = prevRun.resultVersionId ?? prevRun.baseVersionId ?? null;
  const userHint = typeof req.userHint === 'string' ? req.userHint.trim().slice(0, 2000) : '';
  const continuePrompt = buildContinuePromptFromCheckpoint(checkpoint, userHint);
  const displayUserPrompt = userHint
    ? `继续完成剩余任务（补充：${userHint}）`
    : '继续完成剩余任务';

  const prepared = prepareGeneration(
    db,
    sessionId,
    {
      prompt: continuePrompt,
      baseVersionId: lockedBaseVersionId,
      mode: 'agent',
      skillSlugs: prevRun.activeSkills.slice(0, MAX_EXPLICIT_SKILLS),
    },
    ownerId,
    currentUser,
    clientIpHash,
  );

  return {
    ...prepared,
    parentRunId: prevRunId,
    initialContinuationDepth: checkpoint.continuationDepth + 1,
    originalPromptForCheckpoint: checkpoint.originalPrompt || continuePrompt,
    displayUserPrompt,
  };
}

/**
 * 执行完整流式生成主链路（Agent Harness 1.0 多步工具链 + M1 快速流式模式 + 四层降级兜底），
 * 无论成功、失败或客户端断连中止，均确保更新 generation_runs、释放会话互斥锁且不落盘脏版本。
 */
export async function executeGenerationStream(
  db: DatabaseSync,
  prepared: PreparedGenerationContext,
  emit: (event: GenerateSSEEvent) => Promise<void> | void,
): Promise<void> {
  const {
    runId,
    session,
    ownerId,
    currentUser,
    parentRunId,
    initialContinuationDepth,
    originalPromptForCheckpoint,
    displayUserPrompt,
    runtime,
    providerId,
    model,
    isByok,
    quotaYmd,
    clientIpHash,
    frontendStack,
    backendStack,
    mode: requestedMode,
    skillSlugs,
    enabledMcpSlugs,
    attachmentIds,
    attachmentImages,
    sessionImageAssets,
    attachmentTextFiles,
    baseVersion,
    baseFiles,
    inspectAnchors,
    mentionedFiles,
    approvedPlanText,
    abortController,
    request,
  } = prepared;

  const siteConfig = siteConfigService.getConfig(db);
  const maxAgentSteps = siteConfig.maxAgentSteps;
  const maxTotalAgentSteps = Math.max(maxAgentSteps, siteConfig.maxTotalAgentSteps);
  const maxAgentDurationSec = siteConfig.maxAgentDurationSec;
  const maxAgentDurationMs = maxAgentDurationSec * 1000;
  // 游客试跑强制禁止同 Run 自动续跑，防止匿名配额被长任务放大
  const effectiveMaxAutoContinuations =
    !currentUser && siteConfig.requireLogin ? 0 : siteConfig.maxAutoContinuations;

  const attachmentsPayload =
    attachmentImages.length > 0 || sessionImageAssets.length > 0 || attachmentTextFiles.length > 0
      ? {
          images: attachmentImages,
          imageAssets: sessionImageAssets,
          textFiles: attachmentTextFiles,
        }
      : undefined;

  const runStartTime = Date.now();
  let runCreated = false;
  let assistantMessageId = '';
  let finalStatus: Exclude<GenerationRunStatus, 'running'> = 'error';
  let finalizeAbortedContinuationHook: (() => Promise<boolean>) | null = null;

  const mergedUsage: TokenUsage = {};
  let hasUsage = false;
  let totalSteps = 0;
  let totalToolCalls = 0;
  let continuationCount = 0;
  let activeMode: AgentMode = requestedMode;
  const usedSkills = new Set<string>();
  const activeState: {
    explanationSegments: string[];
    currentStepProse: string;
    parser: ProtocolStreamParser | null;
  } = {
    explanationSegments: [],
    currentStepProse: '',
    parser: null,
  };

  const appendExplanationSegment = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed) {
      activeState.explanationSegments.push(trimmed);
    }
  };

  const getAccumulatedExplanation = (): string => {
    const parts = [...activeState.explanationSegments];
    const trailing = activeState.currentStepProse.trim();
    if (trailing) {
      parts.push(trailing);
    }
    return parts.join('\n\n');
  };

  const finalizeRunRecord = (
    status: Exclude<GenerationRunStatus, 'running'>,
    extra: {
      resultVersionId?: string | null;
      stopReason?: AgentStopReason;
      continuationCount?: number;
      checkpointJson?: string | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    } = {},
  ): number => {
    finalStatus = status;
    const durationMs = Date.now() - runStartTime;
    if (runCreated) {
      updateGenerationRun(db, runId, {
        mode: activeMode,
        activeSkills: Array.from(usedSkills),
        status,
        ...(extra.resultVersionId !== undefined ? { resultVersionId: extra.resultVersionId } : {}),
        stepCount: totalSteps,
        toolCallCount: totalToolCalls,
        inputTokens: mergedUsage.inputTokens ?? 0,
        outputTokens: mergedUsage.outputTokens ?? 0,
        cachedInputTokens: mergedUsage.cachedInputTokens ?? 0,
        isByok,
        durationMs,
        ...(extra.stopReason !== undefined ? { stopReason: extra.stopReason } : {}),
        continuationCount: extra.continuationCount ?? continuationCount,
        ...(extra.checkpointJson !== undefined ? { checkpointJson: extra.checkpointJson } : {}),
        ...(extra.errorCode !== undefined ? { errorCode: extra.errorCode } : {}),
        ...(extra.errorMessage !== undefined ? { errorMessage: extra.errorMessage } : {}),
        finishedAt: Date.now(),
      });
    }
    return durationMs;
  };

  const emitAbortedEvent = async () => {
    try {
      await emit({
        event: 'error',
        data: {
          code: 'ABORTED',
          message: '已取消本次生成任务',
          recoverable: true,
        },
      });
    } catch {
      // 忽略订阅流关闭导致的推送异常
    }
  };

  try {
    if (abortController.signal.aborted) {
      finalStatus = 'aborted';
      await emitAbortedEvent();
      return;
    }

    // 防止 BYOK 自定义域名在保存后通过 DNS 重绑定指向内网或云元数据地址
    if (isByok) {
      await assertSafeByokUrls(runtime.plugin, runtime.config);
    }

    const historyRows = listMessages(db, session.id);
    const shouldAutoTitle =
      session.latestVersionNumber === 0 &&
      (!session.title || session.title === '未命名项目' || session.title === '新项目');

    const { explicitSkills, catalogSkills } = resolveSkillsForGeneration(
      db,
      frontendStack,
      backendStack,
      skillSlugs,
    );
    for (const s of explicitSkills) {
      usedSkills.add(s.slug);
    }

    // 长对话滚动摘要：超过 10 条历史消息或上下文估算超 75% 时自动执行增量压缩
    const strictOwner = siteConfigService.getConfig(db).requireLogin;
    let contextSummaryText = getSessionContextSummary(db, session.id).summary;
    const preCompactEffectiveCount = historyRows.filter(
      (m) =>
        m.status === 'completed' &&
        m.content.trim().length > 0 &&
        !(m.role === 'system' && m.content.startsWith(COMPACT_SYSTEM_PREFIX)),
    ).length;
    const preCompactStatus = computeSessionContextStatus(db, session.id);
    let autoCompactedEvent:
      | {
          compactedCount: number;
          summaryPreview: string;
          usagePercentBefore: number;
          usagePercentAfter: number;
        }
      | null = null;

    if (
      preCompactEffectiveCount > AUTO_COMPACT_MESSAGE_THRESHOLD ||
      preCompactStatus.usagePercent >= AUTO_COMPACT_USAGE_PERCENT_THRESHOLD
    ) {
      const compactRes = compactSessionContext(db, session.id, ownerId, {
        force: false,
        strictOwnerMatch: strictOwner,
        insertSystemRecord: true,
      });
      if (compactRes.didCompact) {
        contextSummaryText = compactRes.summary;
        autoCompactedEvent = {
          compactedCount: compactRes.compactedMessageCount,
          summaryPreview: compactRes.summary.slice(0, 300),
          usagePercentBefore: compactRes.usagePercentBefore,
          usagePercentAfter: compactRes.usagePercent,
        };
      }
    }

    const latestSummaryState = getSessionContextSummary(db, session.id);
    if (latestSummaryState.summary) {
      contextSummaryText = latestSummaryState.summary;
    }

    // 降级层 1：插件未实现 streamAgentTurn 时，agent 自动降级为 fast（plan 模式保持只读规划兜底不写版本）
    const supportsAgentTurn = typeof runtime.plugin.streamAgentTurn === 'function';
    if (activeMode === 'agent' && !supportsAgentTurn) {
      activeMode = 'fast';
    }

    const { assistantMessage } = createGenerationMessagesAtomic(db, {
      sessionId: session.id,
      userPrompt: displayUserPrompt ?? request.prompt,
      baseVersionId: baseVersion?.id ?? null,
      frontendStack,
      backendStack,
      providerId,
      modelName: model,
      autoTitle: shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : undefined,
      runId,
      mode: activeMode,
      activeSkills: Array.from(usedSkills),
      attachmentIds,
      ownerId,
      strictOwnerMatch: siteConfig.requireLogin,
      isByok,
      parentRunId,
    });
    assistantMessageId = assistantMessage.id;
    runCreated = true;

    await emit({
      event: 'run_started',
      data: {
        messageId: assistantMessage.id,
        baseVersionId: baseVersion?.id ?? null,
        providerId,
        model,
        runId,
        mode: activeMode,
        activeSkills: Array.from(usedSkills),
        isByok,
      },
    });

    if (autoCompactedEvent) {
      await emit({
        event: 'context_compacted',
        data: {
          sessionId: session.id,
          ...autoCompactedEvent,
        },
      });
    }

    const completedHistory = historyRows.filter(
      (m) =>
        m.status === 'completed' &&
        !(m.role === 'system' && m.content.startsWith(COMPACT_SYSTEM_PREFIX)),
    );
    const unsummarizedHistory =
      latestSummaryState.compactedCount > 0 && latestSummaryState.summary.trim().length > 0
        ? completedHistory.slice(
            Math.max(0, Math.min(latestSummaryState.compactedCount, completedHistory.length)),
          )
        : completedHistory;
    const historyForLlm = unsummarizedHistory.map((m) => ({
      role: m.role,
      content: m.content,
      hasResultVersion: Boolean(m.resultVersionId),
    }));

    // 串行排空事件回调，避免流式推送顺序错乱
    let eventQueue: Promise<void> = Promise.resolve();
    const enqueueEvent = (event: GenerateSSEEvent) => {
      if (abortController.signal.aborted) {
        return;
      }
      eventQueue = eventQueue.then(async () => {
        if (!abortController.signal.aborted) {
          await emit(event);
        }
      });
    };

    const defaultEntry = getDefaultEntryFile(frontendStack, backendStack);
    const stackChanged =
      baseVersion !== null &&
      (baseVersion.frontendStack !== frontendStack || baseVersion.backendStack !== backendStack);

    // ==================== Fast 模式执行器（M1 协议流 + 自动续追纠偏） ====================
    const runFastPipeline = async (): Promise<void> => {
      const systemPrompt = buildSystemPrompt(frontendStack, backendStack, explicitSkills);
      const llmMessages = buildLLMMessages({
        userPrompt: request.prompt,
        baseFiles: baseFiles.map((f) => ({
          path: f.path,
          content: f.content,
          language: f.language,
        })),
        history: historyForLlm,
        contextSummary: contextSummaryText || undefined,
        inspectAnchors,
        mentionedFiles,
        approvedPlanText,
        attachments: attachmentsPayload,
        errorContext: request.errorContext,
      });

      const runStreamPass = async (
        passMessages: LLMGenerateRequest['messages'],
        emitExplanationText: boolean,
      ) => {
        totalSteps += 1;
        const passParser = new ProtocolStreamParser(defaultEntry, {
          onTextDelta: emitExplanationText
            ? (delta) => enqueueEvent({ event: 'text_delta', data: { delta } })
            : undefined,
          onFileStart: (path, action) =>
            enqueueEvent({ event: 'file_start', data: { path, action } }),
          onFileDelta: (path, delta) =>
            enqueueEvent({ event: 'file_delta', data: { path, delta } }),
          onFileEnd: (path) => enqueueEvent({ event: 'file_end', data: { path } }),
        });
        activeState.parser = passParser;

        const stream = runtime.plugin.streamGenerate({
          systemPrompt,
          messages: passMessages,
          model,
          config: runtime.config,
          secrets: runtime.secrets,
          signal: abortController.signal,
          context: {
            sessionId: session.id,
            userPrompt: request.prompt,
            frontendStack,
            backendStack,
            baseFiles: baseFiles.map((f) => ({
              path: f.path,
              content: f.content,
              language: f.language,
            })),
            history: historyForLlm,
            attachments: attachmentsPayload,
            errorContext: request.errorContext,
          },
        });

        for await (const chunk of stream) {
          if (abortController.signal.aborted) {
            break;
          }
          if (chunk.type === 'reasoning_delta' && chunk.text) {
            enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
          } else if (chunk.type === 'text_delta' && chunk.text) {
            passParser.push(chunk.text);
          } else if (chunk.type === 'usage' && chunk.usage) {
            if (addTokenUsage(mergedUsage, chunk.usage)) {
              hasUsage = true;
            }
          }
        }

        await eventQueue;
        return passParser;
      };

      const firstParser = await runStreamPass(llmMessages, true);

      if (abortController.signal.aborted) {
        const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;
        const content = firstParser.getExplanationText() || '生成已中止';
        updateMessageStatus(db, assistantMessage.id, {
          content,
          status: 'aborted',
          errorMessage: '用户中止了本次生成',
          tokenUsage,
        });
        finalizeRunRecord('aborted', {
          stopReason: 'aborted',
          errorCode: 'ABORTED',
          errorMessage: '用户中止了本次生成',
        });
        await emitAbortedEvent();
        return;
      }

      let parsed = firstParser.finish();
      await eventQueue;

      // 自动纠偏兜底：若模型仅回复了口头修改说明却输出 0 个代码文件，无缝续追 1 次要求立刻按 XML 协议输出代码
      if (parsed.fileOps.length === 0 && providerId !== 'demo' && !abortController.signal.aborted) {
        const firstExplanation = parsed.explanationText;
        const followUpMessages: LLMGenerateRequest['messages'] = [
          ...llmMessages,
          {
            role: 'assistant',
            content: firstExplanation || '好的，我将按要求补充实现。',
          },
          {
            role: 'user',
            content:
              '你刚才仅回复了文字说明，尚未输出任何 <snap_artifact> 代码文件。请立刻按 XML 协议输出完整的 <snap_artifact> 和 <snap_file path="..." action="upsert"> 源码以完成上述需求，不要重复文字说明。',
          },
        ];

        const retryParser = await runStreamPass(followUpMessages, !firstExplanation);

        if (abortController.signal.aborted) {
          const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;
          updateMessageStatus(db, assistantMessage.id, {
            content: firstExplanation || retryParser.getExplanationText() || '生成已中止',
            status: 'aborted',
            errorMessage: '用户中止了本次生成',
            tokenUsage,
          });
          finalizeRunRecord('aborted', {
            errorCode: 'ABORTED',
            errorMessage: '用户中止了本次生成',
          });
          await emitAbortedEvent();
          return;
        }

        const retryParsed = retryParser.finish();
        await eventQueue;

        if (retryParsed.fileOps.length > 0) {
          parsed = {
            ...retryParsed,
            explanationText: firstExplanation || retryParsed.explanationText,
          };
        }
      }

      const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;

      if (parsed.fileOps.length === 0) {
        updateMessageStatus(db, assistantMessage.id, {
          content: parsed.explanationText || '模型已完成回复（本次未包含代码文件变更）。',
          status: 'completed',
          tokenUsage,
        });
        const durationMs = finalizeRunRecord('completed', {
          resultVersionId: null,
          stopReason: 'completed',
          continuationCount: 0,
        });
        await emit({
          event: 'done',
          data: {
            messageId: assistantMessage.id,
            versionId: null,
            usage: tokenUsage,
            runId,
            durationMs,
            isByok,
            stopReason: 'completed',
            continuationCount: 0,
            canContinue: false,
            checkpointSummary: null,
          },
        });
        return;
      }

      const hasUpsert = parsed.fileOps.some((op) => op.action === 'upsert');
      const mergedMap = new Map<string, string>();
      if (!stackChanged || !hasUpsert) {
        for (const file of baseFiles) {
          mergedMap.set(file.path, file.content);
        }
      }

      for (const op of parsed.fileOps) {
        const cleanPath = sanitizeFilePath(op.path);
        if (op.action === 'delete') {
          mergedMap.delete(cleanPath);
        } else {
          mergedMap.set(cleanPath, op.content);
        }
      }

      const mergedFiles = Array.from(mergedMap.entries()).map(([path, content]) => ({
        path,
        content,
      }));

      if (mergedFiles.length === 0) {
        throw new AppError(400, 'EMPTY_RESULT_FILES', '文件变更合并后为空，未创建新版本');
      }

      const entryFile = resolveEntryFile(
        parsed.artifactMeta.entry,
        frontendStack,
        backendStack,
        baseVersion,
        mergedFiles,
      );

      const versionTitle =
        parsed.artifactMeta.title ||
        (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
      const versionSummary =
        parsed.artifactMeta.summary ||
        (parsed.explanationText
          ? parsed.explanationText.split('\n')[0].slice(0, 80)
          : '基于需求生成的版本');

      const assistantContent =
        parsed.explanationText ||
        `已生成新版本「${versionTitle}」，共更新 ${parsed.fileOps.length} 个文件。`;

      const created = createAiVersionAtomic(db, {
        sessionId: session.id,
        parentVersionId: baseVersion?.id ?? null,
        triggerMessageId: assistantMessage.id,
        assistantContent,
        tokenUsage,
        frontendStack,
        backendStack,
        entryFile,
        title: versionTitle,
        summary: versionSummary,
        files: mergedFiles,
        providerId,
        modelName: model,
      });

      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: created.version.id,
        stopReason: 'completed',
        continuationCount: 0,
      });

      await emit({
        event: 'version_created',
        data: {
          version: created.version,
          files: created.files,
        },
      });

      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: created.version.id,
          usage: tokenUsage,
          runId,
          durationMs,
          isByok,
          stopReason: 'completed',
          continuationCount: 0,
          canContinue: false,
          checkpointSummary: null,
        },
      });
    };

    if (activeMode === 'fast') {
      await runFastPipeline();
      return;
    }

    const isPlanMode = activeMode === 'plan';

    // Plan 模式遇不支持工具调用的提供方（如内置演示插件）：直接输出只读计划卡，绝不写入新版本
    if (isPlanMode && !supportsAgentTurn) {
      const fallbackPlan = buildFallbackPlanFromText(
        request.prompt,
        '',
        baseFiles,
        defaultEntry,
      );
      const replyText = `已根据你的需求与当前工作区结构整理好只读执行计划（共涉及 ${fallbackPlan.files.length} 个文件、${fallbackPlan.steps.length} 个步骤）。确认无误后点击下方「按计划开始构建」即可进入代码实现。`;
      await emit({ event: 'text_delta', data: { delta: replyText } });
      await emit({ event: 'plan_ready', data: { runId, plan: fallbackPlan } });
      const storedContent = `${replyText}\n\n${serializePlanComment(fallbackPlan)}`;
      updateMessageStatus(db, assistantMessage.id, {
        content: storedContent,
        status: 'completed',
        tokenUsage: null,
      });
      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: null,
        stopReason: 'completed',
        continuationCount: 0,
      });
      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: null,
          usage: null,
          runId,
          durationMs,
          isByok,
          stopReason: 'completed',
          continuationCount: 0,
          canContinue: false,
          checkpointSummary: null,
        },
      });
      return;
    }

    // ==================== Agent Harness 2.0 多步工具循环（含 Plan 只读规划 / Skill / MCP / 插件 / 人工审批） ====================
    const workspaceSeedFiles = stackChanged
      ? []
      : baseFiles.map((f) => ({ path: f.path, content: f.content, language: f.language }));
    const workspace = new VirtualWorkspace(workspaceSeedFiles);

    const mcpResolved = isPlanMode
      ? { toolDefinitions: [] as LLMToolDefinition[], routeMap: new Map() }
      : await mcpManager.resolveAgentTools(db, enabledMcpSlugs, abortController.signal);
    const pluginResolved = isPlanMode
      ? { toolDefinitions: [] as LLMToolDefinition[], routeMap: new Map() }
      : await pluginWorkerRunner.resolveAgentTools(db);

    const {
      activeTurnTools,
      externalToolsForPrompt,
      activeMcpRouteMap,
      activePluginRouteMap,
    } = isPlanMode
      ? {
          activeTurnTools: getPlanModeTools(),
          externalToolsForPrompt: [],
          activeMcpRouteMap: new Map(),
          activePluginRouteMap: new Map(),
        }
      : mergeAgentTurnTools(
          AGENT_TOOLS,
          mcpResolved.toolDefinitions,
          mcpResolved.routeMap,
          pluginResolved.toolDefinitions,
          pluginResolved.routeMap,
        );

    const agentSystemPrompt = isPlanMode
      ? buildPlanSystemPrompt(frontendStack, backendStack, {
          explicitSkills,
          catalogSkills,
        })
      : buildAgentSystemPrompt(frontendStack, backendStack, {
          explicitSkills,
          catalogSkills,
          hasTextAttachments: attachmentTextFiles.length > 0,
          externalTools: externalToolsForPrompt,
        });
    const catalogSlugs = catalogSkills.map((s) => s.slug);
    const knownToolNames = new Set(activeTurnTools.map((t) => t.name));

    const agentMessages: LLMAgentMessage[] = buildAgentInitialMessages({
      userPrompt: request.prompt,
      baseFiles: workspaceSeedFiles,
      history: historyForLlm,
      stackChanged,
      contextSummary: contextSummaryText || undefined,
      inspectAnchors,
      mentionedFiles,
      approvedPlanText,
      attachments: attachmentsPayload,
      errorContext: request.errorContext,
    });

    let shouldFallbackToFast = false;
    let hasRunVerifySinceLastEdit = false;
    let lastVerifyEntryFile: string | null = null;
    let artifactTitleHint: string | null = null;
    let artifactSummaryHint: string | null = null;
    let hasEmittedAnyProse = false;
    let budgetReminderInjected = false;
    let earlyExploreNudgeInjected = false;
    let stageWrapUpNudgeInjected = false;
    let lastStepInputTokens = 0;
    let submittedPlan: AgentPlanSummary | null = null;
    let isStuck = false;
    let forcedStopReason: AgentStopReason | null = null;
    let stuckHint: string | undefined;
    let lastStepStillWorking = false;

    const progress = new ProgressTracker(workspace.getFileMap());
    let stageEndStep = isPlanMode
      ? Math.min(maxAgentSteps, 6)
      : Math.min(maxAgentSteps, maxTotalAgentSteps);

    const buildRunCheckpointPayload = (
      stopReason: AgentStopReason,
      checkpointBaseVersionId: string | null,
    ): {
      checkpointJson: string | null;
      checkpointSummary: AgentRunCheckpointSummary | null;
      canContinue: boolean;
    } => {
      if (isPlanMode || stopReason === 'completed') {
        return {
          checkpointJson: null,
          checkpointSummary: null,
          canContinue: false,
        };
      }
      const changed = workspace.getChangedSummary();
      const changedFiles = Array.from(
        new Set([...changed.created, ...changed.modified, ...changed.deleted]),
      ).slice(0, 40);
      const rawCheckpoint: AgentRunCheckpoint = {
        version: 1,
        originalPrompt: (originalPromptForCheckpoint || request.prompt).trim().slice(0, 1500),
        baseVersionId: checkpointBaseVersionId,
        completedTasks: progress.getCompletedTasks(),
        remainingTasks: progress.getRemainingTasks(),
        lastVerifyOk: progress.lastVerifyOk,
        lastVerifyErrors: [...progress.lastVerifyErrors],
        changedFiles,
        continuationDepth: initialContinuationDepth,
        ...(stuckHint ? { stuckHint: stuckHint.slice(0, 300) } : {}),
      };
      const checkpointJson = serializeCheckpointBounded(rawCheckpoint);
      const bounded = JSON.parse(checkpointJson) as AgentRunCheckpoint;
      const checkpointSummary = toCheckpointSummary(bounded);
      const canContinue = bounded.continuationDepth < MAX_CONTINUATION_DEPTH;
      return {
        checkpointJson,
        checkpointSummary,
        canContinue,
      };
    };

    // 自动续跑阶段被用户点击「暂停并保存」时，将已完成工具调用落盘为可续做阶段快照，避免阶段成果丢失
    finalizeAbortedContinuationHook = async (): Promise<boolean> => {
      if (isPlanMode || continuationCount <= 0 || !workspace.hasChanges() || !assistantMessageId) {
        return false;
      }
      const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;
      if (!hasRunVerifySinceLastEdit) {
        try {
          const verifyRes = await verifyBuild({
            files: workspace.getFileMap(),
            frontendStack,
            backendStack,
            entryFile: lastVerifyEntryFile,
          });
          hasRunVerifySinceLastEdit = true;
          progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
          if (verifyRes.entryFile) {
            lastVerifyEntryFile = verifyRes.entryFile;
          }
        } catch {
          // 忽略暂停收尾时的编译校验异常，优先保全阶段代码
        }
      }

      const mergedFiles = workspace.getAllFiles();
      if (mergedFiles.length === 0) {
        return false;
      }
      const entryFile = resolveEntryFile(
        lastVerifyEntryFile,
        frontendStack,
        backendStack,
        baseVersion,
        mergedFiles,
      );
      const changeSummary = workspace.getChangedSummary();
      const accumulatedExplanation = getAccumulatedExplanation();
      const versionTitle =
        artifactTitleHint ||
        (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
      const versionSummary = `已暂停并保存阶段进度（共变更 ${changeSummary.totalChanged} 个文件）`;
      const assistantContent =
        accumulatedExplanation ||
        `已按你的要求暂停自动续跑并保存当前阶段进度，共变更 ${changeSummary.totalChanged} 个文件，可随时点击下方按钮继续完成剩余任务。`;

      const created = createAiVersionAtomic(db, {
        sessionId: session.id,
        parentVersionId: baseVersion?.id ?? null,
        triggerMessageId: assistantMessageId,
        assistantContent,
        tokenUsage,
        frontendStack,
        backendStack,
        entryFile,
        title: versionTitle,
        summary: versionSummary,
        files: mergedFiles,
        providerId,
        modelName: model,
      });

      const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
        'aborted',
        created.version.id,
      );
      const durationMs = finalizeRunRecord('aborted', {
        resultVersionId: created.version.id,
        stopReason: 'aborted',
        continuationCount,
        checkpointJson,
        errorCode: 'ABORTED',
        errorMessage: '用户暂停自动续跑并保存阶段进度',
      });

      try {
        await emit({
          event: 'version_created',
          data: {
            version: created.version,
            files: created.files,
          },
        });
        await emit({
          event: 'done',
          data: {
            messageId: assistantMessageId,
            versionId: created.version.id,
            usage: tokenUsage,
            runId,
            durationMs,
            isByok,
            stopReason: 'aborted',
            continuationCount,
            canContinue,
            checkpointSummary,
          },
        });
      } catch {
        // 客户端已断开时忽略写流异常，数据库快照与断点已安全落盘
      }
      return true;
    };

    let pushedGuidanceInCurrentStep = false;
    const pushAgentGuidance = (content: string) => {
      // 同一轮次内合并多条提醒避免连续 user 消息，跨轮只追加绝不改写历史前缀，保全 Prompt Cache
      if (pushedGuidanceInCurrentStep) {
        const last = agentMessages[agentMessages.length - 1];
        if (last && last.role === 'user' && (!last.images || last.images.length === 0)) {
          last.content = `${last.content}\n\n${content}`;
          return;
        }
      }
      agentMessages.push({ role: 'user', content });
      pushedGuidanceInCurrentStep = true;
    };

    const buildStageHandoffMessage = (
      nextContinuationIndex: number,
      nextStageEndStep: number,
      reason: 'unfinished_tasks' | 'verify_failed',
    ): string => {
      const completed = progress.getCompletedTasks();
      const remaining = progress.getRemainingTasks();
      const changed = workspace.getChangedSummary();
      const changedPaths = [...changed.created, ...changed.modified].slice(0, 15);
      const lines: string[] = [
        `【同任务自动续跑交接（第 ${nextContinuationIndex}/${effectiveMaxAutoContinuations} 次自动续跑，本阶段步数上限扩至第 ${nextStageEndStep} 步）】`,
        reason === 'verify_failed'
          ? '当前编译预检（verify_build）仍有报错，请直接定位并修复报错，不要重写已完成且正常工作的部分。'
          : '当前仍有未完成任务或未收尾代码，请基于工作区现有文件直接续写剩余部分，不要重复重写已完成的部分。',
      ];
      if (changedPaths.length > 0) {
        lines.push(`已变更文件（${changed.totalChanged} 个）：${changedPaths.join(', ')}`);
      }
      if (completed.length > 0) {
        lines.push(
          '已完成任务（请勿重写）：',
          ...completed.slice(0, 10).map((t) => `- [x] ${t.title}`),
        );
      }
      if (remaining.length > 0) {
        lines.push(
          '剩余未完成任务（请优先继续完成）：',
          ...remaining.slice(0, 10).map((t) => `- [${t.status}] ${t.title}`),
        );
      }
      if (progress.lastVerifyOk === false && progress.lastVerifyErrors.length > 0) {
        lines.push(
          '待修编译报错：',
          ...progress.lastVerifyErrors.slice(0, 6).map((err, idx) => `${idx + 1}. ${err}`),
        );
      }
      lines.push(
        '请直接继续推进剩余工作、调用 update_task_list 更新状态，并在收尾前运行 verify_build 确认编译通过。',
      );
      return lines.join('\n');
    };

    const tryAutoContinue = async (
      currentStepIndex: number,
    ): Promise<'continued' | 'quota_exhausted' | 'denied'> => {
      if (isPlanMode || abortController.signal.aborted || isStuck) {
        return 'denied';
      }
      const currentFileMap = workspace.getFileMap();
      if (!progress.hasPositiveProgressInStage(currentFileMap)) {
        return 'denied';
      }
      if (continuationCount >= effectiveMaxAutoContinuations) {
        return 'denied';
      }
      if (currentStepIndex >= maxTotalAgentSteps) {
        return 'denied';
      }
      const elapsedSec = (Date.now() - runStartTime) / 1000;
      if (elapsedSec >= maxAgentDurationSec - AUTO_CONTINUE_MIN_REMAINING_SEC) {
        forcedStopReason = 'max_duration';
        return 'denied';
      }

      const inRunTokens = (mergedUsage.inputTokens ?? 0) + (mergedUsage.outputTokens ?? 0);
      const midBudget = checkMidRunTokenBudget(db, ownerId, {
        isByok,
        user: currentUser,
        quotaYmd,
        inRunTokens,
      });
      if (!midBudget.ok) {
        forcedStopReason = 'quota_exhausted';
        return 'quota_exhausted';
      }

      continuationCount += 1;
      stageEndStep = Math.min(maxTotalAgentSteps, currentStepIndex + maxAgentSteps);
      stageWrapUpNudgeInjected = false;

      // 续跑前若上下文估算超 65k Token，先执行一次中间轮次工具输出安全折叠以保留前缀缓存
      const estimatedCtx = estimateAgentContextTokens(
        agentSystemPrompt,
        agentMessages,
        activeTurnTools.length,
      );
      if (Math.max(estimatedCtx, lastStepInputTokens) > CONTINUATION_CONTEXT_FOLD_TOKEN_THRESHOLD) {
        if (foldMiddleToolOutputsInPlace(agentMessages)) {
          lastStepInputTokens = 0;
        }
      }

      const reason: 'unfinished_tasks' | 'verify_failed' =
        progress.lastVerifyOk === false ? 'verify_failed' : 'unfinished_tasks';
      const handoffMessage = buildStageHandoffMessage(continuationCount, stageEndStep, reason);
      pushAgentGuidance(handoffMessage);
      progress.markNewStage(currentFileMap);

      await emit({
        event: 'continuation_started',
        data: {
          runId,
          continuationIndex: continuationCount,
          maxContinuations: effectiveMaxAutoContinuations,
          nextStepIndex: currentStepIndex + 1,
          maxTotalSteps: maxTotalAgentSteps,
          reason,
          completedTaskCount: progress.getCompletedTasks().length,
          totalTaskCount: progress.latestTasks.length,
          verifyErrorCount:
            progress.lastVerifyOk === false ? progress.lastVerifyErrors.length : 0,
          usedTokens: inRunTokens,
        },
      });

      return 'continued';
    };

    for (let stepIndex = 1; stepIndex <= stageEndStep; stepIndex++) {
      if (abortController.signal.aborted) {
        break;
      }

      // 全局跨步总耗时硬上限（可由 /admin 热配置）：超时立即跳出循环，交由收尾预检与落库流程保底不丢代码
      if (Date.now() - runStartTime >= maxAgentDurationMs) {
        forcedStopReason = 'max_duration';
        break;
      }

      totalSteps = stepIndex;
      pushedGuidanceInCurrentStep = false;
      await emit({
        event: 'step_start',
        data: { runId, stepIndex, maxSteps: stageEndStep },
      });

      const cumulativeTokens = (mergedUsage.inputTokens ?? 0) + (mergedUsage.outputTokens ?? 0);
      const overSoftBudget = cumulativeTokens >= AGENT_SOFT_TOKEN_BUDGET;
      if (overSoftBudget && !budgetReminderInjected && stepIndex > 1) {
        budgetReminderInjected = true;
        pushAgentGuidance(
          '【预算收敛提醒】当前累计 Token 已触及 120k 软上限，请停止进一步探索，立刻完成必要代码修改、执行 verify_build 预检并直接输出简明总结结束。',
        );
      }

      // 事中节奏纠偏（仅非 Plan 模式）
      if (!isPlanMode) {
        // 1. 防前期过度探索：第 4 步仍未写入任何代码时强纠偏
        if (stepIndex === 4 && !workspace.hasChanges() && !earlyExploreNudgeInjected) {
          earlyExploreNudgeInjected = true;
          pushAgentGuidance(
            '【节奏纠偏提醒】前 4 轮尚未写入任何代码，请停止继续探索，立刻开始编写核心页面与组件代码。',
          );
        }

        // 2. 阶段收尾预警：距当前阶段步数上限剩 2 步或距总耗时硬帽剩 45 秒时触发一次收敛提醒
        const elapsedMs = Date.now() - runStartTime;
        const remainingDurationMs = maxAgentDurationMs - elapsedMs;
        const remainingStepsAfterCurrent = stageEndStep - stepIndex;
        const nearStageStepLimit =
          stepIndex > 1 &&
          (stageEndStep <= 4 ? remainingStepsAfterCurrent <= 1 : remainingStepsAfterCurrent <= 2);
        const nearDurationCap =
          stepIndex > 1 && remainingDurationMs <= STAGE_WRAPUP_REMAINING_SEC * 1000;
        if ((nearStageStepLimit || nearDurationCap) && !stageWrapUpNudgeInjected) {
          stageWrapUpNudgeInjected = true;
          const remainingTasks = progress.getRemainingTasks();
          const taskBlock =
            remainingTasks.length > 0
              ? `\n当前剩余未完成任务：\n${remainingTasks
                  .slice(0, 8)
                  .map((t) => `- [${t.status}] ${t.title}`)
                  .join('\n')}`
              : '';
          pushAgentGuidance(
            `【阶段收尾预警】距当前阶段步数上限仅剩 ${Math.max(1, remainingStepsAfterCurrent + 1)} 轮（已耗时 ${Math.round(elapsedMs / 1000)}s / 上限 ${maxAgentDurationSec}s）。请立刻补齐当前文件、执行 verify_build 编译预检并调用 update_task_list 更新最新任务进度。${taskBlock}`,
          );
        }
      }

      // 保全 Prompt Cache：常规步骤严禁原地改写早期消息；仅在上下文超过 80k Token 阈值时安全折叠中间旧工具输出一次
      const estimatedContextTokens = estimateAgentContextTokens(
        agentSystemPrompt,
        agentMessages,
        activeTurnTools.length,
      );
      if (Math.max(estimatedContextTokens, lastStepInputTokens) > CONTEXT_FOLD_TOKEN_THRESHOLD) {
        if (foldMiddleToolOutputsInPlace(agentMessages)) {
          lastStepInputTokens = 0;
        }
      }

      const messagesForTurn = agentMessages;

      const stepToolCalls: LLMToolCall[] = [];
      let stepStreamedFiles = new Map<string, StreamedFileRecord>();
      let stepUsage: TokenUsage | null = null;
      let stepEmittedText = false;
      activeState.currentStepProse = '';

      const stepToolTracker = new ToolCallStreamTracker({
        maxToolCalls: MAX_TOOL_CALLS_PER_STEP,
        resolveToolSource: (toolName) =>
          activeMcpRouteMap.has(toolName)
            ? 'mcp'
            : activePluginRouteMap.has(toolName)
              ? 'plugin'
              : getToolSource(toolName),
        isKnownToolName: (toolName) => knownToolNames.has(toolName),
        onToolCallPreview: ({ callId, toolName, toolSource, argsPreview }) => {
          enqueueEvent({
            event: 'tool_call',
            data: {
              runId,
              stepIndex,
              callId,
              toolName,
              toolSource,
              argsPreview,
            },
          });
        },
        onFileStart: (filePath, action) => {
          enqueueEvent({ event: 'file_start', data: { path: filePath, action } });
        },
        onFileDelta: (filePath, delta) => {
          enqueueEvent({ event: 'file_delta', data: { path: filePath, delta } });
        },
        onFileEnd: (filePath) => {
          enqueueEvent({ event: 'file_end', data: { path: filePath } });
        },
      });

      // 统一多步实时流式文本与持久化回放：跨步首次收到正文时先发射 \n\n 分隔符
      const emitAgentProseDelta = (delta: string) => {
        if (!delta) {
          return;
        }
        if (!stepEmittedText) {
          if (!delta.trim()) {
            return;
          }
          if (hasEmittedAnyProse) {
            enqueueEvent({ event: 'text_delta', data: { delta: '\n\n' } });
          }
          stepEmittedText = true;
          hasEmittedAnyProse = true;
        }
        activeState.currentStepProse += delta;
        enqueueEvent({ event: 'text_delta', data: { delta } });
      };

      // 第 1 步借用 ProtocolStreamParser 防止不支持 tools 而直接吐 <snap_artifact> 的模型将 XML 裸露到对话流；Plan 模式纯只读，严禁走协议提取
      const step1Parser =
        stepIndex === 1 && !isPlanMode
          ? new ProtocolStreamParser(defaultEntry, {
              onTextDelta: (delta) => emitAgentProseDelta(delta),
            })
          : null;

      try {
        const turnStream = runtime.plugin.streamAgentTurn!({
          systemPrompt: agentSystemPrompt,
          messages: messagesForTurn,
          tools: activeTurnTools,
          model,
          config: runtime.config,
          secrets: runtime.secrets,
          signal: abortController.signal,
          stepIndex,
          maxSteps: stageEndStep,
          context: {
            sessionId: session.id,
            userPrompt: request.prompt,
            frontendStack,
            backendStack,
            baseFiles: workspaceSeedFiles,
            history: historyForLlm,
            attachments: attachmentsPayload,
            errorContext: request.errorContext,
            availableSkillSlugs: catalogSlugs,
            explicitSkillSlugs: explicitSkills.map((s) => s.slug),
          },
        });

        for await (const chunk of turnStream) {
          if (abortController.signal.aborted) {
            break;
          }
          if (chunk.type === 'reasoning_delta' && chunk.text) {
            enqueueEvent({ event: 'reasoning_delta', data: { delta: chunk.text } });
          } else if (chunk.type === 'text_delta' && chunk.text) {
            if (step1Parser) {
              step1Parser.push(chunk.text);
            } else {
              emitAgentProseDelta(chunk.text);
            }
          } else if (chunk.type === 'tool_call_delta') {
            stepToolTracker.pushDelta(chunk);
          } else if (chunk.type === 'tool_call_complete') {
            stepToolCalls.push(chunk.call);
          } else if (chunk.type === 'usage' && chunk.usage) {
            stepUsage = chunk.usage;
            if (typeof chunk.usage.inputTokens === 'number') {
              lastStepInputTokens = chunk.usage.inputTokens;
            }
            if (addTokenUsage(mergedUsage, chunk.usage)) {
              hasUsage = true;
            }
          }
        }
        stepStreamedFiles = stepToolTracker.finishStep();
        await eventQueue;
      } catch (turnErr) {
        // 降级层 2：第 1 步上游返回 400/422 提示不支持 tools/function 且工作区无改动 -> 仅非 Plan 模式无缝降级 fast
        if (
          stepIndex === 1 &&
          !isPlanMode &&
          !workspace.hasChanges() &&
          !abortController.signal.aborted &&
          isToolCallingUnsupportedError(turnErr)
        ) {
          const fallbackMsg =
            turnErr instanceof Error ? turnErr.message.slice(0, 200) : '模型不支持 Tool Calling';
          const fallbackCallId = `fallback_fast_${stepIndex}`;
          const fallbackArgs = { reason: fallbackMsg };
          const fallbackSummary = '当前模型不支持工具调用，已无缝降级为快速流式生成模式';

          await emit({
            event: 'tool_call',
            data: {
              runId,
              stepIndex,
              callId: fallbackCallId,
              toolName: 'fallback_fast',
              toolSource: 'builtin',
              argsPreview: fallbackArgs,
            },
          });
          await emit({
            event: 'tool_result',
            data: {
              runId,
              stepIndex,
              callId: fallbackCallId,
              toolName: 'fallback_fast',
              ok: true,
              summary: fallbackSummary,
              durationMs: 0,
            },
          });

          createGenerationStep(db, {
            runId,
            stepIndex,
            callId: fallbackCallId,
            kind: 'fallback',
            toolName: 'fallback_fast',
            toolSource: 'builtin',
            argsPreview: fallbackArgs,
            resultSummary: fallbackSummary,
            isError: false,
            durationMs: 0,
          });
          await emit({
            event: 'step_end',
            data: { runId, stepIndex, usage: null },
          });
          activeMode = 'fast';
          shouldFallbackToFast = true;
          updateGenerationRun(db, runId, { mode: 'fast' });
          break;
        }
        // Plan 模式遇工具调用不支持：保持 activeMode = 'plan' 绝不改写为 fast，直接跳出走只读兜底计划卡
        if (
          isPlanMode &&
          !abortController.signal.aborted &&
          isToolCallingUnsupportedError(turnErr)
        ) {
          await emit({
            event: 'step_end',
            data: { runId, stepIndex, usage: null },
          });
          break;
        }
        throw turnErr;
      }

      if (abortController.signal.aborted) {
        break;
      }

      // 分支 A：本步无任何工具调用
      if (stepToolCalls.length === 0) {
        if (step1Parser) {
          const parsedStep1 = step1Parser.finish();
          await eventQueue;

          // 降级层 3：第 1 步模型未调用工具但直接输出了 <snap_artifact> 或 Markdown 代码块（Plan 模式严禁提取写入）
          if (parsedStep1.fileOps.length > 0 && !isPlanMode) {
            const fallbackStart = Date.now();
            const extractCallId = `protocol_extract_${stepIndex}`;
            let appliedCount = 0;
            for (const op of parsedStep1.fileOps) {
              if (op.action === 'delete') {
                const del = workspace.deleteFile(op.path);
                if (del.deleted) {
                  await emit({ event: 'file_start', data: { path: del.path, action: 'delete' } });
                  await emit({ event: 'file_end', data: { path: del.path } });
                  appliedCount += 1;
                }
              } else {
                const written = workspace.writeFile(op.path, op.content);
                await emit({ event: 'file_start', data: { path: written.path, action: 'upsert' } });
                await emit({
                  event: 'file_delta',
                  data: { path: written.path, delta: op.content },
                });
                await emit({ event: 'file_end', data: { path: written.path } });
                appliedCount += 1;
              }
            }

            artifactTitleHint = parsedStep1.artifactMeta.title;
            artifactSummaryHint = parsedStep1.artifactMeta.summary;
            if (parsedStep1.artifactMeta.entry) {
              lastVerifyEntryFile = parsedStep1.artifactMeta.entry;
            }
            activeState.currentStepProse = '';
            appendExplanationSegment(parsedStep1.explanationText);

            const extractDurationMs = Date.now() - fallbackStart;
            const extractArgs = {
              fileCount: appliedCount,
              usedMarkdownFallback: parsedStep1.usedFallback,
            };
            const extractSummary = `模型直接输出了源码文本，已自动解析并写入 ${appliedCount} 个文件到工作区`;

            await emit({
              event: 'tool_call',
              data: {
                runId,
                stepIndex,
                callId: extractCallId,
                toolName: 'protocol_extract',
                toolSource: 'builtin',
                argsPreview: extractArgs,
              },
            });
            await emit({
              event: 'tool_result',
              data: {
                runId,
                stepIndex,
                callId: extractCallId,
                toolName: 'protocol_extract',
                ok: true,
                summary: extractSummary,
                durationMs: extractDurationMs,
              },
            });

            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: extractCallId,
              kind: 'fallback',
              toolName: 'protocol_extract',
              toolSource: 'builtin',
              argsPreview: extractArgs,
              resultSummary: extractSummary,
              isError: false,
              durationMs: extractDurationMs,
            });

            // 补跑 verify_build 预检
            const verifyRes = await verifyBuild({
              files: workspace.getFileMap(),
              frontendStack,
              backendStack,
              entryFile: lastVerifyEntryFile,
            });
            hasRunVerifySinceLastEdit = true;
            progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
            if (verifyRes.entryFile) {
              lastVerifyEntryFile = verifyRes.entryFile;
            }

            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: null,
              kind: 'verify',
              toolName: 'verify_build',
              toolSource: 'builtin',
              argsPreview: { entry_file: verifyRes.entryFile },
              resultSummary: verifyRes.ok
                ? `编译预检通过（入口：${verifyRes.entryFile}，${verifyRes.durationMs}ms）`
                : `编译预检发现 ${verifyRes.errors.length} 处错误（${verifyRes.durationMs}ms）`,
              isError: !verifyRes.ok,
              durationMs: verifyRes.durationMs,
            });

            await emit({
              event: 'verify_result',
              data: {
                runId,
                stepIndex,
                ok: verifyRes.ok,
                errorCount: verifyRes.errors.length,
                errors: verifyRes.errors,
                warnings: verifyRes.warnings,
              },
            });

            await emit({
              event: 'step_end',
              data: { runId, stepIndex, usage: stepUsage },
            });
            lastStepStillWorking = false;
            break;
          }

          const step1ProseText = parsedStep1.explanationText;
          activeState.currentStepProse = '';
          appendExplanationSegment(step1ProseText);
          await emit({
            event: 'step_end',
            data: { runId, stepIndex, usage: stepUsage },
          });
          lastStepStillWorking = false;
          break;
        }

        const stepProseText = activeState.currentStepProse;
        appendExplanationSegment(stepProseText);
        activeState.currentStepProse = '';

        // 若模型提前停止调用工具且已有未验证的代码变更，先自动预检一次：通过且无剩余任务则直接完成，失败则带报错尝试续跑
        if (!isPlanMode && workspace.hasChanges() && !hasRunVerifySinceLastEdit) {
          const verifyRes = await verifyBuild({
            files: workspace.getFileMap(),
            frontendStack,
            backendStack,
            entryFile: lastVerifyEntryFile,
          });
          hasRunVerifySinceLastEdit = true;
          progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
          if (verifyRes.entryFile) {
            lastVerifyEntryFile = verifyRes.entryFile;
          }

          createGenerationStep(db, {
            runId,
            stepIndex,
            callId: null,
            kind: 'verify',
            toolName: 'verify_build',
            toolSource: 'builtin',
            argsPreview: { entry_file: verifyRes.entryFile, autoCheckOnStop: true },
            resultSummary: verifyRes.ok
              ? `编译预检通过（入口：${verifyRes.entryFile}，${verifyRes.durationMs}ms）`
              : `编译预检发现 ${verifyRes.errors.length} 处错误（${verifyRes.durationMs}ms）`,
            isError: !verifyRes.ok,
            durationMs: verifyRes.durationMs,
          });

          await emit({
            event: 'verify_result',
            data: {
              runId,
              stepIndex,
              ok: verifyRes.ok,
              errorCount: verifyRes.errors.length,
              errors: verifyRes.errors,
              warnings: verifyRes.warnings,
            },
          });
        }

        await emit({
          event: 'step_end',
          data: { runId, stepIndex, usage: stepUsage },
        });

        if (!isPlanMode) {
          const normallyCompleted =
            (!workspace.hasChanges() &&
              !progress.hasUnfinishedTasks() &&
              progress.lastVerifyOk !== false) ||
            (workspace.hasChanges() &&
              hasRunVerifySinceLastEdit &&
              progress.lastVerifyOk === true &&
              !progress.hasUnfinishedTasks());

          if (!normallyCompleted) {
            agentMessages.push({
              role: 'assistant',
              content: stepProseText.trim() || '（本步未调用工具）',
            });
            pushedGuidanceInCurrentStep = false;
            const continueOutcome = await tryAutoContinue(stepIndex);
            if (continueOutcome === 'continued') {
              lastStepStillWorking = true;
              continue;
            }
          }
        }

        lastStepStillWorking = false;
        break;
      }

      // 分支 B：执行本步工具调用（单步上限 8 个，截断后保证 assistant.toolCalls 与 tool 结果一一对应）
      // 相邻无副作用只读内置工具合并为批次经 Promise.all 并行执行，严格按原序落库并回填 agentMessages；
      // 写文件、删除、校验、import_attachment、脚本审批及外部 MCP/Plugin 工具严格按原序串行执行。
      const executedCalls = stepToolCalls.slice(0, MAX_TOOL_CALLS_PER_STEP);
      let stepVerifyHitSameError = false;
      let stepRanVerifyOk = false;
      const stepProse = (
        step1Parser ? step1Parser.getExplanationText() : activeState.currentStepProse
      ).trim();
      activeState.currentStepProse = '';
      appendExplanationSegment(stepProse);

      agentMessages.push({
        role: 'assistant',
        content: stepProse,
        toolCalls: executedCalls,
      });

      const isReadOnlyBuiltinCall = (call: LLMToolCall): boolean =>
        !activeMcpRouteMap.has(call.name) &&
        !activePluginRouteMap.has(call.name) &&
        READ_ONLY_TOOLS.has(call.name);

      const executionBatches: Array<{ parallel: boolean; calls: LLMToolCall[] }> = [];
      for (const call of executedCalls) {
        const readOnly = isReadOnlyBuiltinCall(call);
        const prev = executionBatches[executionBatches.length - 1];
        if (readOnly && prev && prev.parallel) {
          prev.calls.push(call);
        } else if (readOnly) {
          executionBatches.push({ parallel: true, calls: [call] });
        } else {
          executionBatches.push({ parallel: false, calls: [call] });
        }
      }

      for (const batch of executionBatches) {
        if (abortController.signal.aborted) {
          break;
        }

        if (batch.parallel && batch.calls.length > 1) {
          const preparedBatch = batch.calls.map((call) => ({
            call,
            toolSource: getToolSource(call.name),
            argsPreview: sanitizeArgsPreview(call.name, call.arguments),
          }));

          for (const item of preparedBatch) {
            totalToolCalls += 1;
            await emit({
              event: 'tool_call',
              data: {
                runId,
                stepIndex,
                callId: item.call.id,
                toolName: item.call.name,
                toolSource: item.toolSource,
                argsPreview: item.argsPreview,
              },
            });
          }

          const batchResults = await Promise.all(
            preparedBatch.map(async (item) => {
              const toolRes = await executeAgentTool(item.call, {
                db,
                workspace,
                frontendStack,
                backendStack,
                availableSkillSlugs: catalogSlugs,
                attachments: attachmentTextFiles,
                imageAttachments: sessionImageAssets,
                signal: abortController.signal,
                planModeOnly: isPlanMode,
              });
              return { ...item, toolRes };
            }),
          );

          if (abortController.signal.aborted) {
            break;
          }

          for (const { call, toolSource, argsPreview, toolRes } of batchResults) {
            if (toolRes.loadedSkillSlug) {
              usedSkills.add(toolRes.loadedSkillSlug);
            }

            await emit({
              event: 'tool_result',
              data: {
                runId,
                stepIndex,
                callId: call.id,
                toolName: call.name,
                ok: toolRes.ok,
                summary: toolRes.summary,
                durationMs: toolRes.durationMs,
              },
            });

            createGenerationStep(db, {
              runId,
              stepIndex,
              callId: call.id,
              kind: 'tool_call',
              toolName: call.name,
              toolSource,
              argsPreview,
              resultSummary: toolRes.summary,
              isError: !toolRes.ok,
              durationMs: toolRes.durationMs,
            });

            agentMessages.push({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: toolRes.llmOutput,
              isError: !toolRes.ok,
            });
          }
          continue;
        }

        for (const call of batch.calls) {
          if (abortController.signal.aborted) {
            break;
          }

          totalToolCalls += 1;
          const mcpRoute = activeMcpRouteMap.get(call.name);
          const pluginRoute = activePluginRouteMap.get(call.name);
          const toolSource = mcpRoute
            ? 'mcp'
            : pluginRoute
              ? 'plugin'
              : getToolSource(call.name);
          const argsPreview = sanitizeArgsPreview(call.name, call.arguments);

          await emit({
            event: 'tool_call',
            data: {
              runId,
              stepIndex,
              callId: call.id,
              toolName: call.name,
              toolSource,
              argsPreview,
            },
          });

          let toolRes: AgentToolExecutionResult | null = null;
          let approvalBlocked = false;

          // Plan 模式只读强拦截：先于脚本预检、MCP、插件与审批弹窗阻断所有非只读工具
          if (isPlanMode && !PLAN_MODE_READONLY_TOOLS.has(call.name)) {
            toolRes = {
              ok: false,
              toolName: call.name,
              toolSource,
              summary: `规划模式已拦截写工具：${call.name}`,
              llmOutput: `当前处于只读规划模式（Plan Mode），严禁调用 "${call.name}"。请仅使用只读工具分析并调用 submit_plan 提交计划。`,
              durationMs: 0,
            };
            approvalBlocked = true;
          } else if (call.name === 'run_skill_script') {
            const slug = typeof call.arguments.slug === 'string' ? call.arguments.slug.trim().toLowerCase() : '';
            const script = typeof call.arguments.script === 'string' ? call.arguments.script.trim() : '';
            let scriptPreview: { resolved: { slug: string; skillName: string; scriptPath: string }; codePreview: string } | null = null;
            let precheckErr: string | null = null;
            try {
              validateSkillScriptArgs(call.arguments.args);
              scriptPreview = readScriptCodePreview(db, slug, script);
            } catch (err) {
              precheckErr = err instanceof Error ? err.message : String(err);
            }

            if (precheckErr || !scriptPreview) {
              toolRes = {
                ok: false,
                toolName: call.name,
                toolSource,
                summary: `脚本预检失败：${(precheckErr || '参数无效').slice(0, 80)}`,
                llmOutput: `无法执行技能脚本：${precheckErr || '参数无效'}`,
                durationMs: 0,
              };
              approvalBlocked = true;
            } else {
              const argList = Array.isArray(call.arguments.args)
                ? call.arguments.args.map((a) => String(a))
                : [];
              const outcome = await approvalCoordinator.requestApproval({
                db,
                sessionId: session.id,
                runId,
                stepIndex,
                callId: call.id,
                toolSource: 'skill',
                toolName: call.name,
                trustKey: `skill_script:${scriptPreview.resolved.slug}:${scriptPreview.resolved.scriptPath}`,
                title: `运行技能脚本：${scriptPreview.resolved.slug}/${scriptPreview.resolved.scriptPath}`,
                summary: `Agent 请求运行技能「${scriptPreview.resolved.skillName}」中的脚本 ${scriptPreview.resolved.scriptPath}${
                  argList.length > 0 ? `（参数：${argList.join(' ')}）` : ''
                }`,
                riskLevel: 'high',
                argsPreview,
                codePreview: scriptPreview.codePreview,
                signal: abortController.signal,
                emit,
              });

              if (outcome.decision === 'aborted' || abortController.signal.aborted) {
                break;
              }
              if (outcome.decision === 'reject' || outcome.decision === 'timeout') {
                const reasonHint = outcome.reason ? `（说明：${outcome.reason}）` : '';
                toolRes = {
                  ok: false,
                  toolName: call.name,
                  toolSource: 'skill',
                  summary:
                    outcome.decision === 'reject'
                      ? `用户拒绝运行脚本 ${scriptPreview.resolved.scriptPath}${reasonHint}`
                      : `脚本 ${scriptPreview.resolved.scriptPath} 审批超时（120秒）`,
                  llmOutput:
                    outcome.decision === 'reject'
                      ? `用户拒绝执行技能脚本 "${scriptPreview.resolved.slug}/${scriptPreview.resolved.scriptPath}"${reasonHint}。请不要重复请求同一脚本，改为直接采用安全的内置默认值或手动编写等效逻辑继续完成任务。`
                      : `等待用户审批技能脚本 "${scriptPreview.resolved.slug}/${scriptPreview.resolved.scriptPath}" 超时（120秒），已跳过执行。请改用安全默认方案继续完成代码生成。`,
                  durationMs: 0,
                };
                approvalBlocked = true;
              }
            }
          } else if (mcpRoute && needsMcpToolApproval(mcpRoute.server, mcpRoute.tool)) {
            const outcome = await approvalCoordinator.requestApproval({
              db,
              sessionId: session.id,
              runId,
              stepIndex,
              callId: call.id,
              toolSource: 'mcp',
              toolName: call.name,
              trustKey: `mcp:${mcpRoute.server.slug}:${mcpRoute.tool.name}`,
              title: `调用 MCP 工具：${mcpRoute.server.name} / ${mcpRoute.tool.name}`,
              summary:
                mcpRoute.tool.description ||
                `Agent 请求调用外部 MCP 服务「${mcpRoute.server.name}」的 ${mcpRoute.tool.name} 工具`,
              riskLevel: 'medium',
              argsPreview,
              signal: abortController.signal,
              emit,
            });

            if (outcome.decision === 'aborted' || abortController.signal.aborted) {
              break;
            }
            if (outcome.decision === 'reject' || outcome.decision === 'timeout') {
              const reasonHint = outcome.reason ? `（说明：${outcome.reason}）` : '';
              toolRes = {
                ok: false,
                toolName: call.name,
                toolSource: 'mcp',
                summary:
                  outcome.decision === 'reject'
                    ? `用户拒绝调用 MCP 工具 ${mcpRoute.tool.name}${reasonHint}`
                    : `MCP 工具 ${mcpRoute.tool.name} 审批超时（120秒）`,
                llmOutput:
                  outcome.decision === 'reject'
                    ? `用户拒绝调用 MCP 工具 "${mcpRoute.server.slug}/${mcpRoute.tool.name}"${reasonHint}。请调整方案，不依赖该外部调用直接继续完成任务。`
                    : `MCP 工具 "${mcpRoute.server.slug}/${mcpRoute.tool.name}" 审批超时（120秒），已跳过调用。请改用不依赖该外部服务的方案继续完成任务。`,
                durationMs: 0,
              };
              approvalBlocked = true;
            }
          } else if (
            pluginRoute &&
            (!pluginRoute.readOnly || pluginRoute.permissions.includes('network'))
          ) {
            const outcome = await approvalCoordinator.requestApproval({
              db,
              sessionId: session.id,
              runId,
              stepIndex,
              callId: call.id,
              toolSource: 'plugin',
              toolName: call.name,
              trustKey: `plugin:${pluginRoute.pluginId}:${pluginRoute.toolName}`,
              title: `调用插件工具：${pluginRoute.pluginId} / ${pluginRoute.toolName}`,
              summary:
                pluginRoute.description ||
                (pluginRoute.permissions.includes('network')
                  ? `Agent 请求执行含网络访问权限的第三方插件「${pluginRoute.pluginId}」工具 ${pluginRoute.toolName}`
                  : `Agent 请求执行第三方插件「${pluginRoute.pluginId}」提供的非只读工具 ${pluginRoute.toolName}`),
              riskLevel: 'high',
              argsPreview,
              signal: abortController.signal,
              emit,
            });

            if (outcome.decision === 'aborted' || abortController.signal.aborted) {
              break;
            }
            if (outcome.decision === 'reject' || outcome.decision === 'timeout') {
              const reasonHint = outcome.reason ? `（说明：${outcome.reason}）` : '';
              toolRes = {
                ok: false,
                toolName: call.name,
                toolSource: 'plugin',
                summary:
                  outcome.decision === 'reject'
                    ? `用户拒绝调用插件工具 ${pluginRoute.toolName}${reasonHint}`
                    : `插件工具 ${pluginRoute.toolName} 审批超时（120秒）`,
                llmOutput:
                  outcome.decision === 'reject'
                    ? `用户拒绝调用第三方插件工具 "${pluginRoute.pluginId}/${pluginRoute.toolName}"${reasonHint}。请改用内置工具或安全替代方案继续完成任务。`
                    : `插件工具 "${pluginRoute.pluginId}/${pluginRoute.toolName}" 审批超时（120秒），已跳过执行。请改用内置方案继续完成任务。`,
                durationMs: 0,
              };
              approvalBlocked = true;
            }
          }

          if (!approvalBlocked) {
            if (mcpRoute) {
              const mcpRes = await mcpManager.callTool(
                mcpRoute.server,
                mcpRoute.tool.name,
                call.arguments,
                abortController.signal,
              );
              toolRes = {
                ok: mcpRes.ok,
                toolName: call.name,
                toolSource: 'mcp',
                summary: mcpRes.summary,
                llmOutput: mcpRes.output,
                durationMs: mcpRes.durationMs,
              };
            } else if (pluginRoute) {
              const pluginRes = await pluginWorkerRunner.invokeTool(
                pluginRoute.pluginId,
                pluginRoute.toolName,
                call.arguments,
                pluginRoute.config,
                pluginRoute.secrets,
                abortController.signal,
              );
              toolRes = {
                ok: pluginRes.ok,
                toolName: call.name,
                toolSource: 'plugin',
                summary: pluginRes.summary,
                llmOutput: pluginRes.output,
                durationMs: pluginRes.durationMs,
              };
            } else {
              toolRes = await executeAgentTool(call, {
                db,
                workspace,
                frontendStack,
                backendStack,
                availableSkillSlugs: catalogSlugs,
                attachments: attachmentTextFiles,
                imageAttachments: sessionImageAssets,
                signal: abortController.signal,
                planModeOnly: isPlanMode,
              });
            }
          }

          if (!toolRes) {
            continue;
          }

          if (toolRes.loadedSkillSlug) {
            usedSkills.add(toolRes.loadedSkillSlug);
          }

          if (toolRes.tasksUpdate && toolRes.tasksUpdate.length > 0) {
            progress.updateTasks(toolRes.tasksUpdate);
            await emit({
              event: 'task_list_update',
              data: {
                runId,
                tasks: toolRes.tasksUpdate,
              },
            });
          }

          if (toolRes.submittedPlan) {
            submittedPlan = toolRes.submittedPlan;
            await emit({
              event: 'plan_ready',
              data: {
                runId,
                plan: toolRes.submittedPlan,
              },
            });
          }

          if (toolRes.fileEvent) {
            hasRunVerifySinceLastEdit = false;
            stepRanVerifyOk = false;
            const streamed = stepStreamedFiles.get(call.id);
            const alreadyStreamedExact =
              toolRes.fileEvent.action === 'upsert' &&
              streamed !== undefined &&
              streamed.path === toolRes.fileEvent.path &&
              streamed.content === (toolRes.fileEvent.content ?? '');

            if (alreadyStreamedExact) {
              if (!streamed.ended) {
                await emit({
                  event: 'file_end',
                  data: { path: toolRes.fileEvent.path },
                });
              }
            } else {
              await emit({
                event: 'file_start',
                data: { path: toolRes.fileEvent.path, action: toolRes.fileEvent.action },
              });
              if (toolRes.fileEvent.action === 'upsert' && toolRes.fileEvent.content !== undefined) {
                await emit({
                  event: 'file_delta',
                  data: { path: toolRes.fileEvent.path, delta: toolRes.fileEvent.content },
                });
              }
              await emit({
                event: 'file_end',
                data: { path: toolRes.fileEvent.path },
              });
            }
          }

          if (toolRes.verifyResult) {
            hasRunVerifySinceLastEdit = true;
            stepRanVerifyOk = toolRes.verifyResult.ok;
            const verifyTrack = progress.recordVerifyResult(
              toolRes.verifyResult.ok,
              toolRes.verifyResult.errors,
            );
            if (verifyTrack.hitSameErrorFingerprint) {
              stepVerifyHitSameError = true;
            }
            if (toolRes.verifyResult.entryFile) {
              lastVerifyEntryFile = toolRes.verifyResult.entryFile;
            }
            await emit({
              event: 'verify_result',
              data: {
                runId,
                stepIndex,
                ok: toolRes.verifyResult.ok,
                errorCount: toolRes.verifyResult.errors.length,
                errors: toolRes.verifyResult.errors,
                warnings: toolRes.verifyResult.warnings,
              },
            });
          }

          await emit({
            event: 'tool_result',
            data: {
              runId,
              stepIndex,
              callId: call.id,
              toolName: call.name,
              ok: toolRes.ok,
              summary: toolRes.summary,
              durationMs: toolRes.durationMs,
            },
          });

          createGenerationStep(db, {
            runId,
            stepIndex,
            callId: call.id,
            kind: call.name === 'verify_build' ? 'verify' : 'tool_call',
            toolName: call.name,
            toolSource,
            argsPreview,
            resultSummary: toolRes.summary,
            isError: !toolRes.ok,
            durationMs: toolRes.durationMs,
          });

          agentMessages.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: toolRes.llmOutput,
            isError: !toolRes.ok,
          });
        }
      }

      await emit({
        event: 'step_end',
        data: { runId, stepIndex, usage: stepUsage },
      });

      if (abortController.signal.aborted) {
        break;
      }

      if (!isPlanMode) {
        pushedGuidanceInCurrentStep = false;
        const stepProgress = progress.recordStepEnd(workspace.getFileMap());

        // 3. 恶性打转检测与熔断：同一编译错误指纹连出 2 次，或连续 3 步工作区与任务均零进展
        if (progress.stuckNudgeInjected) {
          if (stepVerifyHitSameError) {
            isStuck = true;
            forcedStopReason = 'stuck_loop';
            stuckHint = progress.lastVerifyErrors[0]
              ? `连续多次修复仍触发相同编译报错：${progress.lastVerifyErrors[0].slice(0, 180)}`
              : '连续多次编译预检触发相同错误，已自动止损';
            break;
          }
          if (
            !stepProgress.madeProgress &&
            (progress.stuckNudgeSource === 'no_progress' || progress.noProgressSteps >= 2)
          ) {
            isStuck = true;
            forcedStopReason = 'stuck_loop';
            stuckHint = '换策略提醒后仍无代码变更或任务推进，已自动止损';
            break;
          }
          if (progress.lastVerifyOk === true && stepProgress.madeProgress) {
            progress.stuckNudgeSource = null;
          }
        } else if (stepVerifyHitSameError || progress.noProgressSteps >= 3) {
          progress.stuckNudgeInjected = true;
          progress.stuckNudgeSource = stepVerifyHitSameError ? 'verify' : 'no_progress';
          const stuckNudgeMsg = stepVerifyHitSameError
            ? `【换策略排查提醒】verify_build 已连续 ${progress.sameVerifyErrorStreak} 次命中相同报错（${progress.lastVerifyErrors.slice(0, 3).join('；')}）。请停止相似微调，立刻通过 read_file 核对报错文件上下文并更换修复策略（如检查导入路径、类型或白名单依赖）；若再次触发同一报错将自动止损。`
            : `【换策略排查提醒】已连续 ${progress.noProgressSteps} 步未产生代码变更或任务推进。请停止重复读取探索，立刻直接编写或修补核心文件并推进 update_task_list；若下一步仍无进展将自动止损。`;
          pushAgentGuidance(stuckNudgeMsg);
        }

        const stepHadNonFinalTools = executedCalls.some(
          (call) => call.name !== 'verify_build' && call.name !== 'update_task_list',
        );
        const stepConvergedCleanly =
          stepRanVerifyOk &&
          hasRunVerifySinceLastEdit &&
          progress.lastVerifyOk === true &&
          !progress.hasUnfinishedTasks();
        lastStepStillWorking =
          !stepConvergedCleanly &&
          (stepHadNonFinalTools ||
            progress.hasUnfinishedTasks() ||
            progress.lastVerifyOk === false ||
            (workspace.hasChanges() && !hasRunVerifySinceLastEdit));

        if (Date.now() - runStartTime >= maxAgentDurationMs) {
          forcedStopReason = 'max_duration';
          break;
        }

        // 到达当前阶段末且仍有未完成任务 / verify_build 未通过 / 仍在写码时，按准入条件尝试同 Run 自动续跑
        if (stepIndex === stageEndStep) {
          const needsMoreWork =
            progress.hasUnfinishedTasks() ||
            progress.lastVerifyOk === false ||
            (workspace.hasChanges() && !hasRunVerifySinceLastEdit) ||
            lastStepStillWorking;

          if (needsMoreWork) {
            const continueOutcome = await tryAutoContinue(stepIndex);
            if (continueOutcome === 'continued') {
              continue;
            }
            if (continueOutcome === 'quota_exhausted') {
              break;
            }
          }
        }
      }
    }

    if (abortController.signal.aborted) {
      if (finalizeAbortedContinuationHook && (await finalizeAbortedContinuationHook())) {
        return;
      }
      const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;
      updateMessageStatus(db, assistantMessage.id, {
        content: getAccumulatedExplanation() || '生成已中止',
        status: 'aborted',
        errorMessage: '用户中止了本次生成',
        tokenUsage,
      });
      finalizeRunRecord('aborted', {
        stopReason: 'aborted',
        errorCode: 'ABORTED',
        errorMessage: '用户中止了本次生成',
      });
      await emitAbortedEvent();
      return;
    }

    if (shouldFallbackToFast && !isPlanMode) {
      await runFastPipeline();
      return;
    }

    const tokenUsage: TokenUsage | null = hasUsage ? mergedUsage : null;

    if (isPlanMode) {
      const prose = getAccumulatedExplanation();
      const finalPlan =
        submittedPlan ??
        buildFallbackPlanFromText(request.prompt, prose, workspaceSeedFiles, defaultEntry);
      if (!submittedPlan) {
        await emit({
          event: 'plan_ready',
          data: { runId, plan: finalPlan },
        });
      }
      const displayProse =
        prose ||
        `已完成需求分析并生成只读执行计划（涉及 ${finalPlan.files.length} 个文件、${finalPlan.steps.length} 个步骤）。确认无误后点击「按计划开始构建」即可执行。`;
      const storedContent = `${displayProse}\n\n${serializePlanComment(finalPlan)}`;
      updateMessageStatus(db, assistantMessage.id, {
        content: storedContent,
        status: 'completed',
        tokenUsage,
      });
      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: null,
        stopReason: 'completed',
        continuationCount: 0,
      });
      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: null,
          usage: tokenUsage,
          runId,
          durationMs,
          isByok,
          stopReason: 'completed',
          continuationCount: 0,
          canContinue: false,
          checkpointSummary: null,
        },
      });
      return;
    }

    const determineStopReason = (): AgentStopReason => {
      if (forcedStopReason === 'stuck_loop') {
        return 'stuck_loop';
      }
      if (forcedStopReason === 'quota_exhausted') {
        return 'quota_exhausted';
      }
      if (forcedStopReason === 'max_duration') {
        return 'max_duration';
      }
      if (progress.lastVerifyOk === false) {
        return 'verify_failed';
      }
      if (progress.hasUnfinishedTasks()) {
        return 'max_steps';
      }
      const hitStepCap = totalSteps >= stageEndStep;
      if (hitStepCap && lastStepStillWorking) {
        return 'max_steps';
      }
      return 'completed';
    };

    if (!workspace.hasChanges()) {
      const stopReason = determineStopReason();
      const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
        stopReason,
        baseVersion?.id ?? null,
      );
      updateMessageStatus(db, assistantMessage.id, {
        content: getAccumulatedExplanation() || '模型已完成回复（本次未包含代码文件变更）。',
        status: 'completed',
        tokenUsage,
      });
      const durationMs = finalizeRunRecord('completed', {
        resultVersionId: null,
        stopReason,
        continuationCount,
        checkpointJson,
      });
      await emit({
        event: 'done',
        data: {
          messageId: assistantMessage.id,
          versionId: null,
          usage: tokenUsage,
          runId,
          durationMs,
          isByok,
          stopReason,
          continuationCount,
          canContinue,
          checkpointSummary,
        },
      });
      return;
    }

    // 降级层 4：达到步数上限或收尾前存在未验证文件变更 -> 补跑 verify_build 后正常落库不丢代码
    if (!hasRunVerifySinceLastEdit) {
      const verifyRes = await verifyBuild({
        files: workspace.getFileMap(),
        frontendStack,
        backendStack,
        entryFile: lastVerifyEntryFile,
      });
      hasRunVerifySinceLastEdit = true;
      progress.recordVerifyResult(verifyRes.ok, verifyRes.errors);
      if (verifyRes.entryFile) {
        lastVerifyEntryFile = verifyRes.entryFile;
      }

      createGenerationStep(db, {
        runId,
        stepIndex: totalSteps,
        callId: null,
        kind: 'verify',
        toolName: 'verify_build',
        toolSource: 'builtin',
        argsPreview: { entry_file: verifyRes.entryFile, autoFinalize: true },
        resultSummary: verifyRes.ok
          ? `收尾编译预检通过（入口：${verifyRes.entryFile}，${verifyRes.durationMs}ms）`
          : `收尾编译预检发现 ${verifyRes.errors.length} 处错误（${verifyRes.durationMs}ms）`,
        isError: !verifyRes.ok,
        durationMs: verifyRes.durationMs,
      });

      await emit({
        event: 'verify_result',
        data: {
          runId,
          stepIndex: totalSteps,
          ok: verifyRes.ok,
          errorCount: verifyRes.errors.length,
          errors: verifyRes.errors,
          warnings: verifyRes.warnings,
        },
      });
    }

    const mergedFiles = workspace.getAllFiles();
    if (mergedFiles.length === 0) {
      throw new AppError(400, 'EMPTY_RESULT_FILES', '文件变更合并后为空，未创建新版本');
    }

    const entryFile = resolveEntryFile(
      lastVerifyEntryFile,
      frontendStack,
      backendStack,
      baseVersion,
      mergedFiles,
    );

    const changeSummary = workspace.getChangedSummary();
    const accumulatedExplanation = getAccumulatedExplanation();
    const versionTitle =
      artifactTitleHint ||
      (shouldAutoTitle ? buildAutoSessionTitle(request.prompt) : session.title);
    const versionSummary =
      artifactSummaryHint ||
      (accumulatedExplanation
        ? accumulatedExplanation.split('\n')[0].slice(0, 80)
        : `Agent 共变更 ${changeSummary.totalChanged} 个文件`);

    const assistantContent =
      accumulatedExplanation ||
      `已通过多步 Agent 工具链完成代码构建与编译预检，共变更 ${changeSummary.totalChanged} 个文件（新增 ${changeSummary.created.length}、修改 ${changeSummary.modified.length}、删除 ${changeSummary.deleted.length}）。`;

    const created = createAiVersionAtomic(db, {
      sessionId: session.id,
      parentVersionId: baseVersion?.id ?? null,
      triggerMessageId: assistantMessage.id,
      assistantContent,
      tokenUsage,
      frontendStack,
      backendStack,
      entryFile,
      title: versionTitle,
      summary: versionSummary,
      files: mergedFiles,
      providerId,
      modelName: model,
    });

    const stopReason = determineStopReason();
    const { checkpointJson, checkpointSummary, canContinue } = buildRunCheckpointPayload(
      stopReason,
      created.version.id,
    );

    const durationMs = finalizeRunRecord('completed', {
      resultVersionId: created.version.id,
      stopReason,
      continuationCount,
      checkpointJson,
    });

    await emit({
      event: 'version_created',
      data: {
        version: created.version,
        files: created.files,
      },
    });

    await emit({
      event: 'done',
      data: {
        messageId: assistantMessage.id,
        versionId: created.version.id,
        usage: tokenUsage,
        runId,
        durationMs,
        isByok,
        stopReason,
        continuationCount,
        canContinue,
        checkpointSummary,
      },
    });
  } catch (err) {
    const isAbort =
      abortController.signal.aborted || (err instanceof Error && err.name === 'AbortError');
    const partialText =
      activeState.parser?.getExplanationText() || getAccumulatedExplanation() || '';

    if (isAbort) {
      if (finalizeAbortedContinuationHook && (await finalizeAbortedContinuationHook())) {
        return;
      }
      if (assistantMessageId) {
        updateMessageStatus(db, assistantMessageId, {
          content: partialText || '生成已中止',
          status: 'aborted',
          errorMessage: '用户中止了本次生成',
          tokenUsage: hasUsage ? mergedUsage : null,
        });
      }
      finalizeRunRecord('aborted', {
        stopReason: 'aborted',
        errorCode: 'ABORTED',
        errorMessage: '用户中止了本次生成',
      });
      await emitAbortedEvent();
      return;
    }

    let code = 'GENERATION_FAILED';
    let message = '代码生成过程中发生未知错误';
    if (err instanceof AppError) {
      code = err.code;
      message = err.message;
    } else if (err instanceof ProviderRequestError) {
      code = err.code;
      message = err.message;
    } else if (err instanceof Error) {
      message = err.message;
    }

    if (assistantMessageId) {
      updateMessageStatus(db, assistantMessageId, {
        content: partialText,
        status: 'error',
        errorMessage: message,
        tokenUsage: hasUsage ? mergedUsage : null,
      });
    }

    finalizeRunRecord('error', {
      stopReason: 'error',
      errorCode: code,
      errorMessage: message,
    });

    try {
      await emit({
        event: 'error',
        data: {
          code,
          message,
          recoverable: true,
        },
      });
    } catch {
      // 忽略客户端已断连导致的写流失败
    }
  } finally {
    const consumedInput = mergedUsage.inputTokens ?? 0;
    const consumedOutput = mergedUsage.outputTokens ?? 0;
    const consumedCached = mergedUsage.cachedInputTokens ?? 0;

    try {
      if (consumedInput > 0 || consumedOutput > 0) {
        recordRunTokenUsage(
          db,
          ownerId,
          {
            inputTokens: consumedInput,
            outputTokens: consumedOutput,
            cachedInputTokens: consumedCached,
          },
          { isByok, ymd: quotaYmd },
        );
      } else if (finalStatus === 'error') {
        // 尚未消耗任何 token 且因上游连接/配置错误立即失败时返还本次预占配额次数
        releaseReservedRunQuota(db, ownerId, isByok, { ymd: quotaYmd, clientIpHash });
      }
    } catch (quotaErr) {
      console.warn(
        '[generation] 收尾配额记账异常:',
        quotaErr instanceof Error ? quotaErr.message : quotaErr,
      );
    }

    sessionLock.release(session.id, abortController);
    activeRunRegistry.markFinished(runId, finalStatus);
  }
}
