---
slug: dashboard-recharts
name: SaaS 数据看板与 Recharts 图表
description: 沉淀高颜值数据大盘骨架、Recharts 离线安全用法、筛选联动与响应式布局
triggerHint: 创建数据看板、分析仪表盘、监控大盘、财务报表或带统计图表界面时调用
stacks: [react-ts, react-js]
tags: [看板, Recharts, 数据可视化]
defaultEnabled: true
---
# SaaS 数据看板与 Recharts 规范

1. **大盘经典三层信息架构**：
   - **顶栏**：标题、时间范围切换（如 `近 7 天 / 近 30 天 / 本季度`）、搜索或维度筛选器，所有筛选必须真实联动下方 KPI 与图表数据。
   - **KPI 指标带**：4 列响应式网格（`grid-cols-1 sm:grid-cols-2 xl:grid-cols-4`），每卡含指标名、大号 `tabular-nums` 核心数值、环比涨跌微标（绿涨/红跌）及一句话辅助说明。
   - **主可视化 + 明细表**：上方 2:1 栅格放置主趋势折线/面积图与占比柱状/环形图；下方配可搜索、可按状态筛选的数据明细列表与行详情抽屉。
2. **Recharts 离线零报错守则**：
   - 只从 `recharts` 导入标准组件：`ResponsiveContainer`, `AreaChart`, `Area`, `BarChart`, `Bar`, `LineChart`, `Line`, `PieChart`, `Pie`, `Cell`, `XAxis`, `YAxis`, `CartesianGrid`, `Tooltip`。
   - `ResponsiveContainer` 外部父容器**必须拥有明确固定高度**（例如 `className="h-72 w-full"`），防止高度塌陷为 0 导致图表不可见。
   - 自定义 `Tooltip` 内容与网格线颜色需与深/亮主题一致，使用微弱虚线网格（`strokeDasharray="3 3"`、`strokeOpacity={0.18}`）。
3. **图表配色约束**：
   - 同图最多使用 2 到 3 个协调色系，禁用刺眼高饱和纯色；折线/面积图配合平滑单色渐变填充提升质感。
