---
slug: dashboard-recharts
name: 数据看板与 Recharts 专业图表规范
description: 沉淀高质感数据看板信息架构、Recharts 零塌陷离线用法、筛选联动与配色层次
triggerHint: 创建数据看板、分析仪表盘、监控大盘、财务报表或带统计图表界面时调用
stacks: [react-ts, react-js]
tags: [看板, Recharts, 数据可视化]
defaultEnabled: true
---
# 数据看板与 Recharts 专业图表规范

1. **清晰的三层信息架构**：
   - **顶栏控制区**：明确页面主题、时间维度切换（如 `近 7 天 / 近 30 天 / 本季度`）、搜索或分类筛选器；所有筛选器必须真实联动下方 KPI 数值、图表曲线与明细表。
   - **KPI 指标带**：响应式网格（`grid-cols-1 sm:grid-cols-2 xl:grid-cols-4`），每卡聚焦「指标名 + 大号 `tabular-nums` 核心值 + 环比微标 + 迷你趋势提示」，用表面阶梯和留白而非厚重线框区分卡片，禁用 Emoji 充当指标图标（统一用 `lucide-react`）。
   - **主可视化 + 可操作明细**：主趋势区与占比分析区采用 `2:1` 或均衡栅格，每个 Flex/Grid 图表列容器必须加上 `min-w-0` 防止 Recharts 宽度溢出；下方配可筛选、可排序、可查看行详情抽屉的数据明细。
2. **Recharts 离线零报错与防塌陷守则**：
   - 仅从 `recharts` 导入标准组件：`ResponsiveContainer`, `AreaChart`, `Area`, `BarChart`, `Bar`, `LineChart`, `Line`, `PieChart`, `Pie`, `Cell`, `XAxis`, `YAxis`, `CartesianGrid`, `Tooltip`, `Legend`。
   - `ResponsiveContainer` 外部父容器**必须拥有明确固定高度**（例如 `<div className="h-72 w-full min-w-0"><ResponsiveContainer width="100%" height="100%">...</ResponsiveContainer></div>`），或直接为 `ResponsiveContainer` 传入数值高度（如 `height={280}`），严禁父级无高度导致图表塌陷为 0。
   - 自定义 `Tooltip` 卡片需与页面当前深/浅表面主题匹配（圆角、微阴影、高对比文字与 `tabular-nums`），网格线保持克制低透明（`strokeDasharray="3 3"`、`strokeOpacity={0.16}`），隐藏杂乱坐标轴刻度线（`tickLine={false}`、`axisLine={false}`）。
3. **图表配色纪律**：
   - 单张图表聚焦 2~3 个与页面主色调协调的数据色；面积图配合从主色 `0.28` 到 `0.02` 的平滑线性渐变填充提升通透感，数据序列避免高饱和荧光撞色。
