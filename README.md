# SnapBuild

SnapBuild 是对标 v0.dev 并融合 Claude Code / Codex Agent Harness 交互范式的对话式代码生成与在线实时预览工作台，支持多目标语言栈生成、离线隔离沙箱实时渲染、多步工具调用与编译自愈、Skill 脚本包上传与审批执行、MCP 工具连接、插件化功能市场以及公开链接分享复刻。

## 核心能力（M1 ~ M4.4 + H5 适配 + Agent 反问澄清 + 多模型协同、视觉组合与独立语音服务）

- **独立语音识别服务配置与多模态视觉组合桥接（`v0.11.0`）**：将语音识别服务（ASR / STT）彻底从对话模型列表中独立为专属加密配置区（`GET/PUT /api/audio/config`、`POST /api/audio/test`，支持硅基流动 `SenseVoiceSmall` / OpenAI `Whisper` / Groq / 自定义网关快捷预设、AES-256-GCM 独立密钥落盘、非管理员严格脱敏与 0.1 秒内存 WAV 真实端点测活），不再污染对话模型列表；全协议对话模型（OpenAI / Anthropic A格式 / Gemini，含内置与自定义）新增显式「支持多模态（视觉看图）」勾选开关（`supportsVision`），未勾选的纯文本模型跳过直传原图避免 400 往返，并可在后台及 C 端会话弹窗中组合指定「视觉 / 多模态理解模型」：当用户上传图片且下游为纯文本模型时，自动先由视觉组合模型提炼高保真布局、配色与组件解析报告（覆盖 `agent` / `plan` / `fast` 全模式并兼容思考+执行三阶段接力），干净移交下游模型构建且保留 `/__snap_asset__/...` 资源引用，轨迹与输入区全程清晰可视化提示。

- **多模型角色分工指派（思考 / 执行）与双引擎语音输入（`v0.10.0`）**：后台「模型与 API」（`/admin/models`）顶部新增模型角色指派卡片，支持将全站已配置的多协议渠道分别指派给**思考/规划模型**、**执行/写码模型**与**语音转写模型**（零表结构迁移，槽位留空或删除渠道自动安全回落）；`规划`模式自动走思考模型、`快速`模式走执行模型，`构建`模式支持**跨协议双阶段接力**（先由思考模型独立输出结构化架构简报并实时展示思考过程，再干净注入执行模型上下文完成写码与预检自愈，兼容 OpenAI 思考 + Claude A格式执行并保护提示词缓存，连续构建卡壳时自动触发 1 次思考模型架构会诊）；对话轨迹实时呈现阶段交接分隔条并持久化回放；C 端顶栏模型弹窗开放会话级思考/执行分工覆盖（开启个人 BYOK 时严格限定个人渠道隔离配额与 SSRF 校验）；首页与工作台输入区（含反问回复态）均接入**点击起停语音输入**，优先通过纯内存不落盘的 `POST /api/audio/transcribe` 代理调用 OpenAI 兼容转写接口（如 `SenseVoiceSmall` / `Whisper`，含 10 次/分钟限流、10MB 与 60 秒上限及 iOS Safari `audio/mp4` 兼容），后台未配置时自动降级浏览器原生 `Web Speech API`，识别文本插入输入框光标处供修改确认。

- **多自定义平台模型渠道与多协议格式（`v0.9.1`）**：后台「模型与 API」（`/admin/models`）支持自由新增、编辑与删除多个自定义平台模型与 API 配置，每个渠道独立选择协议格式（**OpenAI 格式 `/chat/completions`**、**Anthropic A格式 / Claude `/v1/messages`**、**Google Gemini 原生格式**），支持保存前直测连接、热切换协议格式与一键设为全站默认，所有密钥加密落盘、非管理员严格脱敏并全量记录脱敏审计日志。

- **Claude Code 风格 Agent 反问澄清、1A/1B 后台超时策略与后台模型能力中心（`v0.9.0`）**：新增 `ask_user_question` 内联反问澄清交互（支持 1~3 题单选/多选、推荐标记、「其他」自定义填写、跳过与输入框直接补充回复），仅在 Plan/Build 高歧义场景克制启用，自动扣除用户思考耗时不挤占执行时限，支持同轮写工具冲突隔离与刷新断线由 `ActiveRunSnapshot` 还原；管理后台 `/admin/settings` 支持热配置反问等待时长与超时策略（`1A` 自动按推荐继续 / `1B` 暂停保留持久待答卡片并在用户回来提交时免扣次续跑且防重放）；管理后台升级为 7 项分组导航，新增「模型与 API」（`/admin/models`）统一托管平台内置模型接口与加密密钥，并将原监控页升级为「能力与扩展」（`/admin/extensions`）融合管理全站公共 Skill、MCP、插件市场与 Worker 健康，同时为四组全局写接口补齐 `401/403` 精准分流与脱敏审计日志；通过 SQLite Migration 10 为 `skills` 与 `mcp_servers` 引入多租户 `owner_id` 隔离，C 端模型弹窗纯净化为「个人 BYOK + 平台托管只读概览 + 管理员后台直达」，同时完整保留登录用户在 C 端上传管理私有 `.zip` Skill 与公网远程 HTTP/SSE MCP 的能力（个人 MCP 禁 `stdio` 并强制 SSRF 防护，个人 Skill 脚本执行默认受后台 `allowUserSkillScripts` 开关控制）。

- **全产品 H5 移动端深度适配（`v0.8.0`）**：全站视图统一迁移至 `100dvh` 视口高度与 `viewport-fit=cover` 刘海安全区适配，并配置移动端表单 `16px` 未分层规则防止 iOS Safari 聚焦自动缩放；重构工作台为单实例挂载架构，移动端底部新增「对话 / 预览与代码」切换栏并保持草稿与沙箱 iframe 后台保活，支持点击文件卡片与版本快照自动切至画布；顶栏、历史侧边抽屉与所有浮层（版本、分享、技术栈、账户菜单、Skill/MCP 选择器）全面适配 375px / 390px 窄屏且不越界；代码查看器、Diff 对比、公开分享 `/s/:slug`、作品广场 `/explore` 与管理后台 `/admin` 源码查看均升级为移动端按需滑出文件树抽屉，触屏操作按钮默认可见，移动端沙箱预览全宽直出并支持收起分享页推广胶囊，同时完整保留桌面端可拖拽双栏工作台布局。

- **架构模块化重构、内容寻址去重存储与前端高频流式隔离（M4.4）**：将 Vue 3 SFC 编译逻辑统一收归 `@snapbuild/shared/vueSfc.ts`（前后端共用词法级模板与 `<script setup>` 解析器）；新增 SQLite Migration 9（`file_blobs` 内容哈希去重表 + 分批平滑回填 + 定时孤儿 Blob 垃圾回收）大幅降低多轮版本快照存储膨胀；零破坏将 `repositories.ts` 拆分为 9 个无环领域仓储模块、将 `generationService.ts` 拆分为提示词/进度追踪/快速流降级三层辅助模块；前端剥离独立高频 `useStreamStore`、`runStreamProcessor` 与 `workspaceHelpers`，按消息作用域隔离流式订阅、采用 `subscribe + rAF` 零重渲染自动滚底并拆分预览浮层胶囊；运维加固含 SQLite 备份流式下载（支持 `HEAD` 与 `nosniff`）、首包前会话级取消兜底（`POST /api/sessions/:id/active-run/cancel`）以及封禁/踢人同步中止在途生成任务。

- **Agent 长任务有界自动续跑、恶性打转熔断与结构化断点续做（M4.3）**：Agent 达到单阶段步数上限且仍有未完成任务或编译报错时，在满足正向进展、剩余平台 Token 额度复检、总步数硬帽与总耗时硬帽前提下，自动在同一任务流内接力续跑收尾（仅计 1 次日运行次数，保留 Prompt Cache 前缀，游客试跑强制禁自动续跑）；内置事中节奏纠偏（防前期过度探索、阶段收尾预警）与恶性打转熔断（同编译错误指纹连出或连续零进展先换策略提醒，二次命中即自动止损并保留诊断提示）；无论触顶、止损、额度耗尽还是续跑期手动点击「暂停并保存」，均无损落盘阶段快照并持久化受限 `<= 16KB` 服务端结构化断点（`checkpoint_json`），通过差异化阶段交付卡支持 `POST /api/sessions/:id/runs/:runId/continue` 一键从断点无缝接力（深度上限 5 层防无限递归）；`/admin` 新增自动续跑次数、总步数硬帽与总耗时硬帽三项热配置旋钮，轨迹与运行列表同步展示终止原因与续跑次数；预览栏视觉点选按钮补充明确「点选」文字标识。

- **画布视觉点选修改（`Alt+I`）、高亮草稿编辑器与 Console 自愈（M4.2）**：工作台编译期通过 `jsxDev` 与标签扫描自动注入源码定位 `data-snap-loc`（分享页、广场与后台严格关闭），点选元素即挂入锚点芯片并支持悬停反向闪烁；代码视图升级为叠层语法高亮编辑器（文件增删改、400ms 防抖内存草稿热预览、保存触发编译预检并自动写入 `system` 变更摘要）、Diff 任意基线切换与行内单文件撤回；预览底部新增可折叠 Console 抽屉与首渲 3 秒内崩溃 1 次受控自愈；离线沙箱扩容打包 `framer-motion`、`date-fns`、`zod`，ZIP 导出自动补齐含 `@/` 别名与 Vue 运行时模板编译器的可运行 Vite 脚手架。
- **Claude Code 风格 Plan 规划模式、单实例任务条与长对话压缩（M4.2）**：输入区升级 `规划 / 构建 / 快速` 三段模式，规划态硬隔离只读工具链并通过 `submit_plan` 输出紧凑执行计划卡供一键批准构建；复杂构建通过 `update_task_list` 驱动输入框上方单实例可折叠任务清单条并归档入轨迹；支持 `@文件` 联想精确引用，长对话超 10 轮或上下文占比超 75% 自动执行滚动摘要压缩并支持手动一键压缩。
- **公开作品广场 `/explore` 与投稿审核飞轮（M4.2）**：新增独立懒加载 `/explore` 广场（7 类分类计数、技术栈筛选、防抖搜索、精选/热门/最新排序、防刷原子点赞、页内严格隔离沙箱快速预览抽屉与延迟登录一键复刻）；创作者发布分享可选择投稿到广场（密码保护作品自动拦截），后台 `/admin` 支持待审核投稿一键上架或驳回。
- **多租户权限收口、用户额度账本与个人加密 BYOK（M4.1）**：全站托管模型、全局 MCP/Skill 与第三方代码插件写操作严格收归管理员；普通用户按站内默认日次数/日 Token 额度运行，同时支持配置个人加密自带 Key（BYOK，含自定义地址 SSRF 拦截）免扣站点额度；后台支持单用户额度覆盖与按用户 + IP 双维滑窗限流。
- **开放门户与延迟登录转化（M4.1）**：开启强制登录时，未登录访客仍可无门槛浏览工作台首屏、选栈试用模板与预览精选公开作品；点击「开始生成」或「一键复刻」时暂存草稿至 `sessionStorage` 弹出登录窗，登录后自动续跑，并支持后台按需放开受控游客试跑次数。
- **Prompt Caching 降本提速、只读工具并发与 SSE 断线续传（M4.1）**：确定性静态系统提示词前缀 + 三厂商（Claude `cache_control`、OpenAI 兼容 `cached_tokens`、Gemini `cachedContentTokenCount`）缓存命中统计 + `read_file` 24KB 限幅 + 只读工具 `Promise.all` 并行执行；引入后台 `ActiveRunRegistry` 环形事件缓冲，网络波动或页面刷新自动按 `afterSeq` 断点续流不丢进度，并提供显式取消与单轮耗时/缓存命中徽标。
- **自动化运维与一键生产部署套件（M4.1）**：内置定时 SQLite `VACUUM INTO` 自动热备份（与手动备份隔离裁剪）及过期会话/孤儿附件定时清理，静态资源改为异步流式输出配 `ETag`/304；仓库自带多阶段 `Dockerfile`、`docker-compose.yml` 与关闭 SSE 缓冲的 `deploy/Caddyfile.example`、`deploy/nginx.conf.example`。
- **C 端用户账号体系、邮箱验证、找回密码与 OAuth 2.0**：默认开启工作台强制登录（`/s/:slug` 公开分享阅览与 `/admin` 管理后台独立免登录），支持邮箱/用户名 + `scrypt` 密码登录、6 位域分离邮箱验证码注册与找回密码（重置密码全量吊销旧设备会话）、以及标准 GitHub / Google OAuth 2.0（含 Google PKCE `S256`、`sb_oauth_state` 防重放与安全同邮箱关联）；内置 `nodemailer` 真实 SMTP 与本机直连 `local_preview` 安全降级模式。
- **个人中心资料页（`/profile`）与无损资产认领**：支持上传位图头像（魔数校验严禁 SVG，受控读取附 `nosniff` 与 `sandbox` CSP）、昵称/用户名/简介编辑、未验邮箱补发验证、修改或首设本地密码、多端活跃设备查看与踢出、GitHub/Google 绑定与末路防锁死解绑，以及自动迁移当前浏览器匿名会话/分享/附件与受控认领 M1 遗留未归属作品。
- **实时流式工具调用与逐文件代码直播**：Agent 并行调用 `write_file`、`patch_file`、`load_skill` 等工具时实时增量解析并推送路径、行数进度与逐行源码直播，彻底消除多文件生成轮次的静默等待盲区。
- **多模态图片、整个文件夹与批量附件上传**：首页与对话输入框均支持 `Ctrl+V` 粘贴截图、拖拽文件或整个目录（自动忽略 `node_modules/`、`.git/`、`dist/` 等无关目录）以及按钮批量选取；服务端强制图片魔数校验（PNG/JPEG/GIF/WebP，严禁 SVG）、受控图片读取与归属隔离，并通过 128 位 `HMAC` 签名虚拟素材路径（`/__snap_asset__/...`）打通隔离预览沙箱、公开分享与离线 ZIP 导出；原生对接 OpenAI 兼容 / Claude / Gemini 视觉接口（非视觉模型遇 400 自动剥离降级并短期缓存），支持同会话跨轮次附件挂载、目录清单读取与一键导入工作区。
- **Agent Harness 多步工具调用与自愈**：内存虚拟工作区配合 12 个内置工具（`list_files`、`read_file`、`search_files`、`write_file`、`patch_file`、`delete_file`、`verify_build`、`load_skill`、`read_skill_resource`、`run_skill_script`、`read_attachment`、`import_attachment`），服务端原生 `esbuild` 毫秒预检与自动修复；遇不支持 Function Calling 的模型自动降级快速流式模式。
- **Skill Bundle 2.0（含脚本与 `.zip` 上传）**：内置 6 个规范技能包（含带可执行脚本与参考文档的 `design-tokens-kit`），支持用户直接上传 `.zip` 技能压缩包、在线编辑自定义脚本与参考文件，并在执行脚本前通过对话流内联审批卡安全确认。
- **MCP 客户端连接器与统一人工审批流**：基于官方 `@modelcontextprotocol/sdk` 支持 `Streamable HTTP`、`SSE` 与受控 `STDIO` 连接器，内置命名空间防冲突、SSRF 与危险环境变量防护，按 `always` / `write_only` / `never` 策略触发内联审批确认卡（允许一次、本会话信任或拒绝并回喂理由）。
- **插件化功能市场（支持第三方 JS 代码插件）**：统一聚合 AI 模型、MCP 连接器、Skill 技能、工具插件与场景模板，支持内置离线市场与远程 JSON Registry；第三方 `.mjs` 代码插件安装/上传须经显式安全确认并校验 SHA-256，运行于独立受限 Node 子进程并通过最小白名单环境变量隔离。
- **独立 `/admin` 后台管理与运维控制台**：与主工作台彻底隔离并按需懒加载，内置 6 大运维模块：运营概览与 7 日趋势、分享审核与免密隔离沙箱预览、**C 端用户管理（分页搜索、封禁即时踢出并透传封禁提示、强制下线、角色调整）**、插件 Worker 重启与 MCP 一键测活、复用 `AgentTraceTimeline` 的运行轨迹回放与操作审计日志、热生效站点配置（全站公告栏、强制登录/开放注册/注册验码开关、SMTP 加密配置与一键测信、GitHub/Google OAuth 加密热配置、`allowPublicShares`、`allowStdioMcp`、`maxAgentSteps`、单 IP 生成限流）以及 SQLite `VACUUM INTO` 在线热备份与安全下载。
- **离线 `esbuild-wasm` 隔离预览沙箱与多语言栈**：前端支持 `React TS` / `React JS` / `Vue 3 TS` / `HTML`，后端支持 `Node TS (Hono)` / `Python (FastAPI)` / `Go (Gin)`；`esbuild.wasm`、`vendor.js` 与 `@tailwindcss/browser` 全量离线托管，严禁 `allow-same-origin`。
- **作品链接分享 `/s/:slug` 与一键复刻**：支持不可变快照发布、版本漂移一键同步不换短链、OpenGraph 社交元标签、密码锁与防爆破限流、源码裁剪控制、浏览/复刻统计与一键复刻到工作台。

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

反向代理参考配置见 [deploy/Caddyfile.example](./deploy/Caddyfile.example) 与 [deploy/nginx.conf.example](./deploy/nginx.conf.example)（已关闭 SSE 缓冲以保证实时流式传输）。

可选环境变量见 [.env.example](./.env.example)，本地配置请写入 `.env.local`（已被 `.gitignore` 排除，切勿提交真实 API Key）。
