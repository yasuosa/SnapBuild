# 导航栏与 Mega Menu 精修模式（Navbar Gallery 范式）

## 模式 A：悬浮毛玻璃胶囊导航（适合 AI / SaaS / 现代品牌）
- 布局：`sticky top-4 z-50 mx-auto max-w-5xl rounded-full border border-border/60 bg-background/75 px-4 py-2 backdrop-blur-xl shadow-sm`。
- 激活态指示器：用 `@/components/motion/animated-background` 的 `enableHover` 或受控切换，在导航项之间形成丝滑的圆角高亮胶囊滑块。
- 右侧动作组：最多 1 个幽灵次按钮 + 1 个高对比主 CTA 按钮，保持高度 `h-8`~`h-9` 紧凑精致。

## 模式 B：带双栏预览卡片的 Mega Menu（适合多产品线 / 复杂平台）
- 触发器：点击或悬停「产品 / 解决方案」展开宽面板（`w-[540px]`~`w-[680px]`），内部采用 60/40 分栏。
- 左栏：3~4 个核心功能条目，每个包含 `lucide-react` 图标徽章 + 简短标题 + 1 行场景说明。
- 右栏：特色推荐卡（如“最新版本亮点”或“客户案例”），配柔和背景表面与直达链接。
- 键盘与关闭：支持 `Escape` 与点击外部关闭（可直接组合 `Popover` 或受控面板）。

## 模式 C：移动端响应式抽屉
- 在 `md:hidden` 断点仅保留 Brand Logo + 主 CTA（可选）+ 菜单按钮，点击滑出 `@/components/ui/sheet`，触控目标高度不小于 `44px`。
