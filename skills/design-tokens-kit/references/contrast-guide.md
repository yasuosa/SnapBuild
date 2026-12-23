# WCAG 对比度与跨风格表面层级速查

- **正文文字（14px~16px）**：与背景对比度不低于 `4.5:1`（推荐 `>= 7:1`）。
- **大标题与关键图标**：对比度不低于 `3.0:1`。
- **深色主题表面阶梯示例**：Canvas `#09090B` -> Surface `#111113` -> Elevated `#18181B` -> Subtle `#222226`，优先靠明度阶梯与微妙高光边区分层级，避免生硬线框堆砌。
- **亮色 / 暖色主题表面阶梯示例**：
  - 冷静亮色：Canvas `#F8FAFC` -> Surface `#FFFFFF` -> Subtle `#F1F5F9` -> Ink `#0F172A` / `#475569`。
  - 暖调纸感 / 生活方式：Canvas `#FAF7F2` -> Surface `#FFFFFF` -> Tinted `#F3ECE2` -> Ink `#1F1A17` / `#6B5E55`。
- **语义令牌复用**：沙箱已预置 `:root` / `.dark` 语义令牌（`bg-background`、`text-foreground`、`bg-card`、`bg-muted`、`text-muted-foreground`、`border-border`、`bg-primary`），可在 `src/index.css` 覆写变量实现全站一键换肤。
- **状态色克制用法**：成功、警告、危险色优先用于状态圆点、徽章、趋势微标与低饱和提示条，保证前景色与底色均满足对比度要求。
