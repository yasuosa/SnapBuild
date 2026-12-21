import {
  getDefaultEntryFile,
  type AgentPlanSummary,
  type AgentRunCheckpoint,
  type AskUserQuestionItem,
  type BackendStack,
  type FrontendStack,
  type TokenUsage,
  type Version,
  type VisualInspectAnchor,
} from '@snapbuild/shared';
import type { ResolvedQuestionAnswer } from '../../agent/questionCoordinator.js';
import type { AgentMcpToolRoute } from '../../mcp/mcpManager.js';
import type { AgentPluginToolRoute } from '../../plugins/pluginWorkerRunner.js';
import type { LLMAgentMessage, LLMToolDefinition } from '../../llm/plugin.js';
import { ProviderRequestError } from '../../llm/providers/streamHelpers.js';
import { sanitizeFilePath } from '../../security/pathSanitizer.js';

export const MAX_TOOL_CALLS_PER_STEP = 8;
export const MAX_QUESTIONS_PER_RUN = 1;
export const CONTEXT_FOLD_TOKEN_THRESHOLD = 80_000;
export const CONTINUATION_CONTEXT_FOLD_TOKEN_THRESHOLD = 65_000;
export const TOOL_OUTPUT_COMPRESS_THRESHOLD = 1200;
export const AGENT_SOFT_TOKEN_BUDGET = 120_000;
export const STAGE_WRAPUP_REMAINING_SEC = 45;
export const AUTO_CONTINUE_MIN_REMAINING_SEC = 20;
export const MAX_EXTERNAL_AGENT_TOOLS = 40;

// 严格限定的无副作用只读内置工具集合，允许同一 Agent 步内相邻调用通过 Promise.all 并行执行
export const READ_ONLY_TOOLS = new Set([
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

export function buildFallbackPlanFromText(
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
  }
  return total;
}

/**
 * 仅在累计上下文超过阈值时执行一次安全折叠，保留前 2 轮与最近 4 轮完整，
 * 仅折叠中间旧轮次中超过阈值的工具输出，避免日常多步任务原地改写早期消息击穿 Prompt Cache。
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

const DYNAMIC_EXPLICIT_SKILLS_NEEDLE = '\n\n## 已显式挂载的领域技能（本轮必须遵守）';

/**
 * 为启用了 ask_user_question 的规划/构建轮次注入简明克制的反问规范，
 * 并插在动态显式技能段落之前以保留 Prompt Cache 静态前缀稳定性。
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
