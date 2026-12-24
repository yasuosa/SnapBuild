import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentPlanFileItem,
  AgentPlanSummary,
  AgentTaskItem,
  AgentTaskStatus,
  AgentToolSource,
  AskUserQuestionItem,
  AskUserQuestionOption,
  BackendStack,
  FrontendStack,
  StepMediaPreviewItem,
} from '@snapbuild/shared';
import type {
  LLMAttachmentImage,
  LLMAttachmentTextFile,
  LLMSessionImageAsset,
  LLMToolCall,
  LLMToolDefinition,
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

export const AGENT_TOOLS: LLMToolDefinition[] = [
  {
    name: 'list_files',
    description: '列出当前虚拟工作区中的所有文件路径、字节数与行数，支持按目录前缀过滤',
    parameters: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: '可选目录前缀，例如 src 或 backend',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description: '读取工作区内指定文件的源码内容（单次上限 24KB，超限时按行边界截断），支持通过 start_line/end_line 分段读取',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对文件路径，例如 src/App.tsx',
        },
        start_line: {
          type: 'integer',
          description: '可选起始行号（从 1 开始）',
        },
        end_line: {
          type: 'integer',
          description: '可选结束行号（包含）',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_files',
    description: '在工作区全部文件中搜索指定关键词或正则表达式，返回匹配的文件路径与行号',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词或正则表达式',
        },
        path_prefix: {
          type: 'string',
          description: '可选目录或路径前缀过滤',
        },
        is_regex: {
          type: 'boolean',
          description: '是否按正则表达式匹配，默认 false',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description: '在工作区中新建或全量覆写文件（单文件最大 1MB，总文件数上限 200）',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '安全相对文件路径，例如 src/App.tsx',
        },
        content: {
          type: 'string',
          description: '完整文件内容，请直接提供源码，不要包裹 Markdown 代码围栏',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'patch_file',
    description: '对已有文件执行精确局部代码替换；search 必须在目标文件中唯一命中一次（支持安全行级缩进容错）',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '目标文件相对路径',
        },
        search: {
          type: 'string',
          description: '待替换的原始代码片段，必须与文件内容唯一匹配 1 次',
        },
        replace: {
          type: 'string',
          description: '替换后的新代码片段',
        },
      },
      required: ['path', 'search', 'replace'],
      additionalProperties: false,
    },
  },
  {
    name: 'multi_patch_file',
    description:
      '对同一文件一次性原子执行多处独立局部替换（最多 20 处，基于变更前原文统一匹配且互不重叠），大幅提速二轮微调与多处修复',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '目标文件相对路径',
        },
        edits: {
          type: 'array',
          description: '待应用的局部替换数组（每项包含唯一匹配的 search 与替换后的 replace）',
          items: {
            type: 'object',
            properties: {
              search: {
                type: 'string',
                description: '待替换的原始代码片段（在变更前文件中唯一命中 1 次）',
              },
              replace: {
                type: 'string',
                description: '替换后的新代码片段（传空字符串表示删除）',
              },
            },
            required: ['search', 'replace'],
            additionalProperties: false,
          },
        },
      },
      required: ['path', 'edits'],
      additionalProperties: false,
    },
  },
  {
    name: 'replace_lines',
    description:
      '按 1-indexed 闭区间行号 [start_line, end_line] 精准替换已有文件的局部代码段，适合配合 read_file 或视觉点选行号高速修补',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '目标文件相对路径',
        },
        start_line: {
          type: 'integer',
          description: '起始行号（从 1 开始，包含）',
        },
        end_line: {
          type: 'integer',
          description: '结束行号（包含，须 >= start_line）',
        },
        content: {
          type: 'string',
          description: '用于替换该行区间的新代码（传空字符串表示删除这些行）',
        },
      },
      required: ['path', 'start_line', 'end_line', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_file',
    description: '从工作区删除不再需要的文件',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '待删除文件的相对路径',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'verify_build',
    description: '使用服务端 esbuild 零落盘预检当前工作区前端代码是否可无错编译及通过依赖白名单校验',
    parameters: {
      type: 'object',
      properties: {
        entry_file: {
          type: 'string',
          description: '可选入口文件路径，不填时按当前技术栈自动探测',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'load_skill',
    description: '按需加载系统提示词目录中指定 slug 的精选技能规范全文与附属文件清单',
    parameters: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: '技能 slug，例如 ui-design-system、dashboard-recharts、design-tokens-kit',
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_skill_resource',
    description: '读取指定已启用技能包内的参考文档或资源文件（位于 references/、assets/ 或 scripts/ 目录）',
    parameters: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: '技能 slug，例如 design-tokens-kit',
        },
        path: {
          type: 'string',
          description: '技能包内相对路径，例如 references/contrast-guide.md',
        },
      },
      required: ['slug', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_skill_script',
    description: '在受限子进程中运行指定技能包 scripts/ 目录下的可执行脚本（需人工审批确认，超时 20 秒）',
    parameters: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: '技能 slug，例如 design-tokens-kit',
        },
        script: {
          type: 'string',
          description: '脚本相对路径，例如 scripts/generate-palette.mjs',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: '可选命令行参数数组（最多 16 项），例如 ["--brand", "#3B82F6", "--mode", "dark"]',
        },
        input: {
          type: 'string',
          description: '可选传入脚本标准输入（stdin）的文本内容（最大 64KB）',
        },
      },
      required: ['slug', 'script'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_attachment',
    description:
      '读取本会话已上传的参考文本/代码附件内容，或查询已上传图片附件的真实可用地址 `/__snap_asset__/...`（只读免审批，文本单次上限 24KB）',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '附件名称或相对路径（对应提示词中列出的附件路径），例如 docs/spec.md、src/App.tsx 或 photo.jpg',
        },
        start_line: {
          type: 'integer',
          description: '可选起始行号（仅文本附件有效，从 1 开始）',
        },
        end_line: {
          type: 'integer',
          description: '可选结束行号（仅文本附件有效，包含）',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'fetch_url',
    description:
      '只读抓取用户提供的公开网页（http/https），返回页面标题、描述、主题色、标题层级结构、主要配色与可见正文文本，用于参考目标网站的布局、文案与视觉风格；内网、本机与保留地址会被安全策略拒绝',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '要查看的公开网页地址，例如 https://example.com/about',
        },
        maxChars: {
          type: 'integer',
          description: '可选，返回正文的最大字符数，默认 12000，范围 1000~24000',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'import_attachment',
    description:
      '将本会话用户上传的文本/代码附件直接导入到虚拟工作区指定路径（免逐字重写，省 Token），或为已上传图片生成引用真实 `/__snap_asset__/...` 地址的源码模块',
    parameters: {
      type: 'object',
      properties: {
        attachment_path: {
          type: 'string',
          description: '用户已上传附件的名称或相对路径，例如 src/data.json 或 photo.jpg',
        },
        target_path: {
          type: 'string',
          description:
            '可选写入工作区的目标路径；文本附件默认沿用原相对路径；图片附件若传入 .ts/.js 路径则自动生成导出真实图片 URL 的模块',
        },
      },
      required: ['attachment_path'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_task_list',
    description:
      '拆解复杂多步需求时同步当前任务清单与步骤状态（pending / in_progress / completed），向用户实时汇报执行进度（最多 12 项）',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: '完整任务清单，按执行顺序排列',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '任务唯一短 ID，如 t1' },
              title: { type: 'string', description: '简短中文步骤说明（4~30字）' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'completed'],
                description: '当前状态',
              },
            },
            required: ['id', 'title', 'status'],
            additionalProperties: false,
          },
        },
      },
      required: ['tasks'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_user_question',
    description:
      '当需求存在会导致高返工成本的关键歧义（如产品形态、核心工作流、风格定位或数据范围不明）时，向用户发起 1~3 个结构化选择题以澄清细节；常规微调、明确需求、点选元素、按计划构建或续跑时禁止调用',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '可选卡片标题（简明中文，如「开始前先确认 2 个关键细节」）',
        },
        questions: {
          type: 'array',
          description: '1~3 个澄清问题，按重要程度排序',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '问题唯一短 ID，如 q1、q2' },
              header: {
                type: 'string',
                description: '简短分类标签（2~12字），如「页面风格」「核心功能」',
              },
              question: {
                type: 'string',
                description: '清晰具体的问题描述（建议 8~80 字）',
              },
              selectionMode: {
                type: 'string',
                enum: ['single', 'multi'],
                description: '选择模式：single 单选，multi 多选',
              },
              options: {
                type: 'array',
                description: '2~4 个清晰可选项，至少标注 1 个 recommended: true 推荐默认项',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: '选项简短名称（2~28字）' },
                    description: {
                      type: 'string',
                      description: '可选选项说明（一句话解释适用场景或差异）',
                    },
                    recommended: {
                      type: 'boolean',
                      description: '是否为推荐默认选项',
                    },
                  },
                  required: ['label'],
                  additionalProperties: false,
                },
              },
              allowCustomText: {
                type: 'boolean',
                description: '是否允许用户输入自定义补充回答，默认 true',
              },
            },
            required: ['id', 'header', 'question', 'selectionMode', 'options'],
            additionalProperties: false,
          },
        },
      },
      required: ['questions'],
      additionalProperties: false,
    },
  },
  {
    name: 'generate_image',
    description:
      '调用站点配置的 AI 生图服务生成高质感实景/插画/产品主图并落盘为会话签名图片（返回可直接写入 `<img src="/__snap_asset__/..." />` 的离线可用路径；若站点未配置生图服务则平滑返回 `/placeholder.svg?...` 降级路径）。单次运行最多生成 6 张图片，支持单步并发调用。',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            '清晰具体的画面描述（建议英文或中英结合，描述主体、构图、光线、材质与背景氛围）',
        },
        aspect_ratio: {
          type: 'string',
          enum: ['1:1', '16:9', '4:3', '3:4'],
          description: '目标画幅比例，默认 1:1；Hero 横幅推荐 16:9，卡片推荐 4:3，人物/竖卡推荐 3:4',
        },
        style: {
          type: 'string',
          description: '可选视觉风格补充，如 editorial photography、minimalist studio、warm watercolor',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_stock_image',
    description:
      '调用站点配置的 Unsplash/Pexels 图库检索真实摄影照片并自动下载落盘为会话签名图片（返回 `/__snap_asset__/...` 离线可用路径；若未配置图库服务则平滑返回降级建议）。单次最多返回 3 张，与 generate_image 共享单次运行 6 张配额，支持单步并发调用。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '检索关键词（推荐使用简洁英文摄影关键词以获得更高命中率，如 artisan coffee pour over）',
        },
        orientation: {
          type: 'string',
          enum: ['landscape', 'portrait', 'squarish'],
          description: '照片构图方向：landscape 横图、portrait 竖图、squarish 方图',
        },
        count: {
          type: 'integer',
          description: '期望返回照片张数，范围 1~3，默认 1',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'fetch_media_asset',
    description:
      '从公开 HTTPS 地址安全下载图片或贴图资源（如开源图库、Wikimedia、Poly Haven、jsDelivr 等）并落盘为同源签名路径 `/__snap_asset__/...`（无需配置生图 Key，内置 SSRF 校验与 10MB 限额）。',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '公开可访问的 HTTPS 图片或贴图直链',
        },
        name: {
          type: 'string',
          description: '可选保存文件名，例如 texture-albedo.jpg',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_command',
    description:
      '在当前会话的真实隔离工作区中执行 Shell 命令（如 `npm install <pkg>` 安装任意依赖、`npx tsc --noEmit`、`npm run build`、运行测试、用 `curl -sL <url> -o public/assets/...` 下载公开开源纹理/模型/数据集到工作区 `public/`、或测试后端接口）。所有文件变更与依赖安装都会持久化到工作区。',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: '要执行的 Shell 命令',
        },
        cwd_subdir: {
          type: 'string',
          description: '可选工作区子目录，例如 frontend 或 backend',
        },
        timeout_ms: {
          type: 'integer',
          description: '可选超时毫秒数（1000~120000，默认 45000）',
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'web_search',
    description:
      '实时搜索公开互联网文档、最新库 API 用法、开源素材/纹理/模型直链或技术方案，返回标题、URL 与摘要（可配合 fetch_url 或 fetch_media_asset / run_command 使用）。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '检索关键词（技术文档与开源资源推荐英文关键词）',
        },
        max_results: {
          type: 'integer',
          description: '期望返回条数（1~8，默认 5）',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_preview',
    description:
      '在服务端真实持久化无头 Chrome（支持 SwiftShader WebGL，单次任务内保持会话状态复用）中打开或操控当前应用的实时预览 URL。支持两种模式：1) mode="audit"（默认）：检查桌面(1280×800)/平板/手机多视口渲染、@e1/@e2 可交互元素树、canvas 缓冲明细、控制台报错、网络 404/500 与横向溢出；2) mode="step"：保留当前页面状态原地连续执行 eval（执行任意 DOM/WebGL/状态探测 JS）、click、fill、drag（真实 CDP 鼠标拖拽）、viewport、reload、screenshot、console 等原子调试步骤。若当前执行模型支持视觉，实拍截图将直接回传供你肉眼检视画面质量与交互变化。',
    parameters: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['audit', 'step'],
          description:
            'audit=完整多视口体检（默认）；step=保持当前页面状态执行增量交互/eval/截图排查（类似 agent-browser）',
        },
        url_path: {
          type: 'string',
          description: '可选页面路由路径；audit 模式默认 "/"，step 模式省略则留在当前页面不刷新',
        },
        include_tablet: {
          type: 'boolean',
          description: 'audit 模式下是否同时检查平板视口（768×1024），默认 true',
        },
        include_mobile: {
          type: 'boolean',
          description: 'audit 模式下是否同时检查手机视口（390×844），默认 true',
        },
        capture_screenshot: {
          type: 'boolean',
          description: 'step 模式下结束时是否附带当前视口截图，默认 true',
        },
        actions: {
          type: 'array',
          description: '按顺序执行的真实浏览器调试与交互步骤（最多 15 步）',
          items: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: [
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
                  'drag_canvas',
                  'eval',
                  'wait',
                  'screenshot',
                  'console',
                ],
                description: '调试或交互动作类型',
              },
              ref: {
                type: 'string',
                description: '可选元素引用（如上一轮返回的 "@e3"）',
              },
              text: {
                type: 'string',
                description: 'click 时按可见按钮/链接文案匹配；wait 时等待该文本出现',
              },
              selector: {
                type: 'string',
                description: '可选 CSS 选择器',
              },
              url_path: {
                type: 'string',
                description: 'goto 时跳转的目标路由路径',
              },
              expression: {
                type: 'string',
                description: 'eval 时在页面上下文执行的 JavaScript 表达式（返回可 JSON 序列化结果）',
              },
              label: {
                type: 'string',
                description: 'screenshot 时给当前截图命名的简短标签（如 "after-drag"、"after-reset"）',
              },
              width: {
                type: 'integer',
                description: 'viewport 时目标视口宽度（320~1920）',
              },
              height: {
                type: 'integer',
                description: 'viewport 时目标视口高度（320~1600）',
              },
              mobile: {
                type: 'boolean',
                description: 'viewport 时是否开启移动端模拟',
              },
              value: {
                description: 'fill/select/set_slider 时写入的文本或数值',
              },
              key: {
                type: 'string',
                description: 'press 时触发的键盘按键名（如 Enter、Escape、Space、ArrowRight）',
              },
              x: {
                type: 'number',
                description: 'click 时直接点击的视口 X 坐标',
              },
              y: {
                type: 'number',
                description: 'click 时直接点击的视口 Y 坐标',
              },
              from_x: {
                type: 'number',
                description: 'drag 起点 X 坐标（可选，不传则取目标元素中心）',
              },
              from_y: {
                type: 'number',
                description: 'drag 起点 Y 坐标（可选）',
              },
              to_x: {
                type: 'number',
                description: 'drag 终点 X 坐标（可选，不传则用 from_x + dx）',
              },
              to_y: {
                type: 'number',
                description: 'drag 终点 Y 坐标（可选，不传则用 from_y + dy）',
              },
              dx: {
                type: 'number',
                description: 'drag 时水平拖拽像素偏移，默认 140',
              },
              dy: {
                type: 'number',
                description: 'drag 时垂直拖拽像素偏移，默认 -30',
              },
              steps: {
                type: 'integer',
                description: 'drag 插值步数（2~20，默认 8）',
              },
              ms: {
                type: 'number',
                description: 'wait 时等待毫秒数（50~4000）',
              },
            },
            required: ['type'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
];

export const SUBMIT_PLAN_TOOL: LLMToolDefinition = {
  name: 'submit_plan',
  description:
    '仅在规划模式（Plan Mode）下调用：提交结构化改动计划供用户审阅与一键批准构建，绝不直接写入或修改代码',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '计划标题（简明中文）' },
      goal: { type: 'string', description: '本轮核心实现目标（1~3 句）' },
      files: {
        type: 'array',
        description: '预计新增、修改或删除的文件清单',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '相对文件路径' },
            action: { type: 'string', enum: ['create', 'modify', 'delete'] },
            description: { type: 'string', description: '该文件的具体改动说明' },
          },
          required: ['path', 'action', 'description'],
          additionalProperties: false,
        },
      },
      steps: {
        type: 'array',
        description: '有序实施步骤（3~8 条）',
        items: { type: 'string' },
      },
      risks: {
        type: 'array',
        description: '可选：需要注意的边界、依赖或兼容性提示',
        items: { type: 'string' },
      },
      visualDirection: {
        type: 'string',
        description: '可选：1~2 句明确本轮选定的视觉美学方向、主辅色板、字体搭配与材质层次',
      },
      styleSkills: {
        type: 'array',
        description: '可选：本轮选定并将在构建阶段沿用的技能 slug 列表（如 ui-style-*）',
        items: { type: 'string' },
      },
      styleSpecPaths: {
        type: 'array',
        description: '可选：本轮已查阅并将在构建阶段严格执行的技能参考文档路径（如 ui-style-editorial/references/warm.md）',
        items: { type: 'string' },
      },
    },
    required: ['title', 'goal', 'files', 'steps'],
    additionalProperties: false,
  },
};

export const PLAN_MODE_READONLY_TOOLS = new Set<string>([
  'list_files',
  'read_file',
  'search_files',
  'load_skill',
  'read_skill_resource',
  'read_attachment',
  'web_search',
  'fetch_url',
  'ask_user_question',
  'submit_plan',
]);

export function getBuiltinAgentTools(options?: {
  allowAskUserQuestion?: boolean;
  runCommandShellHint?: string;
}): LLMToolDefinition[] {
  const allowAsk = options?.allowAskUserQuestion !== false;
  const shellHint = options?.runCommandShellHint?.trim();
  return AGENT_TOOLS.filter((t) => allowAsk || t.name !== 'ask_user_question').map((t) => {
    if (t.name === 'run_command' && shellHint) {
      return {
        ...t,
        description: `${t.description} ${shellHint}`,
      };
    }
    return t;
  });
}

export function getPlanModeTools(options?: {
  allowAskUserQuestion?: boolean;
}): LLMToolDefinition[] {
  const allowAsk = options?.allowAskUserQuestion !== false;
  const readonlyBuiltin = AGENT_TOOLS.filter(
    (t) => PLAN_MODE_READONLY_TOOLS.has(t.name) && (allowAsk || t.name !== 'ask_user_question'),
  );
  return [...readonlyBuiltin, SUBMIT_PLAN_TOOL];
}

export type NormalizeAskUserQuestionsResult =
  | {
      ok: true;
      title?: string;
      questions: AskUserQuestionItem[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * 严格校验并归一化 ask_user_question 入参：
 * - 裁剪为 1~3 题、每题 2~4 个选项并限制文本长度；
 * - 默认开启 allowCustomText: true；
 * - 若某题未标注 recommended，自动将第 1 项设为 recommended: true（单选至多保留 1 个推荐项）；
 * - 入参完全非法时返回清晰错误提示，交回模型修正或直接推进。
 */
export function normalizeAskUserQuestions(
  rawArgs: Record<string, unknown> | null | undefined,
): NormalizeAskUserQuestionsResult {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return {
      ok: false,
      error: 'ask_user_question 参数无效：入参必须为包含 questions 数组的对象。',
    };
  }

  const rawTitle =
    typeof rawArgs.title === 'string'
      ? rawArgs.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
      : '';
  const rawQuestions = rawArgs.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    return {
      ok: false,
      error:
        'ask_user_question 参数无效：questions 必须为包含 1~3 个问题的非空数组，每题需包含 question 与 2~4 个 options。',
    };
  }

  const normalized: AskUserQuestionItem[] = [];
  const seenQuestionIds = new Set<string>();

  for (let i = 0; i < rawQuestions.length && normalized.length < 3; i++) {
    const rawItem = rawQuestions[i];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const questionText =
      typeof item.question === 'string'
        ? item.question.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 240)
        : '';
    if (!questionText) {
      continue;
    }

    const rawOptions = Array.isArray(item.options) ? item.options : [];
    const options: AskUserQuestionOption[] = [];
    const seenOptionLabels = new Set<string>();

    for (const rawOpt of rawOptions) {
      if (options.length >= 4) {
        break;
      }
      if (typeof rawOpt === 'string') {
        const label = rawOpt.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
        const key = label.toLowerCase();
        if (!label || seenOptionLabels.has(key)) {
          continue;
        }
        seenOptionLabels.add(key);
        options.push({ label });
        continue;
      }
      if (!rawOpt || typeof rawOpt !== 'object' || Array.isArray(rawOpt)) {
        continue;
      }
      const optObj = rawOpt as Record<string, unknown>;
      const label =
        typeof optObj.label === 'string'
          ? optObj.label.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60)
          : '';
      const key = label.toLowerCase();
      if (!label || seenOptionLabels.has(key)) {
        continue;
      }
      seenOptionLabels.add(key);
      const description =
        typeof optObj.description === 'string'
          ? optObj.description.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160)
          : '';
      const recommended = optObj.recommended === true;
      options.push({
        label,
        ...(description ? { description } : {}),
        ...(recommended ? { recommended: true } : {}),
      });
    }

    if (options.length < 2) {
      continue;
    }

    const rawMode = String(item.selectionMode ?? item.selection_mode ?? 'single')
      .trim()
      .toLowerCase();
    const selectionMode: 'single' | 'multi' =
      rawMode === 'multi' || rawMode === 'multiple' ? 'multi' : 'single';

    // 确保每题至少有 1 个推荐项；单选模式至多保留第 1 个推荐项
    const firstRecIdx = options.findIndex((o) => o.recommended === true);
    if (firstRecIdx === -1) {
      options[0] = { ...options[0], recommended: true };
    } else if (selectionMode === 'single') {
      for (let j = 0; j < options.length; j++) {
        if (j !== firstRecIdx && options[j].recommended) {
          const { recommended: _ignored, ...rest } = options[j];
          options[j] = rest;
        }
      }
    }

    const rawHeader =
      typeof item.header === 'string'
        ? item.header.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32)
        : '';
    const header = rawHeader || `问题 ${normalized.length + 1}`;

    const rawId =
      typeof item.id === 'string'
        ? item.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
        : '';
    let id = rawId || `q${normalized.length + 1}`;
    if (seenQuestionIds.has(id)) {
      id = `${id}_${normalized.length + 1}`;
    }
    seenQuestionIds.add(id);

    const allowCustomText =
      typeof item.allowCustomText === 'boolean'
        ? item.allowCustomText
        : typeof item.allow_custom_text === 'boolean'
          ? item.allow_custom_text
          : true;

    normalized.push({
      id,
      header,
      question: questionText,
      selectionMode,
      options,
      allowCustomText,
    });
  }

  if (normalized.length === 0) {
    return {
      ok: false,
      error:
        'ask_user_question 参数无效：未解析出有效问题。请提供 1~3 个问题，每题必须包含非空 question 字段与 2~4 个带非空 label 的 options。',
    };
  }

  return {
    ok: true,
    ...(rawTitle ? { title: rawTitle } : {}),
    questions: normalized,
  };
}

export function getToolSource(toolName: string): AgentToolSource {
  if (
    toolName === 'load_skill' ||
    toolName === 'read_skill_resource' ||
    toolName === 'run_skill_script'
  ) {
    return 'skill';
  }
  if (toolName.startsWith('mcp__')) {
    return 'mcp';
  }
  if (toolName.startsWith('plugin__')) {
    return 'plugin';
  }
  return 'builtin';
}

function truncatePreview(text: string, maxLen: number): string {
  if (text.length <= maxLen) {
    return text;
  }
  return `${text.slice(0, maxLen)}…`;
}

/**
 * 裁剪持久化与 SSE 展示用的工具参数预览：content/replace 裁剪至 180 字符并附带 contentLength。
 */
export function sanitizeArgsPreview(
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName === 'ask_user_question') {
    const normalized = normalizeAskUserQuestions(args);
    if (normalized.ok) {
      return {
        ...(normalized.title ? { title: normalized.title } : {}),
        questionCount: normalized.questions.length,
        questions: normalized.questions.map((q) => ({
          id: q.id,
          header: q.header,
          question: truncatePreview(q.question, 120),
          selectionMode: q.selectionMode,
          optionCount: q.options.length,
        })),
      };
    }
  }
  if (toolName === 'multi_patch_file') {
    const rawEdits = Array.isArray(args?.edits)
      ? args.edits
      : typeof args?.edits === 'string'
        ? (() => {
            try {
              const parsed = JSON.parse(args.edits) as unknown;
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          })()
        : [];
    return {
      path: typeof args?.path === 'string' ? args.path : '',
      editsCount: rawEdits.length,
      edits: rawEdits.slice(0, 6).map((item) => {
        const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
        return {
          search: typeof rec.search === 'string' ? truncatePreview(rec.search, 120) : '',
          replace: typeof rec.replace === 'string' ? truncatePreview(rec.replace, 120) : '',
        };
      }),
    };
  }
  const preview: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (key === 'content' && typeof value === 'string') {
      preview.content = truncatePreview(value, 180);
      preview.contentLength = value.length;
    } else if (key === 'replace' && typeof value === 'string') {
      preview.replace = truncatePreview(value, 180);
      preview.contentLength = value.length;
    } else if (key === 'search' && typeof value === 'string') {
      preview.search = truncatePreview(value, 180);
    } else if (typeof value === 'string') {
      preview[key] = truncatePreview(value, 240);
    } else if (
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      preview[key] = value;
    } else if (value !== undefined) {
      try {
        const serialized = JSON.stringify(value);
        preview[key] = serialized.length > 240 ? `${serialized.slice(0, 240)}…` : value;
      } catch {
        preview[key] = String(value);
      }
    }
  }
  return preview;
}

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
            ? `verify_build 通过（真实 tsc + vite build 校验零错误，耗时 ${realCheck.durationMs}ms）。`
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
          ? `verify_build 通过！入口文件：${result.entryFile}，耗时 ${result.durationMs}ms${formattedBlock}${warningsBlock}`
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
        const maxInspectCalls = 16;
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
            return {
              ok: true,
              toolName: call.name,
              toolSource,
              summary: `宿主机未检测到无头 Chrome，已跳过浏览器自检（${live.skipReason ?? 'skipped'}）`,
              llmOutput: JSON.stringify({ skipped: true, reason: live.skipReason }, null, 2),
              durationMs: live.durationMs,
            };
          }
          if (ctx.inspectPreviewState) {
            ctx.inspectPreviewState.passedSinceLastEdit = live.passed;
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
          const formatInspectShotCaption = (rawLabel: string): string => {
            const lower = rawLabel.trim().toLowerCase();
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

          const formatViewportSummary = (vp: typeof live.desktop) =>
            vp
              ? {
                  viewport: `${vp.width}x${vp.height}`,
                  url: vp.url,
                  rootHeight: vp.rootHeight,
                  isEmptyRoot: vp.isEmptyRoot,
                  canvasCount: vp.canvasCount,
                  ...(vp.canvases.length > 0 ? { canvases: vp.canvases } : {}),
                  overflowPx: vp.horizontalOverflowPx,
                  brokenImages: vp.brokenImages,
                  consoleErrors: vp.consoleErrors,
                  consoleWarnings: vp.consoleWarnings.slice(-8),
                  ...(effectiveMode === 'step' && vp.consoleLogs.length > 0
                    ? { consoleLogs: vp.consoleLogs.slice(-10) }
                    : {}),
                  networkErrors: vp.networkErrors,
                  interactiveRefs: vp.interactiveRefs.slice(0, 35),
                }
              : null;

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
          return {
            ok: true,
            toolName: call.name,
            toolSource,
            summary: `宿主机未检测到无头 Chrome，已跳过实时预览自检（${critic.skipReason ?? 'skipped'}）`,
            llmOutput: JSON.stringify(
              { skipped: true, reason: critic.skipReason ?? 'NO_BROWSER_AVAILABLE' },
              null,
              2,
            ),
            durationMs: critic.durationMs,
          };
        }

        if (ctx.inspectPreviewState) {
          ctx.inspectPreviewState.passedSinceLastEdit = critic.passed;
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
