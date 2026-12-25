import {
  getBackendStackOption,
  getDefaultEntryFile,
  getFrontendStackOption,
  type AgentPlanSummary,
  type AgentRunCheckpoint,
  type AskUserQuestionItem,
  type BackendStack,
  type FrontendStack,
  type SkillItem,
  type TokenUsage,
  type Version,
  type VisualInspectAnchor,
} from '@snapbuild/shared';
import type { ResolvedQuestionAnswer } from '../../agent/questionCoordinator.js';
import type { AgentMcpToolRoute } from '../../mcp/mcpManager.js';
import type { AgentPluginToolRoute } from '../../plugins/pluginWorkerRunner.js';
import type {
  LLMAgentMessage,
  LLMAttachmentImage,
  LLMAttachmentTextFile,
  LLMBaseFile,
  LLMGenerateRequest,
  LLMHistoryMessage,
  LLMSessionImageAsset,
  LLMToolDefinition,
} from '../../llm/plugin.js';
import { ProviderRequestError } from '../../llm/providers/streamHelpers.js';
import {
  DYNAMIC_EXPLICIT_SKILLS_HEADING,
  PROMPT_CACHE_BOUNDARY_MARKER,
} from '../../llm/prompts.js';
import { sanitizeFilePath } from '../../security/pathSanitizer.js';

export const MAX_TOOL_CALLS_PER_STEP = 8;
export const MAX_QUESTIONS_PER_RUN = 1;
export const CONTEXT_FOLD_TOKEN_THRESHOLD = 105_000;
export const CONTINUATION_CONTEXT_FOLD_TOKEN_THRESHOLD = 85_000;
export const TOOL_OUTPUT_COMPRESS_THRESHOLD = 1200;
// 有效新增计费 Token 软上限（扣除 Prompt Cache 命中的重复前缀输入，仅计未缓存输入 + 输出）
export const AGENT_SOFT_TOKEN_BUDGET = 180_000;
export const STAGE_WRAPUP_REMAINING_SEC = 60;
export const AUTO_CONTINUE_MIN_REMAINING_SEC = 20;
export const FAST_LOCAL_EDIT_STAGE_STEPS = 12;
export const FAST_LOCAL_EDIT_MAX_TOTAL_STEPS = 20;
export const MAX_EXTERNAL_AGENT_TOOLS = 40;
export const ARCHITECT_BRIEF_MAX_CHARS = 3500;
export const VISION_BRIDGE_MAX_CHARS = 4000;
export const STUCK_CONSULT_MAX_CHARS = 2400;
export const STUCK_CONSULT_MAX_PER_RUN = 1;
export const INHERITED_STYLE_SPEC_MAX_CHARS = 6000;

const BUILD_OR_EDIT_INTENT_RE =
  /(?:做|建|写|生成|开发|设计|创建|修改|改|加|删|修复|重构|优化|实现|页面|网站|应用|系统|看板|组件|按钮|接口|代码|官网|游戏|商城|表单|登录|卡片|图表|配色|风格|样式|build|create|make|fix|add|edit|page|app|site|ui|dashboard|react|vue|html|css|https?:\/\/)/i;

const CONVERSATIONAL_ONLY_PROMPT_RE =
  /^(?:你好[呀啊吗嘛哦~～]?|您好[呀啊]?|嗨+|哈喽|喂+|在吗|在不在|早安|早上好|下午好|晚上好|谢谢|多谢|感谢|拜拜|再见|hello|hi|hey|yo|ping|test|测试一下|测试|(?:这|这个|你|它|这里|平台|工具|网站|snapbuild)?(?:是)?(?:免费|收费|要钱|付费)(?:的)?(?:吗|么)?|(?:怎么|如何)(?:收费|付费|计费|用|使用)(?:呢|呀|吗)?|(?:你是谁|你叫什么|你能做什么|你可以做什么|有什么功能|介绍一下你自己|帮我介绍一下)(?:呀|呢|吗)?)[!！?？。.，,、~～\s]*$/i;

/**
 * 窄口径识别纯寒暄/平台能力或收费咨询（无代码构建/修改诉求），
 * 用于跳过思考简报与 Fast 强制代码重试，避免对“你好 / 免费?”擅自生成整套应用。
 */
export function isLikelyConversationalOnlyPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 32) {
    return false;
  }
  if (BUILD_OR_EDIT_INTENT_RE.test(trimmed)) {
    return false;
  }
  return CONVERSATIONAL_ONLY_PROMPT_RE.test(trimmed);
}

const FULL_REBUILD_INTENT_RE =
  /(?:从零|重新做|全部重写|彻底重构|整体改版|换一套风格|全新制作|新建一个|做一个完整|rebuild from scratch|redesign everything)/i;

/**
 * 识别针对已有工程的局部微调意图（Fast Apply 极速通道）：
 * - 工作区已有代码且满足以下条件之一时跳过耗时的思考简报预研，直接进入执行模型局部修补：
 *   1. 用户携带画布视觉点选锚点（inspectAnchors）或 @ 指定文件，且不包含整站重做诉求；
 *   2. 简短局部调整指令（<= 140 字）包含改文案/改色/改间距/修复/调整等明确微调信号且不涉及整站重做。
 */
export function isTargetedLocalEditPrompt(params: {
  prompt: string;
  hasExistingFiles: boolean;
  inspectAnchorsCount?: number;
  mentionedFilesCount?: number;
  hasAttachments?: boolean;
}): boolean {
  if (!params.hasExistingFiles) {
    return false;
  }
  const trimmed = params.prompt.trim();
  if (!trimmed || FULL_REBUILD_INTENT_RE.test(trimmed)) {
    return false;
  }
  if ((params.inspectAnchorsCount ?? 0) > 0) {
    return true;
  }
  if ((params.mentionedFilesCount ?? 0) > 0 && trimmed.length <= 260) {
    return true;
  }
  if (params.hasAttachments) {
    return false;
  }
  if (
    trimmed.length <= 140 &&
    /(?:把|将|修改|改成|换成|调整|调大|调小|加一个|删掉|去掉|隐藏|显示|修复|改下|微调|颜色|字体|文案|标题|间距|圆角|对齐|按钮|change|update|fix|tweak|adjust|rename|remove|hide)/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * 智能双阶段接力门控（v0.28.0）：
 * - 单模型模式下不再对自身多发一次 40s+ 的前置简报请求，直接由执行模型带着原生工具首步推进；
 * - 双模型模式下，仅在新项目首版、技术栈切换、显式整站重构或超长多模块复杂需求时启用思考模型架构简报；
 * - 常规增量迭代与局部修改直接由执行模型读取工作区并就地修补，显著降低首字延迟与冗余 Token。
 */
export function shouldRunArchitectBriefTurn(params: {
  activeMode: 'agent' | 'fast' | 'plan';
  effectiveEnableDualAgent: boolean;
  hasDistinctThinkingModel: boolean;
  thinkingModelConfigured: boolean;
  hasBaseVersion: boolean;
  stackChanged: boolean;
  prompt: string;
  approvedPlanText?: string | null;
  isPureConversationalTurn: boolean;
  isFastLocalEditTurn: boolean;
  isContinuation: boolean;
  hasParentRun: boolean;
  initialContinuationDepth: number;
  isAutoHeal: boolean;
}): boolean {
  if (
    params.activeMode !== 'agent' ||
    !params.effectiveEnableDualAgent ||
    !params.hasDistinctThinkingModel ||
    !params.thinkingModelConfigured ||
    Boolean(params.approvedPlanText) ||
    params.isPureConversationalTurn ||
    params.isFastLocalEditTurn ||
    params.isContinuation ||
    params.hasParentRun ||
    params.initialContinuationDepth > 0 ||
    params.isAutoHeal
  ) {
    return false;
  }

  // 新建项目或技术栈切换：由思考模型前置规划架构与模块边界
  if (!params.hasBaseVersion || params.stackChanged) {
    return true;
  }

  // 已有项目增量迭代：仅在显式要求整站重构或长篇多模块需求时才调用独立思考模型
  const trimmed = params.prompt.trim();
  if (FULL_REBUILD_INTENT_RE.test(trimmed)) {
    return true;
  }
  return trimmed.length > 260;
}

// 严格限定的无副作用只读内置工具集合，允许同一 Agent 步内相邻调用通过 Promise.all 并行执行
export function computeEffectiveBillableTokens(usage: TokenUsage | null | undefined): number {
  if (!usage) return 0;
  const input = Math.max(0, usage.inputTokens ?? 0);
  const cached = Math.max(0, Math.min(input, usage.cachedInputTokens ?? 0));
  const output = Math.max(0, usage.outputTokens ?? 0);
  return input - cached + output;
}

export interface AgentStageBudget {
  stageStepSpan: number;
  stageEndStep: number;
  effectiveMaxTotalSteps: number;
  effectiveMaxAutoContinuations: number;
}

/**
 * 按任务类型分配单阶段与整轮步数预算：
 * - Plan 模式：只读探索与交方案，封顶 6 步且关闭自动续跑；
 * - 局部微调通道（点选锚点 / @文件 / 简短定向修改）：首阶段封顶 12 步、总步数硬帽 20 步、最多续跑 1 次，避免小改动跑偏膨胀；
 * - 新建与复杂整站构建：吃满站点配置的完整阶段步数、续跑次数与总步数硬帽。
 */
export function resolveInitialAgentStageBudget(params: {
  isPlanMode: boolean;
  isFastLocalEditTurn: boolean;
  maxAgentSteps: number;
  maxTotalAgentSteps: number;
  maxAutoContinuations: number;
}): AgentStageBudget {
  const safeMaxAgentSteps = Math.max(1, params.maxAgentSteps);
  const safeMaxTotalSteps = Math.max(safeMaxAgentSteps, params.maxTotalAgentSteps);
  const safeMaxAutoContinuations = Math.max(0, params.maxAutoContinuations);

  if (params.isPlanMode) {
    const planSteps = Math.min(safeMaxAgentSteps, 6);
    return {
      stageStepSpan: planSteps,
      stageEndStep: planSteps,
      effectiveMaxTotalSteps: planSteps,
      effectiveMaxAutoContinuations: 0,
    };
  }

  if (params.isFastLocalEditTurn) {
    const stageStepSpan = Math.min(safeMaxAgentSteps, FAST_LOCAL_EDIT_STAGE_STEPS);
    const effectiveMaxTotalSteps = Math.min(
      safeMaxTotalSteps,
      Math.max(stageStepSpan, FAST_LOCAL_EDIT_MAX_TOTAL_STEPS),
    );
    return {
      stageStepSpan,
      stageEndStep: Math.min(stageStepSpan, effectiveMaxTotalSteps),
      effectiveMaxTotalSteps,
      effectiveMaxAutoContinuations: Math.min(safeMaxAutoContinuations, 1),
    };
  }

  return {
    stageStepSpan: safeMaxAgentSteps,
    stageEndStep: Math.min(safeMaxAgentSteps, safeMaxTotalSteps),
    effectiveMaxTotalSteps: safeMaxTotalSteps,
    effectiveMaxAutoContinuations: safeMaxAutoContinuations,
  };
}

/**
 * 仅在真正逼近总耗时硬帽，或已无自动续跑额度且逼近最终步数硬顶时，才注入阶段收尾预警；
 * 避免第一阶段仍有自动续跑额度时过早催停，与同 Run 自动续跑机制打架。
 */
export function shouldInjectStageWrapUpNudge(params: {
  stepIndex: number;
  stageEndStep: number;
  maxTotalAgentSteps: number;
  continuationCount: number;
  effectiveMaxAutoContinuations: number;
  remainingDurationMs: number;
}): boolean {
  if (params.stepIndex <= 1) {
    return false;
  }
  if (params.remainingDurationMs <= STAGE_WRAPUP_REMAINING_SEC * 1000) {
    return true;
  }
  const hasRemainingAutoContinuations =
    params.continuationCount < params.effectiveMaxAutoContinuations &&
    params.stageEndStep < params.maxTotalAgentSteps;
  if (hasRemainingAutoContinuations) {
    return false;
  }
  const remainingStepsAfterCurrent = params.stageEndStep - params.stepIndex;
  return params.stageEndStep <= 4
    ? remainingStepsAfterCurrent <= 1
    : remainingStepsAfterCurrent <= 2;
}

export const READ_ONLY_TOOLS = new Set([
  'list_files',
  'read_file',
  'search_files',
  'load_skill',
  'read_skill_resource',
  'read_attachment',
  'web_search',
  'fetch_url',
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

export function sanitizeSourceLoc(raw: string | null | undefined): string | null {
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

export function sanitizeInspectAnchors(
  raw: VisualInspectAnchor[] | undefined,
): VisualInspectAnchor[] {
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

export function sanitizeMentionedFiles(raw: string[] | undefined): string[] {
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

export function serializePlanComment(plan: AgentPlanSummary): string {
  // 转义 < 与 >，防止计划文本包含 "-->" 时提前截断 HTML 注释导致持久化计划解析失败
  const escapedJson = JSON.stringify(plan).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<!-- SNAPBUILD_PLAN_JSON:${escapedJson} -->`;
}

const SNAPBUILD_PLAN_COMMENT_RE = /<!--\s*SNAPBUILD_PLAN_JSON:([\s\S]*?)-->/g;

/** 从已落库的助手消息正文中解析持久化的计划卡（与前端 extractPlanFromMessageContent 同规则） */
export function extractPlanFromMessageContent(content: string): AgentPlanSummary | null {
  if (!content || !content.includes('SNAPBUILD_PLAN_JSON:')) return null;
  SNAPBUILD_PLAN_COMMENT_RE.lastIndex = 0;
  let lastRaw: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = SNAPBUILD_PLAN_COMMENT_RE.exec(content)) !== null) {
    if (match[1]) lastRaw = match[1].trim();
  }
  if (!lastRaw) return null;
  try {
    const parsed = JSON.parse(lastRaw) as Partial<AgentPlanSummary>;
    if (parsed && typeof parsed.title === 'string' && typeof parsed.goal === 'string') {
      const visualDirection =
        typeof parsed.visualDirection === 'string' && parsed.visualDirection.trim()
          ? parsed.visualDirection.trim().slice(0, 400)
          : undefined;
      const styleSkills = Array.isArray(parsed.styleSkills)
        ? Array.from(
            new Set(
              parsed.styleSkills
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .map((s) => s.trim().toLowerCase().slice(0, 64)),
            ),
          ).slice(0, 6)
        : [];
      const styleSpecPaths = Array.isArray(parsed.styleSpecPaths)
        ? Array.from(
            new Set(
              parsed.styleSpecPaths
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .map((s) => s.trim().slice(0, 180)),
            ),
          ).slice(0, 6)
        : [];
      return {
        title: parsed.title,
        goal: parsed.goal,
        files: Array.isArray(parsed.files) ? parsed.files : [],
        steps: Array.isArray(parsed.steps) ? parsed.steps : [],
        ...(Array.isArray(parsed.risks) && parsed.risks.length > 0 ? { risks: parsed.risks } : {}),
        ...(visualDirection ? { visualDirection } : {}),
        ...(styleSkills.length > 0 ? { styleSkills } : {}),
        ...(styleSpecPaths.length > 0 ? { styleSpecPaths } : {}),
      };
    }
  } catch {
    // 忽略格式异常的计划注释
  }
  return null;
}

/**
 * 取同一会话历史中最近一份已完成的计划卡（按时间倒序查找助手消息里的 SNAPBUILD_PLAN_JSON 注释）。
 * 当前轮的助手消息尚未完成，天然不会命中。
 */
export function findLatestSessionPlan(
  messages: Array<{ role: string; status?: string; content: string }>,
): AgentPlanSummary | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'assistant') continue;
    if (m.status !== undefined && m.status !== 'completed') continue;
    const plan = extractPlanFromMessageContent(m.content);
    if (plan && (plan.files.length > 0 || plan.steps.length > 0)) {
      return plan;
    }
  }
  return null;
}

/** 把上一版计划压缩成可注入上下文的文本（控制长度，避免挤占上下文） */
export function formatPreviousPlanForPrompt(plan: AgentPlanSummary): string {
  const lines: string[] = [
    `标题：${plan.title}`,
    `目标：${plan.goal.slice(0, 600)}`,
  ];
  if (plan.visualDirection && plan.visualDirection.trim()) {
    lines.push(`视觉方向：${plan.visualDirection.trim().slice(0, 360)}`);
  }
  if (plan.styleSkills && plan.styleSkills.length > 0) {
    lines.push(`选定风格技能：${plan.styleSkills.join(', ')}`);
  }
  if (plan.styleSpecPaths && plan.styleSpecPaths.length > 0) {
    lines.push(`已参考风格规范：${plan.styleSpecPaths.join(', ')}`);
  }
  lines.push(
    '涉及文件：',
    ...plan.files.slice(0, 25).map((f) => `- [${f.action}] ${f.path}：${f.description}`),
    '实施步骤：',
    ...plan.steps.slice(0, 12).map((s, i) => `${i + 1}. ${s}`),
  );
  if (plan.risks && plan.risks.length > 0) {
    lines.push('风险提示：', ...plan.risks.slice(0, 6).map((r) => `- ${r}`));
  }
  return lines.join('\n').slice(0, 6000);
}

/** Plan 模式多轮修订：注入上一版完整计划 + 修订规则（历史消息会被截断，计划注释常被裁掉） */
export function buildPreviousPlanContextMessage(plan: AgentPlanSummary): string {
  return [
    '【上一版执行计划（同一会话中最近一次已提交的计划）】',
    formatPreviousPlanForPrompt(plan),
    '',
    '【多轮规划修订规则】本轮是对上述已有计划的补充或修订：请直接在上一版计划基础上按用户最新要求调整，不要从零重做；不要重复加载对话中已经加载过的技能或规范，也不要对（可能为空的）工作区反复 list_files / search_files；分析收敛后必须调用 `submit_plan`，提交包含完整文件清单与实施步骤的更新后计划（未被修改的部分也要保留在内）。',
  ].join('\n');
}

/** Plan 模式收尾补救步的提醒：要求立即调用 submit_plan */
export function buildPlanSubmitRecoveryNudge(
  prompt: string,
  previousPlan: AgentPlanSummary | null,
): string {
  const latest = prompt.trim().replace(/\s+/g, ' ').slice(0, 300);
  return [
    '【规划收尾提醒】本轮规划尚未调用 `submit_plan` 提交计划。现在是最后一次补救机会，本步只提供 `submit_plan` 工具。',
    `请立即调用 \`submit_plan\`，提交完整的结构化计划（title、goal、files、steps${previousPlan ? '，并保留 risks（如有）' : ''}），纳入用户最新要求${latest ? `：「${latest}」` : ''}。`,
    previousPlan
      ? '对话中已有上一版计划：请在其文件清单与实施步骤基础上按最新要求修订，并完整提交（未改动的文件与步骤也要保留）。'
      : '请基于目前已掌握的信息直接给出合理的文件清单与实施步骤。',
    '不要输出长篇说明，也不要尝试调用其他工具。',
  ].join('\n');
}

export function buildFallbackPlanFromText(
  prompt: string,
  text: string,
  baseFiles: Array<{ path: string }>,
  defaultEntry: string,
  previousPlan?: AgentPlanSummary | null,
  runtimeStyleMeta?: {
    styleSkills?: string[];
    styleSpecPaths?: string[];
  },
): AgentPlanSummary {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const mergedStyleSkills = Array.from(
    new Set([...(previousPlan?.styleSkills ?? []), ...(runtimeStyleMeta?.styleSkills ?? [])]),
  ).slice(0, 6);
  const mergedStyleSpecPaths = Array.from(
    new Set([...(previousPlan?.styleSpecPaths ?? []), ...(runtimeStyleMeta?.styleSpecPaths ?? [])]),
  ).slice(0, 6);

  // 同一会话已有上一版计划：保留其标题、文件清单与步骤，仅标注本轮补充要求，避免退化成默认的单文件 3 步模板
  if (previousPlan && (previousPlan.files.length > 0 || previousPlan.steps.length > 0)) {
    const latest = prompt.trim().replace(/\s+/g, ' ').slice(0, 160);
    const refinementNote = latest ? `结合本轮补充要求「${latest}」复核并落实上述计划` : '';
    const steps = previousPlan.steps.length > 0 ? [...previousPlan.steps] : [];
    if (refinementNote && !steps.includes(refinementNote)) {
      steps.push(refinementNote);
    }
    const proseGoal = lines.find((l) => !/^(\d+[.、)]|[-*•#])/.test(l))?.slice(0, 320);
    return {
      title: previousPlan.title || prompt.trim().slice(0, 36) || '实现执行计划',
      goal:
        previousPlan.goal ||
        proseGoal ||
        `围绕「${prompt.slice(0, 120)}」完成分步设计与代码实现`,
      files:
        previousPlan.files.length > 0
          ? previousPlan.files.map((f) => ({ ...f }))
          : baseFiles.length > 0
            ? baseFiles.slice(0, 6).map((f) => ({
                path: f.path,
                action: 'modify' as const,
                description: '按本轮需求调整结构与交互实现',
              }))
            : [{ path: defaultEntry, action: 'create' as const, description: '构建核心页面布局与主交互逻辑' }],
      steps: steps.length > 0 ? steps : ['按上一版计划逐步完成实现并校验编译通过'],
      ...(previousPlan.risks && previousPlan.risks.length > 0
        ? { risks: [...previousPlan.risks] }
        : {}),
      ...(previousPlan.visualDirection ? { visualDirection: previousPlan.visualDirection } : {}),
      ...(mergedStyleSkills.length > 0 ? { styleSkills: mergedStyleSkills } : {}),
      ...(mergedStyleSpecPaths.length > 0 ? { styleSpecPaths: mergedStyleSpecPaths } : {}),
    };
  }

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
    ...(mergedStyleSkills.length > 0 ? { styleSkills: mergedStyleSkills } : {}),
    ...(mergedStyleSpecPaths.length > 0 ? { styleSpecPaths: mergedStyleSpecPaths } : {}),
  };
}

export function buildAutoSessionTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/^(请帮我|帮我|请|做一个|创建一个|生成一个|设计一个|开发一个|写一个)/, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!cleaned) {
    return '新建应用项目';
  }
  return cleaned.length > 24 ? `${cleaned.slice(0, 24)}...` : cleaned;
}

export function resolveEntryFile(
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

export function isToolCallingUnsupportedError(err: unknown): boolean {
  if (!(err instanceof ProviderRequestError)) {
    return false;
  }
  if (err.status !== 400 && err.status !== 422) {
    return false;
  }
  return /(tool|function|tool_choice|function_call|not\s+support|unsupported)/i.test(err.message);
}

export function estimateTextTokens(text: string): number {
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

export function estimateAgentContextTokens(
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
    if ((msg.role === 'user' || msg.role === 'tool') && msg.images && msg.images.length > 0) {
      total += msg.images.length * 1200;
    }
  }
  return total;
}

/**
 * 裁剪历史轮次中过旧的浏览器调试截图，仅保留最近 keepLatestImageTurns 个带图工具消息的像素数据，
 * 避免连续多轮实机截图排查撑爆上下文 Token 预算。
 */
export function pruneOldToolImagesInPlace(
  messages: LLMAgentMessage[],
  keepLatestImageTurns = 2,
): boolean {
  const imageToolIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'tool' && msg.images && msg.images.length > 0) {
      imageToolIndices.push(i);
    }
  }
  if (imageToolIndices.length <= keepLatestImageTurns) {
    return false;
  }
  const pruneCount = imageToolIndices.length - keepLatestImageTurns;
  for (let k = 0; k < pruneCount; k++) {
    const idx = imageToolIndices[k];
    const msg = messages[idx];
    if (msg.role === 'tool' && msg.images && msg.images.length > 0) {
      const { images: _dropped, ...rest } = msg;
      messages[idx] = rest;
    }
  }
  return true;
}

/**
 * 仅在累计上下文超过阈值时执行一次安全折叠，保留前 2 轮与最近 4 轮完整：
 * 1. 优先识别已被后续修改或重读的过期 `read_file` 输出，将其精准压缩为 1 行存根；
 * 2. 对其余超出阈值的中间轮次工具输出执行截断并剥离过期截图，避免日常多步任务原地改写早期消息击穿 Prompt Cache。
 */
export function foldMiddleToolOutputsInPlace(messages: LLMAgentMessage[]): boolean {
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

  // 记录每个文件最后一次被 read_file / write_file / patch_file / multi_patch_file / replace_lines / delete_file 触及的消息下标
  const callMetaById = new Map<string, { name: string; filePath: string | null }>();
  const latestTouchByFile = new Map<string, number>();
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === 'assistant' && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        const rawPath =
          tc.arguments && typeof tc.arguments.path === 'string'
            ? tc.arguments.path.trim().replace(/\\/g, '/').replace(/^\.\/+/, '')
            : null;
        callMetaById.set(tc.id, { name: tc.name, filePath: rawPath || null });
      }
    } else if (msg.role === 'tool') {
      const meta = callMetaById.get(msg.toolCallId);
      if (
        meta?.filePath &&
        (meta.name === 'read_file' ||
          meta.name === 'write_file' ||
          meta.name === 'patch_file' ||
          meta.name === 'multi_patch_file' ||
          meta.name === 'replace_lines' ||
          meta.name === 'delete_file')
      ) {
        latestTouchByFile.set(meta.filePath, i);
      }
    }
  }

  const foldStartTurn = headKeep;
  const foldEndTurn = turns.length - tailKeep;
  let changed = false;

  for (let t = foldStartTurn; t < foldEndTurn; t++) {
    const { start, end } = turns[t];
    for (let i = start; i <= end; i++) {
      const msg = messages[i];
      if (msg.role !== 'tool') continue;

      const meta = callMetaById.get(msg.toolCallId);
      const isStaleReadFile = Boolean(
        meta &&
          meta.name === 'read_file' &&
          meta.filePath &&
          (latestTouchByFile.get(meta.filePath) ?? -1) > i &&
          msg.content.length > 260,
      );
      if (isStaleReadFile && meta?.filePath) {
        const { images: _dropped, ...rest } = msg;
        messages[i] = {
          ...rest,
          content: `[上下文压缩] 已折叠过期 read_file(${meta.filePath}) 快照（原长 ${msg.content.length} 字符，该文件已在后续步骤修改或重读）。`,
        };
        changed = true;
        continue;
      }

      const hasImages = Boolean(msg.images && msg.images.length > 0);
      if (msg.content.length <= TOOL_OUTPUT_COMPRESS_THRESHOLD && !hasImages) {
        continue;
      }
      const { images: _dropped, ...rest } = msg;
      const nextContent =
        msg.content.length > TOOL_OUTPUT_COMPRESS_THRESHOLD
          ? `${msg.content.slice(0, 600)}\n...[上下文超出阈值，已安全折叠该中间轮次工具输出（原长 ${msg.content.length} 字符）；如需完整内容请重新调用 read_file]...`
          : msg.content;
      messages[i] = {
        ...rest,
        content: nextContent,
      };
      changed = true;
    }
  }

  return changed;
}

/**
 * 提取并剥离模型收尾附带的 <snap_suggestions>["...", "..."]</snap_suggestions> 追问建议块，
 * 以及持久化注释 <!-- snap_suggestions:... --> 序列化工具。
 */
export function extractAndStripInlineSuggestions(rawText: string): {
  cleanedText: string;
  suggestions: string[];
} {
  if (!rawText) return { cleanedText: '', suggestions: [] };
  const re = /(?:```[a-zA-Z0-9_-]*\s*)?<snap_suggestions>\s*([\s\S]*?)\s*<\/snap_suggestions>(?:\s*```)?/gi;
  let suggestions: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(rawText)) !== null) {
    const inner = (match[1] ?? '').trim();
    if (!inner) continue;
    try {
      const parsed = JSON.parse(inner) as unknown;
      if (Array.isArray(parsed)) {
        suggestions = parsed
          .filter((x): x is string => typeof x === 'string')
          .map((s) => s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 64))
          .filter((s) => s.length >= 2)
          .slice(0, 3);
      }
    } catch {
      // 兼容按行/列表输出
      suggestions = inner
        .split(/\r?\n/)
        .map((line) => line.replace(/^[-*•\d.)\s]+/, '').trim().slice(0, 64))
        .filter((s) => s.length >= 2)
        .slice(0, 3);
    }
  }
  const cleanedText = rawText.replace(re, '').trim();
  return { cleanedText, suggestions };
}

/**
 * 依据项目源码与需求特征生成 3 条克制、可直接点击执行的兜底追问建议（<= 22 字），
 * 防止长工具链收尾时模型漏吐 <snap_suggestions> 导致前端推荐胶囊消失。
 */
export function buildFallbackFollowUpSuggestions(params: {
  prompt: string;
  title?: string;
  files: Array<{ path: string; content: string }>;
  backendStack: BackendStack;
}): string[] {
  const promptNorm = `${params.title ?? ''} ${params.prompt}`.toLowerCase();
  const sampleCode = params.files
    .filter((f) => !f.path.includes('components/ui/'))
    .slice(0, 12)
    .map((f) => `${f.path}\n${f.content.slice(0, 1600)}`)
    .join('\n')
    .toLowerCase();
  const corpus = `${promptNorm}\n${sampleCode}`;

  let candidates: string[];
  if (/(?:three|webgl|orbitcontrols|shader|地球|3d|球体|glb|gltf)/i.test(corpus)) {
    candidates = [
      '增加常用镜头预设视角与快捷键',
      '补充环境光影与材质参数微调面板',
      '支持当前画面一键高清截图导出',
      '优化移动端双指缩放与触控手感',
    ];
  } else if (/(?:<canvas|getcontext\(['"]2d|画布|宣纸|水墨|画笔|笔触|涂鸦|手绘)/i.test(corpus)) {
    candidates = [
      '增加一键导出高清作品图功能',
      '补充更多笔触预设与落笔音效反馈',
      '支持重做与画作历史记录保存',
      '优化移动端触控绘画与工具栏排版',
    ];
  } else if (/(?:老虎机|slot|游戏|game|得分|关卡|排行榜|音效|audio)/i.test(corpus)) {
    candidates = [
      '增加音效开关与连击动效反馈',
      '补充历史战绩统计与本地排行榜',
      '新增不同难度或主题皮肤切换',
      '优化移动端单手触控操作布局',
    ];
  } else if (/(?:recharts|echarts|dashboard|看板|仪表盘|指标|统计|图表|analytics)/i.test(corpus)) {
    candidates = [
      '增加多条件筛选与 CSV 数据导出',
      '补充自定义时间范围与趋势对比',
      '支持深浅色主题切换与暗色适配',
      '优化窄屏卡片堆叠与表格横向滚动',
    ];
  } else if (params.backendStack !== 'none') {
    candidates = [
      '补充列表搜索、分页与批量操作',
      '增加表单细粒度校验与操作日志',
      '加入深浅色主题切换与快捷键支持',
      '优化加载骨架屏与移动端交互体验',
    ];
  } else if (/(?:购票|票务|商品|购物车|商城|菜单|预约|预订|coffee|ticket|shop|store)/i.test(corpus)) {
    candidates = [
      '补充商品筛选排序与收藏清单',
      '增加订单明细弹窗与优惠券试算',
      '加入深浅色主题一键切换功能',
      '优化移动端底部操作栏与卡片密度',
    ];
  } else {
    candidates = [
      '增加深浅色主题一键切换功能',
      '补充细节交互动效与键盘快捷键',
      '优化移动端首屏排版与导航体验',
      '增加内容检索与分类筛选能力',
    ];
  }

  const cleanPrompt = params.prompt.trim().toLowerCase();
  const result: string[] = [];
  for (const item of candidates) {
    if (result.length >= 3) break;
    if (cleanPrompt && cleanPrompt.includes(item.toLowerCase())) continue;
    result.push(item);
  }
  return result.slice(0, 3);
}

/**
 * 合并模型产出的追问建议与服务端兜底建议：模型给出 >= 2 条时直接采纳，不足时按项目特征补足至 3 条并去重。
 */
export function ensureFollowUpSuggestions(
  parsedSuggestions: string[],
  fallbackParams: {
    prompt: string;
    title?: string;
    files: Array<{ path: string; content: string }>;
    backendStack: BackendStack;
  },
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  const pushClean = (raw: string) => {
    const clean = raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 64);
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    unique.push(clean);
  };

  for (const item of parsedSuggestions) {
    if (unique.length >= 3) break;
    pushClean(item);
  }
  if (unique.length >= 2) {
    return unique.slice(0, 3);
  }
  for (const fb of buildFallbackFollowUpSuggestions(fallbackParams)) {
    if (unique.length >= 3) break;
    pushClean(fb);
  }
  return unique.slice(0, 3);
}

export function serializeSuggestionsComment(suggestions: string[]): string {
  const clean = suggestions
    .map((s) => s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 64))
    .filter((s) => s.length >= 2)
    .slice(0, 3);
  if (clean.length === 0) return '';
  const encoded = Buffer.from(JSON.stringify(clean), 'utf8').toString('base64');
  return `<!-- snap_suggestions:${encoded} -->`;
}

export function addTokenUsage(target: TokenUsage, incoming: TokenUsage | null): boolean {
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

const CACHE_BOUNDARY_NEEDLE = `\n\n${PROMPT_CACHE_BOUNDARY_MARKER}`;
const DYNAMIC_EXPLICIT_SKILLS_NEEDLE = `\n\n${DYNAMIC_EXPLICIT_SKILLS_HEADING}`;

/**
 * 为启用了 ask_user_question 的规划/构建轮次注入简明克制的反问规范，
 * 并插在缓存边界与动态显式技能段落之前以保留 Prompt Cache 静态前缀稳定性。
 */
export function appendAskUserQuestionGuidance(
  systemPrompt: string,
  options: { isPlanMode: boolean },
): string {
  const modeRule = options.isPlanMode
    ? '- **规划模式用法**：在完成必要只读探索后、调用 `submit_plan` 之前，若仍存在会导致高返工成本的关键需求分叉，可先调用 1 次 `ask_user_question` 向用户澄清，拿到答复后再提交精准方案。'
    : '- **构建模式用法**：仅在首轮面对重大产品方向、核心交互或视觉定位分叉时可调用 1 次 `ask_user_question`；调用该工具时不要在同一轮并行调用 `write_file` / `patch_file` / `delete_file` 等写工具。';

  const section = [
    '## 需求澄清反问规范（`ask_user_question` · 务必克制）',
    '- **何时反问**：仅当需求存在高返工成本的关键歧义（如产品形态、核心工作流、风格定位或数据范围明显不明确）时，才可调用 `ask_user_question`。',
    `- **硬性约束**：单次任务最多反问 ${MAX_QUESTIONS_PER_RUN} 次，每次 1~3 题，每题提供 2~4 个清晰互斥的选项并标注 1 个 \`recommended: true\` 推荐默认项（默认开启自定义输入）。`,
    '- **禁止反问**：需求已明确、局部微调、用户已画布点选元素或 `@文件` 指定目标、已上传清晰设计参考图、按已批准计划执行、断点续跑或报错自愈时，严禁调用 `ask_user_question`，请直接推进实现。',
    modeRule,
  ].join('\n');

  const boundaryIdx = systemPrompt.indexOf(CACHE_BOUNDARY_NEEDLE);
  if (boundaryIdx > 0) {
    return `${systemPrompt.slice(0, boundaryIdx)}\n\n${section}${systemPrompt.slice(boundaryIdx)}`;
  }
  const dynamicIdx = systemPrompt.indexOf(DYNAMIC_EXPLICIT_SKILLS_NEEDLE);
  if (dynamicIdx > 0) {
    return `${systemPrompt.slice(0, dynamicIdx)}\n\n${section}${systemPrompt.slice(dynamicIdx)}`;
  }
  return `${systemPrompt}\n\n${section}`;
}

export function buildPausedQuestionContinuePrompt(params: {
  checkpoint: AgentRunCheckpoint;
  isPlanMode: boolean;
  formattedAnswers: string;
}): string {
  const { checkpoint, isPlanMode, formattedAnswers } = params;
  const sections: string[] = [
    '【澄清提问已回复 · 恢复执行】',
    isPlanMode
      ? '上一轮规划因等待你确认需求细节而暂停，现已收到用户回复。请直接依据以下原始需求与已确认细节完成分析，并调用 `submit_plan` 提交结构化执行计划，不要再次提问。'
      : '上一轮构建因等待你确认需求细节而暂停，现已收到用户回复。请直接依据以下原始需求与已确认细节完成代码实现，并在收尾前运行 `verify_build` 确认编译无错，不要再次提问。',
  ];

  const promptSummary = checkpoint.originalPrompt.trim().slice(0, 1200);
  if (promptSummary) {
    sections.push('', `【原始核心需求】\n${promptSummary}`);
  }

  sections.push('', `【澄清问题回复结果】\n${formattedAnswers}`);

  if (checkpoint.changedFiles.length > 0) {
    sections.push(
      '',
      `【当前工作区已有变更文件（共 ${checkpoint.changedFiles.length} 个）】\n${checkpoint.changedFiles
        .slice(0, 20)
        .map((p) => `- ${p}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.completedTasks.length > 0) {
    sections.push(
      '',
      `【已完成任务】\n${checkpoint.completedTasks
        .slice(0, 12)
        .map((t) => `- [x] ${t.title}`)
        .join('\n')}`,
    );
  }

  if (checkpoint.remainingTasks.length > 0) {
    sections.push(
      '',
      `【待完成任务】\n${checkpoint.remainingTasks
        .slice(0, 12)
        .map((t) => `- [${t.status}] ${t.title}`)
        .join('\n')}`,
    );
  }

  return sections.join('\n');
}

export function buildPausedQuestionReplyBubble(
  questions: AskUserQuestionItem[],
  action: 'submit' | 'skip',
  answers: ResolvedQuestionAnswer[],
  userHint: string,
): string {
  const cleanHint = userHint.replace(/\s+/g, ' ').trim();
  if (action === 'skip') {
    if (cleanHint) {
      const clipped = cleanHint.length > 140 ? `${cleanHint.slice(0, 140)}…` : cleanHint;
      return `已跳过澄清问题，按推荐方案继续执行（补充：${clipped}）`;
    }
    return '已跳过澄清问题，按推荐方案继续执行';
  }

  if (answers.length > 0) {
    const snippets = answers.map((ans) => {
      const q = questions.find((item) => item.id === ans.questionId);
      const tag = ans.header || q?.header || ans.questionId;
      const chosenParts: string[] = [];
      if (ans.selectedLabels.length > 0) {
        chosenParts.push(ans.selectedLabels.join('/'));
      }
      if (ans.customText) {
        const cleanCustom = ans.customText.replace(/\s+/g, ' ').trim();
        chosenParts.push(cleanCustom.length > 40 ? `${cleanCustom.slice(0, 40)}…` : cleanCustom);
      }
      return `${tag}：${chosenParts.join('；')}`;
    });
    const extra = cleanHint
      ? `；补充：${cleanHint.length > 80 ? `${cleanHint.slice(0, 80)}…` : cleanHint}`
      : '';
    const text = `已回复澄清问题，继续执行（${snippets.join('；')}${extra}）`;
    return text.length > 320 ? `${text.slice(0, 320)}…` : text;
  }

  if (cleanHint) {
    const clipped = cleanHint.length > 160 ? `${cleanHint.slice(0, 160)}…` : cleanHint;
    return `已回复澄清问题，继续执行（${clipped}）`;
  }

  return '已回复澄清问题，继续执行';
}

export function sanitizePlainTextPhaseOutput(
  raw: string,
  providerId: string,
  maxChars: number,
): string {
  let cleaned = raw.trim();
  if (!cleaned) {
    return '';
  }
  void providerId;
  if (cleaned.length > maxChars) {
    return `${cleaned.slice(0, Math.max(0, maxChars - 12)).trimEnd()}\n...(已截断)`;
  }
  return cleaned;
}

function getBriefStackConstraintLines(
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  entryFile: string,
): string[] {
  const lines: string[] = [`- 默认入口文件：\`${entryFile}\``];
  if (frontendStack === 'react-ts' || frontendStack === 'react-js') {
    lines.push(
      '- 前端沙箱具备三层完整生态能力：1) 零延迟内置核心底座（`react`、`react-dom`、`lucide-react`、`recharts`、`clsx`、`tailwind-merge`、`framer-motion`、`date-fns`、`zod`、`@tanstack/react-table`、`canvas-confetti`、`sonner`、`cmdk`、`vaul` 等 + 26 个 `@/components/ui/*` + 14 个 `@/components/motion/*`）；2) 毫秒级按需预打包专业引擎（`three`、`echarts`、`d3`、`leaflet`）；3) **服务端动态按需装包打包任意浏览器端 npm 包、子路径与 CSS/JSON**（如 `three/examples/jsm/controls/OrbitControls`、`@xyflow/react`、`@xyflow/react/dist/style.css`、`d3-geo`、`topojson-client`、`world-atlas/countries-110m.json`、`matter-js`、`tone`、`mermaid`、`marked`、`katex`、`cobe`、`gsap` 等；仅禁止 `fs`/`child_process` 等 Node 服务端包）。',
    );
  } else if (frontendStack === 'vue-ts') {
    lines.push(
      '- Vue 3 运行在浏览器模板编译沙箱中：必须使用 `defineComponent({ setup(), template })`，禁止 `.vue` 单文件 SFC 与 React 图标库；同样支持按需导入 `three`、`echarts`、`d3`、`leaflet` 与任意浏览器端动态 npm 包。',
    );
  } else {
    lines.push('- 原生 HTML/CSS/JS 零构建直接运行，使用相对路径引用脚本与样式。');
  }

  if (backendStack !== 'none') {
    lines.push(
      '- 全栈模式：前端源码放在 `frontend/`，后端源码放在 `backend/`，且前端须具备离线内存 Mock 降级层以保证沙箱可交互。',
    );
  }
  return lines;
}

/**
 * 构造双阶段接力中「思考简报预研阶段（Thinker Brief）」的独立纯文本请求：
 * 不携带任何工具调用协议与执行历史，兼容 DeepSeek-R1 / Claude / Gemini 任意协议组合。
 */
export function buildThinkerBriefRequest(params: {
  userPrompt: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  baseFiles: LLMBaseFile[];
  history: LLMHistoryMessage[];
  stackChanged: boolean;
  contextSummary?: string;
  inspectAnchors?: VisualInspectAnchor[];
  mentionedFiles?: string[];
  explicitSkills?: SkillItem[];
  attachments?: {
    images?: LLMAttachmentImage[];
    imageAssets?: LLMSessionImageAsset[];
    textFiles?: LLMAttachmentTextFile[];
  };
  errorContext?: { message: string; stack?: string; consoleLogs?: string[]; autoHeal?: boolean };
}): {
  systemPrompt: string;
  messages: LLMGenerateRequest['messages'];
} {
  const feOpt = getFrontendStackOption(params.frontendStack);
  const beOpt = getBackendStackOption(params.backendStack);
  const entryFile = getDefaultEntryFile(params.frontendStack, params.backendStack);

  const systemPrompt = [
    '你是 SnapBuild 的软件架构与界面规划助手。',
    '在执行模型写码之前，请围绕用户真实需求产出一份简洁、具体、可直接落地的中文【架构规划简报】。',
    '',
    '## 目标技术栈',
    `- 前端：${feOpt.label} (\`${params.frontendStack}\`)`,
    `- 后端：${beOpt.label} (\`${params.backendStack}\`)`,
    ...getBriefStackConstraintLines(params.frontendStack, params.backendStack, entryFile),
    '',
    '## 输出规范',
    '1. 仅输出清晰简洁的结构化中文简报，字数控制在 500~1500 字（绝不超过 2800 字），严禁输出大段完整源码或 `<snap_artifact>` 标签。',
    '2. 请结合用户实际业务场景，精炼规划以下 4 项：',
    '   - **一、技术选型与主界面布局**：根据需求本身选择最合适的专业开源库与界面形态（例如工作台、交互画布、多栏工具、营销官网或 3D 舞台），不套用无关模板。',
    '   - **二、文件与模块拆分**：规划清晰的源码目录、数据模型与核心组件边界。',
    '   - **三、核心交互与初始数据**：明确关键用户操作闭环、状态持久化、边界降级与贴合业务的初始示例数据。',
    '   - **四、视觉方向与媒体策略**：明确契合业务的色彩对比度（满足 WCAG AA）、字体层次与真实图片/素材获取方式。',
  ].join('\n');

  const sections: string[] = [];

  if (params.stackChanged) {
    sections.push('【技术栈切换】目标技术栈已变更，工作区将按新栈重新初始化。', '');
  } else if (params.baseFiles.length > 0) {
    sections.push(`【当前项目已有文件概览（共 ${params.baseFiles.length} 个文件）】`);
    for (const file of params.baseFiles.slice(0, 35)) {
      const lineCount = file.content ? file.content.split(/\r?\n/).length : 0;
      sections.push(`- ${file.path} (${lineCount} 行)`);
    }
    sections.push('');

    // 若用户显式 @ 文件或画布点选了具体源码文件，附带精简片段帮助思考模型精准判断改动范围
    const priorityPaths = new Set<string>(params.mentionedFiles ?? []);
    for (const anchor of params.inspectAnchors ?? []) {
      if (anchor.sourceLoc) {
        const cleanPath = anchor.sourceLoc.replace(/:\d+(?::\d+)?$/, '');
        if (cleanPath) {
          priorityPaths.add(cleanPath);
        }
      }
    }
    if (priorityPaths.size > 0) {
      let snippetBudget = 4800;
      const snippetLines: string[] = [];
      for (const file of params.baseFiles) {
        if (!priorityPaths.has(file.path) || snippetBudget <= 0) {
          continue;
        }
        const cap = Math.min(2000, snippetBudget);
        const body =
          file.content.length > cap
            ? `${file.content.slice(0, cap)}\n...(已截断)`
            : file.content;
        snippetLines.push(`--- ${file.path} ---\n${body}`);
        snippetBudget -= body.length;
      }
      if (snippetLines.length > 0) {
        sections.push('【重点关联文件片段】', ...snippetLines, '');
      }
    }
  } else {
    sections.push('【当前项目状态】空工作区（首个版本，需要规划完整目录结构）。', '');
  }

  if (params.contextSummary && params.contextSummary.trim()) {
    sections.push('【早期对话记忆摘要】', params.contextSummary.trim().slice(0, 1200), '');
  }

  const recentHistory = params.history
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim().length > 0)
    .slice(-4);
  if (recentHistory.length > 0) {
    sections.push('【近期对话脉络】');
    for (const msg of recentHistory) {
      const roleLabel = msg.role === 'user' ? '用户' : '助手';
      const clipped =
        msg.content.length > 320 ? `${msg.content.slice(0, 320)}...(已截断)` : msg.content;
      sections.push(`- ${roleLabel}：${clipped.replace(/\s+/g, ' ')}`);
    }
    sections.push('');
  }

  if (params.inspectAnchors && params.inspectAnchors.length > 0) {
    sections.push('【画布视觉点选定位目标】');
    for (let i = 0; i < params.inspectAnchors.length; i++) {
      const a = params.inspectAnchors[i];
      const loc = a.sourceLoc ? `源码位置：\`${a.sourceLoc}\`` : '源码位置未知';
      const txt = a.textPreview ? `，文案：「${a.textPreview}」` : '';
      const sel = a.selectorHint ? `，选择器：\`${a.selectorHint}\`` : '';
      sections.push(`${i + 1}. <${a.tagName}> ${loc}${txt}${sel}`);
    }
    sections.push('');
  }

  if (params.mentionedFiles && params.mentionedFiles.length > 0) {
    sections.push(
      '【用户 @ 显式指定文件】',
      ...params.mentionedFiles.map((p) => `- \`${p}\``),
      '',
    );
  }

  const imageAssets = params.attachments?.imageAssets ?? [];
  if (imageAssets.length > 0) {
    sections.push('【本会话已上传图片素材（执行阶段须直接使用对应 /__snap_asset__/ 地址）】');
    for (const img of imageAssets.slice(0, 12)) {
      const dims = img.width && img.height ? `, ${img.width}x${img.height}` : '';
      sections.push(`- ${img.relativePath} [${img.mimeType}${dims}] -> \`${img.assetUrl}\``);
    }
    sections.push('');
  }

  const textFiles = params.attachments?.textFiles ?? [];
  if (textFiles.length > 0) {
    sections.push(`【本会话附带文本/代码参考附件（共 ${textFiles.length} 个）】`);
    let remaining = 3600;
    for (const file of textFiles.slice(0, 8)) {
      sections.push(`- ${file.relativePath} (${file.lineCount} 行, ${file.sizeBytes} B)`);
      if (file.isCurrentTurn !== false && remaining > 200) {
        const cap = Math.min(1200, remaining);
        const excerpt =
          file.content.length > cap
            ? `${file.content.slice(0, cap)}\n...(已截断)`
            : file.content;
        sections.push(`  摘要预览：\n${excerpt}`);
        remaining -= excerpt.length;
      }
    }
    sections.push('');
  }

  if (params.explicitSkills && params.explicitSkills.length > 0) {
    sections.push('【本轮已显式挂载领域技能】');
    for (const skill of params.explicitSkills) {
      sections.push(
        `- ${skill.name} (\`${skill.slug}\`)：${skill.contentMd.slice(0, 480).replace(/\s+/g, ' ')}`,
      );
    }
    sections.push('');
  }

  if (params.errorContext) {
    sections.push(
      '【待修复编译/运行报错上下文】',
      `错误信息：${params.errorContext.message.slice(0, 1000)}`,
      ...(params.errorContext.stack ? [`调用栈：\n${params.errorContext.stack.slice(0, 800)}`] : []),
      '',
    );
  }

  sections.push(`【本轮用户需求】\n${params.userPrompt}`);

  const images = params.attachments?.images;
  return {
    systemPrompt,
    messages: [
      {
        role: 'user',
        content: sections.join('\n'),
        ...(images && images.length > 0 ? { images } : {}),
      },
    ],
  };
}

/**
 * 将思考模型产出的架构简报以独立段落注入执行模型初始消息中，
 * 不与用户手动批准的 approvedPlanText 混淆，同时保持系统提示词静态前缀 100% 不变以保护 Prompt Cache。
 */
export function injectArchitectBriefIntoAgentMessages(
  messages: LLMAgentMessage[],
  architectBrief: string | undefined,
  meta?: { providerName?: string; model?: string },
): LLMAgentMessage[] {
  const trimmed = architectBrief?.trim();
  if (!trimmed || messages.length === 0) {
    return messages;
  }

  const bounded =
    trimmed.length > ARCHITECT_BRIEF_MAX_CHARS
      ? `${trimmed.slice(0, ARCHITECT_BRIEF_MAX_CHARS - 12).trimEnd()}\n...(已截断)`
      : trimmed;

  const modelLabel = [meta?.providerName, meta?.model].filter(Boolean).join(' / ');
  const briefBlock = [
    '【架构思考简报（由思考模型生成）】',
    modelLabel
      ? `（由思考模型 ${modelLabel} 预研生成，请以此为实现蓝图结合虚拟工作区实际文件高效落盘代码并完成 verify_build 校验。）`
      : '（以下为思考模型预研生成的实现蓝图，请结合虚拟工作区实际文件高效落盘代码并完成 verify_build 校验。）',
    bounded,
  ].join('\n');

  const out = [...messages];
  for (let i = out.length - 1; i >= 0; i--) {
    const msg = out[i];
    if (msg.role === 'user') {
      const marker = '【本轮用户需求】';
      const idx = msg.content.lastIndexOf(marker);
      const nextContent =
        idx !== -1
          ? `${msg.content.slice(0, idx)}${briefBlock}\n\n${msg.content.slice(idx)}`
          : `${msg.content}\n\n${briefBlock}`;
      out[i] = { ...msg, content: nextContent };
      break;
    }
  }
  return out;
}

/**
 * 将规划阶段已选定的视觉方向与参考风格规范（references/*.md 摘录）注入执行阶段首条用户消息中，
 * 确保 Plan -> Agent 无缝继承视觉体系，同时保持系统提示词静态前缀 100% 不变以保护 Prompt Cache。
 */
export function injectInheritedStyleSpecIntoAgentMessages(
  messages: LLMAgentMessage[],
  payload: {
    visualDirection?: string;
    styleSkills?: string[];
    specExcerpts?: Array<{ refPath: string; content: string }>;
  } | null,
): LLMAgentMessage[] {
  if (!payload || messages.length === 0) {
    return messages;
  }

  const lines: string[] = [];
  if (payload.visualDirection && payload.visualDirection.trim()) {
    lines.push(`- 既定视觉方向：${payload.visualDirection.trim()}`);
  }
  if (payload.styleSkills && payload.styleSkills.length > 0) {
    lines.push(`- 已继承风格技能：${payload.styleSkills.map((s) => `\`${s}\``).join('、')}`);
  }

  const excerpts = payload.specExcerpts ?? [];
  let remaining = INHERITED_STYLE_SPEC_MAX_CHARS;
  for (const item of excerpts) {
    if (remaining <= 160) break;
    const header = `\n--- INHERITED STYLE SPEC: ${item.refPath} ---\n`;
    const budget = Math.max(0, remaining - header.length - 32);
    const trimmed = item.content.trim();
    if (!trimmed || budget <= 80) continue;
    const body =
      trimmed.length > budget ? `${trimmed.slice(0, budget).trimEnd()}\n...(已截断)` : trimmed;
    lines.push(`${header}${body}`);
    remaining -= header.length + body.length;
  }

  if (lines.length === 0) {
    return messages;
  }

  const block = [
    '【已继承的规划阶段视觉与风格规范（请严格遵循，勿切换成其他风格或退回普通线框）】',
    ...lines,
  ].join('\n');

  const out = [...messages];
  for (let i = out.length - 1; i >= 0; i--) {
    const msg = out[i];
    if (msg.role === 'user') {
      const marker = '【本轮用户需求】';
      const idx = msg.content.lastIndexOf(marker);
      const nextContent =
        idx !== -1
          ? `${msg.content.slice(0, idx)}${block}\n\n${msg.content.slice(idx)}`
          : `${msg.content}\n\n${block}`;
      out[i] = { ...msg, content: nextContent };
      break;
    }
  }
  return out;
}

/**
 * 合并本轮用户显式选择的技能与最近一次规划（Plan）阶段选定的风格技能：
 * - 用户显式选中的 `ui-style-*` 永远优先，绝不与规划阶段的另一套 `ui-style-*` 混搭；
 * - 若用户未显式指定风格包，自动继承规划阶段选定的 `ui-style-*` 风格包（最多 1 个）。
 */
export function mergeInheritedPlanSkills(params: {
  requestedSlugs: string[];
  planStyleSkills?: string[];
  planRunActiveSkills?: string[];
  maxTotal?: number;
}): {
  mergedSlugs: string[];
  inheritedStyleSlugs: string[];
} {
  const maxTotal = Math.max(1, params.maxTotal ?? 3);
  const normalize = (list?: string[]) =>
    Array.from(
      new Set(
        (list ?? [])
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      ),
    );

  const requested = normalize(params.requestedSlugs);
  const userHasExplicitStyle = requested.some((s) => s.startsWith('ui-style-'));
  const merged: string[] = [...requested];
  const seen = new Set(merged);
  const inheritedStyleSlugs: string[] = [];

  // 优先取计划卡显式声明的 styleSkills，再回退到 Plan Run 实际加载的 activeSkills
  const planCandidates = normalize([
    ...(params.planStyleSkills ?? []),
    ...(params.planRunActiveSkills ?? []),
  ]);

  if (!userHasExplicitStyle) {
    const chosenStyle = planCandidates.find((s) => s.startsWith('ui-style-'));
    if (chosenStyle && !seen.has(chosenStyle)) {
      if (merged.length < maxTotal) {
        merged.push(chosenStyle);
        seen.add(chosenStyle);
        inheritedStyleSlugs.push(chosenStyle);
      } else if (merged.length > 0) {
        // 即使已有 3 个非风格技能，也保留计划阶段确定的 ui-style-* 风格连续性
        merged[merged.length - 1] = chosenStyle;
        seen.add(chosenStyle);
        inheritedStyleSlugs.push(chosenStyle);
      }
    }
  }

  for (const slug of planCandidates) {
    if (merged.length >= maxTotal) break;
    if (seen.has(slug)) continue;
    if (slug.startsWith('ui-style-')) continue;
    merged.push(slug);
    seen.add(slug);
  }

  return {
    mergedSlugs: merged.slice(0, maxTotal),
    inheritedStyleSlugs,
  };
}

/**
 * 从当前虚拟工作区中挑选与报错或近期改动最相关的源码片段（限 4 文件 / 10,000 字符），
 * 供思考模型在卡壳架构会诊时快速精准定位根因。
 */
export function extractRelevantFilesForConsult(
  fileMap: Map<string, string>,
  errors: string[],
  changedFiles: string[],
  entryFile: string,
): Array<{ path: string; content: string }> {
  const maxFiles = 4;
  const maxPerFileChars = 3000;
  const maxTotalChars = 10_000;

  const allPaths = Array.from(fileMap.keys());
  const errorBlob = errors.join('\n').toLowerCase();
  const orderedPaths: string[] = [];
  const seen = new Set<string>();

  const tryAdd = (filePath: string) => {
    if (seen.has(filePath) || !fileMap.has(filePath) || orderedPaths.length >= maxFiles) {
      return;
    }
    seen.add(filePath);
    orderedPaths.push(filePath);
  };

  for (const filePath of allPaths) {
    const lowerPath = filePath.toLowerCase();
    const baseName = lowerPath.split('/').pop() ?? lowerPath;
    if (errorBlob.includes(lowerPath) || (baseName.length >= 4 && errorBlob.includes(baseName))) {
      tryAdd(filePath);
    }
  }

  for (const filePath of changedFiles) {
    tryAdd(filePath);
  }
  if (entryFile) {
    tryAdd(entryFile);
  }
  for (const filePath of allPaths) {
    if (orderedPaths.length >= maxFiles) break;
    tryAdd(filePath);
  }

  const out: Array<{ path: string; content: string }> = [];
  let remainingBudget = maxTotalChars;
  for (const filePath of orderedPaths) {
    if (remainingBudget <= 200) {
      break;
    }
    const raw = fileMap.get(filePath) ?? '';
    const cap = Math.min(maxPerFileChars, remainingBudget);
    const snippet = raw.length > cap ? `${raw.slice(0, cap)}\n...(已截断)` : raw;
    out.push({ path: filePath, content: snippet });
    remainingBudget -= snippet.length;
  }
  return out;
}

/**
 * 构造卡壳架构会诊（Stuck Consult）的纯文本诊断请求。
 */
export function buildStuckConsultRequest(params: {
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  userPrompt: string;
  triggerReason: 'verify_streak' | 'stuck_loop';
  verifyErrors: string[];
  changedFiles: string[];
  remainingTasks: Array<{ title: string; status: string }>;
  relevantFileSnippets: Array<{ path: string; content: string }>;
}): {
  systemPrompt: string;
  messages: LLMGenerateRequest['messages'];
} {
  const feOpt = getFrontendStackOption(params.frontendStack);
  const beOpt = getBackendStackOption(params.backendStack);
  const entryFile = getDefaultEntryFile(params.frontendStack, params.backendStack);

  const systemPrompt = [
    '你是 SnapBuild 双模型协作管线中的【思考模型 / 卡壳架构会诊专家】。',
    '下游执行模型在连续写码与编译预检中遇到阻塞，请你基于报错与关键文件片段快速定位根因，并输出可直接执行的中文精确修复指导。',
    '',
    '## 目标技术栈与沙箱约束',
    `- 前端：${feOpt.label} (\`${params.frontendStack}\`)`,
    `- 后端：${beOpt.label} (\`${params.backendStack}\`)`,
    ...getBriefStackConstraintLines(params.frontendStack, params.backendStack, entryFile),
    '',
    '## 会诊输出规范（严格遵守）',
    '1. 严禁输出整文件重写源码或 `<snap_artifact>` 标签，总字数控制在 300~1200 字（不超过 2200 字）。',
    '2. 必须包含：',
    '   - **根因诊断**：精准指出触发报错或无进展打转的直接技术原因（文件、导入、类型、语法或白名单依赖冲突）。',
    '   - **更换后的修复策略**：给出跳出死胡同的明确替代方案，禁止重复此前同类微调。',
    '   - **精确操作步骤**：按顺序列出下一步应修改的文件、关键改动点与验证要点。',
  ].join('\n');

  const sections: string[] = [
    `【会诊触发原因】${
      params.triggerReason === 'verify_streak'
        ? 'verify_build 编译预检连续失败，执行模型修复受阻'
        : '执行模型出现连续无进展或重复打转，触发卡壳救援'
    }`,
    '',
    `【原始用户需求摘要】\n${params.userPrompt.slice(0, 800)}`,
    '',
  ];

  if (params.verifyErrors.length > 0) {
    sections.push(
      '【最近 verify_build 编译报错】',
      ...params.verifyErrors.slice(0, 8).map((err, idx) => `${idx + 1}. ${err}`),
      '',
    );
  }

  if (params.changedFiles.length > 0) {
    sections.push(
      `【当前已变更文件（共 ${params.changedFiles.length} 个）】`,
      ...params.changedFiles.slice(0, 20).map((p) => `- ${p}`),
      '',
    );
  }

  if (params.remainingTasks.length > 0) {
    sections.push(
      '【剩余未完成任务】',
      ...params.remainingTasks.slice(0, 10).map((t) => `- [${t.status}] ${t.title}`),
      '',
    );
  }

  if (params.relevantFileSnippets.length > 0) {
    sections.push('【相关源码片段】');
    for (const file of params.relevantFileSnippets) {
      sections.push(`--- FILE: ${file.path} ---\n${file.content}\n--- END FILE ---`);
    }
    sections.push('');
  }

  sections.push('请立刻给出根因定位与可落地的修复建议，帮助执行模型在下一轮顺利通过 verify_build。');

  return {
    systemPrompt,
    messages: [{ role: 'user', content: sections.join('\n') }],
  };
}

export function formatConsultGuidanceMessage(
  advice: string,
  meta?: { providerName?: string; model?: string },
): string {
  const modelLabel = [meta?.providerName, meta?.model].filter(Boolean).join(' / ');
  const header = modelLabel
    ? `【思考模型架构会诊建议（由 ${modelLabel} 生成）】`
    : '【思考模型架构会诊建议】';
  return [
    header,
    advice.trim(),
    '',
    '请严格采纳上述根因诊断与新修复策略，立刻通过 `patch_file` / `write_file` 完成修复并重新运行 `verify_build`，切勿重复此前已失败的修改方式。',
  ].join('\n');
}

/**
 * 构造视觉组合桥接前置阶段（Vision Bridge）的独立多模态解析请求：
 * 当下游规划/写码模型为纯文本模型时，先由具备视觉能力的模型逐张高保真解析图片，
 * 并准确回写每张图片的文件名与 /__snap_asset__/... 虚拟路径供下游模型还原或直接引用。
 */
export function buildVisionBridgeRequest(params: {
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  userPrompt: string;
  images: LLMAttachmentImage[];
  imageAssets?: LLMSessionImageAsset[];
}): {
  systemPrompt: string;
  messages: LLMGenerateRequest['messages'];
} {
  const feOpt = getFrontendStackOption(params.frontendStack);
  const beOpt = getBackendStackOption(params.backendStack);

  const systemPrompt = [
    '你是 SnapBuild 多模态视觉组合管线中的【视觉设计解析专家】。',
    '下游负责架构规划与代码编写的模型为纯文本模型，无法直接看到图片；你的唯一职责是结合用户需求，逐张高保真解析用户上传的全部图片，产出一份高密度、结构化的中文【多模态视觉解析报告】。',
    '',
    '## 目标应用技术栈',
    `- 前端：${feOpt.label} (\`${params.frontendStack}\`)`,
    `- 后端：${beOpt.label} (\`${params.backendStack}\`)`,
    '',
    '## 解析与输出规范（严格遵守）',
    '1. 仅输出清晰的结构化中文视觉解析报告，总字数控制在 500~2800 字（绝不超过 3800 字）。',
    '2. **严禁输出完整源码、大段代码块或 `<snap_artifact>` / `<snap_file>` XML 标签**（代码实现将由下游模型完成）。',
    '3. 请逐张图片分节描述，每张图片标题必须准确标明**文件名**与对应的**虚拟路径 `assetUrl`（如 `/__snap_asset__/...`）**，并涵盖以下要点：',
    '   - **图片角色与用途判定**：明确是「UI 设计参考稿 / 页面截图」「需直接嵌入页面的真实照片/头像/封面/插图素材」「报错截图」还是「流程图/草图」。',
    '   - **布局与栅格结构**：顶部导航、侧边栏、主视觉区、多列卡片栅格、对齐方式、间距留白与视觉层次。',
    '   - **配色与视觉规范**：背景色、主色、辅色、边框色、强调色（尽量给出精确 Hex 色值或清晰 Tailwind 色阶）、圆角、阴影与渐变效果。',
    '   - **字体层次与关键文案**：逐字准确提取大标题、副标题、导航项、按钮文案、卡片指标数字、表头、表单标签或报错文本。',
    '   - **组件明细与交互状态**：图标形态、图表类型与数据趋势、筛选器、弹窗/抽屉、高亮选中态、徽章与可点击入口。',
    '   - **素材引用指引**：若该图需要在页面中以真实图片呈现，必须显式提示下游代码模型在对应区域直接使用 `<img src="<assetUrl>" />`，严禁手绘 SVG 或伪造外链替代。',
  ].join('\n');

  const assetById = new Map<string, LLMSessionImageAsset>();
  for (const asset of params.imageAssets ?? []) {
    assetById.set(asset.id, asset);
  }

  const sections: string[] = [
    `【本次上传图片清单（共 ${params.images.length} 张，解析时请务必准确引用文件名与 assetUrl）】`,
  ];
  params.images.forEach((img, idx) => {
    const matched = assetById.get(img.id);
    const displayName = matched?.relativePath || img.relativePath || img.name;
    const width = matched?.width ?? img.width;
    const height = matched?.height ?? img.height;
    const dims = width && height ? `, ${width}x${height}` : '';
    const turnTag =
      (matched ? matched.isCurrentTurn : img.isCurrentTurn !== false) ? '本轮上传' : '历史轮次上传';
    const assetUrl = matched?.assetUrl || img.assetUrl || '';
    const urlText = assetUrl ? ` -> assetUrl: \`${assetUrl}\`` : '';
    sections.push(`${idx + 1}. ${displayName} [${img.mimeType}${dims}, ${turnTag}]${urlText}`);
  });
  sections.push('');

  const includedIds = new Set(params.images.map((img) => img.id));
  const extraAssets = (params.imageAssets ?? []).filter((asset) => !includedIds.has(asset.id));
  if (extraAssets.length > 0) {
    sections.push('【本会话其余历史图片素材（仅作路径关联参考）】');
    for (const asset of extraAssets.slice(0, 12)) {
      const dims = asset.width && asset.height ? `, ${asset.width}x${asset.height}` : '';
      sections.push(`- ${asset.relativePath} [${asset.mimeType}${dims}] -> assetUrl: \`${asset.assetUrl}\``);
    }
    sections.push('');
  }

  sections.push(`【本轮用户需求】\n${params.userPrompt}`);
  sections.push(
    '',
    '请结合用户需求逐张高保真解析上述图片，输出结构化中文视觉解析报告供下游纯文本模型构建应用。',
  );

  return {
    systemPrompt,
    messages: [
      {
        role: 'user',
        content: sections.join('\n'),
        images: params.images,
      },
    ],
  };
}

function formatVisionReportBlock(
  visionReport: string,
  meta?: { providerName?: string; model?: string; imageCount?: number },
): string {
  const trimmed = visionReport.trim();
  const bounded =
    trimmed.length > VISION_BRIDGE_MAX_CHARS
      ? `${trimmed.slice(0, VISION_BRIDGE_MAX_CHARS - 12).trimEnd()}\n...(已截断)`
      : trimmed;
  const modelLabel = [meta?.providerName, meta?.model].filter(Boolean).join(' / ');
  const header = modelLabel
    ? `【多模态视觉解析报告（由视觉组合模型 ${modelLabel} 生成）】`
    : '【多模态视觉解析报告（由视觉组合模型生成）】';
  const note =
    typeof meta?.imageCount === 'number' && meta.imageCount > 0
      ? `（已由视觉模型完成 ${meta.imageCount} 张上传图片的高保真解析；请结合下方设计细节与上方素材清单中的 \`/__snap_asset__/...\` 虚拟路径完成还原与引用。）`
      : '（请结合下方视觉解析细节与素材清单中的 `/__snap_asset__/...` 虚拟路径完成还原与引用。）';
  return [header, note, bounded].join('\n');
}

/**
 * 将视觉组合模型产出的解析报告注入 Agent/Plan 初始消息中，
 * 默认剥离下游纯文本目标的原始 images（保留 sessionImageAssets 文本目录以免丢失 /__snap_asset__/... URL）。
 */
export function injectVisionReportIntoAgentMessages(
  messages: LLMAgentMessage[],
  visionReport: string | undefined,
  meta?: {
    providerName?: string;
    model?: string;
    imageCount?: number;
    stripImages?: boolean;
  },
): LLMAgentMessage[] {
  const trimmed = visionReport?.trim();
  if (!trimmed || messages.length === 0) {
    return messages;
  }

  const reportBlock = formatVisionReportBlock(trimmed, meta);
  const shouldStripImages = meta?.stripImages !== false;

  const out: LLMAgentMessage[] = messages.map((msg) => {
    if (shouldStripImages && msg.role === 'user' && msg.images && msg.images.length > 0) {
      const { images: _dropped, ...rest } = msg;
      return rest;
    }
    return msg;
  });

  for (let i = out.length - 1; i >= 0; i--) {
    const msg = out[i];
    if (msg.role === 'user') {
      const marker = '【本轮用户需求】';
      const idx = msg.content.lastIndexOf(marker);
      const nextContent =
        idx !== -1
          ? `${msg.content.slice(0, idx)}${reportBlock}\n\n${msg.content.slice(idx)}`
          : `${msg.content}\n\n${reportBlock}`;
      out[i] = { ...msg, content: nextContent };
      break;
    }
  }

  return out;
}

/**
 * 将视觉组合模型产出的解析报告追加到纯文本提示词（Fast 模式 / Thinker Brief）末尾，
 * 保持用户原始需求位于开头，避免影响自动会话标题提取。
 */
export function appendVisionReportToPrompt(
  prompt: string,
  visionReport: string | undefined,
  meta?: { providerName?: string; model?: string; imageCount?: number },
): string {
  const trimmed = visionReport?.trim();
  if (!trimmed) {
    return prompt;
  }
  const reportBlock = formatVisionReportBlock(trimmed, meta);
  return prompt.trim() ? `${prompt}\n\n${reportBlock}` : reportBlock;
}
