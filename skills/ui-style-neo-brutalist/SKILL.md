---
slug: ui-style-neo-brutalist
name: 新粗野主义风格（Neo-Brutalist）
description: 高对比明快底色、2px~3px 纯黑实线轮廓、硬偏移实心投影与厚重展示排版，适合先锋工具、潮玩电商、黑客松与独立创意站点
triggerHint: 用户明确要求粗野主义、新粗野风、高对比撞色、漫画/海报硬边阴影或反常规设计风格时调用
stacks: [react-ts, react-js, vue-ts, html]
tags: [视觉风格, 粗野主义, 硬阴影, 高对比]
defaultEnabled: false
---
# 新粗野主义风格规范（Neo-Brutalist）

## 色彩与表面令牌
- 主底色：暖米白 `#FFFDF7` 或浅灰白 `#F5F3EE`，区块背景用高辨识度明快撞色块做节奏分割（明黄 `#FFE500`、电光蓝 `#3B82F6`、珊瑚红 `#FF5C5C`、薄荷绿 `#34D399`），确保所有文字与底色保持 `>= 7:1` 锐利对比。
- 轮廓与阴影：统一使用纯黑 `#111111` 的 `border-2`（主卡片/按钮）与硬偏移实心投影 `shadow-[4px_4px_0_0_#111111]` / `shadow-[6px_6px_0_0_#111111]`，**严禁**模糊柔光阴影或毛玻璃。
- 圆角：克制直角或微圆角（`rounded-none` 至 `rounded-md`），保持工业海报般的硬朗切割感。

## 排版与动效质感
- 展示标题：`font-display font-black tracking-tight uppercase`（中文配粗体黑体），数字和标签用 `font-mono font-bold tabular-nums`。
- 物理按压交互：按钮和可点卡片悬停或点击时做精准位移压缩（`hover:-translate-x-0.5 hover:-translate-y-0.5 hover:shadow-[6px_6px_0_0_#111111] active:translate-x-[3px] active:translate-y-[3px] active:shadow-none`）。
- 信息克制：用粗线表格、复古编号贴纸（`NO.01`）和双色横滚标语（`Marquee`）营造视觉冲击，绝不堆砌杂乱小字。
