---
slug: landing-narrative-blueprints
name: 整站叙事与分行业落地页蓝图
description: 涵盖 SaaS 发布页、本地实体消费、单页小工具与极简作品集的整页叙事顺序、信任背书与转化节奏参考手册
triggerHint: 构建品牌官网、SaaS 首页、定价发布页、咖啡/酒店/诊所等实体门户、活动单页或极简个人作品集时调用，按场景只选读 1 份 references/ 蓝图
stacks: [react-ts, react-js, vue-ts, html]
tags: [整站叙事, 落地页, 行业蓝图, 转化节奏]
defaultEnabled: false
---
# 整站叙事与分行业落地页蓝图

写代码前，先根据目标品类调用 `read_skill_resource` 仅选读 **1 份**最匹配的参考蓝图（不要一次读全部）：

- `references/saas-launch.md`：SaaS、AI 工具、开发者平台与 B2B 产品发布页（对标 Saaspo / Linear / Vercel 叙事节奏）。
- `references/local-business.md`：咖啡馆、精品酒店、餐厅、口腔/美学诊所与线下生活方式品牌（对标 Websitevice 行业视觉策略）。
- `references/one-page-tool.md`：单页微工具、活动报名页、黑客松或新品倒计时（对标 One Page Love 一页闭环）。
- `references/minimal-portfolio.md`：工作室官网、设计师/建筑师作品集与编辑部杂志站（对标 Minimal Gallery / Godly 双端对照）。

## 跨品类通用叙事守则

1. **三秒价值锚点**：首屏必须在一屏高度内完整交代「做什么 + 谁用 + 核心视觉锚点 + 主操作入口」，严禁纯文字大段铺满首屏。
2. **节奏交替**：相邻区块切换信息密度与布局骨架（例如全宽 Hero -> 紧凑品牌墙 Marquee -> 不对称 Bento 特性网格 -> 交互演示区 -> 社会证明 -> 定价/预约 -> 收束 CTA 与高质感页脚），杜绝连续三屏都是相同的三列卡片。
3. **克制动效点缀**：优先复用 `@/components/motion/*` 中的 MIT 动效原语（如 `Marquee`、`MagicCard`、`BorderBeam`、`BentoGrid`、`BlurFade`、`TextEffect`、`NumberTicker`）以及 `@number-flow/react`，整页精选 2~3 处焦点动效，保持高帧率与阅读专注度。
4. **双端对照检查**：宽屏展示横向对比与多列 Bento，移动端（390px）自动折叠为清晰的纵向阅读流，避免窄屏挤出横向滚动条。
