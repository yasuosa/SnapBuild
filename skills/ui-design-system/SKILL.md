---
slug: ui-design-system
name: 通用高质感 UI 视觉工艺基础
description: 提供跨领域的排版层次、留白节奏、表面对比与交互完整性基础，与各类风格包零冲突
triggerHint: 构建前端界面、产品官网、工作台或视觉重构时按需调用（若同时启用 ui-style-* 风格包，以风格包色板与排版令牌为准）
stacks: [react-ts, react-js, vue-ts, html]
tags: [视觉工艺, 排版层次, 语义令牌, Tailwind]
defaultEnabled: true
---
# 通用高质感 UI 视觉工艺规范

> **优先级原则**：若本轮同时加载了任意 `ui-style-*` 风格包，该风格包的色板、字体与表面规范优先生效；若工作区已存在 `DESIGN.md` 且用户未要求切换视觉风格，请先读取并严格遵循其中的设计令牌。

## 1. 设计宪法先行（`plan_design_system` → `DESIGN.md`）
- 新建项目或重大视觉改版动笔写 UI 代码前，**先调用 `plan_design_system`** 确立项目设计宪法并生成 `DESIGN.md`：
  - 锁定明确的美学定位（例如温润杂志社论风、克制仪器工作台、建筑纸墨档案），拒绝泛泛而谈的“现代简洁风”；
  - 写实 7 个核心语义色值（`background` / `surface` / `foreground` / `muted_foreground` / `primary` / `accent` / `border`）、字体组合、表面层级策略、3~7 个交替节奏的页面区块规划与 1~2 处标志性视觉或交互细节；
  - 落盘后第一时间将令牌同步写入 `src/index.css`（`:root` 与 `@theme inline`），后续所有页面与组件均基于语义变量（如 `bg-background`、`bg-card`、`text-foreground`、`text-muted-foreground`、`bg-primary`、`border-border`）展开，避免硬编码散落色值：
```css
:root {
  --background: #faf9f6;
  --card: #f2f0eb;
  --foreground: #18181b;
  --muted-foreground: #52525b;
  --primary: #1c1917;
  --accent: #b45309;
  --border: #e4e2dc;
}
```

## 2. 离线精品字体配对表（已预挂载 `/sandbox/fonts/fonts.css`，100% 离线零阻塞）
预览与公开分享环境均已内置以下本地字体，直接选用对应 Tailwind 字体工具类即可生效，**严禁依赖未加载的外部字体链接导致中文退化为系统默认宋体或生硬黑体**：

| 适用业务品类 | 标题 / 展示字体 | 正文字体 | 数字 / 代码 / 指标 |
| --- | --- | --- | --- |
| 编辑 / 建筑 / 奢侈品 / 咖啡餐饮 / 生活美学 | `"Instrument Serif"` / `"Playfair Display"` + `"Noto Serif SC"`（`font-serif`） | `"Plus Jakarta Sans"` + `"Noto Sans SC"`（`font-sans`） | `"JetBrains Mono"`（`font-mono tabular-nums`） |
| SaaS / AI / 科技产品 / 开发者工具 / 数据工作台 | `"Space Grotesk"` + `"Noto Sans SC"`（`font-display`） | `"Plus Jakarta Sans"` + `"Noto Sans SC"`（`font-sans`） | `"JetBrains Mono"`（`font-mono tabular-nums`） |

- **排版比例与阅读韵律**：
  - 主展示标题与正文拉开清晰字号层级（Hero 展示字号通常 `>= 2.5×` 正文字号），标题收紧字距与行高（`tracking-tight leading-[1.08] text-balance`）；
  - 中文正文保持 `leading-relaxed` 与舒适行宽（长文控制在 `60~72ch`），眉标/标签采用小号大写与适度字距（`text-xs tracking-[0.14em] uppercase`）；
  - 价格、百分比、倒计时、KPI 与表格数值统一加 `tabular-nums`，防止动态更新抖动。

## 3. 60-30-10 色彩秩序与表面海拔
- **色彩配比**：主背景占 60%、次级表面与呼吸留白占 30%、高识别度强调色严格收敛在 10%（仅用于主行动按钮、当前激活态与关键焦点）。
- **可读性红线**：正文与背景严格满足 WCAG AA 对比度（`>= 4.5:1`，大号标题 `>= 3:1`），次级说明文字不可淡到难以辨认。
- **明暗主题表面阶梯**：
  - 浅色模式优先使用带微弱色温的纸白/石膏灰阶（如 `#FAF9F6` → `#F2F0EB` → `#FFFFFF`），以底色微差与充足留白分层，减少生硬粗边框；
  - 深色模式采用低饱和炭黑/石板灰阶（如 `#0B0D11` → `#13161D` → `#1B1F29`）区分海拔层级，绝不用纯黑 `#000000` 配高饱和荧光色刺眼撞色。

## 4. 反 AI 味硬禁令（Anti-Slop Rules）
1. **禁用紫蓝霓虹套路**：未经用户明确要求，严禁堆砌紫蓝霓虹渐变光斑、背景彩色模糊圆球或“黑底 + 霓虹紫发光边框”模板化视觉。
2. **禁止卡片网格套娃**：严禁全页反复堆砌完全相同的 `rounded-xl border` 三列等宽卡片网格；相邻区块必须通过构图与表面切换制造视觉节奏（例如全出血主视觉 → 裸排版宣言带 → 非对称 Bento 拼贴 → 左右图文分栏 → 紧凑指标条 → 极简页脚）。
3. **禁止容器样式千篇一律**：严禁把所有区块与元素都套上同一种圆角和 `1px` 边框；混合运用无边框裸排、低对比色块底、单边细分割线与焦点主容器，让视觉重心一目了然。
4. **禁止 Emoji 充当功能图标**：导航、按钮、状态标签与特性列表一律使用 `lucide-react` 矢量图标并保持统一 `strokeWidth`（如 `1.75`），避免 Emoji 破坏专业质感。
5. **禁止手绘复杂 SVG 冒充真实照片或地图**：真实人物、食物、建筑、产品照片必须使用用户素材、`generate_image` / `search_stock_image` / `fetch_media_asset` 获取真实图片并配合固定宽高比与 `object-cover`；地理地图优先选用专业地图库而非手绘多边形。
6. **禁止占位符与死按钮**：严禁出现 Lorem Ipsum、敷衍假文案（如“特性一/产品A”）或点击无反应的空壳控件；所有导航、筛选、搜索、弹窗、抽屉与表单必须具备真实交互状态、校验反馈与贴合品类的可信初始数据。

## 5. 优先组合预装组件与克制动效
- **直接组合预装 shadcn/ui 原语**：React 工作区已直接预装 `src/lib/utils.ts` 与 12 个核心 `@/components/ui/*` 组件（`button`、`card`、`badge`、`input`、`tabs`、`dialog`、`select`、`slider`、`switch`、`separator`、`sheet`、`tooltip`），另有 14 个扩展原语（`accordion`、`avatar`、`checkbox`、`command`、`drawer`、`dropdown-menu`、`label`、`popover`、`progress`、`scroll-area`、`skeleton`、`sonner`、`table`、`textarea`）直引即用。
  - 构建弹窗、侧抽屉、下拉菜单、选项卡、滑块、开关、提示浮层与数据表格时，必须优先组合复用上述原语并用语义类名定制，拒绝手写简陋原生控件或内联 `style` 堆砌。
- **克制使用焦点动效**：每个页面最多精选 1~3 个 `@/components/motion/*` 组件（如 `blur-fade`、`text-effect`、`number-ticker`、`bento-grid`、`border-beam`、`magic-card`、`marquee`、`shimmer-button`、`tilt`）强化首屏入场或关键指标反馈，严禁堆满持续闪烁或过度弹跳的干扰动效。

## 6. 首屏构图、页面节奏与多端响应
- **首屏一眼见重心（1280×800）**：顶部导航克制清爽（一般 3~6 个入口 + 1 个主行动按钮），首屏必须在第一视窗内完整呈现核心价值主张、主操作入口与关键视觉锚点（真实主图、核心产品交互界面或数据主画布），杜绝巨大空白占位或把核心内容推到首屏以下。
- **交替纵深节奏**：
  - 官网与落地页：交替编排深浅表面带、非对称 60/40 或 7/5 分栏、编辑式大留白引语与紧凑数据条，保持呼吸感与段落边界清晰；
  - 工作台与仪表盘：顶部或左侧建立稳定信息架构，核心主画布/数据表占据视觉主导，辅助筛选与详情采用 `Sheet`、`Tabs` 或可折叠侧栏收束，避免多排等权小卡片割裂视线。
- **响应式不溢出**：移动端（`390×844`）与平板端（`768×1024`）自动切换为单列或两列流式排布，导航折叠至 `Sheet`/`Drawer`，表格外层包 `overflow-x-auto`，确保零横向滚动条溢出与文字挤压换行错位。

## 7. 交付前视觉与交互验收清单
1. **令牌一致**：页面实际生效的颜色与字体与 `DESIGN.md`（或已加载的 `ui-style-*` 风格包）保持一致，已真实加载预装离线字体而非回退默认字体。
2. **整页均衡**：不只雕琢首屏，通过 `inspect_preview` 同步检视桌面端首屏、中段、页脚以及平板/移动端截图，确认中下部区块同样层次分明、无卡片套娃与断层空白。
3. **媒体完好**：所有图片明确宽高比（`aspect-*`）与 `object-cover`，零破图、零拉伸变形、零未替换占位符。
4. **交互闭环**：点击主要按钮、筛选、切换、弹窗、表单与路由状态均产生真实反馈，控制台与网络请求零报错。


