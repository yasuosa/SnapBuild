import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentPlanFileItem,
  AgentPlanSummary,
  AgentTaskItem,
  AgentTaskStatus,
  AgentToolSource,
  BackendStack,
  FrontendStack,
  StepMediaPreviewItem,
} from '@snapbuild/shared';
import type {
  LLMAttachmentImage,
  LLMAttachmentTextFile,
  LLMSessionImageAsset,
  LLMToolCall,
} from '../llm/plugin.js';
import { sanitizeFilePath } from '../security/pathSanitizer.js';
import { cleanParsedFileContent } from '../services/protocolParser.js';
import {
  persistSessionImageBuffer,
  readSignedPublicImageAsset,
} from '../services/attachmentService.js';
import { loadEnabledSkillBySlug, readSkillBundleFile } from '../services/skillService.js';
import {
  MediaRunBudget,
  fetchPublicMediaAsset,
  generateImageAsset,
  searchStockImages,
  type MediaAspectRatio,
  type StockOrientation,
} from '../services/mediaAssetService.js';
import {
  runRenderCritic,
  type CriticInteractionAction,
  type RenderCriticVisionTarget,
} from '../services/renderCriticService.js';
import {
  inspectLivePreviewUrl,
  type BrowserInspectAction,
} from '../services/sandbox/liveBrowserInspector.js';
import {
  formatBrowserSkipHumanReason,
  getBrowserInspectGuardConfig,
} from '../services/sandbox/browserResourceGuard.js';
import { workspaceSandboxManager } from '../services/sandbox/workspaceSandboxManager.js';
import {
  verifyBuild,
  type TechAuthenticitySpec,
  type VerifyBuildResult,
} from '../services/verifyBuild.js';
import { autoFormatDenseWorkspaceFiles } from '../services/codeFormatter.js';
import { runSkillScript } from './skillScriptRunner.js';
import type { VirtualWorkspace } from './virtualWorkspace.js';
import {
  extractedTextLength,
  fetchUrlReadable,
  formatFetchUrlOutput,
} from './webFetch.js';
import { performWebSearch } from './webSearch.js';
import {
  AGENT_TOOLS,
  PLAN_MODE_READONLY_TOOLS,
  SUBMIT_PLAN_TOOL,
  getBuiltinAgentTools,
  getPlanModeTools,
  getToolSource,
  normalizeAskUserQuestions,
  sanitizeArgsPreview,
  truncatePreview,
  type NormalizeAskUserQuestionsResult,
} from './toolDefinitions.js';

export {
  AGENT_TOOLS,
  PLAN_MODE_READONLY_TOOLS,
  SUBMIT_PLAN_TOOL,
  getBuiltinAgentTools,
  getPlanModeTools,
  getToolSource,
  normalizeAskUserQuestions,
  sanitizeArgsPreview,
  type NormalizeAskUserQuestionsResult,
};

export interface AgentToolExecutionContext {
  db: DatabaseSync;
  workspace: VirtualWorkspace;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  runId?: string | null;
  sessionId?: string | null;
  messageId?: string | null;
  ownerId?: string | null;
  executionSupportsVision?: boolean;
  allowUserSkillScripts?: boolean;
  availableSkillSlugs?: string[];
  loadedStyleSkills?: Set<string>;
  mediaBudget?: MediaRunBudget;
  attachments?: LLMAttachmentTextFile[];
  imageAttachments?: LLMSessionImageAsset[];
  signal?: AbortSignal;
  planModeOnly?: boolean;
  hasMediaServiceConfigured?: boolean;
  expectsRealPhotography?: boolean;
  mediaMissingGateState?: { blockedOnce: boolean };
  techAuthenticitySpec?: TechAuthenticitySpec | null;
  techAuthenticityGateState?: { blockedOnce: boolean };
  userPrompt?: string;
  enableCjkFonts?: boolean;
  visionTarget?: RenderCriticVisionTarget | null;
  inspectPreviewState?: {
    calls: number;
    passedSinceLastEdit: boolean;
    visionScoredSinceLastEdit?: boolean;
  };
}

export interface AgentToolExecutionResult {
  ok: boolean;
  toolName: string;
  toolSource: AgentToolSource;
  summary: string;
  llmOutput: string;
  durationMs: number;
  attachedImages?: LLMAttachmentImage[];
  fileEvent?: {
    path: string;
    action: 'upsert' | 'delete';
    content?: string;
  };
  verifyResult?: VerifyBuildResult;
  loadedSkillSlug?: string;
  loadedSkillResourcePath?: string;
  generatedImageAssets?: LLMSessionImageAsset[];
  stepMediaPreviews?: StepMediaPreviewItem[];
  tasksUpdate?: AgentTaskItem[];
  submittedPlan?: AgentPlanSummary;
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

function asOptionalInt(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.floor(val);
  }
  if (typeof val === 'string' && val.trim() && /^\d+$/.test(val.trim())) {
    return Number(val.trim());
  }
  return undefined;
}

function asPlainRecord(val: unknown): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  if (typeof val === 'string' && val.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(val) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed JSON string
    }
  }
  return {};
}

function asCleanStringArray(val: unknown, maxItems: number, maxItemLen: number): string[] {
  let rawList: unknown[] = [];
  if (Array.isArray(val)) {
    rawList = val;
  } else if (typeof val === 'string' && val.trim()) {
    const trimmed = val.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) rawList = parsed;
      } catch {
        rawList = trimmed.split(/\r?\n|[,，]/);
      }
    } else {
      rawList = trimmed.split(/\r?\n|[,，]/);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (out.length >= maxItems) break;
    const text = asString(item)
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, maxItemLen);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function sanitizeInlineLine(val: unknown, maxLen: number, fallback = ''): string {
  const cleaned = asString(val)
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function detectRunCommandMisuseHint(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  if (/\b(?:npm|pnpm|yarn)\s+(?:install|i|add)\b/i.test(trimmed)) {
    return '安装 npm 依赖包请改用专用工具 install_packages({ packages: [...] })，它会自动使用离线缓存与镜像并同步 package.json，切勿用 run_command 直接执行 npm install。';
  }
  if (/^\s*(?:ls|ll|find|dir|Get-ChildItem|tree)\b/i.test(trimmed)) {
    return '列出或搜索工作区文件请直接调用专用工具 list_files / search_files / read_file，无需通过 run_command 执行 ls/dir/find。';
  }
  if (/^\s*(?:cat|type|head|tail|Get-Content)\b/i.test(trimmed)) {
    return '读取工作区源码文件请直接调用专用工具 read_file，无需通过 run_command。';
  }
  if (/^\s*(?:grep|rg|Select-String)\b/i.test(trimmed)) {
    return '在工作区源码中搜索关键词请直接调用专用工具 search_files，无需通过 run_command。';
  }
  return null;
}

function hydrateMissingWorkspaceFilesFromDisk(ctx: AgentToolExecutionContext): void {
  if (
    ctx.planModeOnly ||
    !ctx.sessionId ||
    workspaceSandboxManager.getEngineMode() !== 'workspace'
  ) {
    return;
  }
  try {
    const diskFiles = workspaceSandboxManager.readWorkspaceTextFiles(ctx.sessionId);
    ctx.workspace.seedBaselineFiles(diskFiles);
  } catch {
    // 忽略磁盘兜底同步异常
  }
}

function hydrateSingleWorkspaceFileFromDiskIfMissing(
  ctx: AgentToolExecutionContext,
  rawPath: string,
): void {
  if (
    ctx.planModeOnly ||
    !ctx.sessionId ||
    workspaceSandboxManager.getEngineMode() !== 'workspace'
  ) {
    return;
  }
  if (ctx.workspace.hasFile(rawPath)) return;
  try {
    const loaded = workspaceSandboxManager.readSingleWorkspaceTextFile(ctx.sessionId, rawPath);
    if (loaded) {
      ctx.workspace.seedBaselineFile(loaded.path, loaded.content);
    }
  } catch {
    // ignore
  }
}

export async function executeAgentTool(
  call: LLMToolCall,
  ctx: AgentToolExecutionContext,
): Promise<AgentToolExecutionResult> {
  const start = Date.now();
  const toolSource = getToolSource(call.name);
  const args = call.arguments ?? {};

  if (ctx.planModeOnly && !PLAN_MODE_READONLY_TOOLS.has(call.name)) {
    return {
      ok: false,
      toolName: call.name,
      toolSource,
      summary: `规划模式已拦截写工具：${call.name}`,
      llmOutput: `当前处于只读规划模式（Plan Mode），禁止调用 "${call.name}"。请仅使用只读探测工具并在分析完成后调用 submit_plan 提交计划。`,
      durationMs: Date.now() - start,
    };
  }

  try {
    switch (call.name) {
      case 'list_files': {
        hydrateMissingWorkspaceFilesFromDisk(ctx);
        const dir = asString(args.dir).trim() || undefined;
        const files = ctx.workspace.listFiles(dir);
        const lines = files.map(
          (f) => `- ${f.path} (${f.lineCount} 行, ${f.sizeBytes} B)`,
        );
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `列出工作区文件（共 ${files.length} 个）`,
          llmOutput:
            files.length > 0
              ? `工作区文件列表（共 ${files.length} 个）：\n${lines.join('\n')}`
              : '当前工作区为空（0 个文件）。',
          durationMs: Date.now() - start,
        };
      }

      case 'read_file': {
        const targetPath = asString(args.path);
        if (!targetPath.trim()) {
          throw new Error('缺少必填参数 path');
        }
        const normalizedLogReq = targetPath.trim().replace(/\\/g, '/').replace(/^\.\/+/, '');
        if (normalizedLogReq === '.snapbuild/dev.log' && ctx.sessionId) {
          const logTail = workspaceSandboxManager.readDevLogTail(ctx.sessionId, 120);
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `读取开发服务日志 .snapbuild/dev.log（${logTail ? `${logTail.split('\n').length} 行` : '空'}）`,
            llmOutput: logTail
              ? `File: .snapbuild/dev.log (latest lines)\n${logTail}`
              : '开发服务日志 .snapbuild/dev.log 当前为空（实时预览服务尚未启动或暂无日志输出）。',
            durationMs: Date.now() - start,
          };
        }
        const startLine = asOptionalInt(args.start_line ?? args.startLine);
        const endLine = asOptionalInt(args.end_line ?? args.endLine);
        hydrateSingleWorkspaceFileFromDiskIfMissing(ctx, targetPath);
        const readRes = ctx.workspace.readFile(targetPath, startLine, endLine);
        const truncationNotice = readRes.truncated
          ? readRes.endLine < readRes.totalLines
            ? `\n...[已达单次 24KB 读取上限，本次已返回第 ${readRes.startLine}-${readRes.endLine} 行（共 ${readRes.totalLines} 行），请使用 start_line=${readRes.endLine + 1} 和 end_line 分段读取后续内容]...`
            : `\n...[当前行内容超过单次 24KB 读取上限，已在安全字符边界截断（第 ${readRes.startLine}-${readRes.endLine}/${readRes.totalLines} 行）]...`
          : '';
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: readRes.truncated
            ? `读取 ${readRes.path}（第 ${readRes.startLine}-${readRes.endLine}/${readRes.totalLines} 行，24KB 限幅）`
            : `读取 ${readRes.path}（第 ${readRes.startLine}-${readRes.endLine}/${readRes.totalLines} 行）`,
          llmOutput: `File: ${readRes.path} (Lines ${readRes.startLine}-${readRes.endLine} of ${readRes.totalLines})\n${readRes.content}${truncationNotice}`,
          durationMs: Date.now() - start,
        };
      }

      case 'search_files': {
        hydrateMissingWorkspaceFilesFromDisk(ctx);
        const query = asString(args.query);
        const pathPrefix = asString(args.path_prefix ?? args.pathPrefix).trim() || undefined;
        const isRegex = Boolean(args.is_regex ?? args.isRegex);
        const matches = ctx.workspace.searchFiles(query, pathPrefix, isRegex);
        const formatted = matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n');
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `搜索「${truncatePreview(query, 30)}」命中 ${matches.length} 处`,
          llmOutput:
            matches.length > 0
              ? `共命中 ${matches.length} 处：\n${formatted}`
              : `未在工作区中找到与 "${query}" 匹配的内容。`,
          durationMs: Date.now() - start,
        };
      }

      case 'write_file': {
        const targetPath = asString(args.path);
        if (!targetPath.trim()) {
          throw new Error('缺少必填参数 path');
        }
        if (typeof args.content !== 'string') {
          throw new Error('缺少必填参数 content（必须为字符串）');
        }
        const cleanedContent = /^\s*```/.test(args.content)
          ? cleanParsedFileContent(args.content)
          : args.content;
        const writeRes = ctx.workspace.writeFile(targetPath, cleanedContent);
        const actionLabel = writeRes.action === 'created' ? '创建' : '更新';
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `${actionLabel} ${writeRes.path}（${writeRes.lineCount} 行）`,
          llmOutput: `已${actionLabel}文件 ${writeRes.path}（${writeRes.lineCount} 行，${writeRes.sizeBytes} 字节）。`,
          durationMs: Date.now() - start,
          fileEvent: {
            path: writeRes.path,
            action: 'upsert',
            content: cleanedContent,
          },
        };
      }

      case 'patch_file': {
        const targetPath = asString(args.path);
        const search = asString(args.search);
        if (!targetPath.trim()) {
          throw new Error('缺少必填参数 path');
        }
        if (typeof args.replace !== 'string') {
          throw new Error('缺少必填参数 replace（必须为字符串）');
        }
        hydrateSingleWorkspaceFileFromDiskIfMissing(ctx, targetPath);
        const patchRes = ctx.workspace.patchFile(targetPath, search, args.replace);
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `局部修补 ${patchRes.path}（第 ${patchRes.matchedLine} 行附近）`,
          llmOutput: `已成功局部修改 ${patchRes.path}（匹配起始第 ${patchRes.matchedLine} 行，当前共 ${patchRes.lineCount} 行）。`,
          durationMs: Date.now() - start,
          fileEvent: {
            path: patchRes.path,
            action: 'upsert',
            content: patchRes.newContent,
          },
        };
      }

      case 'multi_patch_file': {
        const targetPath = asString(args.path);
        if (!targetPath.trim()) {
          throw new Error('缺少必填参数 path');
        }
        let rawEdits: unknown[] = [];
        if (Array.isArray(args.edits)) {
          rawEdits = args.edits;
        } else if (typeof args.edits === 'string' && args.edits.trim()) {
          try {
            const parsedEdits = JSON.parse(args.edits) as unknown;
            if (Array.isArray(parsedEdits)) {
              rawEdits = parsedEdits;
            }
          } catch {
            throw new Error('edits 参数不是合法的 JSON 数组');
          }
        }
        const edits = rawEdits.map((item, idx) => {
          if (!item || typeof item !== 'object') {
            throw new Error(`edits[${idx}] 必须为包含 search 与 replace 的对象`);
          }
          const rec = item as Record<string, unknown>;
          if (typeof rec.search !== 'string' || typeof rec.replace !== 'string') {
            throw new Error(`edits[${idx}] 必须提供字符串类型的 search 与 replace`);
          }
          return { search: rec.search, replace: rec.replace };
        });
        hydrateSingleWorkspaceFileFromDiskIfMissing(ctx, targetPath);
        const res = ctx.workspace.patchFileMulti(targetPath, edits);
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `批量局部修补 ${res.path}（${res.appliedCount} 处，第 ${res.matchedLines.join('/')} 行）`,
          llmOutput: `已原子完成 ${res.path} 的 ${res.appliedCount} 处局部修改（命中行：${res.matchedLines.join(', ')}，当前共 ${res.lineCount} 行）。`,
          durationMs: Date.now() - start,
          fileEvent: {
            path: res.path,
            action: 'upsert',
            content: res.newContent,
          },
        };
      }

      case 'replace_lines': {
        const targetPath = asString(args.path);
        if (!targetPath.trim()) {
          throw new Error('缺少必填参数 path');
        }
        const startLine = Number(args.start_line ?? args.startLine);
        const endLine = Number(args.end_line ?? args.endLine);
        const content =
          typeof args.content === 'string'
            ? args.content
            : typeof args.replace === 'string'
              ? args.replace
              : null;
        if (content === null) {
          throw new Error('缺少必填参数 content（必须为字符串）');
        }
        hydrateSingleWorkspaceFileFromDiskIfMissing(ctx, targetPath);
        const res = ctx.workspace.replaceLines(targetPath, startLine, endLine, content);
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `行区间替换 ${res.path}（L${res.startLine}-L${res.endLine}）`,
          llmOutput: `已成功替换 ${res.path} 第 ${res.startLine}~${res.endLine} 行（原 ${res.replacedLineCount} 行，当前全文件共 ${res.lineCount} 行）。`,
          durationMs: Date.now() - start,
          fileEvent: {
            path: res.path,
            action: 'upsert',
            content: res.newContent,
          },
        };
      }

      case 'delete_file': {
        const targetPath = asString(args.path);
        if (!targetPath.trim()) {
          throw new Error('缺少必填参数 path');
        }
        const delRes = ctx.workspace.deleteFile(targetPath);
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: delRes.deleted ? `删除 ${delRes.path}` : `文件 ${delRes.path} 本就不存在`,
          llmOutput: delRes.deleted
            ? `已删除文件 ${delRes.path}。`
            : `文件 ${delRes.path} 不在当前工作区中，无需删除。`,
          durationMs: Date.now() - start,
          fileEvent: delRes.deleted
            ? {
                path: delRes.path,
                action: 'delete',
              }
            : undefined,
        };
      }

      case 'install_packages': {
        if (!ctx.sessionId) {
          throw new Error('当前执行上下文缺少 sessionId，无法安装工作区依赖');
        }
        const rawPackages = Array.isArray(args.packages)
          ? args.packages.map((p) => String(p))
          : typeof args.packages === 'string'
            ? args.packages.split(/[\s,]+/).filter(Boolean)
            : [];
        const dev = Boolean(args.dev);
        const cwdSubdir = asString(args.cwd_subdir ?? args.cwdSubdir).trim() || undefined;

        const res = await workspaceSandboxManager.installPackages({
          sessionId: ctx.sessionId,
          packages: rawPackages,
          dev,
          cwdSubdir,
          frontendStack: ctx.frontendStack,
          backendStack: ctx.backendStack,
          files: ctx.workspace.getFileMap(),
          signal: ctx.signal,
        });

        if (!res.ok) {
          return {
            ok: false,
            toolName: call.name,
            toolSource,
            summary: `安装依赖失败：${truncatePreview(res.error || '未知错误', 80)}`,
            llmOutput: JSON.stringify(
              {
                ok: false,
                error: res.error || '安装失败',
                output: res.output,
              },
              null,
              2,
            ),
            durationMs: res.durationMs,
          };
        }

        let fileEvent: AgentToolExecutionResult['fileEvent'];
        if (res.packageJsonContent) {
          try {
            ctx.workspace.writeFile(res.packageJsonRelPath, res.packageJsonContent);
            fileEvent = {
              path: res.packageJsonRelPath,
              action: 'upsert',
              content: res.packageJsonContent,
            };
          } catch {
            // ignore sync error
          }
        }

        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `安装依赖 ${res.installed.join('、')}（${res.durationMs}ms）`,
          llmOutput: JSON.stringify(
            {
              ok: true,
              installed: res.installed,
              dev,
              packageJsonPath: res.packageJsonRelPath,
              durationMs: res.durationMs,
              ...(res.output ? { output: res.output } : {}),
            },
            null,
            2,
          ),
          durationMs: res.durationMs,
          ...(fileEvent ? { fileEvent } : {}),
        };
      }

      case 'verify_build': {
        const entryFile = asString(args.entry_file ?? args.entryFile).trim() || undefined;
        const autoFormatRes = await autoFormatDenseWorkspaceFiles(ctx.workspace);
        const formattedHint =
          autoFormatRes.formatted.length > 0
            ? `（已自动格式化 ${autoFormatRes.formatted
                .map((f) => `${f.path} ${f.beforeLines}→${f.afterLines}行`)
                .join('、')}）`
            : '';

        if (workspaceSandboxManager.getEngineMode() === 'workspace' && ctx.sessionId) {
          const realCheck = await workspaceSandboxManager.verifyRealBuild({
            sessionId: ctx.sessionId,
            files: ctx.workspace.getFileMap(),
            frontendStack: ctx.frontendStack,
            backendStack: ctx.backendStack,
            entryFile,
            signal: ctx.signal,
          });
          // 同步脚手架补齐的 package.json 等变更（仅同步 package.json 防止污染虚拟快照）
          const summary = realCheck.ok
            ? `真实工具链构建通过（tsc + vite build${ctx.backendStack !== 'none' ? ' + backend' : ''}）${formattedHint}（${realCheck.durationMs}ms）`
            : `真实工具链构建发现 ${realCheck.errors.length} 处错误（${realCheck.durationMs}ms）`;
          const llmOutput = realCheck.ok
            ? `verify_build 通过（真实 tsc + vite build 校验零错误，耗时 ${realCheck.durationMs}ms）。\n提示：若验收无误准备收尾交付，请在最终中文总结末尾附带 <snap_suggestions>["建议1","建议2","建议3"]</snap_suggestions>（3 条贴合本项目的简短追问）。`
            : `verify_build 失败，真实工具链报错如下，请定位根因修复后重新验证：\n${realCheck.errors.join('\n\n')}`;
          return {
            ok: realCheck.ok,
            toolName: call.name,
            toolSource,
            summary,
            llmOutput,
            durationMs: realCheck.durationMs,
            verifyResult: {
              ok: realCheck.ok,
              errors: realCheck.errors,
              warnings: realCheck.warnings,
              entryFile: entryFile ?? 'src/App.tsx',
              durationMs: realCheck.durationMs,
            },
          };
        }

        const result = await verifyBuild({
          files: ctx.workspace.getFileMap(),
          frontendStack: ctx.frontendStack,
          backendStack: ctx.backendStack,
          entryFile,
          qualityMode: 'agent',
          autoFormattedPaths: autoFormatRes.formattedPaths,
        });
        const dynamicHint =
          result.resolvedDynamicPackages && result.resolvedDynamicPackages.length > 0
            ? `，已动态打包缓存 ${result.resolvedDynamicPackages.join('、')}`
            : '';
        const warningCount = result.warnings.length;
        const summary = result.ok
          ? warningCount > 0
            ? `编译预检通过${formattedHint}${dynamicHint}，含 ${warningCount} 条质量提醒（入口：${result.entryFile}，${result.durationMs}ms）`
            : `编译预检通过${formattedHint}${dynamicHint}（入口：${result.entryFile}，${result.durationMs}ms）`
          : `编译与质量预检发现 ${result.errors.length} 处阻塞问题（${result.durationMs}ms）`;

        const formattedBlock =
          autoFormatRes.formatted.length > 0
            ? `\n已自动使用 Prettier 就地格式化密排源码（逻辑完全保留，无需重写）：${autoFormatRes.formatted
                .map((f) => `${f.path}（${f.beforeLines} 行 → ${f.afterLines} 行）`)
                .join('、')}`
            : '';

        const warningsBlock =
          warningCount > 0
            ? `\n质量与构建提醒（建议结合剩余步数优化高价值视觉/图表提醒）：\n${result.warnings
                .slice(0, 10)
                .map((w) => `- ${w}`)
                .join('\n')}`
            : '';

        const llmOutput = result.ok
          ? `verify_build 通过！入口文件：${result.entryFile}，耗时 ${result.durationMs}ms${formattedBlock}${warningsBlock}\n提示：若验收无误准备收尾交付，请在最终中文总结末尾附带 <snap_suggestions>["建议1","建议2","建议3"]</snap_suggestions>（3 条贴合本项目的简短追问）。`
          : `verify_build 失败，共 ${result.errors.length} 处阻塞错误，请立刻定位修复后重新调用 verify_build：\n${result.errors
              .slice(0, 12)
              .map((e, i) => `${i + 1}. ${e}`)
              .join('\n')}${formattedBlock}${warningsBlock}`;

        return {
          ok: result.ok,
          toolName: call.name,
          toolSource,
          summary,
          llmOutput,
          durationMs: result.durationMs,
          verifyResult: result,
        };
      }

      case 'load_skill': {
        const slug = asString(args.slug).trim().toLowerCase();
        if (!slug) {
          throw new Error('缺少必填参数 slug');
        }
        const skill = loadEnabledSkillBySlug(ctx.db, slug, ctx.ownerId);
        if (!skill) {
          const hint =
            ctx.availableSkillSlugs && ctx.availableSkillSlugs.length > 0
              ? `当前可用技能 slug：${ctx.availableSkillSlugs.join(', ')}`
              : '当前无其他可加载的已启用技能';
          return {
            ok: false,
            toolName: call.name,
            toolSource,
            summary: `未找到可用技能：${slug}`,
            llmOutput: `未找到或已停用技能 "${slug}"。${hint}`,
            durationMs: Date.now() - start,
          };
        }

        const bundledFiles = skill.files ?? [];
        const referenceFiles = bundledFiles.filter((f) => f.kind === 'reference');
        const bundleSection =
          bundledFiles.length > 0
            ? `\n\n## 技能包附属文件\n${bundledFiles
                .map((f) => `- [${f.kind}] ${f.path} (${f.sizeBytes} B)`)
                .join('\n')}\n（可使用 read_skill_resource 读取文档/资源，使用 run_skill_script 运行 scripts/ 下脚本）`
            : '';

        let stylePrecedenceNote = '';
        if (skill.slug.startsWith('ui-style-')) {
          const conflictingActive = Array.from(ctx.loadedStyleSkills ?? []).filter(
            (existing) => existing !== skill.slug,
          );
          if (conflictingActive.length > 0) {
            stylePrecedenceNote = `\n\n> **风格冲突警示**：本轮此前已激活风格包 ${conflictingActive
              .map((s) => `\`${s}\``)
              .join('、')}。严禁在同一页面混用两套冲突的 \`ui-style-*\` 视觉体系！请坚定沿用单一风格包，勿将两套配色与排版硬拼在一起。`;
          } else {
            const refDirective =
              referenceFiles.length > 0
                ? `该风格包包含 ${referenceFiles.length} 份参考规范，请挑选 **1 份**最贴合本轮业务场景的 \`references/*.md\` 调用 \`read_skill_resource\` 查阅后严格落实。`
                : '请严格按该风格包的配色、字体与材质规范落实界面。';
            stylePrecedenceNote = `\n\n> **风格优先级说明**：\`${skill.slug}\` 的色板、字体、圆角与表面令牌覆盖 \`ui-design-system\` 等通用默认倾向；${refDirective}切勿再加载其他冲突的 \`ui-style-*\` 风格包。`;
          }
        }

        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `加载技能「${skill.name}」(${skill.slug})`,
          llmOutput: `# 已加载技能：${skill.name} (${skill.slug})\n\n${skill.contentMd}${bundleSection}${stylePrecedenceNote}`,
          durationMs: Date.now() - start,
          loadedSkillSlug: skill.slug,
        };
      }

      case 'read_skill_resource': {
        const slug = asString(args.slug).trim().toLowerCase();
        const relPath = asString(args.path).trim();
        if (!slug) {
          throw new Error('缺少必填参数 slug');
        }
        if (!relPath) {
          throw new Error('缺少必填参数 path');
        }
        const skill = loadEnabledSkillBySlug(ctx.db, slug, ctx.ownerId);
        if (!skill) {
          return {
            ok: false,
            toolName: call.name,
            toolSource,
            summary: `技能不可用：${slug}`,
            llmOutput: `未找到或已停用技能 "${slug}"，无法读取附属资源。`,
            durationMs: Date.now() - start,
          };
        }

        const file = readSkillBundleFile(ctx.db, { slug }, relPath, ctx.ownerId);
        const maxChars = 24 * 1024;
        const body =
          file.content.length > maxChars
            ? `${file.content.slice(0, maxChars)}\n...[资源内容超过 24KB 已截断]...`
            : file.content;

        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `读取技能资源 ${slug}/${file.path}（${file.sizeBytes} B）`,
          llmOutput: `# 技能资源：${slug}/${file.path} (${file.kind})\n\n${body}`,
          durationMs: Date.now() - start,
          loadedSkillSlug: skill.slug,
          loadedSkillResourcePath: `${skill.slug}/${file.path}`,
        };
      }

      case 'run_skill_script': {
        const slug = asString(args.slug).trim().toLowerCase();
        const script = asString(args.script).trim();
        if (!slug) {
          throw new Error('缺少必填参数 slug');
        }
        if (!script) {
          throw new Error('缺少必填参数 script');
        }
        const inputStr = typeof args.input === 'string' ? args.input : undefined;
        const runRes = await runSkillScript({
          db: ctx.db,
          slug,
          script,
          args: args.args,
          input: inputStr,
          signal: ctx.signal,
          ownerId: ctx.ownerId,
          allowUserSkillScripts: ctx.allowUserSkillScripts,
        });

        return {
          ok: runRes.ok,
          toolName: call.name,
          toolSource,
          summary: runRes.ok
            ? `运行技能脚本 ${slug}/${script} 成功（${runRes.durationMs}ms）`
            : `运行技能脚本 ${slug}/${script} 失败（exit=${runRes.exitCode ?? 'null'}）`,
          llmOutput: runRes.output,
          durationMs: runRes.durationMs,
          loadedSkillSlug: slug,
        };
      }

      case 'read_attachment': {
        const rawTarget = asString(args.path).trim();
        if (!rawTarget) {
          throw new Error('缺少必填参数 path');
        }
        const normalizedTarget = rawTarget
          .replace(/\\/g, '/')
          .replace(/^\.\/+/, '')
          .replace(/^\/+/, '');
        const lowerTarget = normalizedTarget.toLowerCase();
        const targetBase = lowerTarget.slice(lowerTarget.lastIndexOf('/') + 1);

        const textList = ctx.attachments ?? [];
        const imageList = ctx.imageAttachments ?? [];

        const findImageMatch = (): LLMSessionImageAsset | undefined => {
          const exact =
            imageList.find((img) => img.relativePath === normalizedTarget || img.name === normalizedTarget) ??
            imageList.find(
              (img) =>
                img.relativePath.toLowerCase() === lowerTarget ||
                img.name.toLowerCase() === lowerTarget ||
                img.name.toLowerCase() === targetBase,
            );
          if (exact) return exact;
          // 若模型尝试按猜测文件名（如 assets/photo.jpg）读取图片而本会话恰好仅上传 1 张图片，直接返回该真实图片素材
          if (imageList.length === 1 && /\.(png|jpe?g|gif|webp)$/i.test(targetBase)) {
            return imageList[0];
          }
          return undefined;
        };

        const findTextMatch = (): LLMAttachmentTextFile | undefined => {
          const exact =
            textList.find((a) => a.relativePath === normalizedTarget) ??
            textList.find((a) => a.relativePath.toLowerCase() === lowerTarget);
          if (exact) return exact;
          const byName = textList.filter(
            (a) => a.name.toLowerCase() === lowerTarget || a.name.toLowerCase() === targetBase,
          );
          return byName.length === 1 ? byName[0] : undefined;
        };

        // 先匹配图片素材：直接返回真实可嵌入页面的 /__snap_asset__/... 地址，彻底避免二进制报错
        const matchedImage = findImageMatch();
        if (matchedImage) {
          const dims =
            matchedImage.width && matchedImage.height
              ? `${matchedImage.width}x${matchedImage.height}, `
              : '';
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `获取真实图片素材引用 ${matchedImage.name}`,
            llmOutput: [
              `Image Attachment: ${matchedImage.relativePath} (${matchedImage.mimeType}, ${dims}${matchedImage.sizeBytes} B)`,
              `Usable Asset URL: ${matchedImage.assetUrl}`,
              '说明：该图片已保存在本地资源服务中，无需读取二进制文本。请直接将上述 Usable Asset URL 写入 `<img src="..." />` 或导出为前端常量（如 `export const photoUrl = "..."`），实时预览、公开分享链接与导出 ZIP 均会自动显示真实原图。严禁手绘 SVG 或编造本地文件路径替代！',
            ].join('\n'),
            durationMs: Date.now() - start,
          };
        }

        const found = findTextMatch();
        if (!found) {
          const availableParts: string[] = [];
          if (imageList.length > 0) {
            availableParts.push(
              `图片素材（直接用于 <img src="...">）：${imageList
                .slice(0, 15)
                .map((i) => `${i.name} -> ${i.assetUrl}`)
                .join('；')}`,
            );
          }
          if (textList.length > 0) {
            availableParts.push(
              `文本/代码附件：${textList
                .slice(0, 30)
                .map((a) => a.relativePath)
                .join(', ')}`,
            );
          }
          if (availableParts.length === 0) {
            return {
              ok: false,
              toolName: call.name,
              toolSource,
              summary: '读取附件失败：当前会话尚未上传任何附件',
              llmOutput: '当前会话中尚未上传任何图片或文本附件。',
              durationMs: Date.now() - start,
            };
          }
          return {
            ok: false,
            toolName: call.name,
            toolSource,
            summary: `未找到附件：${truncatePreview(normalizedTarget, 40)}`,
            llmOutput: `未找到附件 "${normalizedTarget}"。当前会话可用附件：\n${availableParts.join('\n')}`,
            durationMs: Date.now() - start,
          };
        }

        const startLine = asOptionalInt(args.start_line ?? args.startLine);
        const endLine = asOptionalInt(args.end_line ?? args.endLine);
        const lines = found.content ? found.content.split(/\r?\n/) : [];
        const totalLines = lines.length;
        const clampedStart = Math.max(1, Math.min(totalLines || 1, startLine ?? 1));
        const clampedEnd = Math.max(
          clampedStart,
          Math.min(totalLines || 1, endLine ?? (totalLines || 1)),
        );
        const slicedText = totalLines > 0 ? lines.slice(clampedStart - 1, clampedEnd).join('\n') : '';

        const MAX_ATTACHMENT_READ_BYTES = 24 * 1024;
        const buf = Buffer.from(slicedText, 'utf8');
        const body =
          buf.byteLength > MAX_ATTACHMENT_READ_BYTES
            ? `${buf.subarray(0, MAX_ATTACHMENT_READ_BYTES).toString('utf8')}\n...[附件内容超过 24KB 上限已截断，请通过 start_line / end_line 分段读取]...`
            : slicedText;

        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `读取附件 ${found.relativePath}（第 ${clampedStart}-${clampedEnd}/${totalLines} 行）`,
          llmOutput: `Attachment: ${found.relativePath} (Lines ${clampedStart}-${clampedEnd} of ${totalLines}, ${found.sizeBytes} B)\n${body}`,
          durationMs: Date.now() - start,
        };
      }

      case 'fetch_url': {
        const rawUrl = asString(args.url ?? args.href ?? args.link).trim();
        if (!rawUrl) {
          throw new Error('缺少必填参数 url');
        }
        try {
          const fetched = await fetchUrlReadable(rawUrl, {
            maxChars: args.maxChars ?? args.max_chars,
            signal: ctx.signal,
          });
          const target = truncatePreview(fetched.displayTarget, 80);
          let summary: string;
          if (fetched.binary) {
            summary = `抓取网页 ${target}（状态 ${fetched.status}，二进制内容无法读取）`;
          } else if (!fetched.ok) {
            summary = `抓取网页 ${target} 失败（状态 ${fetched.status}）`;
          } else {
            summary = `抓取网页 ${target}（状态 ${fetched.status}，提取 ${extractedTextLength(fetched)} 字）`;
          }
          return {
            ok: fetched.ok,
            toolName: call.name,
            toolSource,
            summary,
            llmOutput: formatFetchUrlOutput(fetched),
            durationMs: Date.now() - start,
          };
        } catch (fetchErr) {
          const message = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
          return {
            ok: false,
            toolName: call.name,
            toolSource,
            summary: `抓取网页失败：${truncatePreview(message, 80)}`,
            llmOutput: `fetch_url 抓取失败：${message}。如需参考该网站，可请用户提供页面截图或复制关键文案。`,
            durationMs: Date.now() - start,
          };
        }
      }

      case 'import_attachment': {
        const rawSource = asString(args.attachment_path ?? args.path).trim();
        const rawTarget = asString(args.target_path ?? args.targetPath).trim();
        if (!rawSource) {
          throw new Error('缺少必填参数 attachment_path');
        }
        const normalizedSource = rawSource
          .replace(/\\/g, '/')
          .replace(/^\.\/+/, '')
          .replace(/^\/+/, '');
        const lowerSource = normalizedSource.toLowerCase();
        const sourceBase = lowerSource.slice(lowerSource.lastIndexOf('/') + 1);

        const textList = ctx.attachments ?? [];
        const imageList = ctx.imageAttachments ?? [];

        const matchedImage =
          imageList.find((i) => i.relativePath === normalizedSource || i.name === normalizedSource) ??
          imageList.find(
            (i) =>
              i.relativePath.toLowerCase() === lowerSource ||
              i.name.toLowerCase() === lowerSource ||
              i.name.toLowerCase() === sourceBase,
          ) ??
          (imageList.length === 1 && /\.(png|jpe?g|gif|webp)$/i.test(sourceBase)
            ? imageList[0]
            : undefined);

        if (matchedImage) {
          if (rawTarget && /\.(ts|tsx|js|jsx|mjs)$/i.test(rawTarget)) {
            const moduleCode = `// 自动关联用户上传的真实图片素材：${matchedImage.name}\nexport const assetUrl = ${JSON.stringify(matchedImage.assetUrl)};\nexport default assetUrl;\n`;
            const res = ctx.workspace.writeFile(rawTarget, moduleCode);
            return {
              ok: true,
              toolName: call.name,
              toolSource,
              summary: `导入图片引用模块 ${res.path}`,
              llmOutput: `已将真实图片素材「${matchedImage.name}」的引用地址写入 ${res.path}（导出默认常量与 assetUrl = ${JSON.stringify(matchedImage.assetUrl)}），请在组件中 import 后直接传给 <img src={...} />。`,
              durationMs: Date.now() - start,
              fileEvent: {
                path: res.path,
                action: 'upsert',
                content: moduleCode,
              },
            };
          }
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `图片素材就绪 ${matchedImage.name}`,
            llmOutput: `图片「${matchedImage.name}」已托管就绪，请直接在页面中使用地址：${matchedImage.assetUrl}（例如 <img src="${matchedImage.assetUrl}" alt="${matchedImage.name}" />）。如需生成 TS 引用模块，可将 target_path 指定为例如 src/assets/photo.ts。`,
            durationMs: Date.now() - start,
          };
        }

        const matchedText =
          textList.find((a) => a.relativePath === normalizedSource) ??
          textList.find((a) => a.relativePath.toLowerCase() === lowerSource) ??
          (() => {
            const byName = textList.filter(
              (a) => a.name.toLowerCase() === lowerSource || a.name.toLowerCase() === sourceBase,
            );
            return byName.length === 1 ? byName[0] : undefined;
          })();

        if (!matchedText) {
          return {
            ok: false,
            toolName: call.name,
            toolSource,
            summary: `未找到待导入附件：${truncatePreview(normalizedSource, 40)}`,
            llmOutput: `未找到附件 "${normalizedSource}"。请确认附件路径与提示词清单一致。`,
            durationMs: Date.now() - start,
          };
        }

        const destPath = rawTarget || matchedText.relativePath;
        const res = ctx.workspace.writeFile(destPath, matchedText.content);
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `导入附件至 ${res.path}（${res.lineCount} 行）`,
          llmOutput: `已将附件 "${matchedText.relativePath}" 直接写入工作区 ${res.path}（${res.lineCount} 行，${res.sizeBytes} B）。`,
          durationMs: Date.now() - start,
          fileEvent: {
            path: res.path,
            action: 'upsert',
            content: matchedText.content,
          },
        };
      }

      case 'update_task_list': {
        const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
        const normalized: AgentTaskItem[] = [];
        const seenIds = new Set<string>();
        for (let i = 0; i < rawTasks.length && normalized.length < 12; i++) {
          const item = rawTasks[i] as Record<string, unknown> | null;
          if (!item || typeof item !== 'object') continue;
          const title = asString(item.title).trim().slice(0, 120);
          if (!title) continue;
          const rawId = asString(item.id).trim().slice(0, 32) || `t${i + 1}`;
          const id = seenIds.has(rawId) ? `${rawId}_${i + 1}` : rawId;
          seenIds.add(id);
          const rawStatus = asString(item.status).trim();
          const status: AgentTaskStatus =
            rawStatus === 'completed' || rawStatus === 'in_progress' ? rawStatus : 'pending';
          normalized.push({ id, title, status });
        }
        if (normalized.length === 0) {
          throw new Error('tasks 不能为空，请提供至少 1 条包含 title 的任务项');
        }
        const doneCount = normalized.filter((t) => t.status === 'completed').length;
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `更新任务清单（${doneCount}/${normalized.length} 已完成）`,
          llmOutput: `任务清单已同步给用户（已完成 ${doneCount}/${normalized.length}）。请继续推进当前步骤。`,
          durationMs: Date.now() - start,
          tasksUpdate: normalized,
        };
      }

      case 'plan_design_system': {
        const aestheticDirection = sanitizeInlineLine(
          args.aesthetic_direction ?? args.aestheticDirection,
          140,
        );
        if (!aestheticDirection) {
          throw new Error('缺少必填参数 aesthetic_direction（美学定位）');
        }
        const rawTheme = sanitizeInlineLine(args.theme_mode ?? args.themeMode, 16, 'light').toLowerCase();
        const themeMode: 'light' | 'dark' = rawTheme === 'dark' ? 'dark' : 'light';
        const defaultPalette =
          themeMode === 'dark'
            ? {
                background: '#0B0D11',
                surface: '#14171F',
                foreground: '#F4F4F5',
                mutedForeground: '#A1A1AA',
                primary: '#E4E4E7',
                accent: '#F59E0B',
                border: '#262A34',
              }
            : {
                background: '#FAF9F6',
                surface: '#F2F0EB',
                foreground: '#18181B',
                mutedForeground: '#52525B',
                primary: '#1C1917',
                accent: '#B45309',
                border: '#E4E2DC',
              };
        const rawPalette = asPlainRecord(args.palette);
        const palette = {
          background: sanitizeInlineLine(rawPalette.background, 32, defaultPalette.background),
          surface: sanitizeInlineLine(rawPalette.surface ?? rawPalette.card, 32, defaultPalette.surface),
          foreground: sanitizeInlineLine(rawPalette.foreground, 32, defaultPalette.foreground),
          mutedForeground: sanitizeInlineLine(
            rawPalette.muted_foreground ?? rawPalette.mutedForeground,
            32,
            defaultPalette.mutedForeground,
          ),
          primary: sanitizeInlineLine(rawPalette.primary, 32, defaultPalette.primary),
          accent: sanitizeInlineLine(rawPalette.accent, 32, defaultPalette.accent),
          border: sanitizeInlineLine(rawPalette.border, 32, defaultPalette.border),
        };

        const rawTypography = asPlainRecord(args.typography);
        const typography = {
          display: sanitizeInlineLine(
            rawTypography.display ?? rawTypography.heading,
            120,
            '"Space Grotesk", "Noto Sans SC", sans-serif',
          ),
          body: sanitizeInlineLine(
            rawTypography.body,
            120,
            '"Plus Jakarta Sans", "Noto Sans SC", sans-serif',
          ),
          mono: sanitizeInlineLine(rawTypography.mono, 120, '"JetBrains Mono", monospace'),
        };

        const surfaceStrategy = sanitizeInlineLine(
          args.surface_strategy ?? args.surfaceStrategy,
          360,
          '以底色明度阶梯与留白划分主次区块，避免全页统一 1px 边框套娃。',
        );
        const sectionRhythm = asCleanStringArray(
          args.section_rhythm ?? args.sectionRhythm,
          8,
          160,
        );
        const uiComponents = asCleanStringArray(
          args.ui_components ?? args.uiComponents,
          24,
          64,
        );
        const signatureDetail = sanitizeInlineLine(
          args.signature_detail ?? args.signatureDetail,
          360,
          '克制的排版对比与一处贴合业务气质的标志性交互细节。',
        );
        const extraAntiSlop = asCleanStringArray(
          args.anti_slop_rules ?? args.antiSlopRules,
          8,
          160,
        );

        const effectiveSections =
          sectionRhythm.length > 0
            ? sectionRhythm
            : ['首屏焦点主视觉与核心操作', '交替表面内容与功能主体', '精简数据/信任带与页脚'];

        const mdLines: string[] = [
          '# Design System Constitution (`DESIGN.md`)',
          '',
          `- **美学定位**：${aestheticDirection}`,
          `- **基准主题**：${themeMode === 'dark' ? '深色模式 (`dark`)' : '浅色模式 (`light`)'}`,
          '',
          '## 色彩令牌（60-30-10 · WCAG AA）',
          '| CSS Token | 色值 | 用途 |',
          '| --- | --- | --- |',
          `| \`--background\` | \`${palette.background}\` | 页面主底色（60%） |`,
          `| \`--card\` | \`${palette.surface}\` | 次级表面 / 容器底色（30%） |`,
          `| \`--foreground\` | \`${palette.foreground}\` | 主标题与正文文字 |`,
          `| \`--muted-foreground\` | \`${palette.mutedForeground}\` | 辅助说明与次级信息 |`,
          `| \`--primary\` | \`${palette.primary}\` | 核心主行动强调色（10%） |`,
          `| \`--accent\` | \`${palette.accent}\` | 焦点高亮与状态点缀 |`,
          `| \`--border\` | \`${palette.border}\` | 克制分割线与结构边界 |`,
          '',
          '## 离线字体组合（`/sandbox/fonts/fonts.css`）',
          `- **Display / 标题**：${typography.display}`,
          `- **Body / 正文**：${typography.body}`,
          `- **Mono / 数字代码**：${typography.mono}`,
          '',
          '## 表面层级与圆角策略',
          surfaceStrategy,
          '',
          '## 交替区块节奏',
          ...effectiveSections.map((sec, idx) => `${idx + 1}. ${sec}`),
          '',
          ...(uiComponents.length > 0
            ? [
                '## 预选组件（`@/components/ui/*` & `@/components/motion/*`）',
                `- ${uiComponents.map((c) => `\`${c}\``).join('、')}`,
                '',
              ]
            : []),
          '## 标志性视觉与交互细节',
          signatureDetail,
          '',
          '## 反 AI 味红线清单',
          '- 拒绝未经要求的紫蓝霓虹光斑、彩色模糊光球或套路化发光边框',
          '- 拒绝全页堆砌等宽 `rounded-xl border` 三列卡片墙，按区块节奏切换表面与构图',
          '- 拒绝 Emoji 充当功能图标（一律使用 `lucide-react`），拒绝手绘复杂 SVG 冒充真实照片',
          ...extraAntiSlop.map((rule) => `- ${rule}`),
          '',
        ];

        const md = mdLines.join('\n');
        const writeRes = ctx.workspace.writeFile('DESIGN.md', md);
        const componentHint =
          uiComponents.length > 0
            ? `并直接组合复用已选组件（${uiComponents.slice(0, 12).join('、')}）`
            : '并优先组合工作区预装的 `@/components/ui/*` 与克制选用的 1~3 个 `@/components/motion/*` 组件';

        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `已确立视觉设计宪法（DESIGN.md）：${aestheticDirection}`,
          llmOutput: [
            `已将视觉设计宪法写入 ${writeRes.path}（${writeRes.lineCount} 行）。`,
            `请立即将上述令牌（--background: ${palette.background}, --card: ${palette.surface}, --foreground: ${palette.foreground}, --muted-foreground: ${palette.mutedForeground}, --primary: ${palette.primary}, --accent: ${palette.accent}, --border: ${palette.border}）与字体栈写入 \`src/index.css\`（\`:root\` / \`@theme inline\`），${componentHint}，严格按 \`DESIGN.md\` 的交替区块节奏与标志性细节实现界面。`,
          ].join('\n'),
          durationMs: Date.now() - start,
          fileEvent: {
            path: writeRes.path,
            action: 'upsert',
            content: md,
          },
        };
      }

      case 'submit_plan': {
        const title = asString(args.title).trim().slice(0, 120) || '实现与改动计划';
        const goal = asString(args.goal).trim().slice(0, 600);
        if (!goal) {
          throw new Error('缺少必填参数 goal（计划目标）');
        }
        const rawFiles = Array.isArray(args.files) ? args.files : [];
        const files: AgentPlanFileItem[] = [];
        for (const item of rawFiles) {
          if (files.length >= 25) break;
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const rawPath = asString(obj.path).trim();
          if (!rawPath) continue;
          let safePath = rawPath;
          try {
            safePath = sanitizeFilePath(rawPath);
          } catch {
            continue;
          }
          const rawAction = asString(obj.action).trim();
          const action: 'create' | 'modify' | 'delete' =
            rawAction === 'create' || rawAction === 'delete' ? rawAction : 'modify';
          const description = asString(obj.description).trim().slice(0, 240) || '更新源码实现';
          files.push({ path: safePath, action, description });
        }
        const rawSteps = Array.isArray(args.steps) ? args.steps : [];
        const steps = rawSteps
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 240))
          .slice(0, 12);
        const rawRisks = Array.isArray(args.risks) ? args.risks : [];
        const risks = rawRisks
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 240))
          .slice(0, 6);
        const visualDirection = asString(args.visualDirection ?? args.visual_direction)
          .trim()
          .slice(0, 400);
        const rawStyleSkills = Array.isArray(args.styleSkills ?? args.style_skills)
          ? ((args.styleSkills ?? args.style_skills) as unknown[])
          : [];
        const styleSkills = Array.from(
          new Set(
            rawStyleSkills
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .map((s) => s.trim().toLowerCase().slice(0, 64)),
          ),
        ).slice(0, 6);
        const rawStyleSpecPaths = Array.isArray(args.styleSpecPaths ?? args.style_spec_paths)
          ? ((args.styleSpecPaths ?? args.style_spec_paths) as unknown[])
          : [];
        const styleSpecPaths = Array.from(
          new Set(
            rawStyleSpecPaths
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .map((s) => s.trim().slice(0, 180)),
          ),
        ).slice(0, 6);

        const plan: AgentPlanSummary = {
          title,
          goal,
          files,
          steps: steps.length > 0 ? steps : ['按文件清单逐步完成实现并校验编译通过'],
          ...(risks.length > 0 ? { risks } : {}),
          ...(visualDirection ? { visualDirection } : {}),
          ...(styleSkills.length > 0 ? { styleSkills } : {}),
          ...(styleSpecPaths.length > 0 ? { styleSpecPaths } : {}),
        };
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: `已提交执行计划（涉及 ${files.length} 个文件，${plan.steps.length} 个步骤）`,
          llmOutput:
            '结构化执行计划已呈递给用户审阅。现在请停止调用任何工具，用 1~2 句简洁中文请用户确认或提出调整意见。',
          durationMs: Date.now() - start,
          submittedPlan: plan,
        };
      }

      case 'generate_image': {
        const prompt = asString(args.prompt).trim();
        if (!prompt) {
          throw new Error('缺少必填参数 prompt');
        }
        const rawAspect = asString(args.aspect_ratio ?? args.aspectRatio).trim();
        const aspectRatio: MediaAspectRatio | undefined =
          rawAspect === '1:1' || rawAspect === '16:9' || rawAspect === '4:3' || rawAspect === '3:4'
            ? rawAspect
            : undefined;
        const style = asString(args.style).trim() || undefined;

        const res = await generateImageAsset(ctx.db, {
          sessionId: ctx.sessionId ?? null,
          ownerId: ctx.ownerId ?? null,
          messageId: ctx.messageId ?? null,
          prompt,
          aspectRatio,
          style,
          signal: ctx.signal,
          budget: ctx.mediaBudget,
        });

        if (res.ok && res.virtualUrl && res.attachmentId) {
          const asset: LLMSessionImageAsset = {
            id: res.attachmentId,
            name: res.name || `generated-${res.attachmentId.slice(0, 8)}.png`,
            relativePath: res.relativePath || `generated-media/${res.attachmentId}.png`,
            mimeType: res.mimeType || 'image/png',
            sizeBytes: res.sizeBytes ?? 0,
            width: res.width ?? null,
            height: res.height ?? null,
            assetUrl: res.virtualUrl,
            isCurrentTurn: true,
          };
          const dims = asset.width && asset.height ? ` (${asset.width}x${asset.height})` : '';
          let publicUrl: string | undefined;
          if (ctx.sessionId && res.virtualUrl) {
            const sigMatch = /\/__snap_asset__\/([^/]+)\/([0-9a-f]{32}\.[a-z0-9]{2,6})/i.exec(
              res.virtualUrl,
            );
            if (sigMatch) {
              try {
                const rawAsset = readSignedPublicImageAsset(ctx.db, sigMatch[1], sigMatch[2]);
                const fePrefix = ctx.backendStack !== 'none' ? 'frontend/' : '';
                publicUrl = workspaceSandboxManager.writePublicAssetFile({
                  sessionId: ctx.sessionId,
                  frontendPrefix: fePrefix,
                  fileName: asset.name,
                  buffer: rawAsset.buffer,
                }).publicUrl;
              } catch {
                // ignore disk mirror failure
              }
            }
          }
          const preferredUrl = publicUrl || res.virtualUrl;
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `已生成图片素材${dims}`,
            llmOutput: JSON.stringify(
              {
                ok: true,
                publicUrl: publicUrl ?? null,
                virtualUrl: res.virtualUrl,
                attachmentId: res.attachmentId,
                width: res.width ?? null,
                height: res.height ?? null,
                alt: res.alt ?? prompt.slice(0, 120),
                usage: `已写入工作区静态目录，请直接使用 "${preferredUrl}"（<img src="${preferredUrl}" alt="..." />），实时预览与导出工程均原生生效。`,
              },
              null,
              2,
            ),
            durationMs: Date.now() - start,
            generatedImageAssets: [asset],
          };
        }

        const shortErr = res.error ? res.error.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: !res.configured
            ? '未配置 AI 生图服务，已返回占位图降级地址'
            : res.budgetExceeded
              ? '已达本轮生图数量上限，已返回降级建议'
              : shortErr
                ? `生图未成功（${shortErr}），已提供占位图降级地址`
                : '生图未成功，已提供占位图降级地址',
          llmOutput: JSON.stringify(
            {
              ok: false,
              configured: res.configured,
              ...(res.budgetExceeded ? { budgetExceeded: true } : {}),
              fallbackUrl: res.fallbackUrl,
              hint: res.hint,
              ...(res.error ? { error: res.error } : {}),
            },
            null,
            2,
          ),
          durationMs: Date.now() - start,
        };
      }

      case 'search_stock_image': {
        const query = asString(args.query).trim();
        if (!query) {
          throw new Error('缺少必填参数 query');
        }
        const rawOrient = asString(args.orientation).trim().toLowerCase();
        const orientation: StockOrientation | undefined =
          rawOrient === 'landscape' || rawOrient === 'portrait' || rawOrient === 'squarish'
            ? rawOrient
            : undefined;
        const count = asOptionalInt(args.count);

        const res = await searchStockImages(ctx.db, {
          sessionId: ctx.sessionId ?? null,
          ownerId: ctx.ownerId ?? null,
          messageId: ctx.messageId ?? null,
          query,
          orientation,
          count,
          signal: ctx.signal,
          budget: ctx.mediaBudget,
        });

        if (res.ok && res.items.length > 0) {
          const generatedImageAssets: LLMSessionImageAsset[] = res.items.map((item) => ({
            id: item.attachmentId,
            name: item.name,
            relativePath: item.relativePath,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
            width: item.width,
            height: item.height,
            assetUrl: item.virtualUrl,
            isCurrentTurn: true,
          }));
          const fePrefix = ctx.backendStack !== 'none' ? 'frontend/' : '';
          const enrichedItems = res.items.map((item) => {
            let publicUrl: string | null = null;
            if (ctx.sessionId && item.virtualUrl) {
              const sigMatch = /\/__snap_asset__\/([^/]+)\/([0-9a-f]{32}\.[a-z0-9]{2,6})/i.exec(
                item.virtualUrl,
              );
              if (sigMatch) {
                try {
                  const rawAsset = readSignedPublicImageAsset(ctx.db, sigMatch[1], sigMatch[2]);
                  publicUrl = workspaceSandboxManager.writePublicAssetFile({
                    sessionId: ctx.sessionId,
                    frontendPrefix: fePrefix,
                    fileName: item.name,
                    buffer: rawAsset.buffer,
                  }).publicUrl;
                } catch {
                  // ignore
                }
              }
            }
            return {
              publicUrl,
              virtualUrl: item.virtualUrl,
              attachmentId: item.attachmentId,
              width: item.width,
              height: item.height,
              alt: item.alt,
              credit: item.credit,
            };
          });
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `检索并落盘 ${res.items.length} 张实景图库照片（${res.provider}）`,
            llmOutput: JSON.stringify(
              {
                ok: true,
                provider: res.provider,
                items: enrichedItems,
                usage: '请优先使用每项的 publicUrl（或 virtualUrl）写入 <img src="..." alt="..." />，实时预览与导出工程均原生可用。',
              },
              null,
              2,
            ),
            durationMs: Date.now() - start,
            generatedImageAssets,
          };
        }

        const shortErr = res.error ? res.error.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary: !res.configured
            ? '未配置图库检索服务，已返回降级建议'
            : res.budgetExceeded
              ? '已达本轮图片落盘上限，已返回降级建议'
              : shortErr
                ? `图库检索失败（${shortErr}），已返回占位图降级地址`
                : '图库未检索到可用图片，已返回占位图降级地址',
          llmOutput: JSON.stringify(
            {
              ok: false,
              configured: res.configured,
              ...(res.budgetExceeded ? { budgetExceeded: true } : {}),
              items: [],
              fallbackUrl: res.fallbackUrl,
              fallbackHint: res.fallbackHint,
              ...(res.error ? { error: res.error } : {}),
            },
            null,
            2,
          ),
          durationMs: Date.now() - start,
        };
      }

      case 'fetch_media_asset': {
        const rawUrl = asString(args.url).trim();
        if (!rawUrl) {
          throw new Error('缺少必填参数 url');
        }
        const name = asString(args.name).trim() || undefined;
        const res = await fetchPublicMediaAsset(ctx.db, {
          sessionId: ctx.sessionId ?? null,
          ownerId: ctx.ownerId ?? null,
          messageId: ctx.messageId ?? null,
          url: rawUrl,
          name,
          signal: ctx.signal,
          budget: ctx.mediaBudget,
        });

        if (res.ok && res.virtualUrl && res.attachmentId) {
          const asset: LLMSessionImageAsset = {
            id: res.attachmentId,
            name: res.name || `asset-${res.attachmentId.slice(0, 8)}.png`,
            relativePath: res.relativePath || `fetched-media/${res.attachmentId}.png`,
            mimeType: res.mimeType || 'image/png',
            sizeBytes: res.sizeBytes ?? 0,
            width: res.width ?? null,
            height: res.height ?? null,
            assetUrl: res.virtualUrl,
            isCurrentTurn: true,
          };
          const dims = asset.width && asset.height ? ` (${asset.width}x${asset.height})` : '';
          let publicUrl: string | undefined;
          if (ctx.sessionId && res.virtualUrl) {
            const sigMatch = /\/__snap_asset__\/([^/]+)\/([0-9a-f]{32}\.[a-z0-9]{2,6})/i.exec(
              res.virtualUrl,
            );
            if (sigMatch) {
              try {
                const rawAsset = readSignedPublicImageAsset(ctx.db, sigMatch[1], sigMatch[2]);
                const fePrefix = ctx.backendStack !== 'none' ? 'frontend/' : '';
                const written = workspaceSandboxManager.writePublicAssetFile({
                  sessionId: ctx.sessionId,
                  frontendPrefix: fePrefix,
                  fileName: asset.name,
                  buffer: rawAsset.buffer,
                });
                publicUrl = written.publicUrl;
              } catch {
                // 忽略落盘异常，仍可通过 virtualUrl 访问
              }
            }
          }
          const preferredUrl = publicUrl || res.virtualUrl;
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `已安全下载并持久化外部素材 ${asset.name}${dims}`,
            llmOutput: JSON.stringify(
              {
                ok: true,
                publicUrl: publicUrl ?? null,
                virtualUrl: res.virtualUrl,
                attachmentId: res.attachmentId,
                width: res.width ?? null,
                height: res.height ?? null,
                usage: `已写入工作区静态目录，请直接使用 "${preferredUrl}"（如 <img src="${preferredUrl}" /> 或 TextureLoader.load("${preferredUrl}")），实时预览与导出工程均原生可用。`,
              },
              null,
              2,
            ),
            durationMs: Date.now() - start,
            generatedImageAssets: [asset],
          };
        }

        return {
          ok: false,
          toolName: call.name,
          toolSource,
          summary: `下载外部素材失败：${truncatePreview(res.error || '未知错误', 90)}`,
          llmOutput: JSON.stringify(
            {
              ok: false,
              error: res.error || '下载失败',
              hint: '请检查链接是否为公开可直达的 HTTPS 资源，或改用其他开源镜像与图片素材工具。',
            },
            null,
            2,
          ),
          durationMs: Date.now() - start,
        };
      }

      case 'run_command': {
        if (!ctx.sessionId) {
          throw new Error('当前执行上下文缺少 sessionId，无法使用工作区命令终端');
        }
        const command = asString(args.command).trim();
        if (!command) {
          throw new Error('缺少必填参数 command');
        }
        const cwdSubdir = asString(args.cwd_subdir ?? args.cwdSubdir).trim() || undefined;
        const timeoutMs = asOptionalInt(args.timeout_ms ?? args.timeoutMs);

        // 先将当前内存改动同步到真实工作区，确保命令看到最新代码
        workspaceSandboxManager.syncWorkspaceFromFiles({
          sessionId: ctx.sessionId,
          files: ctx.workspace.getFileMap(),
          frontendStack: ctx.frontendStack,
          backendStack: ctx.backendStack,
        });
        const beforeDisk = workspaceSandboxManager.readWorkspaceTextFiles(ctx.sessionId);
        const beforePublic = new Set(
          workspaceSandboxManager.collectWorkspacePublicFiles(ctx.sessionId).map((f) => f.path),
        );

        const res = await workspaceSandboxManager.execCommand(ctx.sessionId, command, {
          cwdSubdir,
          timeoutMs,
          signal: ctx.signal,
        });

        // 回读被命令新增、改写或删除的文本文件，并补齐此前仅存于磁盘脚手架的文件，保持双向一致
        const afterDisk = workspaceSandboxManager.readWorkspaceTextFiles(ctx.sessionId);
        const syncedBack: string[] = [];
        for (const [relPath, content] of afterDisk.entries()) {
          if (beforeDisk.get(relPath) !== content) {
            try {
              ctx.workspace.writeFile(relPath, content);
              syncedBack.push(relPath);
            } catch {
              // 跳过超限或非源码文件
            }
          } else if (!ctx.workspace.hasFile(relPath)) {
            ctx.workspace.seedBaselineFile(relPath, content);
          }
        }
        for (const oldPath of beforeDisk.keys()) {
          if (!afterDisk.has(oldPath) && ctx.workspace.hasFile(oldPath)) {
            try {
              ctx.workspace.deleteFile(oldPath);
              syncedBack.push(`${oldPath} (deleted)`);
            } catch {
              // ignore
            }
          }
        }
        const afterPublic = workspaceSandboxManager.collectWorkspacePublicFiles(ctx.sessionId);
        const newPublicAssets = afterPublic
          .filter((f) => !beforePublic.has(f.path))
          .map((f) => f.path.replace(/^(?:frontend\/)?public/, ''));

        const summary =
          res.exitCode === 0
            ? `命令执行成功：${truncatePreview(command, 60)}（${res.durationMs}ms）`
            : `命令退出码 ${res.exitCode}：${truncatePreview(command, 60)}（${res.durationMs}ms）`;

        const runningInfo = workspaceSandboxManager.getRunningPreviewInfo(ctx.sessionId);
        const misuseHint = res.exitCode !== 0 ? detectRunCommandMisuseHint(command) : null;
        return {
          ok: res.exitCode === 0,
          toolName: call.name,
          toolSource,
          summary,
          llmOutput: JSON.stringify(
            {
              exitCode: res.exitCode,
              timedOut: res.timedOut,
              durationMs: res.durationMs,
              stdout: res.stdout,
              stderr: res.stderr,
              ...(misuseHint ? { hint: misuseHint } : {}),
              ...(syncedBack.length > 0 ? { syncedSourceFiles: syncedBack.slice(0, 20) } : {}),
              ...(newPublicAssets.length > 0 ? { newPublicUrls: newPublicAssets.slice(0, 20) } : {}),
              ...(runningInfo?.previewUrl
                ? {
                    livePreviewUrl: runningInfo.previewUrl,
                    devLogPath: runningInfo.devLogPath,
                  }
                : {}),
            },
            null,
            2,
          ),
          durationMs: res.durationMs,
        };
      }

      case 'web_search': {
        const query = asString(args.query).trim();
        if (!query) {
          throw new Error('缺少必填参数 query');
        }
        const maxResults = asOptionalInt(args.max_results ?? args.maxResults) ?? 5;
        const res = await performWebSearch({
          query,
          maxResults,
          signal: ctx.signal,
        });
        return {
          ok: res.ok,
          toolName: call.name,
          toolSource,
          summary: res.ok
            ? `检索「${truncatePreview(query, 36)}」返回 ${res.results.length} 条结果（${res.provider}）`
            : `公网检索失败：${res.error ?? '未知错误'}`,
          llmOutput: JSON.stringify(res, null, 2),
          durationMs: Date.now() - start,
        };
      }

      case 'inspect_preview': {
        const maxInspectCalls = getBrowserInspectGuardConfig().maxInspectCalls;
        if (ctx.inspectPreviewState && ctx.inspectPreviewState.calls >= maxInspectCalls) {
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `已达到单次运行浏览器自检上限（${maxInspectCalls} 次），请完成剩余修补后交付`,
            llmOutput: `单次运行最多调用 ${maxInspectCalls} 次 inspect_preview（已用完）。请完成修补并 verify_build 后交付。`,
            durationMs: Date.now() - start,
          };
        }
        if (ctx.inspectPreviewState) {
          ctx.inspectPreviewState.calls += 1;
        }

        const rawMode = asString(args.mode).trim().toLowerCase();
        const urlPathArg = asString(args.url_path ?? args.urlPath).trim();
        const includeTablet = args.include_tablet !== false;
        const includeMobile = args.include_mobile !== false;
        const captureFinalScreenshot = args.capture_screenshot !== false;
        const rawActions = Array.isArray(args.actions) ? args.actions : [];

        // 优先走真实工作区 Vite Dev Server + 持久化有状态实时浏览器自检
        if (workspaceSandboxManager.getEngineMode() === 'workspace' && ctx.sessionId) {
          const validActionTypes = new Set([
            'goto',
            'reload',
            'viewport',
            'snapshot',
            'click',
            'fill',
            'select',
            'press',
            'set_slider',
            'drag',
            'eval',
            'wait',
            'screenshot',
            'console',
          ]);
          const liveActions: BrowserInspectAction[] = [];
          let hasStatefulDebugAction = false;
          for (const item of rawActions.slice(0, 15)) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            const obj = item as Record<string, unknown>;
            const rawType = asString(obj.type).trim();
            const normType = rawType === 'drag_canvas' ? 'drag' : rawType;
            if (!validActionTypes.has(normType)) {
              continue;
            }
            if (
              normType === 'eval' ||
              normType === 'reload' ||
              normType === 'viewport' ||
              normType === 'screenshot' ||
              normType === 'snapshot' ||
              normType === 'console'
            ) {
              hasStatefulDebugAction = true;
            }
            liveActions.push({
              type: normType as BrowserInspectAction['type'],
              ...(typeof obj.ref === 'string' && obj.ref.trim() ? { ref: obj.ref.trim().slice(0, 24) } : {}),
              ...(typeof obj.selector === 'string' && obj.selector.trim()
                ? { selector: obj.selector.trim().slice(0, 160) }
                : {}),
              ...(typeof obj.text === 'string' && obj.text.trim() ? { text: obj.text.trim().slice(0, 80) } : {}),
              ...(typeof obj.url_path === 'string' && obj.url_path.trim()
                ? { urlPath: obj.url_path.trim().slice(0, 200) }
                : {}),
              ...(typeof obj.expression === 'string' && obj.expression.trim()
                ? { expression: obj.expression.trim().slice(0, 2000) }
                : {}),
              ...(typeof obj.label === 'string' && obj.label.trim()
                ? { label: obj.label.trim().slice(0, 48) }
                : {}),
              ...(typeof obj.width === 'number' && Number.isFinite(obj.width) ? { width: obj.width } : {}),
              ...(typeof obj.height === 'number' && Number.isFinite(obj.height) ? { height: obj.height } : {}),
              ...(typeof obj.mobile === 'boolean' ? { mobile: obj.mobile } : {}),
              ...(typeof obj.value === 'string' || typeof obj.value === 'number'
                ? { value: obj.value }
                : {}),
              ...(typeof obj.key === 'string' && obj.key.trim() ? { key: obj.key.trim().slice(0, 32) } : {}),
              ...(typeof obj.x === 'number' && Number.isFinite(obj.x) ? { x: obj.x } : {}),
              ...(typeof obj.y === 'number' && Number.isFinite(obj.y) ? { y: obj.y } : {}),
              ...(typeof obj.from_x === 'number' && Number.isFinite(obj.from_x) ? { fromX: obj.from_x } : {}),
              ...(typeof obj.from_y === 'number' && Number.isFinite(obj.from_y) ? { fromY: obj.from_y } : {}),
              ...(typeof obj.to_x === 'number' && Number.isFinite(obj.to_x) ? { toX: obj.to_x } : {}),
              ...(typeof obj.to_y === 'number' && Number.isFinite(obj.to_y) ? { toY: obj.to_y } : {}),
              ...(typeof obj.dx === 'number' && Number.isFinite(obj.dx) ? { dx: obj.dx } : {}),
              ...(typeof obj.dy === 'number' && Number.isFinite(obj.dy) ? { dy: obj.dy } : {}),
              ...(typeof obj.steps === 'number' && Number.isFinite(obj.steps) ? { steps: obj.steps } : {}),
              ...(typeof obj.ms === 'number' && Number.isFinite(obj.ms) ? { ms: obj.ms } : {}),
            });
          }

          const effectiveMode: 'audit' | 'step' =
            rawMode === 'step'
              ? 'step'
              : rawMode === 'audit'
                ? 'audit'
                : hasStatefulDebugAction && !urlPathArg
                  ? 'step'
                  : 'audit';

          const sandbox = await workspaceSandboxManager.ensureLivePreview({
            sessionId: ctx.sessionId,
            ownerId: ctx.ownerId ?? 'agent',
            filesOverride: ctx.workspace.getFileMap(),
            frontendStack: ctx.frontendStack,
            backendStack: ctx.backendStack,
            signal: ctx.signal,
          });
          const targetInspectUrl = sandbox.internalPreviewUrl || sandbox.previewUrl;
          if (sandbox.status !== 'running' || !targetInspectUrl) {
            return {
              ok: false,
              toolName: call.name,
              toolSource,
              summary: `实时预览服务启动失败：${sandbox.errorMessage ?? '未知错误'}`,
              llmOutput: JSON.stringify(
                {
                  ok: false,
                  error: sandbox.errorMessage ?? '实时预览服务启动失败',
                  recentLogs: sandbox.logs.slice(-20),
                },
                null,
                2,
              ),
              durationMs: Date.now() - start,
            };
          }

          const directVisionEnabled = ctx.executionSupportsVision !== false;
          const live = await inspectLivePreviewUrl({
            baseUrl: targetInspectUrl,
            runId: ctx.runId ?? null,
            mode: effectiveMode,
            urlPath: effectiveMode === 'step' ? urlPathArg || undefined : urlPathArg || '/',
            includeTablet,
            includeMobile,
            captureFinalScreenshot,
            actions: liveActions,
            visionTarget: ctx.visionTarget ?? null,
            skipExternalVisionWhenDirect: directVisionEnabled,
            userPrompt: ctx.userPrompt,
            signal: ctx.signal,
          });
          if (live.skipped) {
            if (ctx.inspectPreviewState) {
              ctx.inspectPreviewState.passedSinceLastEdit = true;
              ctx.inspectPreviewState.visionScoredSinceLastEdit = true;
            }
            const statusCode = live.skipReason ?? 'skipped';
            const humanMsg = formatBrowserSkipHumanReason(live.skipReason);
            return {
              ok: true,
              toolName: call.name,
              toolSource,
              summary: `${humanMsg}（${statusCode}）`,
              llmOutput: JSON.stringify(
                {
                  skipped: true,
                  status: statusCode,
                  reason: humanMsg,
                  note: '此次跳过属于宿主机资源/开关降级策略，不代表页面渲染错误，请勿因此反复重试 inspect_preview，完成 verify_build 通过后即可正常交付。',
                },
                null,
                2,
              ),
              durationMs: live.durationMs,
            };
          }
          if (ctx.inspectPreviewState) {
            ctx.inspectPreviewState.passedSinceLastEdit = live.passed;
            if (live.vision) {
              ctx.inspectPreviewState.visionScoredSinceLastEdit = true;
            } else if (ctx.inspectPreviewState.visionScoredSinceLastEdit === undefined) {
              ctx.inspectPreviewState.visionScoredSinceLastEdit = false;
            }
          }

          const attachedImages: LLMAttachmentImage[] = directVisionEnabled
            ? live.screenshots
                .filter((s) => Boolean(s.base64))
                .map((s, idx) => ({
                  id: `inspect-${ctx.inspectPreviewState?.calls ?? 1}-${idx}`,
                  name: `${s.label}.jpg`,
                  mimeType: s.mimeType || 'image/jpeg',
                  base64: s.base64,
                }))
            : [];

          // 将无头 Chrome 实拍截图持久化为受控公开图片，供对话轨迹缩略图直展与灯箱放大（不混入用户素材池）
          const hasMultiDesktopShots = live.screenshots.some((s) => {
            const lower = s.label.trim().toLowerCase();
            return lower.startsWith('desktop-mid-') || lower.startsWith('desktop-bottom-');
          });
          const formatInspectShotCaption = (rawLabel: string): string => {
            const lower = rawLabel.trim().toLowerCase();
            if (lower === 'desktop-hero' || lower.startsWith('desktop-hero-')) {
              return hasMultiDesktopShots ? '桌面端首屏' : '桌面端';
            }
            if (lower === 'desktop-mid' || lower.startsWith('desktop-mid-')) return '桌面端中段';
            if (lower === 'desktop-bottom' || lower.startsWith('desktop-bottom-')) return '桌面端底部';
            if (lower === 'desktop' || lower.startsWith('desktop-')) return '桌面端';
            if (lower === 'tablet' || lower.startsWith('tablet-')) return '平板端';
            if (lower === 'mobile' || lower.startsWith('mobile-')) return '移动端';
            if (lower === 'final' || lower === 'step-final') return '当前画面';
            return rawLabel.trim().slice(0, 28) || '实拍截图';
          };
          const stepMediaPreviews: StepMediaPreviewItem[] = [];
          for (const shot of live.screenshots.slice(0, 6)) {
            if (!shot.base64) continue;
            try {
              const buf = Buffer.from(shot.base64, 'base64');
              const persisted = persistSessionImageBuffer(ctx.db, {
                buffer: buf,
                ownerId: ctx.ownerId ?? null,
                sessionId: ctx.sessionId ?? null,
                messageId: ctx.messageId ?? null,
                nameHint: `inspect-${shot.label}`,
                relativeDir: 'inspect-screenshots',
              });
              const caption = formatInspectShotCaption(shot.label);
              const publicUrl = persisted.virtualUrl.startsWith('/__snap_asset__/')
                ? `/api/public/assets/${persisted.virtualUrl.slice('/__snap_asset__/'.length)}`
                : persisted.virtualUrl;
              stepMediaPreviews.push({
                id: persisted.id,
                name: caption,
                url: publicUrl,
                mimeType: persisted.mimeType,
                sizeBytes: persisted.sizeBytes,
                width: persisted.width ?? null,
                height: persisted.height ?? null,
                alt: caption,
              });
            } catch {
              // 截图持久化失败不阻断浏览器自检结果返回
            }
          }

          const devLogTail =
            !live.passed || live.actionErrors.length > 0
              ? workspaceSandboxManager.readDevLogTail(ctx.sessionId, 25)
              : '';

          type LiveViewportExtended = NonNullable<typeof live.desktop> & {
            loadedFontFamilies?: string[];
            computedBodyFont?: string;
            computedHeadingFont?: string;
            designHealthSignals?: {
              cardCount: number;
              borderedCardRatio: number;
              largeEmojiCount: number;
              pageHeightRatio: number;
            };
          };

          const formatViewportSummary = (rawVp: typeof live.desktop) => {
            const vp = rawVp as LiveViewportExtended | null;
            return vp
              ? {
                  viewport: `${vp.width}x${vp.height}`,
                  url: vp.url,
                  rootHeight: vp.rootHeight,
                  isEmptyRoot: vp.isEmptyRoot,
                  canvasCount: vp.canvasCount,
                  ...(vp.canvases.length > 0 ? { canvases: vp.canvases } : {}),
                  overflowPx: vp.horizontalOverflowPx,
                  brokenImages: vp.brokenImages,
                  ...(vp.loadedFontFamilies && vp.loadedFontFamilies.length > 0
                    ? { loadedFontFamilies: vp.loadedFontFamilies }
                    : {}),
                  ...(vp.computedHeadingFont ? { computedHeadingFont: vp.computedHeadingFont } : {}),
                  ...(vp.computedBodyFont ? { computedBodyFont: vp.computedBodyFont } : {}),
                  ...(vp.designHealthSignals ? { designHealthSignals: vp.designHealthSignals } : {}),
                  consoleErrors: vp.consoleErrors,
                  consoleWarnings: vp.consoleWarnings.slice(-8),
                  ...(effectiveMode === 'step' && vp.consoleLogs.length > 0
                    ? { consoleLogs: vp.consoleLogs.slice(-10) }
                    : {}),
                  networkErrors: vp.networkErrors,
                  interactiveRefs: vp.interactiveRefs.slice(0, 35),
                }
              : null;
          };

          const payload = {
            passed: live.passed,
            mode: live.mode,
            reusedBrowserSession: live.reusedSession,
            previewUrl: live.baseUrl,
            screenshotsAttachedToTurn: attachedImages.map((img) => img.name),
            p0Issues: live.p0Issues,
            actionLogs: live.actionLogs,
            actionErrors: live.actionErrors,
            ...(live.evalResults.length > 0 ? { evalResults: live.evalResults } : {}),
            ...(live.mode === 'step'
              ? { current: formatViewportSummary(live.current) }
              : {
                  desktop: formatViewportSummary(live.desktop),
                  tablet: live.tablet
                    ? {
                        viewport: `${live.tablet.width}x${live.tablet.height}`,
                        rootHeight: live.tablet.rootHeight,
                        overflowPx: live.tablet.horizontalOverflowPx,
                        brokenImages: live.tablet.brokenImages.length,
                        consoleErrors: live.tablet.consoleErrors,
                      }
                    : null,
                  mobile: live.mobile
                    ? {
                        viewport: `${live.mobile.width}x${live.mobile.height}`,
                        rootHeight: live.mobile.rootHeight,
                        overflowPx: live.mobile.horizontalOverflowPx,
                        brokenImages: live.mobile.brokenImages,
                        consoleErrors: live.mobile.consoleErrors,
                        networkErrors: live.mobile.networkErrors,
                      }
                    : null,
                }),
            ...(live.vision
              ? {
                  vision: {
                    score: live.vision.score,
                    summary: live.vision.summary,
                    blockingIssues: live.vision.blockingIssues,
                    patchInstructions: live.vision.patchInstructions,
                  },
                }
              : {}),
            ...(attachedImages.length > 0
              ? {
                  visualChecklist: [
                    '首屏构图与焦点：核心内容、主操作或画布是否在首屏完整呈现、无裁切拥挤或大面积空洞',
                    '色彩与可读性：正文/标签与背景对比度是否清晰易读，主辅色收敛克制、无刺眼撞色',
                    '媒体与渲染完整度：所有图片/贴图/Canvas/图表是否清晰渲染、无破图占位或比例拉伸',
                    '留白排版与多端适配：卡片边距、标题/正文/数字层级是否齐整，平板与手机端无横向溢出或文字重叠',
                    '交互状态与视觉反馈：主要控件、筛选、弹窗或画布操作是否存在明确态变且无控制台报错',
                  ],
                }
              : {}),
            ...(devLogTail ? { devLogTail } : {}),
          };

          const shotCountForNote = Math.max(attachedImages.length, stepMediaPreviews.length);
          const shotNote =
            shotCountForNote > 0 ? `，已附 ${shotCountForNote} 张实拍截图` : '';
          const modeLabel = live.mode === 'step' ? '有状态浏览器调试' : '实时浏览器多视口自检';

          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: live.passed
              ? `${modeLabel}通过${shotNote}${live.vision ? `（视觉评分 ${live.vision.score}/5）` : ''}（${live.durationMs}ms）`
              : `${modeLabel}发现 ${live.p0Issues.length} 项问题${shotNote}${live.vision ? `，视觉评分 ${live.vision.score}/5` : ''}`,
            llmOutput: JSON.stringify(payload, null, 2),
            durationMs: live.durationMs,
            ...(attachedImages.length > 0 ? { attachedImages } : {}),
            ...(stepMediaPreviews.length > 0 ? { stepMediaPreviews } : {}),
          };
        }

        const actions: CriticInteractionAction[] = [];
        for (const item of rawActions.slice(0, 6)) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const obj = item as Record<string, unknown>;
          const type = asString(obj.type).trim();
          if (type !== 'click' && type !== 'set_slider' && type !== 'drag_canvas' && type !== 'wait') {
            continue;
          }
          actions.push({
            type,
            ...(typeof obj.selector === 'string' && obj.selector.trim()
              ? { selector: obj.selector.trim().slice(0, 140) }
              : {}),
            ...(typeof obj.text === 'string' && obj.text.trim()
              ? { text: obj.text.trim().slice(0, 60) }
              : {}),
            ...(typeof obj.value === 'number' && Number.isFinite(obj.value) ? { value: obj.value } : {}),
            ...(typeof obj.dx === 'number' && Number.isFinite(obj.dx) ? { dx: obj.dx } : {}),
            ...(typeof obj.dy === 'number' && Number.isFinite(obj.dy) ? { dy: obj.dy } : {}),
            ...(typeof obj.ms === 'number' && Number.isFinite(obj.ms) ? { ms: obj.ms } : {}),
          });
        }

        const critic = await runRenderCritic({
          db: ctx.db,
          files: ctx.workspace.getFileMap(),
          frontendStack: ctx.frontendStack,
          backendStack: ctx.backendStack,
          enableCjkFonts: ctx.enableCjkFonts ?? true,
          userPrompt: ctx.userPrompt,
          includeTablet,
          enableInteractiveSmoke: false,
          ...(actions.length > 0 ? { actions } : {}),
          enableVisionCritique: Boolean(ctx.visionTarget),
          visionTarget: ctx.visionTarget ?? null,
          signal: ctx.signal,
        });

        if (critic.skipped) {
          if (ctx.inspectPreviewState) {
            ctx.inspectPreviewState.passedSinceLastEdit = true;
            ctx.inspectPreviewState.visionScoredSinceLastEdit = true;
          }
          const statusCode = critic.skipReason ?? 'NO_BROWSER_AVAILABLE';
          const humanMsg = formatBrowserSkipHumanReason(critic.skipReason);
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `${humanMsg}（${statusCode}）`,
            llmOutput: JSON.stringify(
              {
                skipped: true,
                status: statusCode,
                reason: humanMsg,
                note: '此次跳过属于宿主机资源/开关降级策略，不代表页面渲染错误，请直接完成 verify_build 校验后交付。',
              },
              null,
              2,
            ),
            durationMs: critic.durationMs,
          };
        }

        if (ctx.inspectPreviewState) {
          ctx.inspectPreviewState.passedSinceLastEdit = critic.passed;
          if (critic.vision) {
            ctx.inspectPreviewState.visionScoredSinceLastEdit = true;
          } else if (ctx.inspectPreviewState.visionScoredSinceLastEdit === undefined) {
            ctx.inspectPreviewState.visionScoredSinceLastEdit = false;
          }
        }

        const reportPayload = {
          passed: critic.passed,
          p0Issues: critic.p0Issues,
          axeViolationCount: critic.axeViolationCount,
          desktop: critic.desktop
            ? {
                rootHeight: critic.desktop.rootHeight,
                canvasCount: critic.desktop.canvasCount ?? 0,
                overflowPx: critic.desktop.horizontalOverflowPx,
                nativeScrollbarsCount: critic.desktop.nativeScrollbarsCount ?? 0,
                brokenImages: critic.desktop.brokenImages,
                runtimeErrors: critic.desktop.runtimeErrors,
                consoleWarnings: critic.desktop.consoleWarnings ?? [],
                cspViolations: critic.desktop.cspViolations,
              }
            : null,
          tablet: critic.tablet
            ? {
                rootHeight: critic.tablet.rootHeight,
                canvasCount: critic.tablet.canvasCount ?? 0,
                overflowPx: critic.tablet.horizontalOverflowPx,
                brokenImages: critic.tablet.brokenImages.length,
                runtimeErrors: critic.tablet.runtimeErrors,
              }
            : null,
          mobile: critic.mobile
            ? {
                rootHeight: critic.mobile.rootHeight,
                canvasCount: critic.mobile.canvasCount ?? 0,
                overflowPx: critic.mobile.horizontalOverflowPx,
                nativeScrollbarsCount: critic.mobile.nativeScrollbarsCount ?? 0,
                brokenImages: critic.mobile.brokenImages,
                runtimeErrors: critic.mobile.runtimeErrors,
              }
            : null,
          interactionReport: critic.interactionReport ?? null,
          vision: critic.vision
            ? {
                score: critic.vision.score,
                summary: critic.vision.summary,
                blockingIssues: critic.vision.blockingIssues,
                patchInstructions: critic.vision.patchInstructions,
              }
            : null,
        };

        const summary = critic.passed
          ? `实时浏览器三视口与交互自检通过${critic.vision ? `（视觉评分 ${critic.vision.score}/5）` : ''}（${critic.durationMs}ms）`
          : `实时浏览器自检发现问题（${critic.p0Issues.length} 项硬伤${critic.vision ? `，视觉评分 ${critic.vision.score}/5` : ''}，请立即修补）`;

        return {
          ok: true,
          toolName: call.name,
          toolSource,
          summary,
          llmOutput: JSON.stringify(reportPayload, null, 2),
          durationMs: critic.durationMs,
        };
      }

      case 'ask_user_question': {
        return {
          ok: false,
          toolName: call.name,
          toolSource,
          summary: 'ask_user_question 需由 Agent 主循环协调执行',
          llmOutput: '当前调用未能进入交互澄清流程，请按合理默认假设直接推进实现。',
          durationMs: Date.now() - start,
        };
      }

      default: {
        return {
          ok: false,
          toolName: call.name,
          toolSource,
          summary: `未知工具：${call.name}`,
          llmOutput: `错误：未知的工具名 "${call.name}"。可用工具仅包含：${AGENT_TOOLS.map((t) => t.name).join(', ')}`,
          durationMs: Date.now() - start,
        };
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      toolName: call.name,
      toolSource,
      summary: `执行 ${call.name} 失败：${truncatePreview(message, 80)}`,
      llmOutput: `工具 ${call.name} 执行失败：${message}`,
      durationMs: Date.now() - start,
    };
  }
}
