---
slug: interactive-3d-and-canvas
name: WebGL、3D 与 Canvas 交互工程实践
description: 通用 3D/WebGL、地理可视化、节点画布与实时 Canvas 应用的渲染可靠性、性能、交互与资源管理规范
triggerHint: 构建 3D 场景、WebGL 可视化、实时 Canvas 动画、物理模拟或图形交互工作台时按需加载
stacks: [react-ts, react-js, vue-ts, html]
tags: [3D, WebGL, Three.js, Canvas, 图形工程]
defaultEnabled: true
---
# WebGL、3D 与 Canvas 交互工程规范

1. **真实图形引擎优先**：按场景自由选用最合适的开源库（如 `three`、`@react-three/fiber`、`d3`、`echarts`、`@xyflow/react`、`leaflet`、`matter-js`、`pixi.js`、`tone` 或原生 WebGL / Canvas2D），勿用静态图片或简单 CSS 动画假冒实时 3D 或物理交互。
2. **渲染器健壮性与生命周期清理**：
   - 限制设备像素比 `Math.min(window.devicePixelRatio || 1, 2)`，使用 `ResizeObserver` 监听容器尺寸实时同步画布宽高与相机纵横比。
   - 组件卸载时必须取消 `requestAnimationFrame`，并完整释放 `Geometry`、`Material`、`Texture`、`OrbitControls` 与 `WebGLRenderer`，避免上下文泄漏。
   - 检测 WebGL 不可用情况并提供清晰降级提示，同时尊重 `prefers-reduced-motion`。
3. **材质、光照与真实资源**：
   - 根据实际主题准备真实贴图、模型或程序化着色器，优先通过公开资源拉取或生成并妥善处理异步加载态与色彩空间（`THREE.SRGBColorSpace`、`ACESFilmicToneMapping`）。
   - 确保主光源从合理正面角度照亮主体，避免背光全黑、穿模、裁切或硬边伪影。
4. **舞台构图与三端悬浮控制层**：
   - 图形/3D 主体占满主视口并留足呼吸感，控制面板采用轻量悬浮层与统一响应式容器（如 `flex-col md:flex-row`），确保桌面、平板、手机端控件与标题互不遮挡、无多余滚动条。
5. **实机验证**：完成后在真实浏览器中检查三视口画面、控制台报错、资源加载与关键拖拽/控件交互。
