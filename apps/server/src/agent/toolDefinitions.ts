import type {
  AgentToolSource,
  AskUserQuestionItem,
  AskUserQuestionOption,
} from '@snapbuild/shared';
import type { LLMToolDefinition } from '../llm/plugin.js';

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
    description:
      '读取工作区内指定文件的源码内容（单次上限 24KB，超限时按行边界截断），支持通过 start_line/end_line 分段读取',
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
    description:
      '对已有文件执行精确局部代码替换；search 必须在目标文件中唯一命中一次（支持安全行级缩进容错）',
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
    name: 'install_packages',
    description:
      '安全、高速地为当前工作区安装 npm 依赖包（优先推荐替代 `run_command("npm install ...")`）：自动校验包名、复用离线缓存与多源镜像，并自动同步更新 `package.json` 到工作区。',
    parameters: {
      type: 'object',
      properties: {
        packages: {
          type: 'array',
          items: { type: 'string' },
          description:
            '要安装的 npm 包名列表（1~20 项，支持可选版本范围），例如 ["three", "@types/three"] 或 ["echarts"]',
        },
        dev: {
          type: 'boolean',
          description: '是否安装为 devDependencies（默认 false）',
        },
        cwd_subdir: {
          type: 'string',
          description: '可选子目录（如 frontend 或 backend；留空默认当前前端根目录）',
        },
      },
      required: ['packages'],
      additionalProperties: false,
    },
  },
  {
    name: 'verify_build',
    description:
      '在真实工作区执行完整工具链构建预检（TypeScript `tsc --noEmit` + Vite 生产打包 + 可选后端语法校验），定位所有真实类型与构建错误',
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
    description:
      '读取指定已启用技能包内的参考文档或资源文件（位于 references/、assets/ 或 scripts/ 目录）',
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
    description:
      '在受限子进程中运行指定技能包 scripts/ 目录下的可执行脚本（需人工审批确认，超时 20 秒）',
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
          description:
            '附件名称或相对路径（对应提示词中列出的附件路径），例如 docs/spec.md、src/App.tsx 或 photo.jpg',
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
    name: 'plan_design_system',
    description:
      '新建项目或重大改版写 UI 代码前调用，确立项目视觉设计宪法（色板令牌、字体搭配、表面层级、区块节奏、预选组件与反 AI 味约束）并写入工作区 DESIGN.md，确保首版与多轮迭代审美统一。',
    parameters: {
      type: 'object',
      properties: {
        aesthetic_direction: {
          type: 'string',
          description:
            '简明美学定位（如“温润杂志社论风”、“克制深空仪器盘”、“京都纸墨建筑档案”）',
        },
        theme_mode: {
          type: 'string',
          enum: ['light', 'dark'],
          description: '页面明暗主题基调：light 或 dark',
        },
        palette: {
          type: 'object',
          description: '7 个核心语义色值（Hex 字符串，严格满足 60-30-10 与 WCAG AA 对比度）',
          properties: {
            background: { type: 'string', description: '主页面底色（Hex），如 #FAF9F6' },
            surface: { type: 'string', description: '次级表面/容器底色（Hex），如 #F2F0EB' },
            foreground: { type: 'string', description: '主正文与标题文字色（Hex），如 #18181B' },
            muted_foreground: {
              type: 'string',
              description: '辅助说明与元信息文字色（Hex），如 #52525B',
            },
            primary: { type: 'string', description: '主强调与核心行动色（Hex），如 #1C1917' },
            accent: { type: 'string', description: '次级高亮与焦点强调色（Hex），如 #B45309' },
            border: { type: 'string', description: '克制分割线与结构边界色（Hex），如 #E4E2DC' },
          },
          required: [
            'background',
            'surface',
            'foreground',
            'muted_foreground',
            'primary',
            'accent',
            'border',
          ],
          additionalProperties: false,
        },
        typography: {
          type: 'object',
          description:
            '优先选用工作区预挂载的本地离线字体（Plus Jakarta Sans / Space Grotesk / Instrument Serif / Playfair Display / JetBrains Mono / Noto Sans SC / Noto Serif SC）',
          properties: {
            display: {
              type: 'string',
              description: '标题与展示字体栈，如 "Instrument Serif", "Noto Serif SC", serif',
            },
            body: {
              type: 'string',
              description: '正文字体栈，如 "Plus Jakarta Sans", "Noto Sans SC", sans-serif',
            },
            mono: {
              type: 'string',
              description: '可选等宽数字/代码字体栈，默认 "JetBrains Mono", monospace',
            },
          },
          required: ['display', 'body'],
          additionalProperties: false,
        },
        surface_strategy: {
          type: 'string',
          description: '表面区分、海拔阶梯与圆角策略（明确避免全页统一 1px 描边套娃）',
        },
        section_rhythm: {
          type: 'array',
          items: { type: 'string' },
          description: '3~7 个交替节奏的页面区块规划（含构图形式与表面切换）',
        },
        ui_components: {
          type: 'array',
          items: { type: 'string' },
          description:
            '可选：拟组合复用的 @/components/ui/* 与 @/components/motion/* 组件名（如 button、tabs、sheet、blur-fade）',
        },
        signature_detail: {
          type: 'string',
          description: '1~2 处让页面令人记住的标志性视觉或交互细节',
        },
        anti_slop_rules: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：针对本品类的额外反 AI 味避坑禁令',
        },
      },
      required: [
        'aesthetic_direction',
        'theme_mode',
        'palette',
        'typography',
        'surface_strategy',
        'section_rhythm',
        'signature_detail',
      ],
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
          description:
            '检索关键词（推荐使用简洁英文摄影关键词以获得更高命中率，如 artisan coffee pour over）',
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
      '在当前会话的真实隔离工作区中执行 Shell 命令（如运行测试、构建脚本、检查数据库、用 `curl -sL <url> -o public/assets/...` 下载公开开源纹理/模型/数据集到工作区 `public/`、或测试后端接口；安装 npm 包请优先使用专用的 `install_packages` 工具）。所有文件变更都会持久化到工作区。',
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
                description: 'drag 终点 Y 坐标（可选）',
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
        description:
          '可选：本轮已查阅并将在构建阶段严格执行的技能参考文档路径（如 ui-style-editorial/references/warm.md）',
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
  stockSearchEnabled?: boolean;
  imageGenerationEnabled?: boolean;
}): LLMToolDefinition[] {
  const allowAsk = options?.allowAskUserQuestion !== false;
  const stockSearchEnabled = options?.stockSearchEnabled !== false;
  const imageGenerationEnabled = options?.imageGenerationEnabled !== false;
  const shellHint = options?.runCommandShellHint?.trim();
  return AGENT_TOOLS.filter((t) => {
    if (!allowAsk && t.name === 'ask_user_question') return false;
    if (!stockSearchEnabled && t.name === 'search_stock_image') return false;
    if (!imageGenerationEnabled && t.name === 'generate_image') return false;
    return true;
  }).map((t) => {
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

export function truncatePreview(text: string, maxLen: number): string {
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
  if (toolName === 'plan_design_system') {
    const direction =
      typeof args?.aesthetic_direction === 'string'
        ? args.aesthetic_direction
        : typeof args?.aestheticDirection === 'string'
          ? args.aestheticDirection
          : '';
    const themeMode =
      typeof args?.theme_mode === 'string'
        ? args.theme_mode
        : typeof args?.themeMode === 'string'
          ? args.themeMode
          : '';
    const sections = Array.isArray(args?.section_rhythm)
      ? args.section_rhythm
      : Array.isArray(args?.sectionRhythm)
        ? args.sectionRhythm
        : [];
    const components = Array.isArray(args?.ui_components)
      ? args.ui_components
      : Array.isArray(args?.uiComponents)
        ? args.uiComponents
        : [];
    const signature =
      typeof args?.signature_detail === 'string'
        ? args.signature_detail
        : typeof args?.signatureDetail === 'string'
          ? args.signatureDetail
          : '';
    return {
      aesthetic_direction: truncatePreview(direction, 120),
      theme_mode: themeMode,
      sectionCount: sections.length,
      ...(components.length > 0 ? { ui_components: components.slice(0, 12) } : {}),
      ...(signature ? { signature_detail: truncatePreview(signature, 140) } : {}),
    };
  }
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
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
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
