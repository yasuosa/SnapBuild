---
slug: vue3-composition
name: Vue 3 + Vite 单文件组件工程实践
description: 标准 Vue 3 Composition API、TypeScript 与 .vue 单文件组件（SFC）开发规范
triggerHint: 当目标前端栈为 vue-ts（Vue 3 + TypeScript）时按需加载
stacks: [vue-ts]
tags: [Vue 3, Composition API, SFC, TypeScript]
defaultEnabled: true
---
# Vue 3 + TypeScript 工程规范

1. **标准 `.vue` 单文件组件（SFC）**：
   - 工作区已内置真实 Vite + `@vitejs/plugin-vue` + Tailwind CSS v4，推荐使用标准 `<script setup lang="ts">`、`<template>` 与 `<style scoped>` 拆分 `src/App.vue` 及业务子组件。
   - 完整支持 `defineProps<...>()`, `defineEmits<...>()`, `defineModel()`, `ref`, `computed`, `watch` 与生命周期钩子。
2. **完整 Vue 生态按需安装**：
   - 可按需通过 `run_command` 安装任意 Vue 3 兼容库（如 `lucide-vue-next`、`pinia`、`@vueuse/core`、`echarts`、`three` 等）。
3. **资源清理与响应式健壮性**：
   - 定时器、事件监听与图形实例须在 `onUnmounted` 中清理；复杂列表使用稳定 `:key`。
