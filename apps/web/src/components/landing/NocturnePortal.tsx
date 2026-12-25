import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Blocks,
  Bot,
  Check,
  ClipboardList,
  Compass,
  Eye,
  FolderUp,
  GitFork,
  Heart,
  Layers,
  Loader2,
  Paperclip,
  Plus,
  Server,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  BACKEND_STACKS,
  FRONTEND_STACKS,
  type BackendStack,
  type FrontendStack,
  type PublicShowcaseItem,
} from '@snapbuild/shared';
import { useVoiceInput } from '../../hooks/useVoiceInput';
import { api } from '../../lib/api';
import {
  extractClipboardAttachmentFiles,
  extractDataTransferAttachmentFiles,
  prepareFileListForUpload,
} from '../../lib/attachmentFiles';
import { cn } from '../../lib/cn';
import {
  getStyleSkillLabel,
  getStyleSkillVisualMeta,
  isStyleSkillSlug,
  partitionSkills,
} from '../../lib/styleSkills';
import { SCENARIO_TEMPLATES, type ScenarioTemplate } from '../../lib/templates';
import { formatRelativeTime } from '../../lib/time';
import { savePendingAction, useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import {
  DRAFT_ROUTING_KEY,
  resolveEffectivePlatformRouting,
  useWorkspaceStore,
} from '../../stores/useWorkspaceStore';
import '../../styles/nocturne.css';
import { AttachmentTray } from '../chat/AttachmentTray';
import { ComposerModelPill } from '../chat/ComposerModelPill';
import { VisualStylePicker } from '../chat/VisualStylePicker';
import {
  insertTranscriptAtTextareaCursor,
  VoiceInputButton,
  VoiceRecordingStatusBar,
} from '../chat/VoiceInputButton';
import { StackBadge } from '../common/StackBadge';
import { SiteAnnouncementBar } from '../layout/SiteAnnouncementBar';
import {
  NocturneChristmasGarland,
  NocturneChristmasOverlay,
} from './NocturneChristmasOverlay';
import { NocturneLivingScene } from './NocturneLivingScene';
import { NocturnePortalHeader } from './NocturnePortalHeader';

const PREFILL_PROMPT_STORAGE_KEY = 'snapbuild_prefill_prompt';

const HERO_WHISPERS: Array<{
  label: string;
  prompt: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
}> = [
  {
    label: '三维行星轨道仪',
    prompt:
      '用 Three.js 构建一个可拖拽旋转的 3D 昼夜地球，包含真实昼夜光照、流动云层、大气辉光、夜间城市灯光锚点与太阳方位滑块',
    frontendStack: 'react-ts',
    backendStack: 'none',
  },
  {
    label: '山屿精品烘焙',
    prompt:
      '打造一座暖调生活美学风格的独立精品咖啡烘焙品牌旗舰店，包含当季单品故事、按烘焙度与风味筛选的豆单画廊、冲煮参数计算器与侧滑购物袋',
    frontendStack: 'react-ts',
    backendStack: 'none',
  },
  {
    label: '建筑事务所画廊',
    prompt:
      '构建一个瑞士极简策展级建筑与空间事务所作品集，包含非对称建筑作品画廊、按类别筛选、沉浸式项目专论抽屉与委托咨询单',
    frontendStack: 'react-ts',
    backendStack: 'none',
  },
  {
    label: '全栈协作看板',
    prompt:
      '构建一个 React + Python FastAPI 全栈项目协作看板，支持任务筛选、阶段流转、详情编辑与完整 REST API 源码',
    frontendStack: 'react-ts',
    backendStack: 'python-fastapi',
  },
];

const FEATURED_3D_EARTH_TEMPLATE: ScenarioTemplate = {
  id: 'nocturne-3d-earth',
  title: '三维行星轨道仪',
  description: 'Three.js 实时昼夜光照、大气散射辉光、城市锚点与轨道视角交互',
  category: '3D 与视觉',
  aestheticTag: '深空 WebGL',
  swatches: ['#050609', '#1E3E6E', '#D4B084'],
  frontendStack: 'react-ts',
  backendStack: 'none',
  prompt:
    '使用 Three.js 构建一个高质感暗夜轨道风格的 3D 交互地球页面：包含自定义昼夜着色器、流动半透明云层、大气边缘散射辉光、星空背景、23.4° 地轴倾角与若干可点选的城市灯光锚点卡片；右下角提供极简深色磨砂控制条支持开关自转、云层、拖动太阳方位角度与一键复位视角，兼容桌面、平板与移动端。',
};

const ALCHEMY_STAGES = [
  {
    num: '01',
    short: '落墨起意',
    title: '审美系统与构图推演',
    desc: '动笔写代码之前，先规划整站字体层级、留白节奏、明暗极性与材质色板，并可先出三套风格样稿由你拍板，拒绝千篇一律的模板腔。',
    bullets: [
      '自动固化 DESIGN.md 视觉规范与字阶节奏',
      '支持首版三卡视觉预选与风格技能挂载',
      '自然语言、设计稿截图与本地目录多模态输入',
    ],
  },
  {
    num: '02',
    short: '瞬时织造',
    title: '真实隔离容器与全栈热更新',
    desc: '每个会话运行在独立真实工作区内，按需直装 Three.js、图表与动效生态，前后端源码完整可读、零魔改，随时可一键导出部署。',
    bullets: [
      '支持 React TS、Vue 3、Node、FastAPI 与 Go 全栈',
      '实时 Vite HMR 预览，改完局部即时热刷',
      '原生源码目录结构，无私有限定运行时绑定',
    ],
  },
  {
    num: '03',
    short: '三端显影',
    title: '实机多视口巡检与像素精修',
    desc: '生成完成后自动在真实浏览器中滚动巡检桌面、平板与手机画面，捕捉破图、重叠与对比度缺陷并就地自愈，交给你即可直接发布的成品。',
    bullets: [
      '桌面端全页分段滚动实拍与移动端无溢出检验',
      '支持预览画面 AI 点选局部精修与任意节点回溯',
      '一键生成独立公开链接分享与社区复刻',
    ],
  },
] as const;

const ARCHITECTURE_STEPS = [
  {
    num: '01',
    title: '真实全栈隔离沙箱',
    desc: '完整容器运行独立依赖树与 Vite 热更新，按需安装开源图形与动画生态，前后端源码一气呵成。',
    filename: 'workspace.sandbox.ts',
    code: [
      "import { mountWorkspace } from '@snapbuild/sandbox';",
      '',
      'const env = await mountWorkspace({',
      "  frontend: 'react-ts',",
      "  backend: 'python-fastapi',",
      "  packages: ['three', 'lucide-react'],",
      '  hmr: true,',
      '});',
      '',
      '// 容器就绪，实时预览通道已连通',
      'await env.verifyBuild();',
    ],
  },
  {
    num: '02',
    title: '首版三卡视觉预选',
    desc: '面对模糊灵感时，先呈现三套气质迥异的实景样稿，选定审美基调再展开全量工程编码。',
    filename: 'design.direction.ts',
    code: [
      "import { planDesignDirections } from '@snapbuild/studio';",
      '',
      'const directions = await planDesignDirections({',
      "  prompt: '独立建筑事务所官网与空间画廊',",
      '  variants: 3,',
      "  polarity: ['nocturne', 'warm-stone', 'swiss-grid'],",
      '});',
      '',
      '// 锁定方向后固化 DESIGN.md 进入构建',
      'await directions.commitSelected();',
    ],
  },
  {
    num: '03',
    title: 'AI 点选精修与节点回溯',
    desc: '直接在实时预览画面上点中任意元素提出微调，且每一次迭代都保留完整快照，随时无损回退。',
    filename: 'inspect.rewind.ts',
    code: [
      "import { refineElement, rewindVersion } from '@snapbuild/studio';",
      '',
      'await refineElement({',
      "  target: 'src/components/HeroSection.tsx',",
      "  instruction: '调轻主标题字重，扩大底部呼吸留白',",
      '});',
      '',
      '// 任意历史节点支持一键回溯并继续分叉',
      'await rewindVersion({ to: ' + "'v2'" + ' });',
    ],
  },
  {
    num: '04',
    title: 'Skill 审美插件与 MCP 能力市场',
    desc: '自由挂载视觉审美规范、AI 实时生图、专业代码审校与外部 MCP 协议工具，按场景拓展工坊边界。',
    filename: 'extensions.manifest.ts',
    code: [
      "import { loadExtensions } from '@snapbuild/marketplace';",
      '',
      'export default loadExtensions({',
      "  skills: ['ui-design-system', 'editorial-craft'],",
      "  media: { generateImage: true, optimizeWebp: true },",
      "  mcpServers: ['design-tokens', 'docs-search'],",
      '});',
    ],
  },
] as const;

const FLAGSHIP_PLATE_ORDER = [
  'nocturne-3d-earth',
  'editorial-coffee-roastery',
  'html-architecture-gallery',
  'pop-music-festival',
] as const;

const FLAGSHIP_PLATE_META: Record<
  string,
  {
    imageSrc: string;
    imageAlt: string;
    eyebrow: string;
    tag: string;
    objectPosition: string;
  }
> = {
  'nocturne-3d-earth': {
    imageSrc: '/assets/gallery-plate-earth.webp',
    imageAlt: '三维行星轨道仪实景视觉封面',
    eyebrow: 'TERRA ORBITAL · 400 KM',
    tag: '3D · WEBGL',
    objectPosition: '50% 50%',
  },
  'editorial-coffee-roastery': {
    imageSrc: '/assets/gallery-plate-roastery.webp',
    imageAlt: '山屿精品咖啡烘焙品牌旗舰店视觉封面',
    eyebrow: 'SHANYU ROASTERY · SINGLE ORIGIN',
    tag: 'BRAND · EDITORIAL',
    objectPosition: '64% 58%',
  },
  'html-architecture-gallery': {
    imageSrc: '/assets/gallery-plate-architecture.webp',
    imageAlt: '建筑与空间事务所作品集光影画廊封面',
    eyebrow: 'MOSHI ARCHITECTS · KYOTO / ZURICH',
    tag: 'ARCHITECTURE · ARCHIVE',
    objectPosition: '54% 50%',
  },
  'pop-music-festival': {
    imageSrc: '/assets/gallery-plate-festival.webp',
    imageAlt: '独立音乐节互动票务站现场光束舞台视觉封面',
    eyebrow: 'SOUNDWAVE LIVE · WEST BUND',
    tag: 'LIVE · TICKETING',
    objectPosition: '50% 72%',
  },
};

type GalleryFilter = 'all' | '3d' | 'brand' | 'app';

function classifyTemplateFilter(tpl: ScenarioTemplate): Exclude<GalleryFilter, 'all'> {
  if (tpl.id === 'nocturne-3d-earth' || tpl.category.includes('3D')) return '3d';
  if (
    tpl.id === 'editorial-coffee-roastery' ||
    tpl.id === 'html-architecture-gallery' ||
    tpl.category.includes('品牌') ||
    tpl.category.includes('单页')
  ) {
    return 'brand';
  }
  return 'app';
}

export interface NocturnePortalProps {
  onNavigate?: (path: string) => void;
}

export function NocturnePortal({ onNavigate }: NocturnePortalProps = {}) {
  const draftFrontendStack = useWorkspaceStore((s) => s.draftFrontendStack);
  const draftBackendStack = useWorkspaceStore((s) => s.draftBackendStack);
  const setDraftFrontendStack = useWorkspaceStore((s) => s.setDraftFrontendStack);
  const setDraftBackendStack = useWorkspaceStore((s) => s.setDraftBackendStack);
  const createSessionAndGenerate = useWorkspaceStore((s) => s.createSessionAndGenerate);
  const selectSession = useWorkspaceStore((s) => s.selectSession);
  const sessions = useWorkspaceStore((s) => s.sessions);
  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const modelRouting = useWorkspaceStore((s) => s.modelRouting);
  const sessionRoutingOverrides = useWorkspaceStore((s) => s.sessionRoutingOverrides);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const agentMode = useWorkspaceStore((s) => s.agentMode);
  const setAgentMode = useWorkspaceStore((s) => s.setAgentMode);
  const skills = useWorkspaceStore((s) => s.skills);
  const selectedSkillSlugs = useWorkspaceStore((s) => s.selectedSkillSlugs);
  const selectStyleSkill = useWorkspaceStore((s) => s.selectStyleSkill);
  const skipStylePreview = useWorkspaceStore((s) => s.skipStylePreview);
  const setSkipStylePreview = useWorkspaceStore((s) => s.setSkipStylePreview);
  const removeSkillSlug = useWorkspaceStore((s) => s.removeSkillSlug);
  const setSkillsModalOpen = useWorkspaceStore((s) => s.setSkillsModalOpen);
  const customTemplates = useWorkspaceStore((s) => s.customTemplates);
  const siteConfig = useWorkspaceStore((s) => s.siteConfig);
  const openMarketplace = useWorkspaceStore((s) => s.openMarketplace);
  const draftAttachments = useWorkspaceStore((s) => s.draftAttachments);
  const uploadingAttachments = useWorkspaceStore((s) => s.uploadingAttachments);
  const attachmentNotice = useWorkspaceStore((s) => s.attachmentNotice);
  const addDraftFiles = useWorkspaceStore((s) => s.addDraftFiles);
  const removeDraftAttachment = useWorkspaceStore((s) => s.removeDraftAttachment);
  const removeDraftFolder = useWorkspaceStore((s) => s.removeDraftFolder);
  const clearDraftNotice = useWorkspaceStore((s) => s.clearDraftNotice);

  const authenticated = useAuthStore((s) => s.authenticated);
  const authConfig = useAuthStore((s) => s.authConfig);
  const guestTrialRemaining = useAuthStore((s) => s.guestTrialRemaining);
  const quota = useAuthStore((s) => s.quota);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [headerLightMode, setHeaderLightMode] = useState(false);
  const [activeStage, setActiveStage] = useState(0);
  const [activeArchStep, setActiveArchStep] = useState(0);
  const [galleryFilter, setGalleryFilter] = useState<GalleryFilter>('all');

  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const [advPopoverOpen, setAdvPopoverOpen] = useState(false);
  const [stackPopoverOpen, setStackPopoverOpen] = useState(false);
  const [stackPopoverCoords, setStackPopoverCoords] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);

  const [showcaseItems, setShowcaseItems] = useState<PublicShowcaseItem[]>([]);
  const [showcaseLoading, setShowcaseLoading] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const gallerySectionRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const stackTriggerRef = useRef<HTMLButtonElement | null>(null);
  const stackPopoverRef = useRef<HTMLDivElement | null>(null);
  const uploadMenuRef = useRef<HTMLDivElement | null>(null);
  const advPopoverRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);

  const voice = useVoiceInput({
    onResult: (transcript) => {
      insertTranscriptAtTextareaCursor({
        textarea: textareaRef.current,
        currentValue: promptRef.current,
        transcript,
        onChange: (nextVal) => {
          setPrompt(nextVal);
        },
      });
    },
  });

  const voiceCancelRef = useRef(voice.cancel);
  voiceCancelRef.current = voice.cancel;
  useEffect(() => {
    if (submitting) {
      voiceCancelRef.current();
    }
  }, [submitting]);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const prefill = window.sessionStorage.getItem(PREFILL_PROMPT_STORAGE_KEY);
      if (prefill && prefill.trim()) {
        setPrompt(prefill.trim());
        window.sessionStorage.removeItem(PREFILL_PROMPT_STORAGE_KEY);
        window.requestAnimationFrame(() => {
          textareaRef.current?.focus();
        });
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  // 监听内部滚动容器：驱动顶栏悬浮胶囊形态与暖石区亮暗翻转
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const onScroll = () => {
      const y = container.scrollTop;
      setScrolled(y > 48);

      const galleryEl = gallerySectionRef.current;
      if (galleryEl) {
        const top = galleryEl.offsetTop - 36;
        const bottom = galleryEl.offsetTop + galleryEl.offsetHeight - 44;
        setHeaderLightMode(y >= top && y < bottom);
      }
    };

    onScroll();
    container.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  // Portal 技术栈弹窗定位
  useEffect(() => {
    if (!stackPopoverOpen) {
      setStackPopoverCoords(null);
      return;
    }

    const updatePosition = () => {
      const trigger = stackTriggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(340, window.innerWidth - 24);
      const estimatedHeight = 264;
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const openUpward = spaceBelow < estimatedHeight && rect.top > estimatedHeight + 16;
      const top = openUpward
        ? Math.max(12, rect.top - estimatedHeight - 8)
        : Math.min(window.innerHeight - estimatedHeight - 12, rect.bottom + 8);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      setStackPopoverCoords({ top, left, width });
    };

    updatePosition();

    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        stackPopoverRef.current &&
        !stackPopoverRef.current.contains(target) &&
        stackTriggerRef.current &&
        !stackTriggerRef.current.contains(target)
      ) {
        setStackPopoverOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStackPopoverOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [stackPopoverOpen]);

  useEffect(() => {
    if (!uploadMenuOpen && !advPopoverOpen) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (uploadMenuOpen && uploadMenuRef.current && !uploadMenuRef.current.contains(target)) {
        setUploadMenuOpen(false);
      }
      if (advPopoverOpen && advPopoverRef.current && !advPopoverRef.current.contains(target)) {
        setAdvPopoverOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setUploadMenuOpen(false);
        setAdvPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [uploadMenuOpen, advPopoverOpen]);

  useEffect(() => {
    let cancelled = false;
    setShowcaseLoading(true);
    void api
      .getPublicShowcase(6)
      .then((res) => {
        if (!cancelled) {
          setShowcaseItems(res.items ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setShowcaseItems([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setShowcaseLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const navigateToExplore = useCallback(() => {
    if (onNavigate) {
      onNavigate('/explore');
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', '/explore');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }, [onNavigate]);

  const scrollToSection = useCallback((sectionId: string) => {
    const container = scrollRef.current;
    if (!container) return;
    if (sectionId === 'act-hero') {
      container.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const target = container.querySelector<HTMLElement>(`#${sectionId}`);
    if (target) {
      container.scrollTo({ top: Math.max(0, target.offsetTop), behavior: 'smooth' });
    }
  }, []);

  const focusComposer = useCallback(() => {
    scrollToSection('act-hero');
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 360);
  }, [scrollToSection]);

  const enabledStyleSkills = useMemo(
    () => partitionSkills(skills.filter((s) => s.enabled)).styleSkills,
    [skills],
  );
  const skillBySlug = useMemo(() => new Map(skills.map((s) => [s.slug, s])), [skills]);
  const selectedStyleSlug = useMemo(
    () => selectedSkillSlugs.find(isStyleSkillSlug) ?? null,
    [selectedSkillSlugs],
  );
  const selectedEngineeringSlugs = useMemo(
    () => selectedSkillSlugs.filter((slug) => !isStyleSkillSlug(slug)),
    [selectedSkillSlugs],
  );

  const activeFrontendLabel =
    FRONTEND_STACKS.find((s) => s.id === draftFrontendStack)?.shortLabel ?? 'React TS';
  const activeBackendLabel =
    BACKEND_STACKS.find((s) => s.id === draftBackendStack)?.shortLabel ?? '纯前端';

  const modeLabel = agentMode === 'plan' ? '规划' : agentMode === 'fast' ? '快速' : '构建';
  const advSummaryLabel =
    !selectedStyleSlug && !skipStylePreview ? `${modeLabel} · 3卡预选` : modeLabel;

  const recentSessions = sessions.slice(0, 3);

  const allGalleryTemplates = useMemo<
    Array<ScenarioTemplate & { isMarketplace?: boolean; filterCat: Exclude<GalleryFilter, 'all'> }>
  >(() => {
    const curated: Array<
      ScenarioTemplate & { isMarketplace?: boolean; filterCat: Exclude<GalleryFilter, 'all'> }
    > = [
      { ...FEATURED_3D_EARTH_TEMPLATE, isMarketplace: false, filterCat: '3d' },
      ...SCENARIO_TEMPLATES.map((tpl) => ({
        ...tpl,
        isMarketplace: false,
        filterCat: classifyTemplateFilter(tpl),
      })),
    ];
    const existingIds = new Set(curated.map((t) => t.id));
    const market = customTemplates
      .filter((tpl) => tpl.enabled && !existingIds.has(tpl.slug))
      .map((tpl) => {
        const mapped: ScenarioTemplate = {
          id: `market-${tpl.id}`,
          title: tpl.title,
          description: tpl.description,
          category: tpl.tags[0] || '市场模板',
          frontendStack: tpl.frontendStack,
          backendStack: tpl.backendStack,
          prompt: tpl.prompt,
        };
        return {
          ...mapped,
          isMarketplace: true,
          filterCat: classifyTemplateFilter(mapped),
        };
      });
    return [...curated, ...market];
  }, [customTemplates]);

  const visibleGalleryTemplates = useMemo(() => {
    if (galleryFilter === 'all') return allGalleryTemplates;
    return allGalleryTemplates.filter((t) => t.filterCat === galleryFilter);
  }, [allGalleryTemplates, galleryFilter]);

  const { visibleFlagshipPlates, visibleIndexTemplates } = useMemo(() => {
    const orderMap = new Map<string, number>(
      FLAGSHIP_PLATE_ORDER.map((id, index) => [id, index]),
    );
    const flagships = visibleGalleryTemplates
      .filter((tpl) => orderMap.has(tpl.id))
      .sort((a, b) => (orderMap.get(a.id) ?? 99) - (orderMap.get(b.id) ?? 99));
    const ledger = visibleGalleryTemplates.filter((tpl) => !orderMap.has(tpl.id));
    return {
      visibleFlagshipPlates: flagships,
      visibleIndexTemplates: ledger,
    };
  }, [visibleGalleryTemplates]);

  const draftRouting = resolveEffectivePlatformRouting({
    providers,
    activeProviderId,
    modelRouting,
    sessionOverride: sessionRoutingOverrides[DRAFT_ROUTING_KEY],
  });

  const needsLoginForGenerate =
    !authenticated && authConfig.requireLogin && (guestTrialRemaining ?? 0) <= 0;
  const isGuestTrialMode =
    !authenticated && authConfig.requireLogin && (guestTrialRemaining ?? 0) > 0;

  const canSubmit =
    (prompt.trim().length > 0 || draftAttachments.length > 0) &&
    !submitting &&
    !uploadingAttachments;

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    if ((!trimmed && draftAttachments.length === 0) || submitting || uploadingAttachments) return;

    if (needsLoginForGenerate) {
      savePendingAction({
        type: 'generate',
        prompt: trimmed,
        frontendStack: draftFrontendStack,
        backendStack: draftBackendStack,
        mode: agentMode,
        ...(selectedSkillSlugs.length > 0 ? { skillSlugs: [...selectedSkillSlugs] } : {}),
      });
      openAuthModal('login', '登录后将自动为你开始生成');
      return;
    }

    if (isGuestTrialMode) {
      toast.info(
        '正在以游客身份体验生成',
        `当前剩余 ${guestTrialRemaining} 次免费试玩，登录后可保存云端会话并解锁更多额度`,
      );
    }

    setSubmitting(true);
    try {
      await createSessionAndGenerate({
        prompt: trimmed,
        frontendStack: draftFrontendStack,
        backendStack: draftBackendStack,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const guardGuestAttachmentUpload = (): boolean => {
    if (!needsLoginForGenerate) return false;
    toast.info('请先登录后上传附件', '登录账号后即可粘贴截图或拖入本地项目源码');
    openAuthModal('login', '登录后即可上传参考截图与代码附件');
    return true;
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      if (!guardGuestAttachmentUpload()) {
        const prepared = prepareFileListForUpload(fileList);
        void addDraftFiles(prepared.files, prepared.relativePaths, prepared.skipped);
      }
    }
    e.target.value = '';
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (submitting) return;
    const batch = extractClipboardAttachmentFiles(e.clipboardData);
    if (!batch) return;
    const plainText = e.clipboardData.getData('text/plain');
    if (!plainText) {
      e.preventDefault();
    }
    if (guardGuestAttachmentUpload()) return;
    void addDraftFiles(batch.files, batch.relativePaths, batch.skipped);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (submitting || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (submitting || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (submitting || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (guardGuestAttachmentUpload()) return;
    void extractDataTransferAttachmentFiles(e.dataTransfer).then((prepared) => {
      if (prepared.files.length > 0 || prepared.skipped.length > 0) {
        void addDraftFiles(prepared.files, prepared.relativePaths, prepared.skipped);
      }
    });
  };

  const handleWhisperClick = (whisper: (typeof HERO_WHISPERS)[number]) => {
    if (submitting) return;
    setDraftFrontendStack(whisper.frontendStack);
    setDraftBackendStack(whisper.backendStack);
    setPrompt(whisper.prompt);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(whisper.prompt.length, whisper.prompt.length);
      }
    });
  };

  const handleTemplateClick = async (tpl: ScenarioTemplate) => {
    if (submitting) return;
    setDraftFrontendStack(tpl.frontendStack);
    setDraftBackendStack(tpl.backendStack);

    const hasRecommendedStyle = Boolean(
      !selectedStyleSlug &&
        tpl.recommendedStyleSlug &&
        enabledStyleSkills.some((s) => s.slug === tpl.recommendedStyleSlug),
    );
    const effectiveTemplateSkills = hasRecommendedStyle
      ? [tpl.recommendedStyleSlug!, ...selectedEngineeringSlugs].slice(0, 3)
      : [...selectedSkillSlugs];

    if (needsLoginForGenerate) {
      setPrompt(tpl.prompt);
      savePendingAction({
        type: 'generate',
        prompt: tpl.prompt,
        frontendStack: tpl.frontendStack,
        backendStack: tpl.backendStack,
        mode: agentMode,
        ...(effectiveTemplateSkills.length > 0 ? { skillSlugs: effectiveTemplateSkills } : {}),
        title: tpl.title,
      });
      openAuthModal('login', '登录后将自动为你开始生成');
      return;
    }

    if (isGuestTrialMode) {
      toast.info(
        '正在以游客身份体验生成',
        `当前剩余 ${guestTrialRemaining} 次免费试玩，登录后可保存云端会话并解锁更多额度`,
      );
    }

    setSubmitting(true);
    try {
      await createSessionAndGenerate({
        prompt: tpl.prompt,
        frontendStack: tpl.frontendStack,
        backendStack: tpl.backendStack,
        title: tpl.title,
        ignoreDraftAttachments: true,
        ...(hasRecommendedStyle ? { skillSlugsOverride: effectiveTemplateSkills } : {}),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const currentStage = ALCHEMY_STAGES[activeStage] ?? ALCHEMY_STAGES[0];
  const currentArch = ARCHITECTURE_STEPS[activeArchStep] ?? ARCHITECTURE_STEPS[0];
  const christmasEnabled = siteConfig?.enableChristmasEffects ?? true;

  return (
    <div
      ref={scrollRef}
      className="relative h-full w-full overflow-y-auto overflow-x-hidden scroll-smooth bg-black text-white"
    >
      {/* 隐藏文件与文件夹选择器 */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
        aria-hidden="true"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
        aria-hidden="true"
      />

      <SiteAnnouncementBar />

      {/* 圣诞节多景深晶体飘雪与暖香槟金星芒层（后台站点配置可一键热开关） */}
      <NocturneChristmasOverlay enabled={christmasEnabled} lightSurface={headerLightMode} />

      {/* 首屏透明无框，滚动后收敛为 COMPUTE / Optimus 居中悬浮玻璃胶囊 */}
      <NocturnePortalHeader
        scrolled={scrolled}
        lightMode={headerLightMode}
        drawerOpen={drawerOpen}
        onOpenDrawer={() => setDrawerOpen(true)}
        onCloseDrawer={() => setDrawerOpen(false)}
        onScrollToSection={scrollToSection}
        onFocusComposer={focusComposer}
        onNavigate={onNavigate}
      />

      {/* =================================================================== */}
      {/* 第一幕 · 100% 全幅电影级暗夜微光花树首屏（对标 COMPUTE 质感）        */}
      {/* =================================================================== */}
      <section
        id="act-hero"
        className="relative flex min-h-dvh w-full flex-col justify-between overflow-hidden bg-black nocturne-subtle-grid"
      >
        {/* 100% 全幅 Google Flow 1080p 首尾同帧无缝循环电影视频（真实 3D 玉兰花瓣飘落与微光草坡拂动） */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <NocturneLivingScene
            videoSrc="/assets/hero-night-tree.mp4"
            posterSrc="/assets/hero-night-tree.webp?v=2"
            variant="tree"
            priority
          />
          {/* 仅对左上方暗空叠加克制暗角，完整保留花树与底缘微光野花草坡的高清锐利质感 */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(58% 72% at 16% 42%, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0.24) 52%, rgba(0,0,0,0) 100%)',
            }}
          />
          <div className="absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/62 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black via-black/28 to-transparent" />
        </div>

        {/* 圣诞节顶缘极细流光星灯弧链 */}
        {christmasEnabled && <NocturneChristmasGarland />}

        {/* 主内容区：极度克制的左对齐大字排 + 静谧烟熏玻璃指令栏 */}
        <div className="relative z-10 mx-auto flex w-full max-w-[1440px] flex-1 items-center px-6 pt-28 pb-24 sm:px-10 lg:px-14">
          <div className="w-full max-w-[620px]">
            {/* 极简细线眉标 + 圣诞节日轻徽标 */}
            <div className="mb-6 flex flex-wrap items-center gap-3">
              <span className="h-px w-6 bg-white/30" />
              <span className="font-mono text-[11.5px] tracking-[0.06em] text-white/55">
                对话即造物 · 实时全栈交互引擎
              </span>
              {christmasEnabled && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#f5d89a]/35 bg-[#f5d89a]/10 px-2.5 py-0.5 font-mono text-[10.5px] tracking-[0.06em] text-[#fde8bc] backdrop-blur-md">
                  <span aria-hidden="true">❄</span>
                  <span>MERRY CHRISTMAS</span>
                </span>
              )}
            </div>

            {/* 对标 COMPUTE 的纯粹轻盈纯白大字排（去粗黑、去金渐变） */}
            <h1 className="text-[44px] sm:text-[62px] lg:text-[74px] font-normal leading-[1.08] tracking-[-0.035em] text-white">
              <span className="block">一念落笔，</span>
              <span className="block">万物成真。</span>
            </h1>

            {/* 静谧通透的烟熏玻璃指令台 */}
            <div
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={cn(
                'nocturne-command-bar mt-9 rounded-2xl p-3.5 sm:p-4',
                isDraggingFiles && 'border-white/50 ring-2 ring-white/20',
              )}
            >
              {isDraggingFiles && (
                <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-white/45 bg-black/90 px-6 text-center backdrop-blur-sm">
                  <Upload className="h-5 w-5 text-white/80" />
                  <p className="text-[13.5px] text-white">松开即可上传参考图、文件或本地代码目录</p>
                  <p className="text-[11.5px] text-white/45">自动忽略 node_modules / .git</p>
                </div>
              )}

              {selectedSkillSlugs.length > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5 border-b border-white/[0.08] pb-2.5">
                  <span className="text-[11px] text-white/40">已挂载</span>
                  {selectedSkillSlugs.map((slug) => {
                    const info = skillBySlug.get(slug);
                    const styleSkill = isStyleSkillSlug(slug);
                    const styleMeta = styleSkill ? getStyleSkillVisualMeta(info ?? slug) : null;
                    return (
                      <span
                        key={slug}
                        title={info ? `${info.name}：${info.description}` : `/${slug}`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] pl-2 pr-1 py-0.5 text-[11px] text-white/85"
                      >
                        {styleMeta ? (
                          <span className="inline-flex shrink-0 items-center -space-x-1">
                            {styleMeta.swatches.map((hex, idx) => (
                              <span
                                key={`${hex}-${idx}`}
                                style={{ backgroundColor: hex }}
                                className="h-2.5 w-2.5 rounded-full border border-black/30"
                              />
                            ))}
                          </span>
                        ) : (
                          <span className="text-white/55">✦</span>
                        )}
                        <span>{styleSkill ? getStyleSkillLabel(slug, info) : `/${slug}`}</span>
                        <button
                          type="button"
                          onClick={() => removeSkillSlug(slug)}
                          className="rounded-full p-0.5 text-white/45 hover:bg-white/10 hover:text-white cursor-pointer"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {(draftAttachments.length > 0 || uploadingAttachments || attachmentNotice) && (
                <div className="mb-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2">
                  <AttachmentTray
                    attachments={draftAttachments}
                    uploading={uploadingAttachments}
                    notice={attachmentNotice}
                    disabled={submitting}
                    onRemoveAttachment={(id) => void removeDraftAttachment(id)}
                    onRemoveFolder={(folder) => void removeDraftFolder(folder)}
                    onClearNotice={clearDraftNotice}
                  />
                  {draftAttachments.some((item) => item.kind === 'image') &&
                    !quota?.isByokActive &&
                    (agentMode === 'plan'
                      ? !draftRouting.thinking.supportsVision
                      : agentMode === 'fast'
                        ? !draftRouting.execution.supportsVision
                        : !draftRouting.execution.supportsVision ||
                          (draftRouting.dualAgentEnabled &&
                            draftRouting.isDualDistinct &&
                            !draftRouting.thinking.supportsVision)) && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2 text-[11px] text-white/60">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <Eye className="h-3.5 w-3.5 shrink-0 text-white/75" />
                          {draftRouting.enableVisionBridge && draftRouting.vision ? (
                            <span className="truncate">
                              将自动组合视觉模型（
                              <span className="font-mono text-white">
                                {draftRouting.vision.model || draftRouting.vision.providerName}
                              </span>
                              ）解析参考图
                            </span>
                          ) : (
                            <span className="truncate">当前模型不支持看图，图片将按文件名参考</span>
                          )}
                        </span>
                        {!(draftRouting.enableVisionBridge && draftRouting.vision) && (
                          <button
                            type="button"
                            onClick={() => setSettingsOpen(true)}
                            className="shrink-0 font-medium text-white hover:underline cursor-pointer"
                          >
                            去组合视觉模型
                          </button>
                        )}
                      </div>
                    )}
                </div>
              )}

              <textarea
                ref={textareaRef}
                rows={2}
                value={prompt}
                disabled={submitting}
                onChange={(e) => {
                  setPrompt(e.target.value);
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={
                  agentMode === 'plan'
                    ? '描述你的产品构想，将先输出结构化方案，确认后再动手构建…'
                    : '描述你想创造的应用或网页，支持 Ctrl+V 粘贴参考图或拖入目录…'
                }
                className="min-h-[68px] w-full resize-none bg-transparent px-1.5 pt-1 pb-2 text-[14.5px] leading-relaxed text-white placeholder-white/35 outline-none"
              />

              <VoiceRecordingStatusBar voice={voice} className="mb-2" />

              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div ref={uploadMenuRef} className="relative">
                    <button
                      type="button"
                      disabled={submitting || uploadingAttachments}
                      onClick={() => {
                        setAdvPopoverOpen(false);
                        setUploadMenuOpen((v) => !v);
                      }}
                      title="上传参考截图、文件或本地代码目录"
                      aria-label="上传附件"
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-white/[0.04] text-white/65 hover:border-white/30 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>

                    {uploadMenuOpen && (
                      <div className="absolute left-0 bottom-10 z-30 w-48 rounded-xl border border-white/15 bg-[#0a0a0c]/96 p-1.5 shadow-2xl backdrop-blur-2xl">
                        <button
                          type="button"
                          onClick={() => {
                            setUploadMenuOpen(false);
                            if (!guardGuestAttachmentUpload()) {
                              fileInputRef.current?.click();
                            }
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] text-white/85 hover:bg-white/[0.07] cursor-pointer"
                        >
                          <Paperclip className="h-3.5 w-3.5 text-white/60" />
                          <span>上传截图或文件</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setUploadMenuOpen(false);
                            if (!guardGuestAttachmentUpload()) {
                              folderInputRef.current?.click();
                            }
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] text-white/85 hover:bg-white/[0.07] cursor-pointer"
                        >
                          <FolderUp className="h-3.5 w-3.5 text-white/60" />
                          <span>上传整个项目目录</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="[&_button]:h-8 [&_button]:w-8 [&_button]:rounded-full [&_button]:border-white/12 [&_button]:bg-white/[0.04] [&_button]:text-white/65 [&_button:hover]:border-white/30 [&_button:hover]:text-white">
                    <VoiceInputButton voice={voice} disabled={submitting} size="md" />
                  </div>

                  <button
                    ref={stackTriggerRef}
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setUploadMenuOpen(false);
                      setAdvPopoverOpen(false);
                      setStackPopoverOpen((prev) => !prev);
                    }}
                    title="选择目标前后端技术栈"
                    aria-expanded={stackPopoverOpen}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors cursor-pointer disabled:opacity-50',
                      stackPopoverOpen
                        ? 'border-white/40 bg-white/12 text-white'
                        : 'border-white/12 bg-white/[0.04] text-white/80 hover:border-white/30 hover:text-white',
                    )}
                  >
                    <span className="font-mono">{activeFrontendLabel}</span>
                    {draftBackendStack !== 'none' && (
                      <>
                        <span className="text-white/30">+</span>
                        <span className="font-mono text-white/75">{activeBackendLabel}</span>
                      </>
                    )}
                    <span className="text-[10px] text-white/45">▾</span>
                  </button>

                  {stackPopoverOpen &&
                    stackPopoverCoords &&
                    typeof document !== 'undefined' &&
                    createPortal(
                      <div
                        ref={stackPopoverRef}
                        style={{
                          top: stackPopoverCoords.top,
                          left: stackPopoverCoords.left,
                          width: stackPopoverCoords.width,
                        }}
                        className="fixed z-[80] rounded-2xl border border-white/15 bg-[#0a0a0c]/96 p-4 text-white shadow-2xl backdrop-blur-2xl space-y-3.5"
                      >
                        <div className="space-y-2">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-white/50">
                            <Layers className="h-3.5 w-3.5" />
                            <span>前端框架</span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {FRONTEND_STACKS.map((stack) => {
                              const active = draftFrontendStack === stack.id;
                              return (
                                <button
                                  key={stack.id}
                                  type="button"
                                  title={stack.description}
                                  onClick={() => {
                                    setDraftFrontendStack(stack.id);
                                  }}
                                  className={cn(
                                    'flex items-center justify-between rounded-xl border px-3 py-2 text-[12px] font-medium transition-colors cursor-pointer',
                                    active
                                      ? 'border-white bg-white text-black'
                                      : 'border-white/10 bg-white/[0.03] text-white/75 hover:border-white/25 hover:text-white',
                                  )}
                                >
                                  <span>{stack.shortLabel}</span>
                                  {active && <Check className="h-3.5 w-3.5" />}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-white/50">
                            <Server className="h-3.5 w-3.5" />
                            <span>后端服务</span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {BACKEND_STACKS.map((stack) => {
                              const active = draftBackendStack === stack.id;
                              return (
                                <button
                                  key={stack.id}
                                  type="button"
                                  title={stack.description}
                                  onClick={() => {
                                    setDraftBackendStack(stack.id);
                                  }}
                                  className={cn(
                                    'flex items-center justify-between rounded-xl border px-3 py-2 text-[12px] font-medium transition-colors cursor-pointer',
                                    active
                                      ? 'border-white/60 bg-white/15 text-white'
                                      : 'border-white/10 bg-white/[0.03] text-white/75 hover:border-white/25 hover:text-white',
                                  )}
                                >
                                  <span>{stack.shortLabel}</span>
                                  {active && <Check className="h-3.5 w-3.5 text-white" />}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>,
                      document.body,
                    )}

                  <div ref={advPopoverRef} className="relative">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setUploadMenuOpen(false);
                        setStackPopoverOpen(false);
                        setAdvPopoverOpen((prev) => !prev);
                      }}
                      title="构建模式、三卡风格预选、Skill 与模型配置"
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] transition-colors cursor-pointer disabled:opacity-50',
                        advPopoverOpen
                          ? 'border-white/40 bg-white/12 text-white'
                          : 'border-white/12 bg-white/[0.04] text-white/60 hover:border-white/30 hover:text-white',
                      )}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline text-[11.5px]">{advSummaryLabel}</span>
                    </button>

                    {advPopoverOpen && (
                      <div className="absolute left-0 bottom-10 z-30 w-[min(330px,88vw)] rounded-2xl border border-white/15 bg-[#0a0a0c]/96 p-4 text-white shadow-2xl backdrop-blur-2xl space-y-4">
                        <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5">
                          <span className="font-mono text-[10.5px] tracking-[0.14em] text-white/55 uppercase">
                            Build Options
                          </span>
                          <span className="text-[11px] text-white/40">按需微调</span>
                        </div>

                        <div className="space-y-1.5">
                          <div className="text-[11.5px] text-white/55">运行模式</div>
                          <div className="grid grid-cols-3 gap-1 rounded-xl bg-white/[0.05] p-1">
                            {(
                              [
                                { id: 'plan', label: '规划', icon: ClipboardList },
                                { id: 'agent', label: '构建', icon: Bot },
                                { id: 'fast', label: '快速', icon: Zap },
                              ] as const
                            ).map(({ id, label, icon: Icon }) => {
                              const active = agentMode === id;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  onClick={() => setAgentMode(id)}
                                  className={cn(
                                    'inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[12px] transition-colors cursor-pointer',
                                    active
                                      ? 'bg-white font-medium text-black'
                                      : 'text-white/60 hover:text-white',
                                  )}
                                >
                                  <Icon className="h-3 w-3" />
                                  <span>{label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {!selectedStyleSlug && (
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <div className="text-[12.5px] text-white/90">首版三卡视觉预选</div>
                              <div className="text-[11px] text-white/45">
                                动笔前先呈上三套风格样稿供挑选
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={!skipStylePreview}
                              onClick={() => setSkipStylePreview(!skipStylePreview)}
                              className={cn(
                                'h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors cursor-pointer',
                                !skipStylePreview ? 'bg-white' : 'bg-white/20',
                              )}
                            >
                              <span
                                className={cn(
                                  'block h-4 w-4 rounded-full bg-black transition-transform',
                                  !skipStylePreview ? 'translate-x-4' : 'translate-x-0',
                                )}
                              />
                            </button>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-3">
                          <div className="[&_button]:border-white/15 [&_button]:bg-white/[0.05] [&_button]:text-white/85">
                            <VisualStylePicker
                              styleSkills={enabledStyleSkills}
                              selectedStyleSlug={selectedStyleSlug}
                              disabled={submitting}
                              placement="top"
                              onSelect={selectStyleSkill}
                            />
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setAdvPopoverOpen(false);
                              setSkillsModalOpen(true);
                            }}
                            className="inline-flex h-7.5 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.05] px-2.5 text-[11.5px] text-white/85 hover:border-white/30 cursor-pointer"
                          >
                            <Sparkles className="h-3 w-3 text-white/65" />
                            <span>
                              Skill
                              {selectedEngineeringSlugs.length > 0
                                ? ` (${selectedEngineeringSlugs.length})`
                                : ''}
                            </span>
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] pt-3">
                          <span className="text-[11.5px] text-white/55">当前模型</span>
                          <div className="[&_button]:border-white/15 [&_button]:bg-white/[0.05] [&_button]:text-white/85">
                            <ComposerModelPill
                              routingKey={DRAFT_ROUTING_KEY}
                              disabled={submitting}
                              className="h-7.5 rounded-lg"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="ml-auto flex items-center gap-2">
                  {isGuestTrialMode && (
                    <button
                      type="button"
                      onClick={() => openAuthModal('login')}
                      className="hidden sm:inline-flex h-8 items-center gap-1 rounded-full border border-white/12 bg-white/[0.04] px-3 text-[11px] text-white/65 hover:border-white/30 hover:text-white cursor-pointer"
                    >
                      <span>免费试玩</span>
                      <span className="font-mono font-medium text-white">
                        {guestTrialRemaining}
                      </span>
                      <span>次</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit()}
                    className="inline-flex h-9 items-center gap-2 rounded-full bg-white px-5 text-[13px] font-medium text-black hover:bg-white/90 disabled:opacity-38 disabled:cursor-not-allowed transition-all cursor-pointer"
                  >
                    {submitting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <>
                        <span>落笔构建</span>
                        <span aria-hidden="true">→</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* 极克制单行灵感引信（无大块指标，不遮挡下方野花草坡） */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {HERO_WHISPERS.map((whisper) => (
                <button
                  key={whisper.label}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleWhisperClick(whisper)}
                  className="rounded-full border border-white/12 bg-black/45 px-3.5 py-1 text-[12px] text-white/65 backdrop-blur-md hover:border-white/35 hover:text-white transition-all cursor-pointer disabled:opacity-50"
                >
                  {whisper.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 轻若无物的左下角向下漫游提示（不加横线切碎底部的微光花海） */}
        <div className="relative z-10 mx-auto flex w-full max-w-[1440px] items-center justify-between px-6 pb-7 sm:px-10 lg:px-14">
          <button
            type="button"
            onClick={() => scrollToSection('act-alchemy')}
            className="group inline-flex items-center gap-2.5 font-mono text-[11px] tracking-[0.12em] text-white/45 hover:text-white transition-colors cursor-pointer"
          >
            <span>向下探索</span>
            <span className="transition-transform group-hover:translate-y-0.5">↓</span>
          </button>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 第二幕 · COMPUTE 级暗夜实景舞台「落笔之处，万物生长」                */}
      {/* =================================================================== */}
      <section id="act-alchemy" className="relative w-full bg-black pt-28 pb-24 sm:pt-36 sm:pb-32 lg:py-36">
        <div className="mx-auto max-w-[1440px] px-6 sm:px-10 lg:px-14">
          {/* 对标 COMPUTE 的巨幅双色调章头 + 右侧安静阐释 */}
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8 pb-16 sm:pb-20">
            <div>
              <div className="mb-5 flex items-center gap-3">
                <span className="h-px w-6 bg-white/30" />
                <span className="font-mono text-[11px] tracking-[0.12em] text-white/45 uppercase">
                  Capabilities
                </span>
              </div>
              <h2 className="text-[40px] sm:text-[56px] lg:text-[68px] font-normal leading-[1.04] tracking-[-0.035em] text-white">
                <span className="block">落笔之处，</span>
                <span className="block text-[#5a5a5a]">万物生长。</span>
              </h2>
            </div>
            <p className="max-w-[390px] text-[15px] leading-[1.8] text-[#8a8a8a]">
              不止于吐出零散代码片段。从审美体系规划、真实全栈容器热编织到三端实机巡检，每一步都在静默工坊中闭环完成。
            </p>
          </div>

          {/* 对标 COMPUTE Section 2：宽幅纯黑电影画框，右半屏 100% 实景发光苔藓悬崖 */}
          <div className="relative overflow-hidden border border-white/[0.09] bg-black min-h-[520px] sm:min-h-[560px] flex flex-col justify-between">
            {/* 零抖动 1080p 实景发光悬崖与柔和暮光微尘（避免 AI 视频细碎苔藓高频闪烁） */}
            <div aria-hidden="true" className="pointer-events-none absolute inset-0">
              <NocturneLivingScene
                posterSrc="/assets/section-cliff-moss.webp?v=3"
                variant="cliff"
              />
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'linear-gradient(90deg, #000000 0%, rgba(0,0,0,0.88) 32%, rgba(0,0,0,0.26) 52%, rgba(0,0,0,0) 68%)',
                }}
              />
              <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/75 via-black/22 to-transparent" />
            </div>

            {/* 顶部极简 01 / 02 / 03 切换索引 */}
            <div className="relative z-10 flex flex-wrap items-center gap-6 border-b border-white/[0.08] px-7 py-5 sm:px-12">
              {ALCHEMY_STAGES.map((stage, idx) => {
                const active = activeStage === idx;
                return (
                  <button
                    key={stage.num}
                    type="button"
                    onClick={() => setActiveStage(idx)}
                    className={cn(
                      'inline-flex items-baseline gap-2.5 text-[13px] transition-colors cursor-pointer',
                      active ? 'text-white' : 'text-white/38 hover:text-white/75',
                    )}
                  >
                    <span className="font-mono text-[11px]">{stage.num}</span>
                    <span>{stage.short}</span>
                  </button>
                );
              })}
            </div>

            {/* 左侧纯净排版内容（零花哨 SaaS 假卡片，把大片留白交还给右侧实景悬崖） */}
            <div
              key={activeStage}
              className="nocturne-stage-reveal relative z-10 max-w-[520px] px-7 py-12 sm:px-12 sm:py-16"
            >
              <div className="font-mono text-[12px] text-white/40">{currentStage.num}</div>
              <h3 className="mt-3 text-[28px] sm:text-[36px] font-normal leading-[1.18] tracking-[-0.025em] text-white">
                {currentStage.title}
              </h3>
              <p className="mt-5 text-[14.5px] leading-[1.85] text-[#9b9b9b]">
                {currentStage.desc}
              </p>

              <ul className="mt-8 space-y-2.5 border-t border-white/[0.09] pt-6 text-[13px] text-white/70">
                {currentStage.bullets.map((bullet) => (
                  <li key={bullet} className="flex items-center gap-3">
                    <span className="h-px w-3 bg-white/40 shrink-0" />
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="relative z-10 flex items-center justify-between px-7 pb-6 sm:px-12 font-mono text-[11px] text-white/35">
              <span>SNAPBUILD · SANDBOX ENGINE</span>
              <span className="hidden sm:inline">CLICK 01 / 02 / 03 TO INSPECT</span>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 第三幕 · 昼夜极性翻转「典藏造物画廊」（纯净暖石面 #F2F1EC，策展画册） */}
      {/* =================================================================== */}
      <section
        id="act-gallery"
        ref={gallerySectionRef}
        className="relative w-full bg-[#f2f1ec] text-[#0a0a0c] pt-28 pb-24 sm:pt-36 sm:pb-32"
      >
        <div className="mx-auto max-w-[1440px] px-6 sm:px-10 lg:px-14">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8 border-b border-black/10 pb-12">
            <div>
              <div className="mb-4 flex items-center gap-3">
                <span className="h-px w-6 bg-black/45" />
                <span className="font-mono text-[11px] tracking-[0.14em] text-[#787670] uppercase">
                  Curated Gallery · 03
                </span>
              </div>
              <h2 className="text-[31px] sm:text-[50px] lg:text-[58px] font-normal leading-[1.1] tracking-[-0.035em] text-[#0a0a0c]">
                不止于静态草图，
                <span className="block text-[#8c8a85]">每一帧皆可实时交互。</span>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'all', label: '全部典藏' },
                  { id: '3d', label: '3D 与视觉' },
                  { id: 'brand', label: '品牌旗舰' },
                  { id: 'app', label: '交互与全栈' },
                ] as const
              ).map((pill) => {
                const active = galleryFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setGalleryFilter(pill.id)}
                    className={cn(
                      'rounded-full px-4 py-1.5 text-[12.5px] transition-all cursor-pointer',
                      active
                        ? 'bg-[#0a0a0c] font-medium text-white'
                        : 'border border-black/12 bg-[#faf9f5]/80 text-[#52504c] hover:border-black/35 hover:bg-white',
                    )}
                  >
                    {pill.label}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => openMarketplace('template')}
                className="inline-flex items-center gap-1 rounded-full border border-black/12 bg-[#faf9f5]/80 px-3.5 py-1.5 text-[12px] text-[#52504c] hover:border-black/35 hover:bg-white hover:text-black transition-colors cursor-pointer"
              >
                <Blocks className="h-3.5 w-3.5" />
                <span>生态模板</span>
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* 已登录回归建筑索引条（取代散乱胶囊云，与 12 栏画廊严格对齐） */}
          {recentSessions.length > 0 && (
            <div className="mt-9">
              <div className="mb-3 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[10.5px] tracking-[0.14em] text-[#787670] uppercase">
                    Recent Studio
                  </span>
                  <span className="text-[12.5px] text-[#5c5a54]">继续你最近的造物</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  className="inline-flex items-center gap-1 text-[12px] text-[#6b6963] hover:text-[#0a0a0c] transition-colors cursor-pointer"
                >
                  <span>全部记录（{sessions.length}）</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div
                className={cn(
                  'grid grid-cols-1 overflow-hidden rounded-xl border border-black/10 bg-[#faf9f5]/85 divide-y md:divide-y-0 md:divide-x divide-black/10',
                  recentSessions.length === 1
                    ? 'md:grid-cols-1'
                    : recentSessions.length === 2
                      ? 'md:grid-cols-2'
                      : 'md:grid-cols-3',
                )}
              >
                {recentSessions.map((session, idx) => (
                  <button
                    key={session.id}
                    type="button"
                    onClick={() => void selectSession(session.id)}
                    className="group flex flex-col justify-between gap-2.5 px-5 py-4 text-left transition-colors hover:bg-white cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-[#85837d]">
                      <div className="flex items-center gap-2">
                        <span>{String(idx + 1).padStart(2, '0')}</span>
                        <span className="uppercase">{session.frontendStack}</span>
                        {session.latestVersionNumber > 0 && (
                          <span className="text-[#4c4a45]">v{session.latestVersionNumber}</span>
                        )}
                      </div>
                      <span>{formatRelativeTime(session.updatedAt)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate text-[14.5px] font-normal text-[#0a0a0c]">
                        {session.title}
                      </span>
                      <span className="shrink-0 text-[13px] text-black/40 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-black">
                        →
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 4 张策展级实景摄影旗舰展板（7:5 与 5:7 杂志错落，无粗糙文字贴片） */}
          {visibleFlagshipPlates.length > 0 && (
            <div className="mt-10 grid grid-cols-1 lg:grid-cols-12 gap-x-7 gap-y-11">
              {visibleFlagshipPlates.map((tpl, idx) => {
                const meta = FLAGSHIP_PLATE_META[tpl.id];
                const plateNum = String(idx + 1).padStart(2, '0');
                const isSingle = visibleFlagshipPlates.length === 1;
                const colSpan = isSingle
                  ? 'lg:col-span-12'
                  : visibleFlagshipPlates.length === 2
                    ? idx === 0
                      ? 'lg:col-span-7'
                      : 'lg:col-span-5'
                    : idx % 4 === 0 || idx % 4 === 3
                      ? 'lg:col-span-7'
                      : 'lg:col-span-5';

                return (
                  <article
                    key={tpl.id}
                    onClick={() => void handleTemplateClick(tpl)}
                    className={cn(colSpan, 'group flex flex-col cursor-pointer')}
                  >
                    <div
                      className={cn(
                        'relative w-full overflow-hidden rounded-xl border border-black/12 bg-[#0c0c0e]',
                        isSingle ? 'h-[380px] sm:h-[460px]' : 'h-[340px] sm:h-[410px]',
                      )}
                    >
                      <img
                        src={meta.imageSrc}
                        alt={meta.imageAlt}
                        loading="lazy"
                        decoding="async"
                        style={{ objectPosition: meta.objectPosition }}
                        className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-[1.035]"
                      />

                      {/* 轻柔顶缘暗角：确保 PLATE 编号在明暗摄影画面上皆清晰克制 */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 top-0 h-26 bg-gradient-to-b from-black/58 via-black/22 to-transparent"
                      />

                      {/* 悬停浮现底缘渐变与一键落笔入口，常态保持 100% 纯净摄影画幅 */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-36 bg-gradient-to-t from-black/72 via-black/22 to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100"
                      />

                      <div className="absolute inset-x-0 top-0 flex items-center justify-between px-5 pt-4 font-mono text-[10.5px] tracking-[0.14em] text-white/92 uppercase [text-shadow:0_1px_10px_rgba(0,0,0,0.55)]">
                        <span>PLATE {plateNum}</span>
                        <span className="text-white/75">{meta.tag}</span>
                      </div>

                      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 px-5 pb-5 opacity-0 translate-y-1.5 transition-all duration-300 group-hover:opacity-100 group-hover:translate-y-0">
                        <span className="hidden sm:inline font-mono text-[10.5px] tracking-[0.14em] text-white/80 uppercase">
                          {meta.eyebrow}
                        </span>
                        <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-[12px] font-medium text-[#0a0a0c] shadow-[0_8px_28px_rgba(0,0,0,0.34)]">
                          <span>一键同款落笔</span>
                          <span aria-hidden="true">→</span>
                        </span>
                      </div>
                    </div>

                    {/* 画册式极简图注（标题 + 简述 + 技术栈） */}
                    <div className="mt-4 px-0.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="min-w-0 flex items-baseline gap-2.5">
                          <span className="font-mono text-[11px] text-[#8a8882]">{plateNum}</span>
                          <h3 className="truncate text-[17px] font-normal tracking-[-0.015em] text-[#0a0a0c]">
                            {tpl.title}
                          </h3>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <StackBadge
                            frontendStack={tpl.frontendStack}
                            backendStack={tpl.backendStack}
                            compact
                            className="border-black/10 bg-[#faf9f5] text-[#52504c]"
                          />
                          <ArrowUpRight className="h-3.5 w-3.5 text-[#8a8882] transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#0a0a0c]" />
                        </div>
                      </div>
                      <p className="mt-1.5 pl-[26px] line-clamp-1 text-[13px] leading-relaxed text-[#6b6963]">
                        {tpl.description}
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* 对标 Optimus 无框 1px 细线工程索引：收编其余内置模板与生态市场模板 */}
          {visibleIndexTemplates.length > 0 && (
            <div className="mt-18 border-t border-black/10 pt-12">
              <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="font-mono text-[10.5px] tracking-[0.14em] text-[#787670] uppercase">
                    Template Index
                  </div>
                  <h3 className="mt-1.5 text-[22px] sm:text-[24px] font-normal tracking-[-0.025em] text-[#0a0a0c]">
                    更多工程起点与市场模板
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => openMarketplace('template')}
                  className="inline-flex items-center gap-1.5 text-[13px] text-[#0a0a0c] underline underline-offset-4 hover:text-[#6b6963] transition-colors cursor-pointer"
                >
                  <span>探索全部市场模板</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="border-t border-black/10">
                {visibleIndexTemplates.map((tpl, idx) => {
                  const rowNum = String(visibleFlagshipPlates.length + idx + 1).padStart(2, '0');
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => void handleTemplateClick(tpl)}
                      className="group grid w-full grid-cols-1 lg:grid-cols-12 items-center gap-2 lg:gap-4 border-b border-black/10 px-2 sm:px-3 py-5 text-left transition-colors hover:bg-black/[0.028] cursor-pointer"
                    >
                      <div className="hidden lg:block lg:col-span-1 font-mono text-[11.5px] text-[#8a8882]">
                        {rowNum}
                      </div>

                      <div className="lg:col-span-4 min-w-0">
                        <div className="flex items-baseline gap-2.5">
                          <span className="lg:hidden font-mono text-[11px] text-[#8a8882]">
                            {rowNum}
                          </span>
                          <span className="truncate text-[15.5px] font-normal text-[#0a0a0c]">
                            {tpl.title}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-[#85837d]">
                          <span>{tpl.category}</span>
                          {tpl.aestheticTag && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{tpl.aestheticTag}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="lg:col-span-4 min-w-0 text-[13px] leading-relaxed text-[#66645e] truncate">
                        {tpl.description}
                      </div>

                      <div className="lg:col-span-3 flex items-center lg:justify-end gap-3 pt-1 lg:pt-0">
                        {tpl.swatches && (
                          <span
                            aria-hidden="true"
                            className="hidden sm:inline-flex shrink-0 items-center -space-x-1"
                          >
                            {tpl.swatches.map((hex, sIdx) => (
                              <span
                                key={`${hex}-${sIdx}`}
                                style={{ backgroundColor: hex }}
                                className="h-2.5 w-2.5 rounded-full border border-black/15"
                              />
                            ))}
                          </span>
                        )}
                        <StackBadge
                          frontendStack={tpl.frontendStack}
                          backendStack={tpl.backendStack}
                          compact
                          className="shrink-0 border-black/10 bg-[#faf9f5] text-[#52504c]"
                        />
                        <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-[#52504c] group-hover:text-[#0a0a0c] transition-colors">
                          <span>落笔</span>
                          <span
                            aria-hidden="true"
                            className="transition-transform duration-200 group-hover:translate-x-0.5"
                          >
                            →
                          </span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 社区精选公开作品 */}
          {(showcaseLoading || showcaseItems.length > 0) && (
            <div className="mt-18 border-t border-black/10 pt-12">
              <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="font-mono text-[10.5px] tracking-[0.14em] text-[#787670] uppercase">
                    Community Works
                  </div>
                  <h3 className="mt-1.5 text-[22px] sm:text-[24px] font-normal tracking-[-0.025em] text-[#0a0a0c]">
                    来自社区创作者的实时作品
                  </h3>
                </div>
                <a
                  href="/explore"
                  onClick={(e) => {
                    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                      e.preventDefault();
                      navigateToExplore();
                    }
                  }}
                  className="inline-flex items-center gap-1.5 text-[13px] text-[#0a0a0c] underline underline-offset-4 hover:text-[#6b6963] transition-colors"
                >
                  <Compass className="h-3.5 w-3.5" />
                  <span>浏览全部作品广场</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              </div>

              {showcaseLoading && showcaseItems.length === 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-36 animate-pulse rounded-xl border border-black/10 bg-[#faf9f5]/80"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {showcaseItems.map((item) => (
                    <a
                      key={item.slug}
                      href={`/s/${encodeURIComponent(item.slug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex flex-col justify-between rounded-xl border border-black/10 bg-[#faf9f5]/85 p-5 transition-all duration-300 hover:-translate-y-0.5 hover:border-black/28 hover:bg-white hover:shadow-[0_12px_32px_rgba(10,10,12,0.06)]"
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {item.featured && (
                              <span className="rounded-full bg-[#0a0a0c] px-2 py-0.5 font-mono text-[10px] text-white">
                                精选
                              </span>
                            )}
                            {item.authorName && (
                              <span className="truncate text-[11.5px] text-[#787670]">
                                {item.authorName}
                              </span>
                            )}
                          </div>
                          <ArrowUpRight className="h-4 w-4 shrink-0 text-[#8c8a85] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-black" />
                        </div>
                        <h4 className="truncate text-[15.5px] font-normal text-[#0a0a0c]">
                          {item.title}
                        </h4>
                        <p className="line-clamp-2 text-[12.5px] leading-relaxed text-[#67655f]">
                          {item.description ||
                            '由 SnapBuild 实时生成的交互作品，支持在线体验与一键复刻。'}
                        </p>
                      </div>
                      <div className="mt-4 flex items-center justify-between border-t border-black/[0.08] pt-3">
                        <StackBadge
                          frontendStack={item.frontendStack}
                          backendStack={item.backendStack}
                          compact
                          className="border-black/10 bg-[#f2f1ec] text-[#4c4a45]"
                        />
                        <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-[#787670]">
                          <span className="inline-flex items-center gap-1" title="浏览">
                            <Eye className="h-3 w-3" />
                            <span>{item.viewCount}</span>
                          </span>
                          <span className="inline-flex items-center gap-1" title="复刻">
                            <GitFork className="h-3 w-3" />
                            <span>{item.forkCount}</span>
                          </span>
                          <span className="inline-flex items-center gap-1" title="点赞">
                            <Heart
                              className={cn(
                                'h-3 w-3',
                                item.likedByMe && 'fill-rose-500 text-rose-500',
                              )}
                            />
                            <span>{item.likeCount ?? 0}</span>
                          </span>
                        </div>
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* =================================================================== */}
      {/* 第四幕 · 极性回归纯黑「千般器物，随笔调遣」（对标 Optimus 深色流程） */}
      {/* =================================================================== */}
      <section
        id="act-matrix"
        className="relative w-full bg-[#060607] nocturne-pinstripe-dark pt-28 pb-24 sm:pt-36 sm:pb-32 text-white"
      >
        <div className="mx-auto max-w-[1440px] px-6 sm:px-10 lg:px-14">
          <div className="mb-16">
            <div className="mb-4 flex items-center gap-3">
              <span className="h-px w-6 bg-white/30" />
              <span className="font-mono text-[11px] tracking-[0.14em] text-white/45 uppercase">
                Process & Architecture
              </span>
            </div>
            <h2 className="text-[38px] sm:text-[54px] lg:text-[62px] font-normal leading-[1.06] tracking-[-0.035em] text-white">
              <span className="block">千般器物，</span>
              <span className="block text-[#5a5a5a]">随笔调遣。</span>
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
            {/* 左侧：对标 Optimus 无框细竖线四步索引 */}
            <div className="lg:col-span-5 space-y-1">
              {ARCHITECTURE_STEPS.map((step, idx) => {
                const active = activeArchStep === idx;
                return (
                  <button
                    key={step.num}
                    type="button"
                    onClick={() => setActiveArchStep(idx)}
                    className={cn(
                      'group w-full border-l pl-6 py-5 text-left transition-all cursor-pointer',
                      active
                        ? 'border-white text-white'
                        : 'border-white/15 text-white/45 hover:border-white/40 hover:text-white/80',
                    )}
                  >
                    <div className="flex items-baseline gap-3">
                      <span className="font-mono text-[11px] opacity-55">{step.num}</span>
                      <h3 className="text-[19px] font-normal tracking-[-0.015em]">{step.title}</h3>
                    </div>
                    <p
                      className={cn(
                        'mt-2.5 text-[13.5px] leading-[1.75] transition-colors',
                        active ? 'text-[#9a9a9a]' : 'text-[#555555]',
                      )}
                    >
                      {step.desc}
                    </p>
                  </button>
                );
              })}

              <div className="pt-6 pl-6 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => openMarketplace('all')}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/18 px-4 py-1.5 text-[12px] text-white/80 hover:border-white/45 hover:text-white transition-colors cursor-pointer"
                >
                  <span>打开能力市场</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setSkillsModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-4 py-1.5 text-[12px] text-white/60 hover:border-white/35 hover:text-white transition-colors cursor-pointer"
                >
                  <span>配置 Skill 技能包</span>
                </button>
              </div>
            </div>

            {/* 右侧：对标 Optimus `workflow.ts` 极简纯黑代码视窗 + 快速技术栈切换 */}
            <div className="lg:col-span-7 space-y-5">
              <div className="overflow-hidden rounded-xl border border-white/12 bg-[#09090b] shadow-[0_32px_90px_rgba(0,0,0,0.7)]">
                <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                    <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                    <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
                  </div>
                  <span className="font-mono text-[11.5px] text-white/45">
                    {currentArch.filename}
                  </span>
                </div>

                <div
                  key={activeArchStep}
                  className="nocturne-stage-reveal p-6 sm:p-8 font-mono text-[13px] leading-[1.9] overflow-x-auto"
                >
                  {currentArch.code.map((line, lineIdx) => (
                    <div key={lineIdx} className="flex gap-6">
                      <span className="w-5 shrink-0 select-none text-right text-white/25">
                        {lineIdx + 1}
                      </span>
                      <span
                        className={cn(
                          line.startsWith('//')
                            ? 'text-white/35'
                            : line.startsWith('import ') || line.startsWith('export ')
                              ? 'text-white/75'
                              : 'text-white/90',
                        )}
                      >
                        {line || '\u00A0'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* 极简一行快速切换目标栈 */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-1 font-mono text-[11px] text-white/35">STACKS</span>
                {(
                  [
                    { label: 'React TS', fe: 'react-ts' as FrontendStack, be: 'none' as BackendStack },
                    { label: 'Vue 3', fe: 'vue-ts' as FrontendStack, be: 'none' as BackendStack },
                    { label: 'React + Node', fe: 'react-ts' as FrontendStack, be: 'node-ts' as BackendStack },
                    { label: 'React + FastAPI', fe: 'react-ts' as FrontendStack, be: 'python-fastapi' as BackendStack },
                    { label: 'React + Go', fe: 'react-ts' as FrontendStack, be: 'go-gin' as BackendStack },
                  ] as const
                ).map((chip) => {
                  const selected =
                    draftFrontendStack === chip.fe && draftBackendStack === chip.be;
                  return (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => {
                        setDraftFrontendStack(chip.fe);
                        setDraftBackendStack(chip.be);
                        toast.info(`已切换技术栈为 ${chip.label}`);
                        focusComposer();
                      }}
                      className={cn(
                        'rounded-full border px-3 py-1 font-mono text-[11px] transition-colors cursor-pointer',
                        selected
                          ? 'border-white/55 bg-white/12 text-white'
                          : 'border-white/12 text-white/55 hover:border-white/35 hover:text-white',
                      )}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* 第五幕 · 终章暗夜微光石阶地平线（100% 全幅实景收束）                 */}
      {/* =================================================================== */}
      <section
        id="act-finale"
        className="relative flex min-h-[680px] flex-col justify-between overflow-hidden bg-black pt-28 pb-12"
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          <NocturneLivingScene
            posterSrc="/assets/finale-stone-horizon.webp"
            variant="horizon"
          />
          <div className="absolute inset-x-0 top-0 h-36 bg-gradient-to-b from-black via-black/62 to-transparent" />
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(58% 68% at 20% 38%, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0.16) 56%, rgba(0,0,0,0) 100%)',
            }}
          />
          <div className="absolute inset-x-0 bottom-0 h-22 bg-gradient-to-t from-black/82 via-black/32 to-transparent" />
        </div>

        <div className="relative z-10 mx-auto w-full max-w-[1440px] px-6 sm:px-10 lg:px-14">
          <div className="max-w-[720px]">
            <div className="mb-5 flex items-center gap-3">
              <span className="h-px w-6 bg-white/30" />
              <span className="font-mono text-[11px] tracking-[0.14em] text-white/45 uppercase">
                Begin
              </span>
            </div>
            <h2 className="text-[38px] sm:text-[54px] lg:text-[64px] font-normal leading-[1.08] tracking-[-0.035em] text-white">
              <span className="block">下一件惊艳之作，</span>
              <span className="block text-white/55">始于此刻落笔。</span>
            </h2>
            <p className="mt-6 max-w-[440px] text-[15px] leading-[1.8] text-white/55">
              不必再与脚手架和样板代码周旋。把构想交给执笔台，亲眼看它生长为可运行、可分享的真实作品。
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={focusComposer}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-6 text-[14px] font-medium text-black hover:bg-white/90 transition-all cursor-pointer"
              >
                <span>回到执笔台</span>
                <span aria-hidden="true">↑</span>
              </button>
              <a
                href="/explore"
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                    e.preventDefault();
                    navigateToExplore();
                  }
                }}
                className="inline-flex h-11 items-center gap-2 rounded-full border border-white/20 bg-black/40 px-6 text-[14px] text-white/85 backdrop-blur-md hover:border-white/45 hover:text-white transition-all"
              >
                <span>浏览作品广场</span>
                <ArrowUpRight className="h-4 w-4" />
              </a>
            </div>
          </div>
        </div>

        <footer className="relative z-10 mx-auto mt-24 flex w-full max-w-[1440px] flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-t border-white/12 px-6 pt-7 sm:px-10 lg:px-14 text-[12px] text-white/50">
          <div className="flex items-center gap-3">
            <span className="tracking-[0.1em] text-white/85 uppercase">SNAPBUILD</span>
            <span className="text-white/25">·</span>
            <span>一念落笔，万物成真</span>
            {christmasEnabled && (
              <>
                <span className="text-white/25">·</span>
                <span className="text-[#f5d89a]/85">❄ 圣诞快乐</span>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-6">
            <button
              type="button"
              onClick={() => scrollToSection('act-alchemy')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              能力
            </button>
            <a
              href="/explore"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                  e.preventDefault();
                  navigateToExplore();
                }
              }}
              className="hover:text-white transition-colors"
            >
              作品广场
            </a>
            <button
              type="button"
              onClick={() => openMarketplace('all')}
              className="hover:text-white transition-colors cursor-pointer"
            >
              生态市场
            </button>
            <span className="font-mono text-[11px] text-white/35">© 2026 SNAPBUILD</span>
          </div>
        </footer>
      </section>
    </div>
  );
}
