---
slug: section-craft-patterns
name: 导航栏与页脚局部精修工艺
description: 专门针对最容易显廉价的导航栏（悬浮胶囊/Mega Menu/移动抽屉）与页脚（巨型字标/多列订阅/状态栏）提供高质感实现模式
triggerHint: 精修网页顶部导航栏、Mega Menu、底部页脚或执行“只改头部/底部”局部美化任务时调用，按需阅读对应的 references/ 专项文档
stacks: [react-ts, react-js, vue-ts, html]
tags: [导航栏, 页脚, MegaMenu, 局部精修]
defaultEnabled: false
---
# 导航栏与页脚局部精修工艺

当整页视觉风格已定，或需要把头部/底部从“粗糙默认条”升级到高质感成品时，按需调用 `read_skill_resource` 选读对应文档：

- `references/navbar-patterns.md`：悬浮毛玻璃胶囊导航、带场景预览卡的 Mega Menu 与移动端抽屉交互规范（对标 Navbar Gallery）。
- `references/footer-patterns.md`：巨型品牌字标页脚、多列分层订阅页脚与高信息密度状态页脚（对标 Footer Design）。

## 通用细节铁律

1. 导航项不超过 5~6 个，当前激活态使用共享滑块（可复用 `@/components/motion/animated-background`）或清晰文字对比度变化，禁止难看的粗下划线跳动。
2. 移动端（`< 768px`）导航必须自动折叠为抽屉（`Sheet` / `Drawer`），严禁把 6 个链接硬塞成两行换行或挤出屏幕右侧。
3. 页脚绝不只放一行 `© 2026`，必须与全站表面阶梯、字体系统和品牌性格首尾呼应。
