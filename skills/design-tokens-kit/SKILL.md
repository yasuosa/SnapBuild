---
slug: design-tokens-kit
name: 设计令牌与无障碍色板工具包
description: 包含可执行色板生成脚本与对比度参考文档，帮助 Agent 产出高对比度专业色系与 CSS 变量
triggerHint: 需要定制品牌配色、生成深浅双主题 Design Tokens 或验证 WCAG 文字对比度时调用
stacks: [react-ts, react-js, vue-ts, html]
tags: [Design Tokens, 配色脚本, 无障碍]
defaultEnabled: true
---
# 设计令牌与无障碍色板技能包

本技能包附带参考文档与可执行脚本，Agent 可按需调用：

1. **查阅对比度准则**：调用 `read_skill_resource(slug: "design-tokens-kit", path: "references/contrast-guide.md")` 获取 WCAG AA/AAA 对比度下限与中性色层级建议。
2. **运行色板生成脚本**：调用 `run_skill_script(slug: "design-tokens-kit", script: "scripts/generate-palette.mjs", args: ["--brand", "#3B82F6", "--mode", "dark"])` 快速计算精准的 50~950 色阶、语义变量与高对比前景色（执行脚本前需等待用户审批确认）。
3. **落盘规范**：将生成的语义变量写入独立样式或配置模块，严禁在页面中硬编码低对比灰字或杂乱渐变色。
