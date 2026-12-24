# SnapBuild

> 对话式 AI 代码生成与在线实时预览工作台：用自然语言描述想法，实时生成可交互的界面与应用。

- 🌐 线上体验：[https://snapbuild.rpy99.top](https://snapbuild.rpy99.top)
- 🏷️ 当前版本：**v0.25.0**
- 📜 版本开发记录：[CHANGELOG.md](./CHANGELOG.md)

SnapBuild 全面对标 v0.dev，并融合 Claude Code / Codex 等 Agent 的交互范式。选择目标技术栈与视觉风格后，用一句话（或语音、截图、草图、整个文件夹）描述需求，AI Agent 会通过结构化设计规划、多步工具调用、真实图片素材生成与服务端视觉自审产出多文件工程，在浏览器离线隔离沙箱中实时渲染；随后支持 Figma 级设计直调、Theme Studio 全局换肤、L2 全栈后端一键联调、GitHub 一键建仓推送、Docker 部署包导出与公开作品广场分享。

![SnapBuild 首页](./docs/screenshots/home-landing.png)

## 目录

- [功能模块](#功能模块)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [快速启动](#快速启动)
- [部署说明](#部署说明)
- [更新日志](#更新日志)

## 功能模块

### 1. 对话生成与多轮修改

- **三种执行模式**：输入框提供「规划 / 构建 / 快速」三段切换。
  - **规划**：只读分析项目并输出结构化执行计划卡片，确认后再开始改码；
  - **构建**：Agent 多步调用工具探索项目、增量改码并进行构建预检与自愈；
  - **快速**：单轮流式直出，延迟最低。
- **反问澄清**：在规划 / 构建模式下遇到高歧义需求时，Agent 会弹出内联选项卡片（1~3 题，支持单选 / 多选、推荐标记、「其他」自定义填写与跳过），也可以直接在输入框补充回复。
- **任务清单与上下文引用**：复杂构建会在输入框上方显示可折叠的任务清单条并实时更新进度；输入 `@` 可精确引用项目文件。
- **多轮迭代与任意节点撤回回溯**：生成后可继续用自然语言提出修改，每轮都会形成版本快照；任意历史用户消息支持一键「撤回」（移除该条及后续对话并回溯代码至发送前状态，原提问自动回填输入框方便微调重发），任意历史助手或保存节点支持「回溯到此」，同时重置滚动上下文摘要防止已撤回记忆泄漏，且不影响已发布的公开分享快照。
- **长对话压缩**：对话超过 10 轮或上下文占比超过 75% 时自动滚动摘要压缩，也支持手动一键压缩；输入框会显示当前上下文占用。
- **首版 3 套风格 Demo 预选卡片**：新会话首版自动根据当前业务需求先生成 3 套差异化视觉方向 Demo 卡片（同源离线 WOFF2 字体与精确色板毫秒级渲染），支持放大预览、卡片内实时切换亮/暗底色与微调主强调色、一键跳过或勾选「记住跳过」，选定后自动预置 `src/index.css` 语义令牌并以强视觉契约直接进入正式构建。
- **视觉风格选择器**：输入框左下角内置 `VisualStylePicker`，支持一键切换精选 `ui-style-*` 视觉风格包（含编辑报刊、暗色工作室、暖感生活、新粗野风、像素 ASCII 工坊等）或交由 AI 自动匹配。
- **精选场景模板**：首页提供数据看板、协作看板、定价落地页、全栈应用、番茄钟、作品集等模板，一键选择技术栈并启动生成。

![工作台：对话 + 实时预览](./docs/screenshots/workbench-chat-preview.png)

### 2. 实时预览沙箱、设计直调与双层运行态

- **L1 浏览器隔离沙箱、同源动态 NPM-to-ESM 按需装包与内置组件生态**：基于 `esbuild-wasm` 在浏览器内编译，预览运行在不含 `allow-same-origin` 的隔离 iframe 中，内置内存级 `localStorage` / `sessionStorage` 安全垫片与浏览器风格导航栏（上一步 / 下一步 / 刷新 / 可编辑路径地址栏与历史步数指示）。除了零延迟内置 **26 个标准 `shadcn/ui` 组件**（`@/components/ui/*`）、**14 个开源 MIT 动效组件**（`@/components/motion/*`）以及 `three`、`echarts`、`d3`、`leaflet` 毫秒级预打包专业引擎外，全新支持**自托管同源动态 NPM-to-ESM 按需装包打包与磁盘持久化缓存（`/api/public/pkg/*`）**，可直接 `import` 任意浏览器兼容 npm 包、子路径、样式与 JSON 数据（如 `three/examples/jsm/controls/OrbitControls`、`@xyflow/react`、`@xyflow/react/dist/style.css`、`d3-geo`、`topojson-client`、`world-atlas/countries-110m.json`、`matter-js`、`tone`、`mermaid`、`katex`、`cobe`、`gsap` 等），自动共享唯一 React 19 / Three.js 单例、默认使用国内镜像并回退 npmjs、`--ignore-scripts` 隔离安装且严守同源 CSP 与 Node 服务端包安全拦截，并在 ZIP / GitHub 导出时自动写入准确 `package.json` 依赖版本。
- **离线精选字体与 NASA 公共领域行星贴图底座**：内置 5 组拉丁 WOFF2 字体（Plus Jakarta Sans、Space Grotesk、Instrument Serif、Playfair Display、JetBrains Mono）与 202 片按 `unicode-range` 懒加载的离线中文字体（Noto Sans SC / Noto Serif SC）；同时随包内置 6 张高分 NASA 公共领域离线贴图（`/sandbox/textures/earth-day.jpg`、`earth-night.jpg`、`earth-clouds.png`、`earth-water.png`、`earth-topology.png`、`moon.jpg`），预览与 Render Critic 同源免 CORS 秒级加载，ZIP / GitHub 导出时自动物化至 `public/textures/`；通用场景还可通过 `fetch_media_asset` 工具安全拉取任意公开 HTTPS 图片/PBR 贴图落盘为同源 `/__snap_asset__/...`。
- **Figma 级设计直调、Theme Studio 与一键精修**：预览顶栏支持切换「精修」「AI 点选（`Alt+I`）」「设计直调」与「主题」面板。点击「精修」可对当前版本发起一次商用成品级视觉与交互精修（自动补齐真实摄影图、修复排版对比度、丰富预置数据与克制动效）；设计直调支持 60fps 实时调节字号、色彩、间距与双击内联改文案，并通过 `path:line:col` AST 写回源码草稿；Theme Studio 支持一键切换全局主题预设、主色、圆角与字体，直接同步至 `:root` / `.dark` CSS 变量。
- **L2 全栈后端实时运行态**：针对 Node TS（Hono）/ Python（FastAPI）/ Go（Gin）全栈项目，支持一键拉起真实后端服务（优先 Docker 容器隔离，回退本机受控回环子进程，闲置 15 分钟自动回收），通过 128 位临时能力令牌安全反代接入预览沙箱，并提供实时终端日志与 HTTP API 请求追踪抽屉。
- **视觉健康巡检与首渲自愈**：沙箱内置 `visual_health` 巡检与底部 Console 抽屉，自动捕获白屏、破图、横向溢出与运行时异常并支持受控自愈。
- **一键发布、GitHub 推送与 Docker 部署包**：支持导出完整 ZIP（自动递归物化工程引用到的内置 UI/动效组件源码，并补齐 Vite 脚手架、`.dockerignore`、多阶段 `Dockerfile` 与全栈 `docker-compose.yml`）；支持在「发布」弹窗中通过 GitHub Git Data API 一键建仓原子推送代码（Token 仅单次内存使用，绝不落库）。

![Vue 3 应用实时预览](./docs/screenshots/workbench-vue-app.png)

### 3. 代码查看、编辑、Diff 与版本快照

- **代码视图**：文件树 + 叠层语法高亮编辑器，支持新建、重命名、删除文件；编辑草稿会在 400ms 防抖后热更新预览，保存时触发编译预检并记录变更摘要。
- **变更 Diff**：对比当前版本与上一版本（可切换对比基线）的逐文件差异，并支持单文件回退。
- **版本快照与回退**：每次生成或保存都会形成版本快照，可在顶栏版本下拉或对话中的版本卡片中切换查看，并一键恢复到任意历史版本；版本文件采用内容寻址去重存储，降低多版本占用。
- **流式代码直播**：Agent 写入或修改文件时，对话轨迹会实时显示工具调用步骤、文件路径、行数进度与源码。

| 代码视图 | 变更 Diff |
| --- | --- |
| ![代码视图](./docs/screenshots/code-viewer.png) | ![变更 Diff](./docs/screenshots/code-diff.png) |

![版本时间轴](./docs/screenshots/version-history.png)

### 4. 多模型协同与自带 Key

- **多协议模型渠道与一键启停**：支持 OpenAI 兼容接口（`/chat/completions`）、Anthropic A 格式（`/v1/messages`）与 Google Gemini 原生格式，可接入多个自定义平台模型渠道，后台支持随时对任意内置或自定义渠道一键「停用 / 重新启用」（停用后对 C 端隐藏并自动回退调度，完整保留密钥与配置）。
- **思考 / 执行 / 视觉角色分工**：管理员可为「思考 / 规划模型」「执行 / 写码模型」「视觉 / 多模态理解模型」分别指派渠道。规划模式走思考模型，快速模式走执行模型；构建模式可开启**双阶段接力**：先由思考模型输出架构简报，再交给执行模型写码与自愈，支持跨协议组合。
- **C 端轻量一键选模型**：点击输入框内的模型胶囊直接展开紧凑浮层，仅展示已启用且就绪的模型，单击即可切换当前会话模型；「个人 Key (BYOK)」与「高级分工」收拢为底部次级入口，避免普通用户首次点选即面对复杂表单。
- **个人自带 Key（BYOK）**：登录用户可配置个人加密 API Key（仅保留标准协议项，不泄露后台自定义平台渠道），使用个人 Key 时不扣减站点额度；自定义地址会进行 SSRF 校验。

![模型与密钥设置](./docs/screenshots/model-settings-dialog.png)

### 5. 语音输入与多模态附件

- **语音输入**：输入框提供点击起停的语音输入按钮。后台配置了语音识别服务时，通过服务端代理调用 OpenAI 兼容的转写接口（如硅基流动 SenseVoice、OpenAI Whisper、Groq 等）；未配置时自动降级为浏览器原生语音识别。识别结果插入到光标处，可修改后再发送。
- **独立语音服务配置**：语音识别（ASR / STT）在后台拥有独立的加密配置区，不与对话模型混在一起，并支持真实端点测活。
- **图片 / 文件 / 文件夹上传**：支持 `Ctrl+V` 粘贴截图、拖拽文件或整个文件夹（自动忽略 `node_modules/`、`.git/`、`dist/` 等目录），以及按钮批量选择；图片会经过格式校验，并通过签名素材路径在预览、分享与导出中正常显示。
- **AI 视觉媒体素材引擎**：后台可独立配置 AI 生图（OpenAI Images 兼容接口）与真实图库检索（Unsplash / Pexels）；Agent 可调用 `generate_image` 与 `search_stock_image` 工具自动获取、校验并持久化真实图片为 `/__snap_asset__/...`，未配置时平滑回退离线占位图 `/placeholder.svg`，杜绝外链破图与裸 Emoji 充当大图。
- **视觉组合桥接**：可为不支持看图的纯文本模型组合一个「视觉 / 多模态理解模型」。上传图片时先由视觉模型解析布局、配色与组件，再把解析结果交给下游模型构建。

### 6. Agent 工具调用、视觉自审（Render Critic）与 Fast Apply

- **多步工具调用、实时浏览器自检（`inspect_preview`）与 Fast Apply**：Agent 在内存虚拟工作区中调用读取、搜索、写入、增量修改（`patch_file`、`multi_patch_file`、`replace_lines`）、删除文件、构建校验、加载 Skill、生图/搜图/下载公开贴图（`fetch_media_asset`）以及**主动真机浏览器三视口交互自检（`inspect_preview`）**等内置工具，可在交付前直接驱动无头 Chrome（SwiftShader WebGL）验证桌面/平板/手机渲染、点击按钮、拖动滑块与拖拽 3D 画布并获取像素级视觉修补反馈。
- **品类成品蓝图、通用专业引擎路由与自动技能挂载**：无论单模型、双模型还是报错自动修复（Auto-Heal），均自动回溯会话核心意图并匹配 **12 大领域蓝图**（含 6 大专业引擎蓝图：3D WebGL 空间与数字地球、交互地理地图、K 线金融可视化终端、节点编排与知识图谱、2D 物理粒子画布、Web Audio 音频合成器，以及 6 大商业站点/工具蓝图）；专业引擎场景首轮自动挂载 `interactive-3d-and-canvas` 技能并切换全视口沉浸主舞台与悬浮 HUD 构图，消费/内容视觉场景自动并行预生成 2~3 张高清真实摄影图（强制 45 秒预拉图硬超时保护，且杜绝仅落盘样式壳触发异常）。
- **编译预检与服务端三视口真机视觉交互自审（Render Critic · 支持 SwiftShader WebGL）**：服务端原生 `esbuild` 在 `verify_build` 阶段同步预热动态 npm 依赖缓存并执行 **10 项静态成品与技术真实性门禁**；通过后在启用 SwiftShader 软渲染 WebGL 的无头 Chrome 中执行桌面（1440×900）、平板（768×1024）与移动（390×844）三视口渲染 + 控制台错误/WebGL 警告/原生滚动条检测 + 自动交互冒烟测试（点击按钮、调节滑块、拖拽画布）+ `axe-core` WCAG 审计，多模态视觉模型按 v0.dev 7 条铁律一票否决红线打分（严拒 3D 简陋色块、背光黑球、生硬蓝环与移动端遮挡），发现硬伤自动触发最多 2 轮静默定向修补。
- **实时轨迹**：对话中展示 Agent 的思考过程、工具调用步骤、校验结果、耗时与 Token 用量，并可展开查看。
- **人工审批**：Skill 脚本与 MCP 工具的执行可按策略弹出内联审批卡片，由用户确认后执行。
- **断线续传与后台续跑**：生成过程通过 SSE 推送；网络波动或刷新页面后会自动从断点续传进度。
- **自动续跑与断点续做**：长任务达到单步上限但仍有未完成内容时，会在步数与耗时硬帽内自动接力续跑；遇到反复出现的同类错误会先换策略，再次出现则自动止损。任务中断时会保存结构化断点，可一键从断点继续。

### 7. Skill 技能包、MCP 与插件市场

- **Skill 技能包**：内置通用视觉工艺、整站叙事分行业蓝图（`landing-narrative-blueprints`）、导航栏与页脚局部精修工艺（`section-craft-patterns`）、无障碍与响应式打磨、数据看板、全栈接口契约、Vue 3 组合式规范，以及新粗野风、像素 ASCII 工坊等 `ui-style-*` 视觉风格包；支持上传 `.zip` 技能包与按需读取 `references/` 分册，单次最多挂载 3 个 Skill。
- **MCP 连接器**：基于官方 MCP SDK 支持 Streamable HTTP、SSE 与受控 STDIO 连接，市场内置 Context7 文档检索与 Magic UI 官方组件库（`@magicuidesign/mcp`）等预设配方，内置命名空间隔离、SSRF 防护与审批策略。登录用户也可以添加个人的远程 MCP。
- **插件与能力市场**：统一浏览 AI 模型、MCP 连接器、Skill 技能、工具插件与场景模板，支持内置市场与远程 JSON Registry；第三方代码插件需显式确认并校验 SHA-256，运行在受限子进程中。

| Skill 挂载选择 | 插件与能力市场 |
| --- | --- |
| ![Skill 挂载选择](./docs/screenshots/skill-picker.png) | ![插件与能力市场](./docs/screenshots/plugin-marketplace.png) |

### 8. 分享链接与作品广场

- **发布公开预览**：在工作台点击「分享」，可设置标题、简介、是否允许查看源码、是否允许复刻、访问密码与有效期，生成 `/s/:slug` 公开链接；更新版本后可同步分享内容而不更换短链，并带有社交分享元信息。
- **一键复刻**：访客可以在分享页查看作品、切换桌面 / 平板 / 手机视口、查看源码（若允许），并一键复刻到自己的工作台继续修改。
- **作品广场 `/explore`**：发布分享时可选择投稿到作品广场，经管理员审核后公开展示；广场支持分类、技术栈筛选、搜索、精选 / 热门 / 最新排序、点赞、快速预览与复刻。

| 发布公开预览 | 公开分享页 |
| --- | --- |
| ![发布公开预览](./docs/screenshots/share-dialog.png) | ![公开分享页](./docs/screenshots/share-page.png) |

![作品广场](./docs/screenshots/explore-plaza.png)

### 9. 账号体系与个人中心

- **登录与注册**：支持邮箱 / 用户名 + 密码登录、邮箱验证码注册与找回密码，以及 GitHub / Google OAuth 2.0 登录。
- **开放门户与延迟登录**：开启强制登录时，访客仍可浏览首页、选择模板；在开始生成或复刻时再弹出登录窗口，登录后自动继续。管理员也可以按需开放游客试玩次数。
- **额度与限流**：普通用户按站点默认的每日次数 / Token 额度使用，管理员可为单个用户设置额度，并按用户与 IP 限流。
- **个人中心 `/profile`**：编辑头像、昵称与简介，补发邮箱验证，修改密码，查看并下线其他登录设备，绑定或解绑 GitHub / Google，以及认领此前的匿名作品。

![登录弹窗](./docs/screenshots/login-dialog.png)

### 10. 管理后台

独立的 `/admin` 管理后台，按「运营与治理 / AI 与能力配置 / 运维与审计」分组：

- **运营概览**：用户、会话、生成成功率、Token 与缓存、分享、扩展能力、近 7 日趋势与存储占用。
- **分享审核**：审核公开分享与作品广场投稿，可在隔离沙箱中预览。
- **用户管理**：搜索用户、封禁 / 解封、强制下线、调整角色与额度。
- **模型与 API**：管理平台托管模型与自定义渠道、模型角色分工、视觉组合、独立语音识别服务与 BYOK 策略。
- **能力与扩展**：管理全站公共 Skill、MCP 连接器、插件市场与 Worker 健康。
- **运行与审计**：回放生成运行轨迹，查看操作审计日志。
- **站点与备份**：站点公告、登录与注册开关、SMTP 与 OAuth 配置、Agent 步数与限流等热生效配置，以及 SQLite 在线热备份与下载。

| 运营概览 | 模型与 API |
| --- | --- |
| ![管理后台运营概览](./docs/screenshots/admin-overview.png) | ![管理后台模型与 API](./docs/screenshots/admin-models.png) |

![管理后台能力与扩展：Skill 技能库](./docs/screenshots/admin-extensions-skills.png)

### 11. 移动端 H5 适配

- 全站使用 `100dvh` 视口高度与刘海安全区适配，移动端输入框字号避免 iOS 自动缩放。
- 工作台在手机上通过底部「对话 / 预览与代码」切换栏在对话与画布之间切换，草稿与预览在后台保持。
- 顶栏、会话抽屉以及版本、分享、技术栈、Skill / MCP 等浮层均适配窄屏；代码、Diff、分享页、作品广场与管理后台在移动端使用按需滑出的文件树。

| 移动端首页 | 移动端对话 | 移动端预览 |
| --- | --- | --- |
| ![移动端首页](./docs/screenshots/mobile-landing.png) | ![移动端工作台对话](./docs/screenshots/mobile-workbench-chat.png) | ![移动端工作台预览](./docs/screenshots/mobile-workbench-preview.png) |

### 12. 部署与运维

- 生产环境为单进程服务：后端同时托管前端静态资源与 API，数据保存在 SQLite 中。
- 内置定时 SQLite 热备份与过期数据清理；静态资源支持 `ETag` / 304。
- 提供多阶段 `Dockerfile`、`docker-compose.yml`，以及关闭 SSE 缓冲的 Caddy / Nginx 反向代理示例。

## 技术栈

| 层次 | 技术 |
| --- | --- |
| 前端 | React 19、TypeScript、Vite 6、Tailwind CSS 4、Zustand、lucide-react |
| 预览沙箱 | esbuild-wasm、@tailwindcss/browser、React 19 / Vue 3、26 个内置 shadcn/ui、14 个 MIT 动效组件（Magic UI / Motion Primitives / Cult UI）、framer-motion、@number-flow/react、@formkit/auto-animate、Recharts、懒加载 ECharts / D3 / Three.js / Leaflet、离线拉丁 + 分片中文字体 |
| 后端 | Node.js 24+、Hono、Node 内置 `node:sqlite`、Zod、原生 esbuild 预检、无头 Chrome + `axe-core` Render Critic、L2 全栈运行时管理器（Docker / 本机回环进程）、GitHub Git Data API 导出 |
| Agent 与扩展 | 多协议 LLM 接入（OpenAI 兼容 / Anthropic / Gemini）、MCP SDK、Skill 技能包、插件 Worker |
| 账号与通知 | scrypt 密码哈希、邮箱验证码（nodemailer SMTP）、GitHub / Google OAuth 2.0 |
| 部署 | Docker / Docker Compose、Caddy / Nginx 反向代理 |

## 项目结构

```text
SnapBuild/
├── apps/
│   ├── web/               # 前端工作台（React + Vite）：对话、预览、代码、广场、分享、个人中心、管理后台
│   ├── server/            # 后端服务（Hono）：Agent 编排、模型接入、会话与版本、分享、账号、管理接口
│   └── sandbox-runtime/   # 预览沙箱底座：esbuild-wasm 与离线依赖打包
├── packages/
│   ├── shared/            # 前后端共享类型、白名单清单与 Vue SFC 解析等公共逻辑
│   └── sandbox-ui-kit/    # 内置 26 个 shadcn/ui 与 14 个开源 MIT 动效组件源码（共享单 React 实例与导出自动物化）
├── evals/
│   └── ui-benchmark/      # 12 组跨领域无头 Chrome 视觉与可访问性自动基准测试套件
├── skills/                # 内置 Skill 技能包（含整站蓝图、局部精修与风格包）
├── plugins/               # 插件市场数据与模型提供方插件示例
├── deploy/                # Caddy / Nginx 反向代理示例配置
├── scripts/               # 启动与沙箱构建脚本
├── Dockerfile
├── docker-compose.yml
├── CHANGELOG.md           # 版本开发记录
└── README.md
```

## 快速启动

环境要求：Node.js 24+、npm 10+。

```bash
# 1. 安装全部工作区依赖
npm install

# 2. 开发模式启动（后端 127.0.0.1:3001 + 前端 127.0.0.1:5173，首次自动构建离线沙箱底座）
npm run dev

# 3. 生产单进程构建与启动（访问 http://127.0.0.1:3001）
npm run build
npm run start

# 4. Docker 一键生产部署（持久化 ./data，可选 --profile proxy 启动 Caddy 自动 HTTPS）
docker compose up -d --build
# docker compose --profile proxy up -d --build
```

## 部署说明

反向代理参考配置见 [deploy/Caddyfile.example](./deploy/Caddyfile.example) 与 [deploy/nginx.conf.example](./deploy/nginx.conf.example)（已关闭 SSE 缓冲以保证实时流式传输）。

可选环境变量见 [.env.example](./.env.example)，本地配置请写入 `.env.local`（已被 `.gitignore` 排除，切勿提交真实 API Key）。

## 更新日志

各版本的详细开发记录见 [CHANGELOG.md](./CHANGELOG.md)。

> 截图说明：首页、移动端首页、作品广场与公开分享页截取自线上 [snapbuild.rpy99.top](https://snapbuild.rpy99.top)；工作台、代码、模型设置、分享弹窗、登录弹窗与管理后台等需要登录或管理员权限的页面，截取自本地启动的同一版本（v0.11.2），使用内置演示模式生成的示例作品，因此模型名称显示为「snap-demo-v1 / 内置演示模式」。
