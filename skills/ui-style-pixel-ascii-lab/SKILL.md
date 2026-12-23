---
slug: ui-style-pixel-ascii-lab
name: 像素与 ASCII 实验工坊（Pixel & ASCII Lab）
description: 融合精密点阵纹理、ASCII 字符装饰、复古终端进度条与趣味道具微交互的实验风格，适合开发者工具、独立游戏、AI 实验室与极客作品集
triggerHint: 用户要求像素风、ASCII 艺术、复古终端、电子工坊或 Designeer 式趣味微交互风格时调用
stacks: [react-ts, react-js, vue-ts, html]
tags: [视觉风格, 像素风, ASCII, 微交互]
defaultEnabled: false
---
# 像素与 ASCII 实验工坊规范（Pixel & ASCII Lab）

## 色彩与表面令牌
- 支持两套高对比主题：
  - **复古荧光暗色实验室**：深炭黑底 `#0C0D10` + 面板 `#14161B` + 亮白正文 `#F4F4F5` + 荧光酸绿 `#A3E635` 或琥珀橙 `#F59E0B` 强调色。
  - **点阵纸感浅色工坊**：冷白纸底 `#F7F7F4` + 细点阵背景（复用 `@/components/motion/dot-pattern`）+ 炭黑字 `#121316` + 钴蓝 `#2563EB` / 像素红 `#EF4444` 点缀。
- 线条与装饰：1px 虚线/实线网格边界、四角定位准星符号（`+`、`┌`、`┐`、`└`、`┘`）与紧凑状态栏标签（`[READY]`、`[SYS::OK]`、`01 / 04`）。

## 排版与趣味微交互
- 字体组合：标题与界面参数优先 `font-mono` 搭配 `font-display`，所有状态值、百分比与计数严格使用 `tabular-nums`。
- 招牌微交互元素：
  - **分段像素进度条**：用等宽方块格（`[██████░░░░] 60%` 或独立小方格动画）替代平庸圆滑条。
  - **趣味按钮状态机**：如“加入清单 / 执行任务”按钮点击后经历短促加载格、文字切换与完成微闪反馈（可配合 `NumberTicker` 或 `@number-flow/react` 更新计数）。
  - **ASCII 装饰区块**：用 `<pre className="font-mono text-[11px] leading-tight select-none" aria-hidden="true">` 适度点缀首屏或空状态，保证可读性与响应式不溢出。
