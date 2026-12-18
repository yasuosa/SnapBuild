import type { BackendStack, FrontendStack } from '@snapbuild/shared';

export interface ScenarioTemplate {
  id: string;
  title: string;
  description: string;
  category: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  prompt: string;
}

export const SCENARIO_TEMPLATES: ScenarioTemplate[] = [
  {
    id: 'saas-dashboard',
    title: 'SaaS 运营数据看板',
    description: '核心指标卡、Recharts 增长折线与柱状图、时间区间切换及实时订单表格',
    category: '数据分析',
    frontendStack: 'react-ts',
    backendStack: 'none',
    prompt:
      '构建一个极简专业深色风格的 SaaS 运营数据看板：顶部含时间范围筛选（7天/30天/90天）与导出按钮，上方 4 张核心 KPI 指标卡片（MRR、活跃用户、转化率、客单价，带环比增减），中间使用 Recharts 展示收入增长折线图与渠道来源柱状图，下方展示可搜索筛选的最近订阅记录表格。',
  },
  {
    id: 'kanban-board',
    title: '敏捷任务协作看板',
    description: '多列状态流转、优先级筛选、搜索过滤与创建/编辑任务抽屉',
    category: '团队协作',
    frontendStack: 'react-ts',
    backendStack: 'none',
    prompt:
      '设计一个 Linear 风格的敏捷任务协作看板，包含「待规划 / 进行中 / 评审中 / 已完成」四列，支持按关键字搜索和优先级（高/中/低）筛选，支持点击流转任务状态、新增任务弹窗以及任务详情查看，使用精致的 1px 边框与清晰信息层次。',
  },
  {
    id: 'pricing-landing',
    title: '开发者工具定价落地页',
    description: '月付/年付折扣切换、三档方案对比矩阵与交互式 FAQ 手风琴',
    category: '商业落地页',
    frontendStack: 'react-ts',
    backendStack: 'none',
    prompt:
      '打造一个 Vercel 极简风格的开发者云平台定价页：包含顶部导航栏、高对比度主标题、月付/年付（省 20%）计费切换、Free / Pro（主推高亮）/ Enterprise 三档定价卡片、完整功能对比表格以及可折叠展开的常见计费问题 FAQ。',
  },
  {
    id: 'fullstack-task-fastapi',
    title: '全栈任务管理应用',
    description: 'React TS 前端界面 + Python FastAPI 后端接口与 Pydantic 模型',
    category: '全栈工程',
    frontendStack: 'react-ts',
    backendStack: 'python-fastapi',
    prompt:
      '构建一个全栈任务管理应用：前端采用 React + TypeScript 实现任务增删改查、状态分组、标签筛选与完成度统计，并内置离线本地降级数据层确保预览可直接交互；后端同步产出基于 Python FastAPI + Pydantic 的 RESTful API 源码、数据模型与 requirements.txt。',
  },
  {
    id: 'vue-focus-workbench',
    title: 'Vue 3 番茄钟与效率工作台',
    description: 'Vue 3 Composition API 倒计时、专注任务清单与每日专注统计',
    category: '效率工具',
    frontendStack: 'vue-ts',
    backendStack: 'none',
    prompt:
      '使用 Vue 3 + TypeScript 打造一个极简专注效率工作台：包含可切换「专注 25 分钟 / 短休 5 分钟 / 长休 15 分钟」的环形番茄计时器（支持开始、暂停、重置）、今日专注任务清单（可新增、勾选完成、设为当前专注项）以及当日已完成番茄数统计面板。',
  },
  {
    id: 'html-portfolio',
    title: '极简设计师作品集主页',
    description: '原生 HTML/CSS/JS 单页，含作品分类筛选画廊、详情弹窗与联系表单',
    category: '原生单页',
    frontendStack: 'html',
    backendStack: 'none',
    prompt:
      '使用原生 HTML、CSS 与 JavaScript 构建一个克制高级的独立产品设计师个人作品集单页：包含极简个人简介与可承接状态徽标、按类别（全部 / Web 应用 / 设计系统 / 移动端）动态筛选的精选作品网格、点击展开项目详情弹窗以及带前端校验的联系表单。',
  },
];
