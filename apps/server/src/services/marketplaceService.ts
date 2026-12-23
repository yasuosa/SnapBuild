import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type {
  InstallMarketplacePluginRequest,
  InstalledPluginItem,
  MarketplaceCatalogItem,
  MarketplaceCatalogResponse,
  MarketplaceRegistrySource,
  PluginKind,
  PluginManifest,
  PluginPermission,
  ProviderConfigField,
  RegistrySyncResponse,
  UpdateInstalledPluginRequest,
  UploadCodePluginRequest,
} from '@snapbuild/shared';
import {
  createMcpServerRecord,
  deleteCustomTemplatesByPluginId,
  deleteInstalledPluginRecord,
  deleteMcpServersByPluginId,
  getAppSetting,
  getInstalledPluginRecord,
  getMcpServerRecordBySlug,
  listInstalledPluginRecords,
  listMcpServerRecordsByPluginId,
  setAppSetting,
  setCustomTemplatesEnabledByPluginId,
  setMcpServersEnabledByPluginId,
  setSkillsEnabledByPluginId,
  toInstalledPluginItem,
  updateInstalledPluginRecord,
  updateMcpServerRecord,
  upsertCustomTemplate,
  upsertInstalledPluginRecord,
  type InstalledPluginRecord,
} from '../db/repositories.js';
import type { LLMProviderPlugin } from '../llm/plugin.js';
import { openaiCompatiblePlugin } from '../llm/providers/openaiCompatible.js';
import { providerRegistry } from '../llm/registry.js';
import {
  mcpManager,
  validateMcpStdioArgs,
  validateMcpStdioCommand,
} from '../mcp/mcpManager.js';
import { pluginWorkerRunner } from '../plugins/pluginWorkerRunner.js';
import { decryptSecrets, encryptSecrets } from '../security/keyVault.js';
import { isBlockedChildEnvKey } from '../security/minimalEnv.js';
import { safeFetchText, validateExternalUrl } from '../security/urlGuard.js';
import { siteConfigService } from './siteConfigService.js';
import { AppError } from '../utils/httpError.js';
import {
  getMarketplaceExamplesDir,
  getUserPluginsDir,
  resolveStoredProjectPath,
  toProjectRelativePosixPath,
} from '../utils/paths.js';
import {
  installMarketplaceSkillBundle,
  removeMarketplaceSkillBundles,
} from './skillService.js';

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;
export const MAX_PLUGIN_CODE_BYTES = 512 * 1024;
const MAX_REMOTE_REGISTRY_BYTES = 512 * 1024;

const SETTING_KEY_REGISTRIES = 'marketplace_registries';
const SETTING_KEY_REMOTE_CACHE = 'marketplace_remote_cache';

type RemoteCacheMap = Record<string, PluginManifest[]>;

function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function getBuiltinDataUtilsPath(): string {
  return path.join(getMarketplaceExamplesDir(), 'data-utils-plugin.mjs');
}

function computeBuiltinDataUtilsSha256(): string | undefined {
  const filePath = getBuiltinDataUtilsPath();
  if (!fs.existsSync(filePath)) {
    return undefined;
  }
  try {
    return sha256Hex(fs.readFileSync(filePath));
  } catch {
    return undefined;
  }
}

function buildBuiltinCatalog(): PluginManifest[] {
  const dataUtilsSha256 = computeBuiltinDataUtilsSha256();

  return [
    {
      id: 'data-utils-plugin',
      kind: 'tool',
      name: '中文业务数据与 JSON 工具插件',
      description:
        '官方示范第三方 JS 代码插件（独立隔离 Node 子进程运行），向 Agent 暴露中文演示数据生成与 JSON 结构校验工具。',
      version: '1.0.0',
      author: 'SnapBuild Team',
      tags: ['代码插件', '数据生成', 'JSON校验', '官方示范'],
      permissions: [],
      codeUrl: 'builtin://data-utils-plugin',
      ...(dataUtilsSha256 ? { sha256: dataUtilsSha256 } : {}),
      requiresCodeExecution: true,
    },
    {
      id: 'mcp-context7-http',
      kind: 'mcp',
      name: 'Context7 实时技术文档 MCP',
      description:
        '通过 Streamable HTTP 接入 Context7 官方技术文档检索服务，让 Agent 实时查询 React、Vue、Tailwind 与 FastAPI 最新 API。',
      version: '1.0.0',
      author: 'SnapBuild Curated',
      tags: ['MCP', '文档检索', 'Streamable HTTP'],
      homepage: 'https://context7.com',
      permissions: ['network'],
      mcpPreset: {
        slug: 'context7-docs',
        transport: 'streamable-http',
        endpointUrl: 'https://mcp.context7.com/mcp',
        approvalPolicy: 'write_only',
      },
    },
    {
      id: 'mcp-magicui-stdio',
      kind: 'mcp',
      name: 'Magic UI 官方组件库 MCP（MIT）',
      description:
        '接入 Magic UI 官方 @magicuidesign/mcp 服务，按需查询 150+ MIT 开源 React/Tailwind/Motion 动效组件源码与用法（需开启本地 STDIO MCP 并联网）。',
      version: '1.0.0',
      author: 'Magic UI / SnapBuild Curated',
      tags: ['MCP', 'UI组件', '动效', 'MIT'],
      homepage: 'https://magicui.design',
      permissions: ['network'],
      mcpPreset: {
        slug: 'magicui-components',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@magicuidesign/mcp@latest'],
        approvalPolicy: 'write_only',
      },
    },
    {
      id: 'mcp-local-stdio-demo',
      kind: 'mcp',
      name: '本地 MCP Everything 调试模板（stdio）',
      description:
        '基于官方 @modelcontextprotocol/server-everything 的本地受控 stdio 配方，适合快速验证 MCP 工具发现与人工审批确认流。',
      version: '1.0.0',
      author: 'SnapBuild Curated',
      tags: ['MCP', 'stdio', '本地调试'],
      permissions: [],
      mcpPreset: {
        slug: 'local-stdio-demo',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-everything'],
        approvalPolicy: 'always',
      },
    },
    {
      id: 'skill-landing-growth',
      kind: 'skill',
      name: '高转化 SaaS 落地页增长技能包',
      description:
        '内置高转化 Hero 首屏结构、社会证明矩阵、定价阶梯策略与附带文案参考手册（references/copywriting.md）。',
      version: '1.0.0',
      author: 'SnapBuild Design',
      tags: ['Skill', '落地页', 'SaaS转化', '文案规范'],
      skillBundle: {
        slug: 'landing-growth-kit',
        skillMd: `---
slug: landing-growth-kit
name: 高转化 SaaS 落地页增长技能包
description: 提供经过验证的 SaaS 产品官网信息架构、定价对比卡与高转化文案参考文档
triggerHint: 生成产品官网、营销落地页、定价方案或发布页时调用
stacks: [react-ts, react-js, vue-ts, html]
tags: [落地页, 增长转化, SaaS]
defaultEnabled: true
---
# 高转化 SaaS 落地页架构规范

1. **先读文案手册**：优先调用 \`read_skill_resource(slug: "landing-growth-kit", path: "references/copywriting.md")\` 获取标题公式、CTA 动作词与反模板清单。
2. **首屏 3 秒价值闭环**：Hero 区域必须包含「核心价值主张（<=18字）+ 具体量化收益副标题 + 主次双 CTA + 逼真的产品界面缩略预览」。
3. **信任背书与定价清晰**：使用 3 列阶梯定价卡（突出中间推荐方案、支持月付/年付 8 折实时切换），搭配 FAQ 折叠区消除采购顾虑。
`,
        files: [
          {
            path: 'references/copywriting.md',
            content: `# 高转化 SaaS 落地页文案速查手册

## Hero 标题公式
- 结构：\`用 [核心能力] 让 [目标团队] 在 [时间尺度] 内达成 [可量化结果]\`
- 推荐 CTA 动词：\`免费开启工作区\`、\`预约 15 分钟演示\`、\`立即查看实时沙箱\`（避免泛泛的“了解更多”）。

## 定价页转化原则
- 始终提供「月付 / 年付（省 20%）」切换开关并实时重算价格数字。
- 推荐档位使用清晰微标（如“最受欢迎”）与 1px 品牌主色描边，而非刺眼整块高亮底色。
- 每个档位列出 5~6 条具体可感知权益，避免堆砌空洞形容词。
`,
          },
        ],
      },
    },
    {
      id: 'template-ai-saas-kit',
      kind: 'template',
      name: 'AI SaaS 与全栈 CRM 启动模板套件',
      description:
        '一键扩展 2 套高质感项目启动模板（AI 工作流官网落地页 + 全栈客户关系管理台），安装后立即可在首页模板栏选用。',
      version: '1.0.0',
      author: 'SnapBuild Studio',
      tags: ['模板套件', 'AI SaaS', '全栈 CRM'],
      templates: [
        {
          slug: 'ai-agent-saas-landing',
          title: 'AI Agent 平台官网与定价页',
          description: '深色极简 SaaS 官网，含交互式工作流演示区、月/年付定价切换与实时 ROI 计算器',
          prompt:
            '构建一个现代深色极简风格的 AI Agent 自动化平台官网（品牌名 NexusFlow），包含：顶部导航栏、首屏双栏 Hero 与模拟运行日志卡片、核心能力 Bento 网格、可拖动团队规模滑块的 ROI 节省计算器、支持月付/年付 8 折切换的三档定价卡以及常见问题折叠面板。',
          frontendStack: 'react-ts',
          backendStack: 'none',
          tags: ['AI SaaS', '落地页', '定价切换'],
        },
        {
          slug: 'fullstack-team-crm',
          title: '全栈 B2B 销售线索 CRM 系统',
          description: 'React + Node Hono 全栈工程，含销售漏斗阶段看板、客户跟进明细抽屉与离线降级存储',
          prompt:
            '创建一个 B2B 团队销售线索 CRM 全栈应用（React TypeScript + Node Hono 后端），包含：顶部核心营收与转化率 KPI 指标卡、线索阶段筛选（新线索/需求确认/方案报价/已签约）、新增商机表单弹窗、点击行打开右侧跟进记录抽屉，以及支持离线自动降级到本地内存数据的 API 客户端。',
          frontendStack: 'react-ts',
          backendStack: 'node-ts',
          tags: ['全栈', 'CRM', 'Node Hono'],
        },
      ],
    },
    {
      id: 'provider-siliconflow-preset',
      kind: 'provider',
      name: '硅基流动 SiliconFlow 模型预设',
      description:
        '基于 OpenAI 兼容协议的免代码声明式模型提供方预设，内置 DeepSeek-V3 与 Qwen2.5-Coder 常用模型，填入 API Key 即可使用。',
      version: '1.0.0',
      author: 'SnapBuild Curated',
      tags: ['AI 模型', 'OpenAI兼容', 'DeepSeek', 'Qwen'],
      homepage: 'https://siliconflow.cn',
      permissions: ['network'],
      requiresCodeExecution: false,
      configSchema: [
        {
          key: 'baseUrl',
          label: '接口 Base URL',
          type: 'url',
          required: true,
          defaultValue: 'https://api.siliconflow.cn/v1',
          placeholder: 'https://api.siliconflow.cn/v1',
        },
        {
          key: 'apiKey',
          label: 'SiliconFlow API Key',
          type: 'password',
          secret: true,
          required: true,
          placeholder: 'sk-...',
        },
        {
          key: 'model',
          label: '默认模型',
          type: 'select',
          required: true,
          defaultValue: 'deepseek-ai/DeepSeek-V3',
          options: [
            { label: 'DeepSeek-V3', value: 'deepseek-ai/DeepSeek-V3' },
            { label: 'Qwen2.5-Coder-32B-Instruct', value: 'Qwen/Qwen2.5-Coder-32B-Instruct' },
            { label: 'Qwen2.5-72B-Instruct', value: 'Qwen/Qwen2.5-72B-Instruct' },
          ],
        },
      ],
    },
  ];
}

const remoteManifestSchema = z.object({
  id: z.string().trim().regex(PLUGIN_ID_RE),
  kind: z.enum(['provider', 'tool', 'mcp', 'skill', 'template']),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(''),
  version: z.string().trim().min(1).max(40).default('1.0.0'),
  author: z.string().trim().min(1).max(80).default('community'),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  homepage: z.string().trim().max(500).optional(),
  permissions: z.array(z.enum(['network', 'env', 'workspace_read'])).max(6).optional(),
  configSchema: z.array(z.any()).optional(),
  codeUrl: z.string().trim().max(1000).optional(),
  sha256: z.string().trim().regex(/^[0-9a-fA-F]{64}$/).optional(),
  requiresCodeExecution: z.boolean().optional(),
  mcpPreset: z
    .object({
      slug: z.string().trim().min(2).max(49),
      transport: z.enum(['streamable-http', 'sse', 'stdio']),
      endpointUrl: z.string().trim().max(1000).optional(),
      command: z.string().trim().max(120).optional(),
      args: z.array(z.string().max(1024)).max(32).optional(),
      headers: z.record(z.string().max(2000)).optional(),
      approvalPolicy: z.enum(['always', 'write_only', 'never']).optional(),
    })
    .optional(),
  skillBundle: z
    .object({
      slug: z.string().trim().min(2).max(49),
      skillMd: z.string().min(1).max(64 * 1024),
      files: z
        .array(
          z.object({
            path: z.string().min(1).max(260),
            content: z.string().max(200 * 1024),
          }),
        )
        .max(30)
        .optional(),
    })
    .optional(),
  templates: z
    .array(
      z.object({
        slug: z.string().trim().min(2).max(60),
        title: z.string().trim().min(1).max(100),
        description: z.string().trim().max(300).default(''),
        prompt: z.string().trim().min(1).max(4000),
        frontendStack: z.enum(['react-ts', 'react-js', 'vue-ts', 'html']),
        backendStack: z.enum(['none', 'node-ts', 'python-fastapi', 'go-gin']),
        tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
      }),
    )
    .max(20)
    .optional(),
});

function createDeclarativeOpenAiProviderPlugin(manifest: PluginManifest): LLMProviderPlugin {
  const schema: ProviderConfigField[] =
    manifest.configSchema && manifest.configSchema.length > 0
      ? manifest.configSchema
      : [
          {
            key: 'baseUrl',
            label: '接口 Base URL',
            type: 'url',
            required: true,
            defaultValue: 'https://api.openai.com/v1',
          },
          {
            key: 'apiKey',
            label: 'API Key',
            type: 'password',
            secret: true,
            required: true,
            placeholder: 'sk-...',
          },
          {
            key: 'model',
            label: '默认模型',
            type: 'text',
            required: true,
            defaultValue: 'gpt-4o',
          },
        ];

  const modelField = schema.find((f) => f.key === 'model');
  const defaultModels =
    modelField?.options && modelField.options.length > 0
      ? modelField.options.map((opt) => ({ id: opt.value, label: opt.label }))
      : [
          {
            id: String(modelField?.defaultValue || 'default'),
            label: String(modelField?.defaultValue || manifest.name),
          },
        ];

  const baseUrlDefault = String(
    schema.find((f) => f.key === 'baseUrl')?.defaultValue || 'https://api.openai.com/v1',
  );

  return {
    meta: {
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      isBuiltin: false,
      requiresApiKey: schema.some((f) => f.secret && f.required !== false),
      supportsStreaming: true,
      supportsToolCalling: true,
      defaultModels,
      configSchema: schema,
    },
    testConnection(config, signal) {
      return openaiCompatiblePlugin.testConnection(
        {
          baseUrl: baseUrlDefault,
          ...config,
        },
        signal,
      );
    },
    streamGenerate(req) {
      return openaiCompatiblePlugin.streamGenerate({
        ...req,
        config: {
          baseUrl: baseUrlDefault,
          ...req.config,
        },
      });
    },
    streamAgentTurn(req) {
      return openaiCompatiblePlugin.streamAgentTurn!({
        ...req,
        config: {
          baseUrl: baseUrlDefault,
          ...req.config,
        },
      });
    },
  };
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  return (
    resolvedTarget === resolvedRoot ||
    resolvedTarget.startsWith(resolvedRoot + path.sep)
  );
}

function removeDirWithRetry(dirPath: string): void {
  fs.rmSync(dirPath, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 80,
  });
}

function enrichInstalledItem(rec: InstalledPluginRecord): InstalledPluginItem {
  const runtimeTools = pluginWorkerRunner.getRuntimeToolsSummary(rec.pluginId);
  return toInstalledPluginItem(rec, runtimeTools);
}

export function listMarketplaceRegistries(db: DatabaseSync): MarketplaceRegistrySource[] {
  const saved = getAppSetting<unknown>(db, SETTING_KEY_REGISTRIES, []);
  return Array.isArray(saved) ? (saved as MarketplaceRegistrySource[]) : [];
}

function getRemoteCache(db: DatabaseSync): RemoteCacheMap {
  const saved = getAppSetting<unknown>(db, SETTING_KEY_REMOTE_CACHE, {});
  return saved && typeof saved === 'object' && !Array.isArray(saved)
    ? (saved as RemoteCacheMap)
    : {};
}

export function getMarketplaceCatalog(
  db: DatabaseSync,
  filter?: { kind?: PluginKind; q?: string },
): MarketplaceCatalogResponse {
  const registries = listMarketplaceRegistries(db);
  const remoteCache = getRemoteCache(db);
  const installedList = listInstalledPluginRecords(db);
  const installedById = new Map(installedList.map((r) => [r.pluginId, enrichInstalledItem(r)]));

  const catalogEntries: MarketplaceCatalogItem[] = [];
  const seenIds = new Set<string>();

  for (const manifest of buildBuiltinCatalog()) {
    seenIds.add(manifest.id);
    const installedPlugin = installedById.get(manifest.id) ?? null;
    catalogEntries.push({
      manifest,
      sourceType: 'builtin_catalog',
      registryName: 'SnapBuild 官方精选',
      installed: Boolean(installedPlugin),
      installedPlugin,
    });
  }

  for (const reg of registries) {
    if (!reg.enabled) continue;
    const manifests = remoteCache[reg.id] ?? [];
    for (const manifest of manifests) {
      if (seenIds.has(manifest.id)) continue;
      seenIds.add(manifest.id);
      const installedPlugin = installedById.get(manifest.id) ?? null;
      catalogEntries.push({
        manifest,
        sourceType: 'remote_registry',
        registryName: reg.name,
        installed: Boolean(installedPlugin),
        installedPlugin,
      });
    }
  }

  const query = filter?.q?.trim().toLowerCase() ?? '';
  const items = catalogEntries.filter((entry) => {
    if (filter?.kind && entry.manifest.kind !== filter.kind) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = [
      entry.manifest.id,
      entry.manifest.name,
      entry.manifest.description,
      entry.manifest.author,
      entry.registryName,
      ...entry.manifest.tags,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });

  return { items, registries };
}

export function listInstalledPlugins(db: DatabaseSync): InstalledPluginItem[] {
  return listInstalledPluginRecords(db).map(enrichInstalledItem);
}

function findManifestInCatalog(
  db: DatabaseSync,
  pluginId: string,
): { manifest: PluginManifest; sourceType: 'builtin_catalog' | 'remote_registry' } | null {
  const builtin = buildBuiltinCatalog().find((m) => m.id === pluginId);
  if (builtin) {
    return { manifest: builtin, sourceType: 'builtin_catalog' };
  }

  const registries = listMarketplaceRegistries(db);
  const cache = getRemoteCache(db);
  for (const reg of registries) {
    const found = (cache[reg.id] ?? []).find((m) => m.id === pluginId);
    if (found) {
      return { manifest: found, sourceType: 'remote_registry' };
    }
  }
  return null;
}

async function fetchPluginCodeText(codeUrl: string): Promise<string> {
  if (codeUrl === 'builtin://data-utils-plugin') {
    const filePath = getBuiltinDataUtilsPath();
    if (!fs.existsSync(filePath)) {
      throw new AppError(500, 'BUILTIN_PLUGIN_FILE_MISSING', '官方内置示例插件文件缺失');
    }
    return fs.readFileSync(filePath, 'utf8');
  }

  const res = await safeFetchText(codeUrl, {
    allowLoopback: false,
    maxBytes: MAX_PLUGIN_CODE_BYTES,
    timeoutMs: 15_000,
  });
  return res.text;
}

async function applyDeclarativeInstallEffects(
  db: DatabaseSync,
  manifest: PluginManifest,
  config: Record<string, string | number | boolean>,
  secrets: Record<string, string>,
  enabled: boolean,
): Promise<void> {
  if (manifest.kind === 'mcp' && manifest.mcpPreset) {
    const preset = manifest.mcpPreset;
    let endpointUrl: string | null = null;
    let command: string | null = null;
    let args: string[] = [];

    if (preset.transport === 'streamable-http' || preset.transport === 'sse') {
      if (!preset.endpointUrl) {
        throw new AppError(400, 'INVALID_MCP_PRESET', 'MCP 配方缺少 endpointUrl');
      }
      const validated = await validateExternalUrl(preset.endpointUrl, { allowLoopback: true });
      endpointUrl = validated.href;
    } else {
      if (enabled && !siteConfigService.getConfig(db).allowStdioMcp) {
        throw new AppError(403, 'STDIO_MCP_DISABLED', '站点管理员已禁用本地 stdio 类型 MCP 服务');
      }
      command = validateMcpStdioCommand(preset.command ?? '');
      args = validateMcpStdioArgs(preset.args);
      for (const key of Object.keys(secrets)) {
        if (isBlockedChildEnvKey(key)) {
          throw new AppError(400, 'INVALID_MCP_ENV', `stdio 模式禁止配置危险环境变量：${key}`);
        }
      }
    }

    const existingForPlugin = listMcpServerRecordsByPluginId(db, manifest.id)[0];
    if (existingForPlugin) {
      updateMcpServerRecord(db, existingForPlugin.id, {
        name: manifest.name,
        description: manifest.description,
        endpointUrl,
        command,
        args,
        headers: preset.headers ?? {},
        encryptedSecrets: encryptSecrets(secrets),
        approvalPolicy: preset.approvalPolicy ?? 'write_only',
        enabled,
      });
      await mcpManager.invalidate(existingForPlugin.id);
    } else {
      let targetSlug = preset.slug.trim().toLowerCase();
      if (getMcpServerRecordBySlug(db, targetSlug)) {
        targetSlug = `${targetSlug}-${manifest.id.slice(0, 8)}`.slice(0, 48);
      }
      createMcpServerRecord(db, {
        slug: targetSlug,
        name: manifest.name,
        description: manifest.description,
        transport: preset.transport,
        endpointUrl,
        command,
        args,
        headers: preset.headers ?? {},
        encryptedSecrets: encryptSecrets(secrets),
        approvalPolicy: preset.approvalPolicy ?? 'write_only',
        enabled,
        pluginId: manifest.id,
      });
    }
    return;
  }

  if (manifest.kind === 'skill' && manifest.skillBundle) {
    installMarketplaceSkillBundle(db, manifest.id, manifest.skillBundle, enabled);
    return;
  }

  if (manifest.kind === 'template' && Array.isArray(manifest.templates)) {
    for (const tpl of manifest.templates) {
      upsertCustomTemplate(db, {
        slug: tpl.slug,
        pluginId: manifest.id,
        title: tpl.title,
        description: tpl.description,
        prompt: tpl.prompt,
        frontendStack: tpl.frontendStack,
        backendStack: tpl.backendStack,
        tags: tpl.tags,
        enabled,
      });
    }
    return;
  }

  if (manifest.kind === 'provider') {
    if (providerRegistry.isBuiltinPlugin(manifest.id)) {
      throw new AppError(400, 'BUILTIN_PROVIDER_CONFLICT', `禁止覆盖内置模型提供方：${manifest.id}`);
    }
    if (enabled) {
      const providerPlugin = createDeclarativeOpenAiProviderPlugin(manifest);
      providerRegistry.registerDynamicPlugin(providerPlugin);
      if (Object.keys(config).length > 0 || Object.keys(secrets).length > 0) {
        providerRegistry.updateProviderConfig(manifest.id, {
          config,
          secrets,
        });
      }
    } else {
      providerRegistry.unregisterDynamicPlugin(manifest.id);
    }
  }
}

export async function installMarketplacePlugin(
  db: DatabaseSync,
  input: InstallMarketplacePluginRequest,
): Promise<InstalledPluginItem> {
  const pluginId = input.pluginId.trim();
  const found = findManifestInCatalog(db, pluginId);
  if (!found) {
    throw new AppError(404, 'PLUGIN_NOT_FOUND', `插件市场中未找到插件：${pluginId}`);
  }

  const { manifest, sourceType } = found;
  if (!PLUGIN_ID_RE.test(manifest.id)) {
    throw new AppError(400, 'INVALID_PLUGIN_ID', `插件 ID 格式非法：${manifest.id}`);
  }

  const isCodePlugin = Boolean(manifest.requiresCodeExecution || manifest.codeUrl);
  const config = input.config ?? {};
  const secrets = input.secrets ?? {};

  if (isCodePlugin) {
    if (input.confirmCodeExecution !== true) {
      throw new AppError(
        400,
        'CODE_EXECUTION_APPROVAL_REQUIRED',
        '该插件包含可执行第三方 JS 代码，必须显式确认风险（confirmCodeExecution: true）后才允许安装',
      );
    }
    if (!manifest.codeUrl) {
      throw new AppError(400, 'MISSING_PLUGIN_CODE_URL', '代码型插件缺少 codeUrl');
    }
    if (manifest.kind !== 'tool' && manifest.kind !== 'provider') {
      throw new AppError(400, 'INVALID_CODE_PLUGIN_KIND', '仅 tool 与 provider 类型支持代码执行插件');
    }

    const codeText = await fetchPluginCodeText(manifest.codeUrl);
    const codeBytes = Buffer.byteLength(codeText, 'utf8');
    if (codeBytes === 0 || codeBytes > MAX_PLUGIN_CODE_BYTES) {
      throw new AppError(400, 'PLUGIN_CODE_TOO_LARGE', '插件代码为空或超过 512KB 上限');
    }

    const actualSha256 = sha256Hex(codeText);
    if (manifest.sha256 && manifest.sha256.toLowerCase() !== actualSha256.toLowerCase()) {
      throw new AppError(
        400,
        'PLUGIN_SHA256_MISMATCH',
        `插件代码 SHA-256 校验失败（期望 ${manifest.sha256.slice(0, 12)}...，实际 ${actualSha256.slice(0, 12)}...）`,
      );
    }

    const pluginsRoot = getUserPluginsDir();
    const pluginDir = path.join(pluginsRoot, manifest.id);
    if (!isPathInsideDir(pluginDir, pluginsRoot)) {
      throw new AppError(400, 'INVALID_PLUGIN_ID', '非法的插件落盘目录');
    }
    const entryPath = path.join(pluginDir, 'index.mjs');

    // 若该插件已在运行，先停止隔离子进程以释放目录句柄（Windows cwd 锁）
    await pluginWorkerRunner.stopPluginWorker(manifest.id);
    removeDirWithRetry(pluginDir);
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(entryPath, codeText, 'utf8');

    try {
      await pluginWorkerRunner.startPluginWorker(manifest.id, entryPath, pluginDir, manifest.kind);
    } catch (err) {
      removeDirWithRetry(pluginDir);
      throw new AppError(
        400,
        'PLUGIN_INIT_FAILED',
        `隔离进程加载插件失败，已自动回滚：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const saved = upsertInstalledPluginRecord(db, {
      pluginId: manifest.id,
      kind: manifest.kind,
      sourceType,
      version: manifest.version,
      enabled: true,
      manifest,
      config,
      encryptedSecrets: encryptSecrets(secrets),
      codePath: toProjectRelativePosixPath(entryPath),
      codeSha256: actualSha256,
      codeApproved: true,
      permissions: manifest.permissions ?? [],
    });

    if (manifest.kind === 'provider' && (Object.keys(config).length > 0 || Object.keys(secrets).length > 0)) {
      providerRegistry.updateProviderConfig(manifest.id, { config, secrets });
    }

    return enrichInstalledItem(saved);
  }

  // 声明式配方插件（mcp / skill / template / provider preset）
  await applyDeclarativeInstallEffects(db, manifest, config, secrets, true);

  const saved = upsertInstalledPluginRecord(db, {
    pluginId: manifest.id,
    kind: manifest.kind,
    sourceType,
    version: manifest.version,
    enabled: true,
    manifest,
    config,
    encryptedSecrets: encryptSecrets(secrets),
    codePath: null,
    codeSha256: null,
    codeApproved: false,
    permissions: manifest.permissions ?? [],
  });

  return enrichInstalledItem(saved);
}

export async function uploadCustomCodePlugin(
  db: DatabaseSync,
  input: UploadCodePluginRequest,
): Promise<InstalledPluginItem> {
  if (input.confirmCodeExecution !== true) {
    throw new AppError(
      400,
      'CODE_EXECUTION_APPROVAL_REQUIRED',
      '上传可执行代码插件必须显式确认代码执行风险（confirmCodeExecution: true）',
    );
  }

  const pluginId = input.id.trim().toLowerCase();
  if (!PLUGIN_ID_RE.test(pluginId)) {
    throw new AppError(
      400,
      'INVALID_PLUGIN_ID',
      '插件 ID 必须以小写字母或数字开头，长度 2~61，仅允许小写字母、数字和连字符',
    );
  }
  if (providerRegistry.isBuiltinPlugin(pluginId)) {
    throw new AppError(400, 'BUILTIN_PROVIDER_CONFLICT', `禁止使用内置模型 ID：${pluginId}`);
  }

  const codeBytes = Buffer.byteLength(input.code, 'utf8');
  if (codeBytes === 0 || codeBytes > MAX_PLUGIN_CODE_BYTES) {
    throw new AppError(
      400,
      'PLUGIN_CODE_TOO_LARGE',
      `插件源码体积无效（需 1B ~ ${MAX_PLUGIN_CODE_BYTES / 1024}KB）`,
    );
  }

  const actualSha256 = sha256Hex(input.code);
  if (input.sha256 && input.sha256.trim().toLowerCase() !== actualSha256.toLowerCase()) {
    throw new AppError(400, 'PLUGIN_SHA256_MISMATCH', '上传源码的 SHA-256 校验和不匹配');
  }

  const pluginsRoot = getUserPluginsDir();
  const pluginDir = path.join(pluginsRoot, pluginId);
  if (!isPathInsideDir(pluginDir, pluginsRoot)) {
    throw new AppError(400, 'INVALID_PLUGIN_ID', '非法的插件落盘目录');
  }
  const entryPath = path.join(pluginDir, 'index.mjs');

  await pluginWorkerRunner.stopPluginWorker(pluginId);

  const hadExisting = fs.existsSync(entryPath);
  const prevCode = hadExisting ? fs.readFileSync(entryPath) : null;

  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(entryPath, input.code, 'utf8');

  try {
    await pluginWorkerRunner.startPluginWorker(pluginId, entryPath, pluginDir, input.kind);
  } catch (err) {
    // 初始化失败严格回滚，绝不残留损坏插件文件
    if (prevCode !== null) {
      fs.writeFileSync(entryPath, prevCode);
    } else {
      removeDirWithRetry(pluginDir);
    }
    throw new AppError(
      400,
      'PLUGIN_INIT_FAILED',
      `插件在独立隔离进程中初始化校验失败，已自动回滚：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const permissions: PluginPermission[] = input.permissions ?? [];
  const manifest: PluginManifest = {
    id: pluginId,
    kind: input.kind,
    name: input.name.trim(),
    description: input.description.trim(),
    version: input.version?.trim() || '1.0.0',
    author: input.author?.trim() || '本地上传',
    tags: input.tags && input.tags.length > 0 ? input.tags : ['自定义代码插件'],
    permissions,
    sha256: actualSha256,
    requiresCodeExecution: true,
  };

  const saved = upsertInstalledPluginRecord(db, {
    pluginId,
    kind: input.kind,
    sourceType: 'uploaded_code',
    version: manifest.version,
    enabled: true,
    manifest,
    config: {},
    encryptedSecrets: '',
    codePath: toProjectRelativePosixPath(entryPath),
    codeSha256: actualSha256,
    codeApproved: true,
    permissions,
  });

  return enrichInstalledItem(saved);
}

export async function updateInstalledPlugin(
  db: DatabaseSync,
  pluginId: string,
  patch: UpdateInstalledPluginRequest,
): Promise<InstalledPluginItem> {
  const existing = getInstalledPluginRecord(db, pluginId);
  if (!existing) {
    throw new AppError(404, 'PLUGIN_NOT_INSTALLED', `未安装插件：${pluginId}`);
  }

  const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
  const nextConfig = {
    ...existing.config,
    ...(patch.config ?? {}),
  };

  const linkedMcpServers =
    !existing.hasCode && existing.kind === 'mcp'
      ? listMcpServerRecordsByPluginId(db, pluginId)
      : [];
  const hasStdioLinkedMcp = linkedMcpServers.some((srv) => srv.transport === 'stdio');
  if (nextEnabled && hasStdioLinkedMcp && !siteConfigService.getConfig(db).allowStdioMcp) {
    throw new AppError(
      403,
      'STDIO_MCP_DISABLED',
      '站点管理员已禁用本地 stdio MCP 服务，无法启用该插件',
    );
  }
  if (patch.secrets && hasStdioLinkedMcp) {
    for (const key of Object.keys(patch.secrets)) {
      if (isBlockedChildEnvKey(key)) {
        throw new AppError(400, 'INVALID_MCP_ENV', `stdio 模式禁止配置危险环境变量：${key}`);
      }
    }
  }

  const nextSecrets = decryptSecrets(existing.encryptedSecrets);
  if (patch.clearSecrets) {
    for (const key of patch.clearSecrets) {
      delete nextSecrets[key];
    }
  }
  if (patch.secrets) {
    for (const [k, v] of Object.entries(patch.secrets)) {
      if (v.trim()) {
        nextSecrets[k] = v.trim();
      }
    }
  }

  const updated = updateInstalledPluginRecord(db, pluginId, {
    enabled: nextEnabled,
    config: nextConfig,
    encryptedSecrets: encryptSecrets(nextSecrets),
  })!;

  // 同步隔离进程与关联资源启停状态
  if (updated.hasCode && updated.codePath) {
    if (nextEnabled) {
      const absCodePath = resolveStoredProjectPath(updated.codePath);
      await pluginWorkerRunner.startPluginWorker(
        updated.pluginId,
        absCodePath,
        path.dirname(absCodePath),
        updated.kind === 'provider' ? 'provider' : 'tool',
      );
      if (updated.kind === 'provider') {
        providerRegistry.updateProviderConfig(updated.pluginId, {
          config: nextConfig,
          secrets: patch.secrets,
          clearSecrets: patch.clearSecrets,
        });
      }
    } else {
      await pluginWorkerRunner.stopPluginWorker(updated.pluginId);
    }
  } else {
    if (updated.kind === 'mcp') {
      setMcpServersEnabledByPluginId(db, pluginId, nextEnabled);
      for (const srv of linkedMcpServers) {
        if (patch.secrets || patch.clearSecrets) {
          updateMcpServerRecord(db, srv.id, {
            encryptedSecrets: encryptSecrets(nextSecrets),
            enabled: nextEnabled,
          });
        }
        await mcpManager.invalidate(srv.id);
      }
    } else if (updated.kind === 'skill') {
      setSkillsEnabledByPluginId(db, pluginId, nextEnabled);
    } else if (updated.kind === 'template') {
      setCustomTemplatesEnabledByPluginId(db, pluginId, nextEnabled);
    } else if (updated.kind === 'provider') {
      if (nextEnabled) {
        providerRegistry.registerDynamicPlugin(
          createDeclarativeOpenAiProviderPlugin(updated.manifest),
        );
        providerRegistry.updateProviderConfig(pluginId, {
          config: nextConfig,
          secrets: patch.secrets,
          clearSecrets: patch.clearSecrets,
        });
      } else {
        providerRegistry.unregisterDynamicPlugin(pluginId);
      }
    }
  }

  return enrichInstalledItem(updated);
}

export async function uninstallMarketplacePlugin(
  db: DatabaseSync,
  pluginId: string,
): Promise<void> {
  const existing = getInstalledPluginRecord(db, pluginId);
  if (!existing) {
    throw new AppError(404, 'PLUGIN_NOT_INSTALLED', `未安装插件：${pluginId}`);
  }

  await pluginWorkerRunner.stopPluginWorker(pluginId);

  if (existing.kind === 'provider') {
    providerRegistry.unregisterDynamicPlugin(pluginId);
  }

  if (existing.kind === 'mcp') {
    const servers = listMcpServerRecordsByPluginId(db, pluginId);
    for (const srv of servers) {
      await mcpManager.invalidate(srv.id);
    }
    deleteMcpServersByPluginId(db, pluginId);
  } else if (existing.kind === 'skill') {
    removeMarketplaceSkillBundles(db, pluginId);
  } else if (existing.kind === 'template') {
    deleteCustomTemplatesByPluginId(db, pluginId);
  }

  deleteInstalledPluginRecord(db, pluginId);

  const pluginsRoot = getUserPluginsDir();
  const pluginDir = path.join(pluginsRoot, pluginId);
  if (isPathInsideDir(pluginDir, pluginsRoot) && pluginDir !== path.resolve(pluginsRoot)) {
    removeDirWithRetry(pluginDir);
  }
}

export async function addMarketplaceRegistry(
  db: DatabaseSync,
  input: { name: string; url: string },
): Promise<MarketplaceRegistrySource> {
  const validated = await validateExternalUrl(input.url, { allowLoopback: false });
  const existing = listMarketplaceRegistries(db);
  if (existing.some((r) => r.url === validated.href)) {
    throw new AppError(409, 'REGISTRY_URL_CONFLICT', '该远程插件源地址已存在');
  }

  const registry: MarketplaceRegistrySource = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    url: validated.href,
    enabled: true,
    lastSyncedAt: null,
    lastError: null,
  };

  setAppSetting(db, SETTING_KEY_REGISTRIES, [...existing, registry]);
  return registry;
}

export async function syncMarketplaceRegistry(
  db: DatabaseSync,
  registryId: string,
  signal?: AbortSignal,
): Promise<RegistrySyncResponse> {
  const registries = listMarketplaceRegistries(db);
  const idx = registries.findIndex((r) => r.id === registryId);
  if (idx === -1) {
    throw new AppError(404, 'REGISTRY_NOT_FOUND', '远程插件源不存在');
  }

  const target = registries[idx];
  try {
    const res = await safeFetchText(target.url, {
      allowLoopback: false,
      maxBytes: MAX_REMOTE_REGISTRY_BYTES,
      timeoutMs: 15_000,
      signal,
    });

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(res.text);
    } catch {
      throw new AppError(400, 'INVALID_REGISTRY_JSON', '远程插件源返回的不是合法 JSON');
    }

    const rawList: unknown[] = Array.isArray(parsedJson)
      ? parsedJson
      : parsedJson && typeof parsedJson === 'object' && Array.isArray((parsedJson as Record<string, unknown>).items)
        ? ((parsedJson as Record<string, unknown>).items as unknown[])
        : parsedJson && typeof parsedJson === 'object' && Array.isArray((parsedJson as Record<string, unknown>).plugins)
          ? ((parsedJson as Record<string, unknown>).plugins as unknown[])
          : [];

    const validManifests: PluginManifest[] = [];
    for (const item of rawList.slice(0, 100)) {
      const checked = remoteManifestSchema.safeParse(item);
      if (checked.success) {
        validManifests.push(checked.data as PluginManifest);
      }
    }

    const cache = getRemoteCache(db);
    cache[registryId] = validManifests;
    setAppSetting(db, SETTING_KEY_REMOTE_CACHE, cache);

    const updatedRegistry: MarketplaceRegistrySource = {
      ...target,
      lastSyncedAt: Date.now(),
      lastError: null,
    };
    registries[idx] = updatedRegistry;
    setAppSetting(db, SETTING_KEY_REGISTRIES, registries);

    return {
      registry: updatedRegistry,
      itemCount: validManifests.length,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    registries[idx] = {
      ...target,
      lastError: errMsg.slice(0, 300),
    };
    setAppSetting(db, SETTING_KEY_REGISTRIES, registries);
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(400, 'REGISTRY_SYNC_FAILED', `同步远程插件源失败：${errMsg}`);
  }
}

export function deleteMarketplaceRegistry(db: DatabaseSync, registryId: string): void {
  const registries = listMarketplaceRegistries(db);
  const next = registries.filter((r) => r.id !== registryId);
  if (next.length === registries.length) {
    throw new AppError(404, 'REGISTRY_NOT_FOUND', '远程插件源不存在');
  }
  setAppSetting(db, SETTING_KEY_REGISTRIES, next);

  const cache = getRemoteCache(db);
  delete cache[registryId];
  setAppSetting(db, SETTING_KEY_REMOTE_CACHE, cache);
}

/**
 * 服务端启动时自动恢复全部已启用的代码插件隔离进程与声明式 Provider 预设。
 */
export async function restoreInstalledPlugins(db: DatabaseSync): Promise<{ restored: number }> {
  const installed = listInstalledPluginRecords(db).filter((r) => r.enabled);
  let restored = 0;

  for (const rec of installed) {
    try {
      if (rec.hasCode && rec.codeApproved && rec.codePath) {
        const absCodePath = resolveStoredProjectPath(rec.codePath);
        if (fs.existsSync(absCodePath)) {
          await pluginWorkerRunner.startPluginWorker(
            rec.pluginId,
            absCodePath,
            path.dirname(absCodePath),
            rec.kind === 'provider' ? 'provider' : 'tool',
          );
          restored += 1;
        }
      } else if (!rec.hasCode && rec.kind === 'provider') {
        providerRegistry.registerDynamicPlugin(
          createDeclarativeOpenAiProviderPlugin(rec.manifest),
        );
        restored += 1;
      }
    } catch (err) {
      console.warn(
        `[marketplace] 启动恢复插件 ${rec.pluginId} 失败（已跳过）:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return { restored };
}
