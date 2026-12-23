import type { BackendStack, FrontendStack } from '@snapbuild/shared';

export interface ScenarioTemplate {
  id: string;
  title: string;
  description: string;
  category: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  prompt: string;
  aestheticTag?: string;
  swatches?: [string, string, string];
  recommendedStyleSlug?: string;
}

export const SCENARIO_TEMPLATES: ScenarioTemplate[] = [
  {
    id: 'editorial-coffee-roastery',
    title: '精品咖啡烘焙品牌旗舰店',
    description: '暖调编辑风排版、产区风味筛选、冲煮曲线详情与侧滑购物袋抽屉',
    category: '品牌电商',
    aestheticTag: '暖感生活',
    swatches: ['#FAF6F0', '#EFE5D8', '#C25934'],
    recommendedStyleSlug: 'ui-style-warm-lifestyle-product',
    frontendStack: 'react-ts',
    backendStack: 'none',
    prompt:
      '打造一个高质感暖调生活美学风格的独立精品咖啡烘焙品牌旗舰店：采用米白纸感画布（#FAF6F0）、深烘焙咖啡棕主字（#1F1915）与陶土红强调色（#C25934），标题使用 Instrument Serif / Playfair Display 衬线体搭配精致中文排布与充足留白；包含全幅视觉首屏与当季单品故事、按烘焙度（浅烘/中烘/深烘）与风味调性筛选的咖啡豆画廊（使用 /placeholder.svg 带暖色调参数或细腻矢量插画）、点击展开的风味雷达与冲煮参数弹窗，以及可实时增减数量的侧滑购物袋抽屉。',
  },
  {
    id: 'audio-quant-instrument',
    title: '量化策略与实时监控终端',
    description: '精密暗色仪表质感、Recharts 收益曲线与成交柱图、高频盘口流水',
    category: '数据终端',
    aestheticTag: '精密仪器',
    swatches: ['#0B0D0F', '#181C21', '#FF6B2C'],
    recommendedStyleSlug: 'ui-style-dark-instrument-audio',
    frontendStack: 'react-ts',
    backendStack: 'none',
    prompt:
      '构建一个精密暗色硬件仪器风格的量化策略与交易监控终端：采用深邃曜石黑背景（#0B0D0F）、精细磨砂面板（#14171C）、荧光橙/祖母绿状态指示灯，数字与代码全程使用 JetBrains Mono 与 tabular-nums 对齐，大标题使用 Space Grotesk；包含 1D/1W/1M/1Y 周期切换与策略启停开关、4 张高信息密度 KPI 遥测卡片（净值、夏普比率、最大回撤、实时延迟）、Recharts 策略累计收益面积图与每日成交分布柱状图，以及支持搜索与方向筛选的实时委托成交明细表。',
  },
  {
    id: 'pop-music-festival',
    title: '独立音乐节互动票务站',
    description: '高饱和波普跳色、舞台阵容分日切换、盲盒歌单试听与多档选票弹窗',
    category: '活动票务',
    aestheticTag: '活力波普',
    swatches: ['#FFFBEB', '#FACC15', '#2563EB'],
    recommendedStyleSlug: 'ui-style-playful-bright-pop',
    frontendStack: 'react-ts',
    backendStack: 'none',
    prompt:
      '设计一个充满能量感的高饱和波普与新粗野美学音乐节官方票务落地页：暖黄纸底（#FFFBEB）搭配亮黄（#FACC15）、钴蓝（#2563EB）与粗实墨黑描边和硬偏移阴影（2px solid #09090B），主视觉使用超大号 Space Grotesk 展示字与动态演出时间跑马灯；支持 Day 1 / Day 2 / Day 3 舞台阵容时间轴切换、收藏心仪乐队生成个人观演行程单、早鸟/双日通票/VIP 票档对比与可交互购票结算弹窗。',
  },
  {
    id: 'fullstack-editorial-studio',
    title: '全栈内容策展与项目空间',
    description: '报刊网格轻盈办公界面 + Python FastAPI 接口与 Pydantic 数据契约',
    category: '全栈工程',
    aestheticTag: '编辑报刊',
    swatches: ['#F6F3EC', '#E9E4D8', '#141413'],
    recommendedStyleSlug: 'ui-style-editorial-newspaper',
    frontendStack: 'react-ts',
    backendStack: 'python-fastapi',
    prompt:
      '构建一个编辑报刊网格风格的全栈内容策展与团队项目协作空间：前端采用 React + TypeScript，使用典雅纸白底色（#F6F3EC）、极细墨黑网格分割线与高对比衬线标题，支持项目提案的增删改查、编辑阶段看板流转（选题/撰稿/审校/已刊发）、标签筛选与字数/进度统计，内置离线本地降级数据层（检测 window.__SNAP_SANDBOX__ 时零网络报错无缝交互）；后端同步产出基于 Python FastAPI + Pydantic 的 RESTful API 源码、数据模型与 requirements.txt。',
  },
  {
    id: 'vue-botanical-focus',
    title: 'Vue 3 森系禅意专注手账',
    description: '自然有机鼠尾草配色、环形呼吸计时器、专注任务清单与每日复盘',
    category: '效率工具',
    aestheticTag: '山野森系',
    swatches: ['#F3F5EE', '#DFE7DA', '#2F5D46'],
    recommendedStyleSlug: 'ui-style-nature-outdoor-green',
    frontendStack: 'vue-ts',
    backendStack: 'none',
    prompt:
      '使用 Vue 3 + TypeScript 打造一个山野森系有机美学的禅意专注工作台与手账：采用温润鼠尾草浅绿底色（#F3F5EE）、苔藓深绿主色（#2F5D46）与暖陶土点缀（#B86B4B），搭配柔和圆角与清晰衬线/等宽混排；包含可切换「深度专注 25m / 林间小憩 5m / 漫步长休 15m」的 SVG 呼吸光环倒计时（支持开始、暂停、重置与专注沉浸模式）、今日专注事项清单（支持新增、勾选完成、置顶当前专注项）以及当日专注时长分布与心情微记。',
  },
  {
    id: 'html-architecture-gallery',
    title: '建筑与空间事务所作品集',
    description: '暗调石墨策展美学、非对称画廊栅格、全屏专论弹窗与委托咨询单',
    category: '原生单页',
    aestheticTag: '暗调画廊',
    swatches: ['#111214', '#1F2126', '#C8B69E'],
    recommendedStyleSlug: 'ui-style-dark-gallery-graphite',
    frontendStack: 'html',
    backendStack: 'none',
    prompt:
      '使用原生 HTML、CSS 与 JavaScript 构建一个美术馆策展级的建筑与空间设计事务所官网单页：采用深石墨暗色画布（#111214）、哑光暖石色点缀（#C8B69E）与超大号 Instrument Serif 衬线英中混排首屏；包含非对称比例建筑作品画廊、按类别（全部 / 文化建筑 / 室内空间 / 公共装置）丝滑筛选、点击开启沉浸式项目专论与参数抽屉，以及带实时表单校验的委托合作咨询区。',
  },
];
