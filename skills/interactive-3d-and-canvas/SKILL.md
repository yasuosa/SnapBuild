---
slug: interactive-3d-and-canvas
name: 3D WebGL、地理可视化与专业图形引擎实践
description: 影视级 Three.js + OrbitControls 实时 3D 渲染、内置 NASA 2K 真实卫星贴图、GLSL 昼夜分界与柔和大气散射着色器、fetch_media_asset 与 inspect_preview 真机校验实践
triggerHint: 构建 3D 地球、太阳系、3D 模型展台、交互地理地图、流程图/节点编排、知识图谱、K线金融终端、物理粒子模拟或音频合成器时自动启用
stacks: [react-ts, react-js, vue-ts, html]
tags: [3D, WebGL, Three.js, GLSL, NASA, Canvas, 专业引擎]
defaultEnabled: true
---
# 3D WebGL、地理可视化与专业图形引擎实践（对标 v0.dev 影视级画质标准）

当用户提出 3D、地理地图、知识图谱、节点编排、K 线金融终端、物理模拟或音频合成等专业技术需求时，**必须交付真正令人惊叹的影视级专业交互作品**，严禁用静态图套 CSS 旋转、严禁用 2D Canvas 手绘绿色椭圆/简陋多边形假冒真实地球、严禁球体边缘出现生硬纯色实心圆环！

## 1. 影视级 3D 地球（NASA 2K 离线真实贴图 + GLSL 昼夜分界 + 柔和大气散射）

### 1.1 零延迟内置 NASA 公共领域贴图（同源离线可用、免 CORS、导出 ZIP 自动打包）

沙箱已内置以下 6 张高清 NASA 真实贴图，**制作 3D 地球或月球时必须直接通过 `THREE.TextureLoader` 加载，严禁手绘绿色圆形或色块替代**：
- `/sandbox/textures/earth-day.jpg` — NASA Blue Marble 2K 白昼卫星真彩地表
- `/sandbox/textures/earth-night.jpg` — NASA Black Marble 2K 夜间城市金色灯火
- `/sandbox/textures/earth-clouds.png` — NASA 真实全球气旋云层（黑底白云，取 `.r` 作为云层不透明度）
- `/sandbox/textures/earth-water.png` — NASA 海洋高光遮罩（**海洋=白 `1.0`，陆地=黑 `0.0`**）
- `/sandbox/textures/earth-topology.png` — NASA 全球地形高程凹凸图
- `/sandbox/textures/moon.jpg` — NASA 月球表面高清贴图

> 如需其他行星、金属 PBR、环境贴图或高清实景材质，可调用 `fetch_media_asset({ url, name })` 从公开 HTTPS 开源地址（如 jsDelivr、NASA、Wikimedia、Poly Haven）安全下载落盘为同源 `/__snap_asset__/...` 地址后交给 `THREE.TextureLoader` 加载。

### 1.2 核心 GLSL 昼夜分界 + 海洋太阳高光 + 晨昏线着色器（直接复用的稳定写法）

```ts
// src/three/earthShaders.ts
export const EARTH_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

export const EARTH_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uDayMap;
  uniform sampler2D uNightMap;
  uniform sampler2D uWaterMap;
  uniform sampler2D uBumpMap;
  uniform vec3 uSunDir;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);

    float ndl = dot(N, L);
    float dayFactor = smoothstep(-0.16, 0.24, ndl);
    float diffuse = max(ndl, 0.0);

    vec3 dayTex = texture2D(uDayMap, vUv).rgb;
    vec3 nightTex = texture2D(uNightMap, vUv).rgb;
    float waterMask = texture2D(uWaterMap, vUv).r;
    float bump = texture2D(uBumpMap, vUv).r;

    // 轻微地形起伏明暗增强 + 白昼自然受光
    float relief = 0.90 + bump * 0.22;
    vec3 dayColor = dayTex * relief * (0.14 + 0.98 * diffuse);

    // 仅在海洋区域叠加太阳镜面反射高光（waterMask: 海洋=1, 陆地=0）
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 42.0) * waterMask * smoothstep(0.0, 0.25, ndl);
    dayColor += vec3(0.72, 0.86, 1.0) * spec * 0.58;

    // 暗面呈现深空微光与 NASA 璀璨城市金色灯火
    float nightFactor = 1.0 - smoothstep(-0.22, 0.14, ndl);
    vec3 nightColor = dayTex * 0.03 + nightTex * vec3(1.18, 0.95, 0.68) * 1.45 * nightFactor;

    // 晨昏线柔暖散射过渡带
    float twilight = exp(-pow(ndl * 5.2, 2.0));
    vec3 twilightTint = vec3(0.45, 0.24, 0.14) * twilight * 0.28;

    // 地表边缘微弱瑞利蓝光菲涅耳（极柔和，杜绝硬边）
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
    vec3 limbGlow = vec3(0.24, 0.56, 1.0) * fresnel * (0.18 + 0.62 * smoothstep(-0.25, 0.5, ndl));

    vec3 finalColor = mix(nightColor, dayColor, dayFactor) + twilightTint + limbGlow;
    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

// 卫星云层着色器：earth-clouds.png 为带透明通道的索引 PNG，必须用 c.a * c.r 读取平滑云团密度，
// 严禁只读 .r（透明区域未遮罩 RGB 会产生白色方块伪影）；暗面自然隐入夜色
export const CLOUD_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uCloudMap;
  uniform vec3 uSunDir;
  uniform float uOpacity;

  varying vec2 vUv;
  varying vec3 vWorldNormal;

  void main() {
    vec4 tex = texture2D(uCloudMap, vUv);
    float cloud = tex.a * max(tex.r, max(tex.g, tex.b));
    float ndl = dot(normalize(vWorldNormal), normalize(uSunDir));
    float light = 0.08 + 0.96 * smoothstep(-0.18, 0.38, ndl);
    float alpha = smoothstep(0.04, 0.88, cloud) * uOpacity * (0.28 + 0.72 * light);
    gl_FragColor = vec4(vec3(0.95, 0.97, 1.0) * light, alpha);
  }
`;

// 透视精确的柔和渐隐大气散射外晕（R_atmo = 2.32, BackSide + AdditiveBlending + depthWrite: false）
// 在任意透视相机距离下，外缘切点严格满足 dot(N, V) == 0 -> halo == 0（零硬边），紧贴地球地平线处柔和绽放瑞利蓝晕
export const ATMOSPHERE_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const ATMOSPHERE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float rim = clamp(-dot(N, V) / 0.54, 0.0, 1.0);
    float halo = pow(rim, 2.2);
    float sunSide = 0.42 + 0.58 * smoothstep(-0.35, 0.50, dot(N, normalize(uSunDir)));
    vec3 color = mix(vec3(0.14, 0.48, 1.0), vec3(0.56, 0.85, 1.0), rim);
    gl_FragColor = vec4(color * halo * sunSide * 1.15, halo * sunSide * 0.92);
  }
`;
```

### 1.3 场景构图、相机比例、地轴倾角与编辑部极简 HUD 铁律

1. **球体、相机自适应距离与太阳正面斜照公式（严禁把太阳放到 `-Z` 背面变成全黑球！）**：
   - 地球半径 `R = 2.0`，云层球壳 `2.022`，大气外晕球壳 `2.32`（`side: THREE.BackSide`, `blending: THREE.AdditiveBlending`, `transparent: true`, `depthWrite: false`）。
   - 外层 `earthTiltGroup.rotation.z = THREE.MathUtils.degToRad(23.4)` 还原真实 23.4° 地轴倾角；初始自转 `earthMesh.rotation.y = -1.65` 使首屏正面聚焦欧亚/美洲或壮丽大陆洋面。
   - **太阳方向向量铁律（确保首屏 65% 明亮白昼蓝海大陆 + 35% 璀璨夜城晨昏线）**：相机位于 `+Z` 轴，因此太阳方向**必须**按 `const rad = THREE.MathUtils.degToRad(azimuthDeg); sunDir.set(Math.sin(rad), 0.32, Math.cos(rad)).normalize();` 计算！默认 `azimuthDeg = 38`（此时 `sin(38°)=+0.62, cos(38°)=+0.79` 均为正，从右前方优雅斜照地球，白昼湛蓝大陆、太阳海面反光、流动白云、柔和蓝晕与左暗面金色城市灯火同框呈现！**严禁写 `cos` 为 X、`sin(-52°)` 为 Z 导致太阳跑去球体背面变全黑球！**）。
   - **三视口自适应相机距离（四周留出充裕深空呼吸感，杜绝球体顶边或遮挡底部文字）**：`PerspectiveCamera(38, w / h, 0.1, 100)`；按容器宽高比计算 `const aspect = w / h; const camZ = aspect < 1 ? 6.8 / Math.max(aspect, 0.58) : 7.0;`；桌面端（`w >= 1024`）可设 `controls.target.set(-0.38, 0, 0)` 使地球居中略偏右与左下角标题黄金平衡，平板与移动端设 `controls.target.set(0, -0.45, 0)` 让完整地球与大气光晕悬浮于视口中上部、为底部标题与控台留出干净空间。
   - 渲染器配置：`new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })`，`renderer.toneMapping = THREE.ACESFilmicToneMapping`，`renderer.toneMappingExposure = 1.15`，对 `earth-day.jpg` 与 `earth-night.jpg` 设置 `tex.colorSpace = THREE.SRGBColorSpace` 并开启最大各向异性过滤 `anisotropy`。
   - 必须提供 `prefers-reduced-motion` 适配、双击复位视角与卸载完整 `dispose()`。
2. **克制高级的深空编辑部 HUD（杜绝杂乱大卡片、原生滚动条与移动端重叠）**：
   - 顶部栏：`pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between p-4 sm:p-6`，左上角极简等宽徽标（如 `TERRA · ORBITAL 01`），右上角轻量 `WebGL 实时渲染` 胶囊。
   - **底部统一响应式容器（严禁把标题和控台各自 `absolute bottom-6 left-6 / right-6` 导致手机端互相重叠！）**：必须使用单个底部 Flex 容器 `pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col gap-3 p-4 sm:p-6 md:flex-row md:items-end md:justify-between`，内部左侧为编辑部中文主标题（如两行短句 `whitespace-nowrap` 的「在轨道上」/「凝望我们的星球」，防止平板端折出孤字 + 1 行简短说明，移动端字号 `text-2xl sm:text-3xl lg:text-5xl`），右侧为单个紧凑毛玻璃控台（`pointer-events-auto backdrop-blur-md bg-[#0a0f1c]/78 border border-white/10 rounded-2xl`），内含「自转」「云层」「复位视角」按钮与「太阳方位」角度滑块（带 `aria-label` 与实时度数读数）。
   - **绝对禁止**：严禁出现灰白原生浏览器水平滚动条、严禁堆砌大块侧边栏挡住地球、严禁显示空白的“尚未拾取”占位卡片、严禁手机端控台盖住主标题！

### 1.4 交付前必须执行 `inspect_preview` 真机三视口与交互自检

- 在 `verify_build` 通过后，**主动调用 1 次 `inspect_preview`**（可传入 `actions` 点击「云层」「自转」「复位视角」、调节太阳方位滑块并拖拽画布），检查桌面/平板/手机真实渲染状态、控制台 0 报错与视觉评审反馈；如发现任何画质或布局问题，立刻用 `patch_file` / `multi_patch_file` 精准修补后重新 `verify_build` 交付！

## 2. 其他专业领域动态 npm 引擎选型速查

- **节点工作流 / 架构流程图**：`import { ReactFlow, Background, Controls, MiniMap, addEdge, useNodesState, useEdgesState } from '@xyflow/react';` + `import '@xyflow/react/dist/style.css';`
- **交互地理地图（离线精准矢量版图）**：`import { geoNaturalEarth1, geoPath, geoGraticule10 } from 'd3-geo';` + `import * as topojson from 'topojson-client';` + `import worldAtlas from 'world-atlas/countries-110m.json';`（也可用 `leaflet`）
- **K 线金融终端 / 桑基 / 热力 / 雷达大屏**：`import * as echarts from 'echarts';`
- **2D 刚体物理引擎 / 粒子模拟**：`import Matter from 'matter-js';` 或原生 HTML5 `<canvas>` + `requestAnimationFrame`
- **音频合成器 / 步进鼓机 / 频谱**：原生 Web Audio API（`AudioContext` + `AnalyserNode`）或 `import * as Tone from 'tone';`
- **Markdown / 数学公式 / 架构图**：`marked`、`katex` + `katex/dist/katex.min.css`、`mermaid`
