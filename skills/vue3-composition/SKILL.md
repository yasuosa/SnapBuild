---
slug: vue3-composition
name: Vue 3 离线运行时与模板规范
description: 保障 Vue 3 + TypeScript 代码在离线浏览器运行时 100% 一次编译渲染通过
triggerHint: 当目标前端栈为 vue-ts（Vue 3 + TypeScript）时自动或手动调用
stacks: [vue-ts]
tags: [Vue 3, Composition API, TypeScript]
defaultEnabled: true
---
# Vue 3 + TypeScript 离线运行时规范

1. **入口与组件写法**：
   - 主入口固定输出 `src/App.ts`（全栈模式为 `frontend/src/App.ts`），使用 `defineComponent` + `setup()` + 模板字符串 `template: \`...\``，并默认导出组件。
   - 仅从 `vue` 导入标准 API：`defineComponent`, `ref`, `reactive`, `computed`, `watch`, `onMounted`, `onUnmounted`。
2. **严禁破坏离线编译的写法**：
   - 不要导入未在白名单中的 Vue 第三方图标或 UI 库（如 `element-plus`、`@heroicons/vue`、`lucide-vue-next`）；图标请直接使用轻量内联 `<svg>`（保持 `w-4 h-4` 与 `stroke="currentColor"`）。
   - 不要依赖 Vite 专属宏（`defineProps`、`defineEmits` 宏在普通 `.ts` 中不可用）；拆分多文件子组件时同样使用 `defineComponent` 并在父组件 `components: { ChildCard }` 注册。
3. **响应式状态与交互完整性**：
   - 所有交互表单、筛选、排序、计时器、弹窗开关均通过 `ref` / `computed` 驱动；使用定时器时务必在 `onUnmounted` 中清理避免内存泄漏。
   - 善用 Tailwind CSS 实用类构建高质感卡片、网格与过渡动画。
