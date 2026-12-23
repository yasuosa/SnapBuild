import type { StyleDirectionCardOption } from '@snapbuild/shared';
import type { DesignMediaPlanItem } from './designInspiration.js';

export type DomainBlueprintId =
  | 'event_ticketing'
  | 'brand_storefront'
  | 'interactive_game_tool'
  | 'workspace_dashboard'
  | 'editorial_portfolio'
  | 'saas_landing';

export interface DomainExecutionRecipe {
  id: DomainBlueprintId;
  label: string;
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

  if (
    /(音乐节|演唱会|演出|livehouse|票务|购票|音乐会|话剧|戏剧|艺术节|漫展|展会|峰会|festival|concert|ticket|lineup|gig)/i.test(
      text,
    )
  ) {
    return DOMAIN_RECIPES.event_ticketing;
  }

  if (
    /(老虎机|转盘|抽奖|大转盘|扭蛋|刮刮乐|棋牌|扑克|麻将|小游戏|街机|贪吃蛇|俄罗斯方块|2048|扫雷|五子棋|象棋|弹球|打砖块|节奏大师|计算器|番茄钟|节拍器|调音器|slot\s*machine|arcade|roulette|blackjack|casino|puzzle\s*game|mini\s*game)/i.test(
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
  return [
    `## 品类商用成品执行蓝图（自动匹配：${recipe.label}）`,
    `- **首屏构图公式**：${recipe.heroComposition}`,
    `- **必须交付的完整模块**：\n${recipe.mandatoryModules.map((m, i) => `  ${i + 1}. ${m}`).join('\n')}`,
    `- **初始预置数据硬契约**：${recipe.initialDataContract}`,
    `- **核心交互闭环**：\n${recipe.signatureInteractions.map((s) => `  - ${s}`).join('\n')}`,
    `- **推荐多文件架构**：${recipe.fileStructureHint.map((f) => `\`${f}\``).join('、')}`,
    `- **推荐内置原语**：UI 组件 ${recipe.recommendedUiKit.map((c) => `\`@/components/ui/${c}\``).join('、')}；动效焦点（精选 2~3 处）${recipe.recommendedMotion.map((m) => `\`@/components/motion/${m}\``).join('、')}`,
  ].join('\n');
}
