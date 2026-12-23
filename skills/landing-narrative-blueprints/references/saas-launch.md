# SaaS 与开发者产品发布页蓝图（Saaspo / Linear 范式）

## 推荐整页区块叙事顺序

1. **悬浮顶栏（Navbar）**：品牌字标 + 3~5 个一级入口（支持 Mega Menu 预览卡）+ 次要登录 + 主 CTA。
2. **首屏聚焦（Hero + Live Showcase）**：
   - 顶部紧凑发布徽标（如版本更新胶囊）+ 收紧字距的大标题（`font-display tracking-tight`）+ 2 行量化价值副标题 + 双按钮（主 CTA 可用 `ShimmerButton` 或高对比 `Button`）。
   - 下方紧跟**可真实交互的产品界面缩略演示**（带 `BorderBeam` 边框微光与真实可切换 Tab/数据预览），避免空洞抽象球体占位。
3. **社会证明带（Logo Marquee）**：用 `@/components/motion/marquee` 实现低饱和度合作客户/技术栈无缝滚动带，带左右渐变遮罩与悬停暂停。
4. **核心能力 Bento 矩阵**：用 `@/components/motion/bento-grid` 或 `@/components/motion/magic-card` 构筑 3~5 块大小错落的卡片，每块内嵌微型可视化图、代码片段或真实交互切换。
5. **指标对比 / 性能实证**：用 `NumberTicker` 或 `@number-flow/react` 展示 3~4 个量化指标（`tabular-nums`），配合简洁对比表。
6. **定价与 FAQ**：提供「月付 / 年付省 20%」平滑切换（`@number-flow/react` 动态滚数字），3 档清晰对比，中间推荐档给克制高亮边框，下方配 `Accordion` FAQ。
7. **收束转化卡 + 多列页脚**：底部全宽收束 CTA 卡片衔接高质感多列页脚。
