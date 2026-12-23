---
slug: interactive-3d-and-canvas
name: 3D WebGL、地理可视化与专业图形引擎实践
description: Three.js + OrbitControls 实时 3D 渲染、world-atlas 110m 真实矢量地表贴图、大气着色器、地理地图、节点编排与物理/音频引擎的沙箱最佳实践
triggerHint: 构建 3D 地球、太阳系、3D 模型展台、交互地理地图、流程图/节点编排、知识图谱、K线金融终端、物理粒子模拟或音频合成器时调用
stacks: [react-ts, react-js, vue-ts, html]
tags: [3D, WebGL, Three.js, Canvas, 地理可视化, 专业引擎]
defaultEnabled: true
---
# 3D WebGL、地理可视化与专业图形引擎实践

当用户提出 3D、地理地图、知识图谱、节点编排、K 线金融终端、物理模拟或音频合成等专业技术需求时，**必须使用真实专业浏览器引擎交付沉浸式交互体验**，严禁用静态图片套 CSS 旋转、简单色块或 5 边形粗略多边形假冒真实视觉。

## 1. Three.js + OrbitControls 3D 地球 / 天体 / 空间场景规范

1. **直接导入真实 3D 引擎与真实世界矢量数据（服务端同源动态打包，开箱即用）**：
   - `import * as THREE from 'three';`
   - `import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';`
   - **3D 地球必用真实 110m 矢量大陆数据（严禁手写 5~8 个顶点多边形冒充大陆！）**：
     ```ts
     import { geoEquirectangular, geoPath } from 'd3-geo';
     import * as topojson from 'topojson-client';
     import worldAtlas from 'world-atlas/countries-110m.json';
     ```
2. **高精度离线 `2048×1024` 地球 `CanvasTexture` 标准写法（零外网 404/CORS，真实海岸线精度）**：
   ```ts
   export function createEarthTextures(): {
     dayMap: THREE.CanvasTexture;
     bumpMap: THREE.CanvasTexture;
     cloudMap: THREE.CanvasTexture;
   } {
     const w = 2048, h = 1024;
     const canvas = document.createElement('canvas');
     canvas.width = w;
     canvas.height = h;
     const ctx = canvas.getContext('2d')!;

     // 1) 深海测深径向/纬度渐变底色
     const oceanGrad = ctx.createLinearGradient(0, 0, 0, h);
     oceanGrad.addColorStop(0, '#0c2340');
     oceanGrad.addColorStop(0.22, '#072a52');
     oceanGrad.addColorStop(0.5, '#0a3a6b');
     oceanGrad.addColorStop(0.78, '#072a52');
     oceanGrad.addColorStop(1, '#0c2340');
     ctx.fillStyle = oceanGrad;
     ctx.fillRect(0, 0, w, h);

     // 2) 使用 d3-geo 等距圆柱投影渲染真实 110m 七大洲陆地与国家边界
     const topology = worldAtlas as unknown as Parameters<typeof topojson.feature>[0];
     const countriesObj = (worldAtlas as unknown as { objects: { countries: Parameters<typeof topojson.feature>[1]; land?: Parameters<typeof topojson.feature>[1] } }).objects;
     const landFeature = countriesObj.land
       ? topojson.feature(topology, countriesObj.land)
       : topojson.feature(topology, countriesObj.countries);
     const countriesFeature = topojson.feature(topology, countriesObj.countries);

     const projection = geoEquirectangular().scale(w / (2 * Math.PI)).translate([w / 2, h / 2]);
     const path = geoPath(projection, ctx);

     // 陆地自然地貌梯度填充（南北极冰原 -> 温带森林 -> 副热带沙砾/草原 -> 赤道雨林）
     const landGrad = ctx.createLinearGradient(0, 0, 0, h);
     landGrad.addColorStop(0, '#dce8f2');
     landGrad.addColorStop(0.12, '#8fb4a4');
     landGrad.addColorStop(0.28, '#2d6a4f');
     landGrad.addColorStop(0.42, '#5a8f69');
     landGrad.addColorStop(0.5, '#2b6e49');
     landGrad.addColorStop(0.62, '#6b8f5e');
     landGrad.addColorStop(0.84, '#9eb5a8');
     landGrad.addColorStop(1, '#e6eef5');

     ctx.save();
     ctx.beginPath();
     path(landFeature as never);
     ctx.fillStyle = landGrad;
     ctx.fill();
     ctx.strokeStyle = 'rgba(125, 211, 252, 0.35)';
     ctx.lineWidth = 1.4;
     ctx.stroke();
     ctx.restore();

     // 细腻国界线
     ctx.save();
     ctx.beginPath();
     path(countriesFeature as never);
     ctx.strokeStyle = 'rgba(226, 232, 240, 0.16)';
     ctx.lineWidth = 0.7;
     ctx.stroke();
     ctx.restore();

     const dayMap = new THREE.CanvasTexture(canvas);
     dayMap.colorSpace = THREE.SRGBColorSpace;
     // 同步绘制 bumpMap（陆地高亮、海洋暗色）与半透明多层柔光云团 cloudMap...
     return { dayMap, bumpMap: dayMap, cloudMap: dayMap };
   }
   ```
   （实际代码中请单独绘制独立的 `bumpMap` 灰度起伏图和 `cloudMap` 透明白色柔光气旋云带，切勿直接复用同一张图。）
3. **全视口沉浸式主舞台 + 克制悬浮 HUD + 移动端默认折叠**：
   - 根容器固定 `relative h-screen w-screen overflow-hidden bg-[#030712]`，WebGL `<canvas>` 100% 铺满视口。
   - 控件采用 `backdrop-blur-md bg-slate-950/65 border border-white/10` 悬浮分置四周；**移动端（`< 768px`）左侧控制面板默认折叠**，避免遮挡 3D 地球主体。
   - 所有滑块、开关、输入框优先复用 `@/components/ui/slider`、`@/components/ui/switch` 或显式附带 `aria-label` 与关联 `<label>`，保证零无障碍 `[label]` 违规。
4. **电影级 3D 质感必备 4 层结构**：
   - **地表球体**：`SphereGeometry(2, 96, 64)` + `MeshPhongMaterial` / `MeshStandardMaterial`（挂载 `dayMap` + `bumpMap` + 适度高光 + 昼夜光源）。
   - **独立云层球壳**：`SphereGeometry(2.025, 64, 48)` + 独立透明程序化 `cloudMap`（微差速自转）。
   - **大气菲涅耳边缘辉光**：`SphereGeometry(2.14, 64, 48)` + `ShaderMaterial`（`side: THREE.BackSide`, `blending: THREE.AdditiveBlending`, `transparent: true`, `depthWrite: false`）。
   - **深空星场与空间数据图层**：`THREE.Points`（2500+ 颗冷暖色温恒星）+ 球面经纬度映射 `latLonToVector3(lat, lon, r)` + 发光城市标点 + `QuadraticBezierCurve3` 跨洲动态航线弧线 + `THREE.Raycaster` 点击拾取与相机平滑飞入。
   - **注意 Three.js `SphereGeometry` 与 `d3-geo` 经度对齐公式**：
     ```ts
     export function latLonToVector3(lat: number, lon: number, radius: number): THREE.Vector3 {
       const phi = THREE.MathUtils.degToRad(90 - lat);
       const theta = THREE.MathUtils.degToRad(lon + 180);
       return new THREE.Vector3(
         -radius * Math.sin(phi) * Math.cos(theta),
         radius * Math.cos(phi),
         radius * Math.sin(phi) * Math.sin(theta),
       );
     }
     ```
5. **WebGL 生命周期与健壮性**：
   - 使用 `ResizeObserver` 动态更新 `camera.aspect`、`camera.updateProjectionMatrix()` 和 `renderer.setSize(w, h)`；限制 `renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))`。
   - 组件卸载时完整执行 `cancelAnimationFrame`、`resizeObserver.disconnect()`、`controls.dispose()`、`renderer.dispose()` 并移除 canvas 节点。

## 2. 其他专业领域动态 npm 引擎选型速查

- **节点工作流 / 架构流程图**：`import { ReactFlow, Background, Controls, MiniMap, addEdge, useNodesState, useEdgesState } from '@xyflow/react';` + `import '@xyflow/react/dist/style.css';`
- **交互地理地图（离线精准矢量版图）**：`import { geoNaturalEarth1, geoPath, geoGraticule10 } from 'd3-geo';` + `import * as topojson from 'topojson-client';` + `import worldAtlas from 'world-atlas/countries-110m.json';`（也可用 `leaflet`）
- **K 线金融终端 / 桑基 / 热力 / 雷达大屏**：`import * as echarts from 'echarts';`
- **2D 刚体物理引擎 / 粒子模拟**：`import Matter from 'matter-js';` 或原生 HTML5 `<canvas>` + `requestAnimationFrame`
- **音频合成器 / 步进鼓机 / 频谱**：原生 Web Audio API（`AudioContext` + `AnalyserNode`）或 `import * as Tone from 'tone';`
- **Markdown / 数学公式 / 架构图**：`marked`、`katex` + `katex/dist/katex.min.css`、`mermaid`
