import {
  getBackendStackOption,
  getDefaultEntryFile,
  getFrontendStackOption,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import type {
  LLMAgentChunk,
  LLMAgentTurnRequest,
  LLMGenerateContext,
  LLMGenerateRequest,
  LLMProviderPlugin,
  LLMStreamChunk,
} from '../plugin.js';
import {
  generateBackendFiles,
  generateFrontendApiClient,
  type GeneratedDemoFile,
} from './demoBackendTemplates.js';
import { generateReactDemoFiles } from './demoReactTemplates.js';
import {
  ACCENT_PALETTES,
  buildInitialDemoState,
  evolveDemoState,
  extractDemoStateFromFiles,
  type DemoAppState,
} from './demoState.js';
import { generateHtmlDemoFiles, generateVueDemoFiles } from './demoVueHtmlTemplates.js';

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildFilesForStack(
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  state: DemoAppState,
): GeneratedDemoFile[] {
  let frontendFiles: GeneratedDemoFile[];

  if (frontendStack === 'react-ts' || frontendStack === 'react-js') {
    frontendFiles = generateReactDemoFiles(state, frontendStack, backendStack);
  } else if (frontendStack === 'vue-ts') {
    frontendFiles = generateVueDemoFiles(state, backendStack);
  } else {
    frontendFiles = generateHtmlDemoFiles(state, backendStack);
  }

  const apiClient = generateFrontendApiClient(frontendStack, backendStack, state);
  const backendFiles = generateBackendFiles(frontendStack, backendStack, state);

  return [
    ...frontendFiles,
    ...(apiClient ? [apiClient] : []),
    ...backendFiles,
  ];
}

function buildDemoPlan(context: LLMGenerateContext): {
  nextState: DemoAppState;
  explanation: string;
  summary: string;
  entryFile: string;
  generatedFiles: GeneratedDemoFile[];
} {
  const { frontendStack, backendStack, userPrompt, baseFiles, errorContext } = context;
  const feLabel = getFrontendStackOption(frontendStack).label;
  const beLabel = getBackendStackOption(backendStack).label;
  const entryFile = getDefaultEntryFile(frontendStack, backendStack);

  const existingState = baseFiles.length > 0 ? extractDemoStateFromFiles(baseFiles) : null;
  let nextState: DemoAppState;
  let explanation: string;
  let summary: string;

  if (existingState) {
    const evolved = evolveDemoState(existingState, userPrompt, errorContext);
    nextState = evolved.nextState;
    summary = evolved.changeBullets[0] ?? `第 ${nextState.revision} 轮迭代优化`;
    explanation = [
      `已基于当前版本完成第 ${nextState.revision} 轮迭代修改（技术栈：${feLabel}${backendStack !== 'none' ? ` + ${beLabel}` : ''}）：`,
      ...evolved.changeBullets.map((item, idx) => `${idx + 1}. ${item}`),
    ].join('\n');
  } else if (baseFiles.length > 0) {
    // 基准版本非演示引擎生成（例如手动编辑或从外部插件切换而来），基于新需求平滑重建并标明迭代
    const initial = buildInitialDemoState(userPrompt);
    const evolved = evolveDemoState(initial, userPrompt, errorContext);
    nextState = evolved.nextState;
    summary = evolved.changeBullets[0] ?? '基于已有版本完成重构与功能增强';
    explanation = [
      `已结合当前项目上下文与本轮需求完成代码更新（${feLabel}${backendStack !== 'none' ? ` + ${beLabel}` : ''}）：`,
      ...evolved.changeBullets.map((item, idx) => `${idx + 1}. ${item}`),
    ].join('\n');
  } else {
    nextState = buildInitialDemoState(userPrompt);
    const paletteName = ACCENT_PALETTES[nextState.accent].name;
    const themeLabel = nextState.theme === 'dark' ? '深色' : '浅色';
    summary = `${feLabel}${backendStack !== 'none' ? ` + ${beLabel}` : ''} · ${themeLabel}${paletteName}主题`;
    explanation = `已为你生成「${nextState.title}」多文件工程，采用 ${feLabel}${backendStack !== 'none' ? ` + ${beLabel} 前后端分离` : ''}架构（${themeLabel}外观、${paletteName}主色），包含实时搜索筛选、状态流转与本地交互状态，并通过服务端编译预检，可直接在右侧预览操作。`;
  }

  const attachedImages = context.attachments?.images ?? [];
  const attachedTextFiles = context.attachments?.textFiles ?? [];
  if (attachedImages.length > 0 || attachedTextFiles.length > 0) {
    const attachmentPieces: string[] = [];
    if (attachedImages.length > 0) {
      const imgNames = attachedImages.map((img) => img.name).slice(0, 4).join('、');
      attachmentPieces.push(`${attachedImages.length} 张参考图片（${imgNames}）`);
    }
    if (attachedTextFiles.length > 0) {
      const fileNames = attachedTextFiles
        .map((file) => file.relativePath)
        .slice(0, 4)
        .join('、');
      const more = attachedTextFiles.length > 4 ? ` 等 ${attachedTextFiles.length} 个文件` : '';
      attachmentPieces.push(`参考文件（${fileNames}${more}）`);
    }
    const attachmentBanner = `已结合上传附件：${attachmentPieces.join(' + ')}`;
    if (!nextState.features.announcement) {
      nextState.features.announcement = attachmentBanner;
    }
    nextState.customNotes = [
      attachmentBanner,
      ...nextState.customNotes.filter((n) => n !== attachmentBanner),
    ].slice(0, 3);
    explanation = `${explanation}\n\n附件参考说明：已解析你上传的${attachmentPieces.join('与')}，并将其关键结构与视觉信息融入当前工程产物中。`;
  }

  const generatedFiles = buildFilesForStack(frontendStack, backendStack, nextState);
  return { nextState, explanation, summary, entryFile, generatedFiles };
}

interface ParsedPaletteOutput {
  brand: string;
  mode: 'dark' | 'light';
  scale: Record<string, string>;
  accessibility: {
    recommendedForegroundOnBrand: string;
    contrastWithWhite: number;
    contrastWithBlack: number;
    meetsWcagAA: boolean;
  };
  surfaceTokens: Record<string, string>;
}

const DEFAULT_FALLBACK_PALETTE: ParsedPaletteOutput = {
  brand: '#3B82F6',
  mode: 'dark',
  scale: {
    '50': '#EFF6FF',
    '100': '#DBEAFE',
    '200': '#BFDBFE',
    '300': '#93C5FD',
    '400': '#60A5FA',
    '500': '#3B82F6',
    '600': '#2563EB',
    '700': '#1D4ED8',
    '800': '#1E40AF',
    '900': '#1E3A8A',
    '950': '#172554',
  },
  accessibility: {
    recommendedForegroundOnBrand: '#FFFFFF',
    contrastWithWhite: 3.68,
    contrastWithBlack: 5.51,
    meetsWcagAA: true,
  },
  surfaceTokens: {
    bgCanvas: '#09090B',
    bgSurface: '#111113',
    borderSubtle: '#232327',
    textPrimary: '#FAFAFA',
    textSecondary: '#A1A1AA',
  },
};

function parsePaletteScriptOutput(raw: string): ParsedPaletteOutput | null {
  try {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end <= start) {
      return null;
    }
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Partial<ParsedPaletteOutput>;
    if (
      parsed &&
      typeof parsed.brand === 'string' &&
      parsed.scale &&
      parsed.accessibility &&
      parsed.surfaceTokens
    ) {
      return parsed as ParsedPaletteOutput;
    }
    return null;
  } catch {
    return null;
  }
}

function buildDesignTokensArtifactFile(
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  palette: ParsedPaletteOutput,
  source: 'script' | 'fallback',
): GeneratedDemoFile {
  const prefix = backendStack === 'none' ? '' : 'frontend/';
  if (frontendStack === 'html') {
    const vars = [
      ...Object.entries(palette.scale).map(([step, hex]) => `  --brand-${step}: ${hex};`),
      ...Object.entries(palette.surfaceTokens).map(([k, hex]) => `  --surface-${k}: ${hex};`),
      `  --brand-on-primary: ${palette.accessibility.recommendedForegroundOnBrand};`,
    ].join('\n');
    return {
      path: `${prefix}tokens.css`,
      content: `/* Generated by design-tokens-kit (${source}) */\n:root {\n${vars}\n}\n`,
    };
  }

  const isTs = frontendStack === 'react-ts' || frontendStack === 'vue-ts';
  const ext = isTs ? 'ts' : 'js';
  const filePath = `${prefix}src/designTokens.${ext}`;
  const payload = JSON.stringify({ source, ...palette }, null, 2);
  const content = isTs
    ? `// 由 design-tokens-kit 技能包生成（来源：${source === 'script' ? 'scripts/generate-palette.mjs 实时计算' : '内置默认高对比色板'}）\nexport const DESIGN_TOKENS = ${payload} as const;\n\nexport type DesignTokens = typeof DESIGN_TOKENS;\n`
    : `// 由 design-tokens-kit 技能包生成（来源：${source === 'script' ? 'scripts/generate-palette.mjs 实时计算' : '内置默认高对比色板'}）\nexport const DESIGN_TOKENS = ${payload};\n`;

  return { path: filePath, content };
}

function extractBrandHexFromPrompt(prompt: string): string {
  const match = prompt.match(/#[0-9a-fA-F]{6}\b/);
  return match ? match[0].toUpperCase() : '#3B82F6';
}

function chooseDemoSkillSlug(
  availableSlugs: string[],
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  prompt: string,
): string | null {
  if (availableSlugs.length === 0) {
    return null;
  }
  const available = new Set(availableSlugs);
  if (frontendStack === 'vue-ts' && available.has('vue3-composition')) {
    return 'vue3-composition';
  }
  if (backendStack !== 'none' && available.has('fullstack-api-contract')) {
    return 'fullstack-api-contract';
  }
  if (
    (frontendStack === 'react-ts' || frontendStack === 'react-js') &&
    /(看板|仪表盘|图表|统计|报表|dashboard|chart|kpi)/i.test(prompt) &&
    available.has('dashboard-recharts')
  ) {
    return 'dashboard-recharts';
  }
  if (available.has('ui-design-system')) {
    return 'ui-design-system';
  }
  return availableSlugs[0];
}

/**
 * 尝试为二轮修改计算精确唯一命中的局部 patch_file 片段；若改动范围过大则回退 write_file。
 */
function computeLocalizedPatch(
  oldRaw: string,
  newRaw: string,
): { search: string; replace: string } | null {
  const oldText = oldRaw.replace(/\r\n/g, '\n');
  const newText = newRaw.replace(/\r\n/g, '\n');
  if (oldText === newText) {
    return null;
  }

  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const start = Math.max(0, prefix - 1);
  const oldEnd = Math.min(oldLines.length, oldLines.length - suffix + 1);
  const newEnd = Math.min(newLines.length, newLines.length - suffix + 1);

  const search = oldLines.slice(start, oldEnd).join('\n');
  const replace = newLines.slice(start, newEnd).join('\n');

  if (!search || search.length > oldText.length * 0.72) {
    return null;
  }

  const firstIdx = oldText.indexOf(search);
  if (firstIdx === -1) {
    return null;
  }
  if (oldText.indexOf(search, firstIdx + 1) !== -1) {
    return null;
  }

  return { search, replace };
}

export const demoPlugin: LLMProviderPlugin = {
  meta: {
    id: 'demo',
    name: '内置演示模式（免 Key）',
    description: '开箱即用的高保真离线演示引擎，支持多语言栈生成、Agent 工具链演示与多轮智能演进修改',
    isBuiltin: true,
    requiresApiKey: false,
    supportsStreaming: true,
    supportsToolCalling: true,
    defaultModels: [{ id: 'snap-demo-v1', label: 'SnapBuild Demo v1' }],
    configSchema: [
      {
        key: 'model',
        label: '演示引擎版本',
        type: 'select',
        defaultValue: 'snap-demo-v1',
        options: [{ label: 'SnapBuild Demo v1（推荐）', value: 'snap-demo-v1' }],
      },
    ],
  },

  async testConnection() {
    const start = Date.now();
    return {
      ok: true,
      message: '内置演示模式已就绪（无需 API Key，支持 Agent 多步工具链、全栈模板与多轮迭代）',
      latencyMs: Date.now() - start,
    };
  },

  async *streamGenerate(req: LLMGenerateRequest): AsyncGenerator<LLMStreamChunk, void, unknown> {
    const { userPrompt } = req.context;
    const { nextState, explanation, summary, entryFile, generatedFiles } = buildDemoPlan(
      req.context,
    );

    const xmlParts: string[] = [
      `${explanation}\n\n`,
      `<snap_artifact title="${escapeXmlAttr(nextState.title)}" summary="${escapeXmlAttr(summary)}" entry="${escapeXmlAttr(entryFile)}">\n`,
    ];

    for (const file of generatedFiles) {
      xmlParts.push(`<snap_file path="${escapeXmlAttr(file.path)}" action="upsert">\n`);
      xmlParts.push(file.content);
      if (!file.content.endsWith('\n')) {
        xmlParts.push('\n');
      }
      xmlParts.push('</snap_file>\n');
    }

    xmlParts.push('</snap_artifact>\n');
    const fullText = xmlParts.join('');

    // 控制总流式时长约 1.2~1.7 秒（约 85 片 × 15ms），既流畅呈现打字效果又利于快速端到端测试
    const targetChunks = 85;
    const chunkSize = Math.max(80, Math.ceil(fullText.length / targetChunks));

    for (let cursor = 0; cursor < fullText.length; cursor += chunkSize) {
      if (req.signal.aborted) {
        return;
      }
      const slice = fullText.slice(cursor, cursor + chunkSize);
      yield { type: 'text_delta', text: slice };
      await abortableDelay(15, req.signal);
    }

    if (!req.signal.aborted) {
      yield {
        type: 'usage',
        usage: {
          inputTokens: Math.max(120, Math.round(userPrompt.length * 1.8)),
          outputTokens: Math.round(fullText.length / 3.2),
        },
      };
    }
  },

  /**
   * 免 Key 真实多步 Agent 演示状态机：
   * - 若挂载 design-tokens-kit 或提示词提及色板/配色/令牌：
   *   依次执行 load_skill("design-tokens-kit") -> read_skill_resource("references/contrast-guide.md")
   *   -> run_skill_script("scripts/generate-palette.mjs")（触发真实人工审批确认卡）-> 消费脚本真实输出写码（拒绝时优雅降级默认色板）-> verify_build；
   * - 常规模式：Step 1 load_skill / list_files+read_file -> Step 2+ write_file/patch_file + verify_build -> 最终步总结。
   */
  async *streamAgentTurn(req: LLMAgentTurnRequest): AsyncGenerator<LLMAgentChunk, void, unknown> {
    const { frontendStack, backendStack, userPrompt, baseFiles } = req.context;
    const plan = buildDemoPlan(req.context);

    const explicitSlugs = req.context.explicitSkillSlugs ?? [];
    const availableSlugs = req.context.availableSkillSlugs ?? [];
    const hasDesignTokensSkill =
      explicitSlugs.includes('design-tokens-kit') || availableSlugs.includes('design-tokens-kit');
    const promptMentionsTokens = /(色板|配色|令牌|design\s*tokens?|对比度|wcag|palette)/i.test(
      userPrompt,
    );
    const useDesignTokensFlow =
      hasDesignTokensSkill && (explicitSlugs.includes('design-tokens-kit') || promptMentionsTokens);

    // 统计历史轮次中已执行过的工具调用，驱动确定性状态推进
    const attachedImages = req.context.attachments?.images ?? [];
    const attachedTextFiles = req.context.attachments?.textFiles ?? [];
    const alreadyWrittenPaths = new Set<string>();
    let verifyAlreadyRan = false;
    let hasLoadedDesignTokens = false;
    let hasReadContrastGuide = false;
    let hasReadAttachment = false;
    let scriptToolMsg: { content: string; isError: boolean } | null = null;

    for (const msg of req.messages) {
      if (msg.role === 'assistant' && msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          if (
            (tc.name === 'write_file' || tc.name === 'patch_file') &&
            typeof tc.arguments.path === 'string'
          ) {
            alreadyWrittenPaths.add(tc.arguments.path);
          } else if (tc.name === 'load_skill' && tc.arguments.slug === 'design-tokens-kit') {
            hasLoadedDesignTokens = true;
          } else if (tc.name === 'read_skill_resource') {
            hasReadContrastGuide = true;
          } else if (tc.name === 'read_attachment') {
            hasReadAttachment = true;
          }
        }
      } else if (msg.role === 'tool') {
        if (msg.toolName === 'verify_build') {
          verifyAlreadyRan = true;
        } else if (msg.toolName === 'run_skill_script') {
          scriptToolMsg = { content: msg.content, isError: Boolean(msg.isError) };
        } else if (msg.toolName === 'read_attachment') {
          hasReadAttachment = true;
        }
      }
    }

    // ==================== 分支 0：若本轮附带文本附件，优先演示调用 read_attachment 读取首份附件 ====================
    if (attachedTextFiles.length > 0 && !hasReadAttachment) {
      const targetAttachment = attachedTextFiles[0];
      const imgHint =
        attachedImages.length > 0
          ? `（并结合 ${attachedImages.length} 张参考图片：${attachedImages.map((i) => i.name).join('、')}）`
          : '';
      yield {
        type: 'reasoning_delta',
        text: `检测到你上传了 ${attachedTextFiles.length} 个参考附件文件${imgHint}，先调用 read_attachment 读取「${targetAttachment.relativePath}」确认关键内容与结构...`,
      };
      await abortableDelay(90, req.signal);
      if (req.signal.aborted) return;

      const readAttArgs = {
        path: targetAttachment.relativePath,
        start_line: 1,
        end_line: 120,
      };
      yield {
        type: 'tool_call_complete',
        call: {
          id: `demo_call_${req.stepIndex}_read_attachment`,
          name: 'read_attachment',
          arguments: readAttArgs,
          rawArguments: JSON.stringify(readAttArgs),
        },
      };
      yield {
        type: 'usage',
        usage: {
          inputTokens: Math.max(95, Math.round(userPrompt.length * 1.4)),
          outputTokens: 60,
        },
      };
      return;
    }

    // ==================== 分支 1：Design Tokens 技能包完整工具链（含人工审批实测闭环） ====================
    if (useDesignTokensFlow && !scriptToolMsg) {
      if (!hasLoadedDesignTokens && !hasReadContrastGuide) {
        yield {
          type: 'reasoning_delta',
          text: '检测到当前任务涉及设计令牌与高对比色板，先调用 load_skill("design-tokens-kit") 读取技能包规范与资源清单...',
        };
        await abortableDelay(90, req.signal);
        if (req.signal.aborted) return;

        const skillArgs = { slug: 'design-tokens-kit' };
        yield {
          type: 'tool_call_complete',
          call: {
            id: `demo_call_${req.stepIndex}_load_tokens_skill`,
            name: 'load_skill',
            arguments: skillArgs,
            rawArguments: JSON.stringify(skillArgs),
          },
        };
        yield {
          type: 'usage',
          usage: { inputTokens: 110, outputTokens: 56 },
        };
        return;
      }

      if (!hasReadContrastGuide) {
        yield {
          type: 'reasoning_delta',
          text: '正在调用 read_skill_resource 读取 references/contrast-guide.md，核对 WCAG AA/AAA 对比度与表面层级规范...',
        };
        await abortableDelay(90, req.signal);
        if (req.signal.aborted) return;

        const resourceArgs = {
          slug: 'design-tokens-kit',
          path: 'references/contrast-guide.md',
        };
        yield {
          type: 'tool_call_complete',
          call: {
            id: `demo_call_${req.stepIndex}_read_contrast_guide`,
            name: 'read_skill_resource',
            arguments: resourceArgs,
            rawArguments: JSON.stringify(resourceArgs),
          },
        };
        yield {
          type: 'usage',
          usage: { inputTokens: 120, outputTokens: 58 },
        };
        return;
      }

      const brandHex = extractBrandHexFromPrompt(userPrompt);
      const modeArg = plan.nextState.theme === 'light' ? 'light' : 'dark';
      const scriptArgs = {
        slug: 'design-tokens-kit',
        script: 'scripts/generate-palette.mjs',
        args: ['--brand', brandHex, '--mode', modeArg],
      };

      yield {
        type: 'reasoning_delta',
        text: `准备执行 scripts/generate-palette.mjs（--brand ${brandHex} --mode ${modeArg}）实时生成 50~950 色阶与 WCAG 对比度令牌，等待你确认审批...`,
      };
      await abortableDelay(90, req.signal);
      if (req.signal.aborted) return;

      yield {
        type: 'tool_call_complete',
        call: {
          id: `demo_call_${req.stepIndex}_run_palette_script`,
          name: 'run_skill_script',
          arguments: scriptArgs,
          rawArguments: JSON.stringify(scriptArgs),
        },
      };
      yield {
        type: 'usage',
        usage: { inputTokens: 135, outputTokens: 72 },
      };
      return;
    }

    // 若运行了色板脚本（批准成功或用户拒绝降级），将真实令牌或默认色板注入生成产物
    let tokenSuffixExplanation = '';
    if (useDesignTokensFlow && scriptToolMsg) {
      const parsedPalette = !scriptToolMsg.isError
        ? parsePaletteScriptOutput(scriptToolMsg.content)
        : null;

      if (parsedPalette) {
        const bestContrast = Math.max(
          parsedPalette.accessibility.contrastWithWhite,
          parsedPalette.accessibility.contrastWithBlack,
        );
        plan.nextState.features.announcement = `设计令牌已由脚本生成：主色 ${parsedPalette.brand} · 推荐前景 ${parsedPalette.accessibility.recommendedForegroundOnBrand} · 对比度 ${bestContrast}:1（${parsedPalette.accessibility.meetsWcagAA ? '通过 WCAG AA' : '建议调优'}）`;
        const rebuiltFiles = buildFilesForStack(frontendStack, backendStack, plan.nextState);
        const tokenFile = buildDesignTokensArtifactFile(
          frontendStack,
          backendStack,
          parsedPalette,
          'script',
        );
        plan.generatedFiles = [...rebuiltFiles, tokenFile];
        tokenSuffixExplanation = `\n\n设计令牌说明：已通过审批并运行 \`scripts/generate-palette.mjs\`，实时计算出主色 \`${parsedPalette.brand}\` 的 50~950 色阶与表面令牌（推荐前景色 \`${parsedPalette.accessibility.recommendedForegroundOnBrand}\`，最高对比度 ${bestContrast}:1），结果已落盘至 \`${tokenFile.path}\`。`;
      } else {
        plan.nextState.features.announcement =
          '已按你的审批选择跳过脚本执行，自动启用内置高对比默认色板（#3B82F6）完成构建';
        const rebuiltFiles = buildFilesForStack(frontendStack, backendStack, plan.nextState);
        const tokenFile = buildDesignTokensArtifactFile(
          frontendStack,
          backendStack,
          DEFAULT_FALLBACK_PALETTE,
          'fallback',
        );
        plan.generatedFiles = [...rebuiltFiles, tokenFile];
        tokenSuffixExplanation = `\n\n设计令牌说明：你选择拒绝（或跳过）运行 \`scripts/generate-palette.mjs\`，Agent 已优雅降级为内置默认高对比色板并写入 \`${tokenFile.path}\`，顺利完成代码生成与编译预检。`;
      }
    }

    // ==================== 分支 2：常规 Step 1 探索工作区或加载精选 Skill ====================
    if (!useDesignTokensFlow && req.stepIndex === 1) {
      const hasBase = baseFiles.length > 0;
      const chosenSlug = !hasBase
        ? chooseDemoSkillSlug(availableSlugs, frontendStack, backendStack, userPrompt)
        : null;

      const imageVisionHint =
        attachedImages.length > 0
          ? `已接收 ${attachedImages.length} 张参考图片（${attachedImages.map((i) => i.name).join('、')}），`
          : '';
      const reasoning = hasBase
        ? `${imageVisionHint}正在检查现有工作区目录结构并读取核心入口源码，准备规划局部增量修改方案...`
        : chosenSlug
          ? `${imageVisionHint}正在分析目标技术栈与界面需求，先加载「${chosenSlug}」精选规范以确保视觉与工程质量...`
          : `${imageVisionHint}正在分析目标技术栈与界面需求，先确认当前虚拟工作区状态并规划多文件架构...`;

      yield { type: 'reasoning_delta', text: reasoning };
      await abortableDelay(100, req.signal);
      if (req.signal.aborted) return;

      if (hasBase) {
        yield {
          type: 'tool_call_complete',
          call: {
            id: 'demo_call_1_list',
            name: 'list_files',
            arguments: {},
            rawArguments: '{}',
          },
        };
        const targetFile =
          baseFiles.find((f) => f.path === plan.entryFile)?.path ?? baseFiles[0].path;
        const readArgs = { path: targetFile, start_line: 1, end_line: 80 };
        yield {
          type: 'tool_call_complete',
          call: {
            id: 'demo_call_1_read',
            name: 'read_file',
            arguments: readArgs,
            rawArguments: JSON.stringify(readArgs),
          },
        };
      } else if (chosenSlug) {
        const skillArgs = { slug: chosenSlug };
        yield {
          type: 'tool_call_complete',
          call: {
            id: 'demo_call_1_skill',
            name: 'load_skill',
            arguments: skillArgs,
            rawArguments: JSON.stringify(skillArgs),
          },
        };
      } else {
        yield {
          type: 'tool_call_complete',
          call: {
            id: 'demo_call_1_list',
            name: 'list_files',
            arguments: {},
            rawArguments: '{}',
          },
        };
      }

      yield {
        type: 'usage',
        usage: {
          inputTokens: Math.max(90, Math.round(userPrompt.length * 1.4)),
          outputTokens: 64,
        },
      };
      return;
    }

    // Step 2（以及文件超过 7 个时的 Step 3）：逐个写入/修补文件并执行 verify_build
    if (!verifyAlreadyRan) {
      const baseFileMap = new Map(baseFiles.map((f) => [f.path, f.content]));
      const pendingFiles = plan.generatedFiles.filter((file) => {
        if (alreadyWrittenPaths.has(file.path)) {
          return false;
        }
        const existing = baseFileMap.get(file.path);
        // 二轮修改中内容完全未变的文件无需重复写，若所有文件都相同则仍保留入口文件以保证产出
        return existing === undefined || existing !== file.content;
      });

      const effectivePending =
        pendingFiles.length > 0 || alreadyWrittenPaths.size > 0
          ? pendingFiles
          : plan.generatedFiles.slice(0, 1);

      const maxFileCallsThisStep = 7;
      const batch = effectivePending.slice(0, maxFileCallsThisStep);
      const isLastWriteBatch = effectivePending.length <= maxFileCallsThisStep;

      const reasoning =
        alreadyWrittenPaths.size === 0
          ? useDesignTokensFlow && scriptToolMsg
            ? scriptToolMsg.isError
              ? `脚本执行未获批准，已切换为内置默认高对比色板，准备写入 ${plan.generatedFiles.length} 个工程文件并运行服务端编译预检...`
              : `已拿到 scripts/generate-palette.mjs 的真实色板与对比度结果，准备将令牌文件及 ${plan.generatedFiles.length} 个工程文件写入工作区并运行预检...`
            : `准备将 ${plan.generatedFiles.length} 个工程文件写入虚拟工作区${
                baseFiles.length > 0 ? '（优先采用精确 patch_file 局部修改）' : ''
              }，并在写入后运行服务端 esbuild 编译预检...`
          : '继续写入剩余工程文件并触发服务端编译预检...';

      yield { type: 'reasoning_delta', text: reasoning };
      await abortableDelay(90, req.signal);
      if (req.signal.aborted) return;

      let outputChars = 0;
      let idx = 0;
      for (const file of batch) {
        if (req.signal.aborted) return;
        idx += 1;
        const existing = baseFileMap.get(file.path);
        const patch = existing !== undefined ? computeLocalizedPatch(existing, file.content) : null;

        if (patch) {
          const patchArgs = {
            path: file.path,
            search: patch.search,
            replace: patch.replace,
          };
          outputChars += patch.search.length + patch.replace.length;
          yield {
            type: 'tool_call_complete',
            call: {
              id: `demo_call_${req.stepIndex}_patch_${idx}`,
              name: 'patch_file',
              arguments: patchArgs,
              rawArguments: JSON.stringify(patchArgs),
            },
          };
        } else {
          const writeArgs = {
            path: file.path,
            content: file.content,
          };
          outputChars += file.content.length;
          yield {
            type: 'tool_call_complete',
            call: {
              id: `demo_call_${req.stepIndex}_write_${idx}`,
              name: 'write_file',
              arguments: writeArgs,
              rawArguments: JSON.stringify(writeArgs),
            },
          };
        }
        await abortableDelay(45, req.signal);
      }

      if (isLastWriteBatch && !req.signal.aborted) {
        const verifyArgs = { entry_file: plan.entryFile };
        yield {
          type: 'tool_call_complete',
          call: {
            id: `demo_call_${req.stepIndex}_verify`,
            name: 'verify_build',
            arguments: verifyArgs,
            rawArguments: JSON.stringify(verifyArgs),
          },
        };
      }

      yield {
        type: 'usage',
        usage: {
          inputTokens: 160,
          outputTokens: Math.max(120, Math.round(outputChars / 3.4)),
        },
      };
      return;
    }

    // Final step：verify_build 已完成，输出清晰中文变更说明并结束
    const summaryText = `${plan.explanation}${tokenSuffixExplanation}`;
    const chunkSize = Math.max(18, Math.ceil(summaryText.length / 22));
    for (let cursor = 0; cursor < summaryText.length; cursor += chunkSize) {
      if (req.signal.aborted) return;
      yield { type: 'text_delta', text: summaryText.slice(cursor, cursor + chunkSize) };
      await abortableDelay(18, req.signal);
    }

    if (!req.signal.aborted) {
      yield {
        type: 'usage',
        usage: {
          inputTokens: 140,
          outputTokens: Math.max(40, Math.round(summaryText.length / 2.2)),
        },
      };
    }
  },
};
