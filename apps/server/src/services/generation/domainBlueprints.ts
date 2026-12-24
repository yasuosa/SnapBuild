import type { StyleDirectionCardOption } from '@snapbuild/shared';
import type { TechAuthenticitySpec } from '../verifyBuild.js';
import type { DesignMediaPlanItem } from './designInspiration.js';

export type DomainBlueprintId =
  | 'spatial_3d'
  | 'geo_map'
  | 'pro_dataviz'
  | 'graph_network'
  | 'canvas_creative'
  | 'audio_studio'
  | 'event_ticketing'
  | 'brand_storefront'
  | 'interactive_game_tool'
  | 'workspace_dashboard'
  | 'editorial_portfolio'
  | 'saas_landing';

export interface DomainExecutionRecipe {
  id: DomainBlueprintId;
  label: string;
  /** 是否属于 3D/地图/图谱/专业可视化/物理画布/音频引擎驱动型应用（区别于营销官网，须采用沉浸式舞台+HUD构图） */
  isEngineDriven?: boolean;
  /** 推荐使用的专业引擎栈说明 */
  recommendedEngine?: string;
  /** verify_build 静态技术真实性闸门，拦截用静态图或 CSS 假效果敷衍专业技术需求 */
  techAuthenticitySpec?: TechAuthenticitySpec;
  /** 该品类是否强依赖真实摄影/视觉主图（决定预生图与 verify_build 媒体闸门） */
  expectsRealPhotography: boolean;
  recommendedTheme: 'light' | 'dark';
  heroComposition: string;
  mandatoryModules: string[];
  initialDataContract: string;
  signatureInteractions: string[];
  fileStructureHint: string[];
  recommendedUiKit: string[];
  recommendedMotion: string[];
}

const DOMAIN_RECIPES: Record<DomainBlueprintId, DomainExecutionRecipe> = {
  spatial_3d: {
    id: 'spatial_3d',
    label: '3D WebGL 空间交互 / 数字地球 / 天体 / 3D 模型展台',
    isEngineDriven: true,
    recommendedEngine:
      '`three` + `three/examples/jsm/controls/OrbitControls` + 内置离线 NASA 2K 真实卫星贴图（`/sandbox/textures/earth-day.jpg`、`earth-night.jpg`、`earth-clouds.png`、`earth-water.png`、`earth-topology.png`）+ 自定义 GLSL 昼夜/大气散射着色器',
    techAuthenticitySpec: {
      label: '3D / WebGL 空间交互应用',
      requiredSignals: [
        /\bfrom\s+['"](?:three(?:\/[^'"]*)?|cobe|@react-three\/[^'"]+|babylonjs|ogl|regl)['"]/,
        /\bgetContext\s*\(\s*['"](?:webgl|webgl2|experimental-webgl)['"]/,
      ],
      guidance:
        '请立即改用真实 3D WebGL 引擎（优先 `import * as THREE from "three"` 与 `import { OrbitControls } from "three/examples/jsm/controls/OrbitControls"`）在全视口 `<canvas>` 中构建真实 3D 球体/模型；若构建 3D 地球，**必须加载内置 NASA 卫星贴图 `/sandbox/textures/earth-day.jpg`、`/sandbox/textures/earth-night.jpg`、`/sandbox/textures/earth-clouds.png`、`/sandbox/textures/earth-water.png` 并配合自定义 GLSL 昼夜分界与柔和大气散射着色器**，严禁用平面 `<img>` 或简陋绿色椭圆/多边形敷衍。',
    },
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '全视口（`h-screen w-screen overflow-hidden`）深空编辑部风格 WebGL 3D 主舞台：桌面宽屏下地球处于优雅居中略偏右视觉重心（完整展现球体与柔和大气光晕，绝不裁切或推挤到角落），左上角极简遥测标识、右上角轻量状态徽章、左下角大号编辑部中文主标题与简短交互说明、右下角紧凑深色毛玻璃控制坞（自转/云层/复位视角 + 太阳方位角度滑块），移动端地球居中、控制坞精简不遮挡主体、零原生滚动条。',
    mandatoryModules: [
      '全视口真实 `THREE.WebGLRenderer` + `PerspectiveCamera` + `OrbitControls` 3D 渲染引擎（开启 `ACESFilmicToneMapping`、阻尼拖拽旋转、滚轮缩放、双击复位、支持 `prefers-reduced-motion`、`ResizeObserver` 自适应、`Math.min(dpr, 2)` 及 WebGL 不可用优雅降级提示与卸载完整 `dispose()`）',
      '影视级 NASA 真实卫星材质与 GLSL 昼夜分界着色器（制作 3D 地球时**必须直接通过 `THREE.TextureLoader` 加载内置离线高分贴图**：`/sandbox/textures/earth-day.jpg`（Blue Marble 白昼地表）、`/sandbox/textures/earth-night.jpg`（Black Marble 夜间城市灯火）、`/sandbox/textures/earth-water.png`（海洋高光遮罩：海白陆黑）、`/sandbox/textures/earth-topology.png`（地形凹凸）与 `/sandbox/textures/earth-clouds.png`（卫星真实云层）；编写自定义 `ShaderMaterial` 实现平滑昼夜晨昏线、太阳光照侧海洋高光反射与暗面城市金色灯光点亮，并赋予真实 23.4° 地轴倾角；**严禁用 Canvas `arc()` 或多边形手绘简陋绿色大洲**）',
      '独立流动卫星云层球壳 + 柔和瑞利大气散射外晕 + 闪烁深空星场（云层贴图 `earth-clouds.png` 为透明通道 PNG，必须用 `tex.a * max(tex.r, max(tex.g, tex.b))` 读取平滑云团密度并按太阳方向受光；大气外晕使用 `R = 2.32, BackSide + AdditiveBlending + pow(clamp(-dot(N, V) / 0.54, 0.0, 1.0), 2.2)` 实现透视精确、最外缘归零的柔和蓝晕，**严禁出现生硬实心纯色蓝圈或方块云伪影**）',
      '极简克制的深空编辑部 HUD 控台（右下角紧凑毛玻璃面板提供「自转」开关、「云层」开关、「复位视角」按钮及「太阳方位」实时滑块；如提供城市/地标跳转则用简洁折行胶囊或可折叠抽屉，**严禁出现带原生灰色水平滚动条的拥挤列表或空白“尚未拾取”占位盒**）',
      '完成后务必调用 `verify_build` 并调用 `inspect_preview` 在真实无头 Chrome（SwiftShader WebGL）中验证桌面/平板/手机三视口渲染与交互控件，确认画面无瑕疵再交付',
    ],
    initialDataContract:
      '3D 地球直接挂载 5 张内置离线 NASA 公共领域贴图（`/sandbox/textures/earth-day.jpg`、`earth-night.jpg`、`earth-clouds.png`、`earth-water.png`、`earth-topology.png`），太阳方向向量按 `vec3(sin(rad), 0.32, cos(rad))` 计算且默认方位角 `38°`，确保首屏 65% 呈现明亮湛蓝白昼卫星地表与白云、35% 呈现黄金晨昏线与夜半球璀璨城市灯群（绝不背光黑球）；底部标题与控台采用统一 `flex-col md:flex-row` 响应式容器，保证移动端零重叠。',
    signatureInteractions: [
      '鼠标/触控拖拽 360° 自由旋转、滚轮平滑缩放、双击地球平滑复位视角',
      '拖动「太阳方位」滑块（`-180° ~ 180°`）实时转动全球晨昏线、海洋高光与夜半球城市灯光显隐',
      '一键开关「自转」「云层」与「复位视角」，支持平滑相机复位插值与可选地标聚焦',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/three/earthShaders.ts',
      'src/components/GlobeCanvas.tsx',
      'src/components/EarthExperience.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'slider', 'switch', 'tooltip'],
    recommendedMotion: [],
  },

  geo_map: {
    id: 'geo_map',
    label: '交互式地理地图 / 航线追踪 / GIS 空间可视化',
    isEngineDriven: true,
    recommendedEngine:
      '`d3-geo` + `topojson-client` + `world-atlas/countries-110m.json`（离线精准矢量版图）或 `leaflet` / `echarts`',
    techAuthenticitySpec: {
      label: '交互式地理地图与空间数据应用',
      requiredSignals: [
        /\bfrom\s+['"](?:leaflet|echarts|d3|d3-geo|topojson-client|world-atlas(?:\/[^'"]*)?|maplibre-gl)['"]/,
        /\bL\.map\s*\(/,
        /<canvas\b/i,
      ],
      guidance:
        '请使用真实地图/地理投影引擎（离线优先 `d3-geo` + `topojson-client` + `world-atlas/countries-110m.json` 或 `leaflet` / `echarts`），实现真实缩放平移、坐标点位、路线与点击详情弹窗，严禁用静态图或方块假冒地图。',
    },
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '全视口或 75% 主画布交互式地理地图 + 左侧/浮层搜索筛选与图层控制器 + 底部时间轴或详情抽屉，打开即见真实精准大洲与国界版图、动态点位与路线。',
    mandatoryModules: [
      '真实地理投影或交互地图画布（支持缩放、平移、悬停高亮国家/区域与点击聚焦）',
      '分层数据叠加（标记点聚类/气泡、航线/物流轨迹连线、热力或分级设色图例）',
      '悬浮搜索与多维筛选面板（按类别/状态/区域过滤点位，点击列表联动地图飞入居中）',
      '详情侧边栏或浮卡（展示经纬度、指标趋势与操作按钮）',
    ],
    initialDataContract:
      '预置 12~18 个真实经纬度点位与 6~8 条路线/关联数据，确保离线沙箱无外网瓦片时仍清晰展示精准地理轮廓（推荐 `d3-geo` + `world-atlas/countries-110m.json` 零瓦片依赖）。',
    signatureInteractions: [
      '缩放、拖拽平移地图，悬停区域高亮显示名称与指标 Tooltip',
      '筛选类别或搜索城市即时高亮目标并平滑切换视口聚焦，点击点位弹出完整详情面板',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/geoData.ts',
      'src/components/InteractiveMapCanvas.tsx',
      'src/components/ControlSidebar.tsx',
      'src/components/PointDetailDrawer.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'input', 'switch', 'tabs', 'sheet', 'slider'],
    recommendedMotion: ['number-ticker'],
  },

  pro_dataviz: {
    id: 'pro_dataviz',
    label: '专业金融终端 / K 线行情 / 高阶多维可视化大屏',
    isEngineDriven: true,
    recommendedEngine: '`echarts`（K 线、MA/MACD/BOLL、热力、桑基、雷达、联动十字准星）',
    techAuthenticitySpec: {
      label: '专业数据可视化与金融终端',
      requiredSignals: [
        /\bfrom\s+['"](?:echarts|d3|recharts|lightweight-charts)['"]/,
        /<canvas\b/i,
      ],
      guidance:
        '请使用 `echarts`（或 `d3` / `lightweight-charts`）渲染真实交互式专业图表（含缩放滑块、十字准星 Tooltip、指标叠加与响应式 resize），严禁用静态 div 条形图敷衍。',
    },
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '高信息密度专业终端工作台布局：顶部标的/品种实时行情条（`tabular-nums` 涨跌幅）+ 左侧品种列表 + 中央 65% 主 `echarts` 交互图表（K 线/多维大屏）+ 右侧深度盘口/分析面板。',
    mandatoryModules: [
      '顶部行情摘要与周期/指标工具栏（1m/15m/1H/1D/1W、MA/EMA/BOLL 开关、标的选择）',
      '主 `echarts` 交互图区（带 `dataZoom` 缩放、十字准星 `axisPointer`、成交量副图联动与 `ResizeObserver` 自适应）',
      '辅助多维分析区（盘口深度/资金流向/相关性热力或组合分布图）',
      '交互式模拟下单或筛选明细表（支持实时更新持仓/自选列表并持久化 `localStorage`）',
    ],
    initialDataContract:
      '预置 6~8 个真实感交易品种或分析维度，每个品种生成 90~120 根统计合理、连续波动的 OHLCV 历史数据，确保切换任意品种或周期都能瞬时刷新图表。',
    signatureInteractions: [
      '切换品种、时间周期与技术指标（MA5/MA20/BOLL）实时重绘主副联动图表',
      '支持鼠标滚轮缩放 K 线区间、十字准星联动读数，以及模拟下单/加入自选实时更新面板',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/marketData.ts',
      'src/components/TickerHeader.tsx',
      'src/components/MainEChartPanel.tsx',
      'src/components/OrderBookPanel.tsx',
      'src/components/WatchlistSidebar.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'tabs', 'input', 'switch', 'table', 'sonner'],
    recommendedMotion: ['number-ticker'],
  },

  graph_network: {
    id: 'graph_network',
    label: '节点流程图编排 / 知识图谱 / 网络拓扑画布',
    isEngineDriven: true,
    recommendedEngine:
      '`@xyflow/react` + `@xyflow/react/dist/style.css`（节点工作流/架构图）或 `d3`（力导向知识图谱）或 `mermaid`',
    techAuthenticitySpec: {
      label: '节点画布 / 知识图谱 / 流程图应用',
      requiredSignals: [
        /\bfrom\s+['"](?:@xyflow\/react|reactflow|d3|cytoscape|mermaid|echarts|elkjs|dagre)['"]/,
        /<canvas\b/i,
      ],
      guidance:
        '请使用真实图谱/节点画布引擎（工作流/流程图优先 `import { ReactFlow, Background, Controls, MiniMap } from "@xyflow/react"` 并导入 `"@xyflow/react/dist/style.css"`；力导向知识图谱优先 `d3`），支持拖拽节点、缩放画布、连线与属性编辑。',
    },
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '全视口交互画布工作台：左侧可添加节点组件库 + 中央无限缩放网格画布（`@xyflow/react` 或 `d3` 力导向画布）+ 右侧选中节点/边属性检查器 + 顶部运行/自动排版/导出工具栏。',
    mandatoryModules: [
      '顶部工作台工具栏（场景模板切换、新增节点、模拟运行/高亮链路、适配视口、导出 JSON）',
      '核心交互画布（支持自由拖拽节点、滚轮缩放平移、拖拽创建新连线、小地图 MiniMap 与背景网格）',
      '自定义高颜值节点卡片（带状态徽章、输入输出端口 Handle 与分类色标）',
      '右侧属性检查器（点击节点或连线实时编辑标题、参数、权重或删除，并支持高亮上下游依赖）',
    ],
    initialDataContract:
      '预置 8~14 个结构清晰、有真实业务含义的初始节点与连线关系，以及 2~3 套可一键切换的预设图谱/工作流模板，避免打开是空画布。',
    signatureInteractions: [
      '拖拽任意节点调整布局、从端口拖出新连线、点击画布控件一键自适应缩放',
      '选中节点/边在右侧实时修改标签与配置，并可点击“试运行/路径追踪”沿连线依次高亮动画执行',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/graphPresets.ts',
      'src/components/GraphToolbar.tsx',
      'src/components/CustomNode.tsx',
      'src/components/GraphCanvas.tsx',
      'src/components/InspectorPanel.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'input', 'select', 'tabs', 'switch', 'sonner'],
    recommendedMotion: [],
  },

  canvas_creative: {
    id: 'canvas_creative',
    label: '实时物理引擎 / 粒子系统 / 创意绘图白板',
    isEngineDriven: true,
    recommendedEngine: 'HTML5 `<canvas>` + `requestAnimationFrame` 或 `matter-js`（2D 刚体物理引擎）',
    techAuthenticitySpec: {
      label: '实时物理模拟 / 粒子 / 画板引擎',
      requiredSignals: [
        /<canvas\b/i,
        /\bfrom\s+['"](?:matter-js|pixi\.js|konva|fabric|p5|three(?:\/[^'"]*)?)['"]/,
      ],
      guidance:
        '请使用真实 HTML5 `<canvas>` 实时渲染循环（`requestAnimationFrame`）或 `matter-js` 物理引擎，实现高帧率交互画布与实时参数调节，严禁用静态 DOM 盒子假冒模拟。',
    },
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '全视口实时 `<canvas>` 交互舞台 + 悬浮精炼工具条（模式/发射器/画笔/预设场景）+ 可折叠物理参数侧栏（重力、阻尼、粒子数、色彩方案、FPS 读数）。',
    mandatoryModules: [
      '全视口高 DPI 自适应 `<canvas>` 引擎（`ResizeObserver` + `devicePixelRatio` + `requestAnimationFrame` 并在卸载时取消动画帧）',
      '丰富的鼠标/触控直接画布交互（点击发射/拖拽施力/绘制轨迹/放置障碍物）',
      '悬浮参数与场景预设控制面板（3~4 个一键切换的精彩预设场景 + 实时滑块调节物理/粒子参数 + 暂停/单步/清空/导出 PNG 截图）',
    ],
    initialDataContract:
      '开局自动运行一个视觉震撼的默认模拟场景（含合理粒子/刚体数量与流畅 60fps 节奏）及 3~4 套不同物理/艺术预设。',
    signatureInteractions: [
      '在画布上点击、按住拖拽即可实时产生引力/斥力/刚体/笔触，零延迟视觉反馈',
      '滑动重力、弹性、速度、数量或切换预设模式即时作用于当前实时画面，支持一键保存画布 PNG',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/engine/simulationEngine.ts',
      'src/data/presets.ts',
      'src/components/CanvasStage.tsx',
      'src/components/ControlPanel.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'slider', 'switch', 'tabs', 'sonner'],
    recommendedMotion: [],
  },

  audio_studio: {
    id: 'audio_studio',
    label: 'Web Audio 合成器 / 鼓机步进音序器 / 音频频谱工作台',
    isEngineDriven: true,
    recommendedEngine: '原生 Web Audio API（`AudioContext` + `AnalyserNode`）或 `tone` + `<canvas>` 实时频谱',
    techAuthenticitySpec: {
      label: '交互式音频合成器与可视化工作台',
      requiredSignals: [
        /\b(?:AudioContext|webkitAudioContext)\b/,
        /\bfrom\s+['"](?:tone|howler|wavesurfer\.js)['"]/,
      ],
      guidance:
        '请接入真实 Web Audio API（`AudioContext` / `OscillatorNode` / `BiquadFilterNode` / `AnalyserNode`）或 `tone` 音频引擎，并配 `<canvas>` 实时波形/频谱可视化，让用户点击或按键真实发声。',
    },
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '硬件级暗色金属/模拟合成器工作台布局：顶部传输控制（播放/暂停、BPM 滑块、主音量、预设乐段）+ `<canvas>` 实时示波器/频谱仪 + 中央可演奏键盘/16步鼓机矩阵 + 音色包络/滤波器旋钮区。',
    mandatoryModules: [
      '真实 Web Audio 音频合成内核（首次点击自动 resume `AudioContext`，支持波形切换、ADSR 包络、低通滤波与多音轨调度，卸载时安全关闭）',
      '实时 `<canvas>` 示波器与 FFT 频谱分析仪（连接 `AnalyserNode` 60fps 绘制音频波形）',
      '可演奏交互界面（支持鼠标与电脑键盘弹奏的琴键，或 16 步多轨鼓机音序矩阵，并预置 3 套好听的音乐预设节奏）',
      '音色参数控制区（Oscillator 波形、Cutoff 滤波、Resonance、Attack/Release、混响/延迟与总音量）',
    ],
    initialDataContract:
      '预置 3~4 套可直接点击播放的好听节奏/旋律预设（如 Synthwave、Lo-Fi Beat、Ambient Pad），打开点击 Play 即有真实音乐与动态频谱。',
    signatureInteractions: [
      '点击琴键/鼓垫或按电脑键盘即时发出真实合成器音色，顶部 `<canvas>` 示波器同步跃动',
      '点击 Play 运行 16 步循环音序器，实时点亮/取消格子或拖动 BPM 与滤波滑块无缝听见音色变化',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/audio/synthEngine.ts',
      'src/data/patterns.ts',
      'src/components/VisualizerCanvas.tsx',
      'src/components/SequencerOrKeyboard.tsx',
      'src/components/SynthControls.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'slider', 'switch', 'tabs', 'select', 'sonner'],
    recommendedMotion: [],
  },

  event_ticketing: {
    id: 'event_ticketing',
    label: '音乐节 / 演出 / 活动互动票务站',
    expectsRealPhotography: true,
    recommendedTheme: 'dark',
    heroComposition:
      '全出血或大幅真实舞台摄影主视觉 + 暗角可读性蒙层 + 醒目日期/地点/倒计时条 + 双主次 CTA（立即选票 / 查看阵容），首屏严格控制在 1 屏高度内无大面积空洞。',
    mandatoryModules: [
      '固定悬浮毛玻璃导航栏（品牌字标 + 4~5 锚点 + 票袋徽标按钮 + 移动端抽屉）',
      '高冲击力摄影 Hero 首屏（日期、城市、实时倒计时 + 主副按钮 + 核心看点数字条）',
      '演出阵容与舞台时刻表（按日期/舞台筛选 + 艺人照片卡片 + 试听/收藏排期生成个人观演清单）',
      '阶梯票档对比与选座/数量购票抽屉（早鸟/全价/VIP/双日联票清晰权益对比 + 实时算价 + 电子票预览二维码）',
      '现场地图/交通攻略/观演须知（可展开 FAQ 手风琴 + 场地信息卡）',
      '多列品牌页脚（主办信息、合作媒体、邮件订阅、客服与退改政策）',
    ],
    initialDataContract:
      '至少预置 8 组真实感独立乐队/艺人（含舞台、演出时段、曲风标签、代表作与摄影封面）、4 档票种（含余票状态与权益明细）、6 条实用观演 FAQ；所有配图使用真实 `/__snap_asset__/...` 摄影图，严禁手绘火柴人或圆点 SVG 冒充演出海报。',
    signatureInteractions: [
      '按日期与舞台筛选阵容，点击艺人打开详情抽屉并可一键“加入我的排期”同步个人日程与时间冲突提示',
      '点击任意票档弹出购票抽屉，支持增减数量、优惠码试算、实名观演人表单校验并生成带订单号的电子票凭证',
      '通过 `window.location.hash` 或 `history.pushState` 同步视图状态，收藏与订单写入 `localStorage` 并用 `sonner` toast 反馈',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/festivalData.ts',
      'src/components/Navbar.tsx',
      'src/components/HeroSection.tsx',
      'src/components/LineupSchedule.tsx',
      'src/components/TicketDrawer.tsx',
      'src/components/VenueFaqFooter.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'tabs', 'sheet', 'dialog', 'accordion', 'sonner'],
    recommendedMotion: ['marquee', 'blur-fade', 'border-beam'],
  },

  brand_storefront: {
    id: 'brand_storefront',
    label: '精品消费品牌 / 餐饮 / 烘焙 / 生活方式旗舰站',
    expectsRealPhotography: true,
    recommendedTheme: 'light',
    heroComposition:
      '温润纸感或暗金高级摄影首屏（左文右大幅真实摄影或全宽编辑部摄影配居中/左下平衡标题），标题严格 `text-balance` 防止中文孤字折行，首屏同时呈现品牌主张、当季主推锚点与直达选品 CTA。',
    mandatoryModules: [
      '克制精致的顶部导航（品牌字标 + 4 个核心栏目 + 搜索/购物袋计数抽屉 + 移动抽屉）',
      '真实摄影驱动的编辑部首屏（产地/工艺徽章 + 主副标题 + 立即选购/探索故事 CTA + 品质背书条）',
      '交互式产品陈列与多维筛选（按烘焙度/风味/品类/价格筛选排序 + 真实产品摄影图 + 快速加购与详情弹窗）',
      '品牌特色互动工具或工艺专题（如冲煮参数计算器 / 风味雷达图 / 原料溯源时间线，而非纯文字灌水）',
      '真实顾客评价 / 线下门店信息 / 订阅礼遇区',
      '质感多列品牌页脚（门店营业时间、配送说明、会员订阅表单、版权与品牌字标）',
    ],
    initialDataContract:
      '至少预置 6~8 款地道真实商品（含产地/规格/风味描述/冲煮或搭配建议/价格/库存与真实摄影图）、3~4 条真实顾客反馈、2 家线下空间信息；严禁出现破图、占位符英文或空白推荐区。',
    signatureInteractions: [
      '多维筛选 + 实时关键词搜索 + 点击卡片打开高质感商品详情 Dialog（可选规格/研磨度/甜度并加入购物袋）',
      '右侧滑出式购物袋 Sheet（增减数量、满减包邮进度条、模拟下单校验与订单确认 Toast，状态持久化至 `localStorage`）',
      '内置 1 个高关联互动微工具（例如咖啡手冲粉水比计时器、餐饮订座日历或礼盒定制器）提升产品完整度',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/catalog.ts',
      'src/components/Header.tsx',
      'src/components/HeroBanner.tsx',
      'src/components/ProductCatalog.tsx',
      'src/components/CraftShowcase.tsx',
      'src/components/CartSheet.tsx',
      'src/components/Footer.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'card', 'tabs', 'dialog', 'sheet', 'slider', 'sonner'],
    recommendedMotion: ['blur-fade', 'marquee', 'number-ticker'],
  },

  interactive_game_tool: {
    id: 'interactive_game_tool',
    label: '互动街机小游戏 / 抽奖机 / 趣味交互微工具',
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '居中或双栏高精度实体机台/工作台主舞台，首屏打开即见可直接操作的精致物理质感机身与实时仪表读数（余额、连胜、倍数、音效开关），绝不用廉价紫粉渐变背景配空白框敷衍。',
    mandatoryModules: [
      '顶部精炼控制台（品牌标志 + 筹码/积分实时数字滚动 `NumberTicker` + 免费补充筹码 + 音效开关 + 规则/赔率弹窗按钮）',
      '高质感核心交互主舞台（如老虎机必须具备金属/木纹/霓虹拉杆或机台质感、3~5 列平滑逐列停转卷轴动画、中奖连线高亮光效与 `canvas-confetti` 大奖粒子）',
      '完整策略与投注控制区（下注额档位、倍投/全押、自动连转 Auto-Spin 开关与次数、极速模式 Turbo Toggle）',
      '右侧或下方实时战绩与统计面板（预置 5~6 条精彩开奖/对战历史记录、胜率/最高单次收益/连胜统计，严禁打开就是空白的“还没有战绩”）',
      '赔率表/玩法说明/成就徽章弹窗（Dialog）与每日任务/成就进度条',
    ],
    initialDataContract:
      '开局预置充裕初始筹码/积分（如 2,500）、6~8 种高辨识度主题符号或关卡元素（用精细矢量图标 + 明确色彩层次，严禁裸 Emoji 凑数）、5~6 条历史高光战绩与 4 个可解锁成就。',
    signatureInteractions: [
      '真实渐进式物理动画与节奏（例如老虎机逐列依次减速停稳、接近大奖时的 Suspense 延迟与微震动）',
      '内置 Web Audio API 轻量合成音效（按键清脆音、滚动节奏音、中奖和弦音，支持一键静音，零外链音频依赖）',
      '完整键盘快捷键支持（如 Space 触发主操作）、赔率/规则弹窗、`localStorage` 自动存档与破产一键领救济金',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/gameConfig.ts',
      'src/utils/soundEngine.ts',
      'src/components/MachineStage.tsx',
      'src/components/ControlDeck.tsx',
      'src/components/HistoryStatsPanel.tsx',
      'src/components/PaytableDialog.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'card', 'dialog', 'tabs', 'switch', 'progress', 'sonner'],
    recommendedMotion: ['number-ticker', 'border-beam', 'shimmer-button'],
  },

  workspace_dashboard: {
    id: 'workspace_dashboard',
    label: '专业 SaaS 工作台 / 数据分析看板 / 管理系统',
    expectsRealPhotography: false,
    recommendedTheme: 'light',
    heroComposition:
      '标准侧边栏 + 顶部命令栏（支持搜索过滤与时间范围切换）+ 4 列高对比 KPI 指标卡（带 `tabular-nums` 与环比趋势）+ 主趋势图与业务明细表首屏完整呈现。',
    mandatoryModules: [
      '可折叠左侧导航栏（含工作区标识、5~6 个真实可切换视图模块与移动端抽屉）',
      '顶部操作条（全局搜索框、时间窗口切换 7D/30D/90D、快捷新建按钮、通知状态）',
      '顶部核心 KPI 指标带（4 个关键业务指标、同比/环比胶囊、微趋势指示）',
      '双图可视化区（`recharts` 面积/折线趋势图 + 占比柱状/饼图，外层容器固定 `h-72 w-full min-w-0` 防塌陷）',
      '交互式业务数据表与详情侧边抽屉（支持状态筛选、排序、关键词搜索、行内快捷操作、新增记录 Dialog 与编辑抽屉）',
    ],
    initialDataContract:
      '预置 10~12 条字段完整、贴近真实业务场景的初始记录（中文人名/企业名自然真实），以及 12~14 个时间点的真实波动趋势数据，确保每个切换视图与筛选条件都有饱满数据呈现。',
    signatureInteractions: [
      '左侧导航切换不同业务子视图（同步 `window.location.hash` 支持前进/后退），时间范围切换联动刷新全部图表与 KPI',
      '数据表支持多条件筛选、列排序、批量勾选、点击行滑出详情 Sheet 并可实时变更状态或新建记录写入 `localStorage`',
      '支持一键导出 CSV / 复制汇总报表并弹出 `sonner` Toast 提示',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/dashboardData.ts',
      'src/components/Sidebar.tsx',
      'src/components/TopBar.tsx',
      'src/components/KpiGrid.tsx',
      'src/components/AnalyticsCharts.tsx',
      'src/components/RecordsTable.tsx',
      'src/components/RecordDetailSheet.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'card', 'input', 'select', 'tabs', 'table', 'sheet', 'dialog', 'sonner'],
    recommendedMotion: ['number-ticker', 'animated-background'],
  },

  editorial_portfolio: {
    id: 'editorial_portfolio',
    label: '编辑部杂志 / 创意工作室 / 设计师作品集',
    expectsRealPhotography: true,
    recommendedTheme: 'light',
    heroComposition:
      '克制留白与戏剧性衬线/展示排版比例（非对称网格 + 精选真实摄影作品主视觉 + 清晰定位宣言与项目直达入口），用极细分割线与留白建立画廊级高级感。',
    mandatoryModules: [
      '极简固定顶栏（工作室字标 + 作品/方法论/关于/联系 4 项 + 可用状态绿点）',
      '编辑部风格首屏宣言 + 代表作摄影主锚点（带年份、地点与核心专长标签）',
      '非对称作品画廊（按品类筛选 + 真实摄影封面 + 悬停微缩放 + 点击展开完整案例研究抽屉/弹窗）',
      '服务流程 / 设计理念 / 获奖与客户名录（紧凑排布或 Marquee 展示）',
      '合作咨询表单（带项目预算/周期选择器、实时校验与提交反馈）与巨型字标页脚',
    ],
    initialDataContract:
      '预置 6 个完整项目案例（含客户、年份、角色、挑战/方案/量化结果、真实摄影封面图）、4 项核心能力与 3 条客户证言。',
    signatureInteractions: [
      '品类筛选切换画廊并平滑过渡，点击任意项目打开沉浸式案例详情弹窗（含项目指标、画廊切换与下一案例跳转）',
      '底部或弹窗内合作咨询表单支持选择服务类型、预算区间、表单验证与模拟提交确认',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/projects.ts',
      'src/components/Header.tsx',
      'src/components/HeroEditorial.tsx',
      'src/components/WorkGallery.tsx',
      'src/components/CaseStudyDialog.tsx',
      'src/components/ContactFooter.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'dialog', 'tabs', 'input', 'textarea', 'sonner'],
    recommendedMotion: ['blur-fade', 'marquee', 'text-effect'],
  },

  saas_landing: {
    id: 'saas_landing',
    label: '现代 SaaS / AI 产品官网与发布页',
    expectsRealPhotography: false,
    recommendedTheme: 'dark',
    heroComposition:
      '高信噪比产品首屏：精炼价值主张（`text-balance`）+ 副标题 + 主次 CTA + 紧跟的高保真交互式产品演示画布（真实可点选 Tab/代码/实时预览，而非空壳静态方框）。',
    mandatoryModules: [
      '悬浮毛玻璃胶囊导航（Logo + 4~5 核心锚点 + 登录/免费试用双按钮 + 移动端抽屉）',
      'Hero 首屏 + 真实可交互产品演示工作台（带 `BorderBeam` 焦点边框，支持切换 2~3 个功能场景实时看输出变化）',
      '客户信任墙（`Marquee` 品牌条）+ 不对称 Bento 核心特性网格（`BentoGrid` / `MagicCard`）',
      '工作流对比或量化性能指标区（含 `NumberTicker` 关键数字）',
      '透明定价方案区（月付/年付切换实时折算价格 + 推荐档高亮 + 权益清单）与可折叠 FAQ',
      '收束转化 CTA Banner + 多列品牌页脚',
    ],
    initialDataContract:
      '预置 6 个 Bento 特性、3 个可实时切换体验的交互 Demo 场景、3 档透明定价方案（含月付/年付折扣）、6 条真实业务 FAQ 与 4 条具名客户证言。',
    signatureInteractions: [
      '首屏内嵌迷你交互沙盘（用户点击即可切换场景、调节参数或运行模拟演示并看到实时结果变化）',
      '定价区月付/年付 Switch 实时更新全部价格，点击方案弹出预约演示/试用申请 Dialog 并支持表单校验',
    ],
    fileStructureHint: [
      'src/index.css',
      'src/data/landingData.ts',
      'src/components/Navbar.tsx',
      'src/components/HeroDemo.tsx',
      'src/components/FeatureBento.tsx',
      'src/components/PricingSection.tsx',
      'src/components/FaqAndFooter.tsx',
      'src/App.tsx',
    ],
    recommendedUiKit: ['button', 'badge', 'card', 'tabs', 'switch', 'accordion', 'dialog', 'sonner'],
    recommendedMotion: ['border-beam', 'marquee', 'magic-card', 'blur-fade', 'number-ticker'],
  },
};

/**
 * 基于用户需求精准匹配领域执行蓝图（零 LLM 延迟，100% 确定性）。
 */
export function resolveDomainBlueprint(userPrompt: string): DomainExecutionRecipe {
  const text = userPrompt.toLowerCase();

  // 优先识别 6 类专业图形/引擎驱动型应用，绝不误落入普通营销官网或静态页面模板
  if (
    /(3d\s*地球|三维地球|立体地球|地球仪|数字地球|太阳系|行星系统|星系漫游|3d\s*(?:模型|场景|展台|展厅|展示|可视化|建筑|室内|漫游|粒子|汽车|球鞋|产品|图表|地图|城市|迷宫|魔方|球体|宇宙)|webgl|three\.?js|着色器|shader|glsl|3d\s*globe|3d\s*earth|solar\s*system|3d\s*model|3d\s*viewer|3d\s*showcase|interactive\s*globe)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.spatial_3d;
  }

  if (
    /(地理地图|交互地图|地图导航|地图选址|物流追踪|全球航线|航班追踪|热力地图|gis|行政区划图|旅游路线图|轨迹回放|世界地图|中国地图|leaflet|geo\s*map|world\s*map|flight\s*tracker|route\s*map|choropleth)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.geo_map;
  }

  if (
    /(知识图谱|关系图谱|力导向图|节点编排|工作流画布|工作流编辑器|流程图编辑器|流程图|思维导图|脑图|架构图编辑器|网络拓扑|依赖图|状态机画布|react\s*flow|xyflow|node\s*editor|workflow\s*builder|mind\s*map|knowledge\s*graph|force\s*graph|mermaid)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.graph_network;
  }

  if (
    /(k线|蜡烛图|股票行情|加密货币行情|量化交易|金融终端|交易终端|热力图|桑基图|雷达图|漏斗图|实时大屏|数据大屏|可视化大屏|echarts|candlestick|trading\s*terminal|order\s*book|sankey|heatmap)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.pro_dataviz;
  }

  if (
    /(合成器|电子琴|钢琴键盘|鼓机|节拍编排|音频频谱|音乐可视化|混音台|调音台|节拍器|调音器|daw|web\s*audio|tone\.?js|synthesizer|drum\s*machine|sequencer|audio\s*visualizer|piano)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.audio_studio;
  }

  if (
    /(物理引擎|物理模拟|刚体碰撞|粒子系统|粒子效果|流体模拟|生命游戏|元胞自动机|像素画板|绘画白板|画板工具|矢量绘图|弹球物理|沙盒物理|matter\.?js|particle\s*system|fluid\s*sim|physics\s*sim|drawing\s*board|whiteboard|pixel\s*art|game\s*of\s*life)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.canvas_creative;
  }

  if (
    /(音乐节|演唱会|演出|livehouse|票务|购票|音乐会|话剧|戏剧|艺术节|漫展|展会|峰会|festival|concert|ticket|lineup|gig)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.event_ticketing;
  }

  if (
    /(老虎机|转盘|抽奖|大转盘|扭蛋|刮刮乐|棋牌|扑克|麻将|小游戏|街机|贪吃蛇|俄罗斯方块|2048|扫雷|五子棋|象棋|弹球|打砖块|节奏大师|计算器|番茄钟|slot\s*machine|arcade|roulette|blackjack|casino|puzzle\s*game|mini\s*game)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.interactive_game_tool;
  }

  if (
    /(咖啡|烘焙|茶饮|奶茶|餐厅|餐饮|美食|火锅|日料|甜品|面包|酒馆|酒吧|民宿|酒店|花店|香氛|护肤|美妆|买手店|服饰|商城|电商|旗舰店|门店|零售|茶室|诊所|健身房|瑜伽|coffee|cafe|roaster|bakery|restaurant|bistro|hotel|boutique|ecommerce|storefront|shop)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.brand_storefront;
  }

  if (
    /(仪表盘|看板|后台|管理系统|crm|erp|oa|工单|运维|监控|财务|报表|数据分析|工作台|排班|库存|进销存|订单管理|项目管理|任务看板|dashboard|analytics|admin\s*panel|kanban|workspace|console)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.workspace_dashboard;
  }

  if (
    /(作品集|个人主页|摄影师|设计师|建筑师|创意工作室|设计工作室|画廊|展览|杂志|博客|播客|portfolio|editorial|magazine|gallery|agency|architect)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.editorial_portfolio;
  }

  return DOMAIN_RECIPES.saas_landing;
}

/**
 * 为已配置媒体服务但上游尚未产出 mediaPlan 的视觉强依赖品类合成 2~3 条高质感摄影预生图计划。
 */
export function synthesizeDomainMediaPlan(
  recipe: DomainExecutionRecipe,
  userPrompt: string,
  selectedStyle?: StyleDirectionCardOption | null,
): DesignMediaPlanItem[] {
  if (!recipe.expectsRealPhotography) {
    return [];
  }

  const moodHint =
    selectedStyle?.themeMode === 'dark'
      ? 'dramatic moody studio lighting, deep rich shadows, editorial photography'
      : 'soft natural daylight, warm editorial lighting, refined magazine photography';
  const subjectSnippet = userPrompt.replace(/\s+/g, ' ').trim().slice(0, 90);
  const styleSuffix = `${moodHint}, high resolution, 35mm lens, shallow depth of field, no text, no watermark, no logos`;

  switch (recipe.id) {
    case 'event_ticketing':
      return [
        {
          slot: 'hero_stage',
          mode: 'generate',
          aspectRatio: '16:9',
          promptOrQuery: `Wide cinematic outdoor indie music festival main stage at dusk twilight, dramatic golden amber and electric cyan volumetric lighting beams over enthusiastic crowd silhouettes, atmospheric concert haze, inspired by: ${subjectSnippet}, ${styleSuffix}`,
        },
        {
          slot: 'lineup_band_1',
          mode: 'generate',
          aspectRatio: '4:3',
          promptOrQuery: `Indie rock band performing live on an atmospheric festival stage with warm spotlight backlighting, electric guitar and vintage microphone silhouette, authentic documentary live music photography, ${styleSuffix}`,
        },
        {
          slot: 'festival_atmosphere',
          mode: 'generate',
          aspectRatio: '4:3',
          promptOrQuery: `Vibrant evening outdoor music festival grounds with string lights, vinyl records stall and happy festival audience enjoying sunset music vibes, cinematic lifestyle concert photography, ${styleSuffix}`,
        },
      ];

    case 'brand_storefront': {
      const lower = userPrompt.toLowerCase();
      if (/(咖啡|烘焙|coffee|cafe|roaster)/i.test(lower)) {
        return [
          {
            slot: 'hero_flagship',
            mode: 'generate',
            aspectRatio: '16:9',
            promptOrQuery: `Artisanal specialty coffee roastery pour-over bar, sunlit ceramic dripper blooming freshly ground coffee on warm oak counter with linen textures, Kinfolk magazine style photography, ${styleSuffix}`,
          },
          {
            slot: 'product_signature_1',
            mode: 'generate',
            aspectRatio: '4:3',
            promptOrQuery: `Close-up macro editorial product photo of freshly roasted single-origin whole coffee beans beside minimalist matte craft packaging and handmade stoneware espresso cup on travertine stone, ${styleSuffix}`,
          },
          {
            slot: 'craft_atmosphere',
            mode: 'generate',
            aspectRatio: '4:3',
            promptOrQuery: `Warm sunlit minimalist specialty coffee cafe interior with copper coffee roaster drum, wooden shelves and barista pouring velvety latte art, architectural interior photography, ${styleSuffix}`,
          },
        ];
      }
      return [
        {
          slot: 'hero_flagship',
          mode: 'generate',
          aspectRatio: '16:9',
          promptOrQuery: `Editorial flagship lifestyle brand hero scene capturing: ${subjectSnippet}, tactile natural materials, refined architectural composition, commercial magazine photography, ${styleSuffix}`,
        },
        {
          slot: 'product_feature_1',
          mode: 'generate',
          aspectRatio: '4:3',
          promptOrQuery: `Minimalist luxury commercial studio product photography representing: ${subjectSnippet}, artisanal craft details on sculptural stone surface, ${styleSuffix}`,
        },
        {
          slot: 'brand_story_space',
          mode: 'generate',
          aspectRatio: '4:3',
          promptOrQuery: `Atmospheric boutique flagship store and craft workshop interior for: ${subjectSnippet}, architectural lighting and warm textures, ${styleSuffix}`,
        },
      ];
    }

    case 'editorial_portfolio':
      return [
        {
          slot: 'hero_showcase',
          mode: 'generate',
          aspectRatio: '16:9',
          promptOrQuery: `Minimalist architectural and design studio showcase photograph for: ${subjectSnippet}, sculptural concrete and warm gallery daylight, gallery monograph photography, ${styleSuffix}`,
        },
        {
          slot: 'featured_work_1',
          mode: 'generate',
          aspectRatio: '4:3',
          promptOrQuery: `High-end editorial brand identity and art direction still life showcase for: ${subjectSnippet}, fine art paper and architectural shadows, ${styleSuffix}`,
        },
      ];

    default:
      return [];
  }
}

/**
 * 格式化为精炼高密度的领域成品契约，直接注入执行上下文确保每类应用一次交付即达到商用成品完整度。
 */
export function formatDomainExecutionRecipeBlock(recipe: DomainExecutionRecipe): string {
  const lines: string[] = [
    `## 品类商用成品执行蓝图（自动匹配：${recipe.label}）`,
  ];
  if (recipe.recommendedEngine) {
    lines.push(`- **首选专业技术引擎（必须真实接入，严禁静态图或 CSS 假实现）**：${recipe.recommendedEngine}`);
  }
  lines.push(
    `- **首屏构图公式**：${recipe.heroComposition}`,
    `- **必须交付的完整模块**：\n${recipe.mandatoryModules.map((m, i) => `  ${i + 1}. ${m}`).join('\n')}`,
    `- **初始预置数据硬契约**：${recipe.initialDataContract}`,
    `- **核心交互闭环**：\n${recipe.signatureInteractions.map((s) => `  - ${s}`).join('\n')}`,
    `- **推荐多文件架构**：${recipe.fileStructureHint.map((f) => `\`${f}\``).join('、')}`,
    `- **推荐内置原语**：UI 组件 ${recipe.recommendedUiKit.map((c) => `\`@/components/ui/${c}\``).join('、')}${
      recipe.recommendedMotion.length > 0
        ? `；动效焦点（精选 1~3 处）${recipe.recommendedMotion.map((m) => `\`@/components/motion/${m}\``).join('、')}`
        : ''
    }`,
  );
  return lines.join('\n');
}
