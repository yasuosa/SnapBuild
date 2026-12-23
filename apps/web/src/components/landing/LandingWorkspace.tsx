import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  ArrowUpRight,
  Blocks,
  Bot,
  Check,
  ChevronDown,
  ClipboardList,
  Clock,
  Compass,
  Eye,
  FolderUp,
  GitFork,
  Heart,
  Layers,
  Loader2,
  Paperclip,
  Server,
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
import { useVoiceInput } from '../../hooks/useVoiceInput';
import { savePendingAction, useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import {
  DRAFT_ROUTING_KEY,
  resolveEffectivePlatformRouting,
  useWorkspaceStore,
} from '../../stores/useWorkspaceStore';
import { AttachmentTray } from '../chat/AttachmentTray';
import { ComposerModelPill } from '../chat/ComposerModelPill';
import { VisualStylePicker } from '../chat/VisualStylePicker';
import {
  insertTranscriptAtTextareaCursor,
  VoiceInputButton,
  VoiceRecordingStatusBar,
} from '../chat/VoiceInputButton';
import { StackBadge } from '../common/StackBadge';
import { TemplateThumbnail } from './TemplateThumbnail';

const PREFILL_PROMPT_STORAGE_KEY = 'snapbuild_prefill_prompt';

const QUICK_STARTERS: Array<{
  label: string;
  prompt: string;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
}> = [
  {
    label: '精品咖啡旗舰店',
    prompt: '做一个暖调编辑部风格的独立精品咖啡烘焙品牌旗舰店，包含当季豆单筛选、冲煮参数计算器与侧滑购物袋',
    frontendStack: 'react-ts',
    backendStack: 'none',
  },
  {
    label: '音乐节互动票务',
    prompt: '做一个独立音乐节互动票务站，包含演出阵容排期、舞台筛选、艺人详情抽屉与多档在线选票体验',
    frontendStack: 'react-ts',
    backendStack: 'none',
  },
  {
    label: 'SaaS 运营看板',
    prompt: '做一个深色高信息密度 SaaS 收入与留存分析工作台，包含时间范围切换、Recharts 趋势图表与可搜索订单明细抽屉',
    frontendStack: 'react-ts',
    backendStack: 'none',
  },
  {
    label: '复古黑金老虎机',
    prompt: '做一个复古黑金质感的老虎机小游戏，具备真实三轴转轴动画、多档下注、自动连转、赔率表、音效开关与战绩统计',
    frontendStack: 'react-ts',
    backendStack: 'none',
  },
  {
    label: '全栈任务协作',
    prompt: '构建一个 React + Python FastAPI 全栈项目协作看板，支持任务筛选、拖拽流转、详情编辑与完整 REST API 源码',
    frontendStack: 'react-ts',
    backendStack: 'python-fastapi',
  },
];

export interface LandingWorkspaceProps {
  onNavigate?: (path: string) => void;
}

export function LandingWorkspace({ onNavigate }: LandingWorkspaceProps = {}) {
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
  const [stackPopoverOpen, setStackPopoverOpen] = useState(false);
  const [stackPopoverCoords, setStackPopoverCoords] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const [showcaseItems, setShowcaseItems] = useState<PublicShowcaseItem[]>([]);
  const [showcaseLoading, setShowcaseLoading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const stackTriggerRef = useRef<HTMLButtonElement | null>(null);
  const stackPopoverRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);

  const voice = useVoiceInput({
    onResult: (transcript) => {
      insertTranscriptAtTextareaCursor({
        textarea: textareaRef.current,
        currentValue: promptRef.current,
        transcript,
        onChange: (nextVal) => setPrompt(nextVal),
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
    if (!stackPopoverOpen) {
      setStackPopoverCoords(null);
      return;
    }

    const updatePosition = () => {
      const trigger = stackTriggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(336, window.innerWidth - 24);
      const estimatedHeight = 256;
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

  // 从作品广场空筛导流回来时自动回填预置提示词并清除存储键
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
      // ignore storage errors in restricted browsing modes
    }
  }, []);

  const navigateToExplore = () => {
    if (onNavigate) {
      onNavigate('/explore');
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', '/explore');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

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

  const recentSessions = sessions.slice(0, 3);
  const shouldLoadShowcase = recentSessions.length === 0;

  useEffect(() => {
    if (!shouldLoadShowcase) return;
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
  }, [shouldLoadShowcase]);

  const mergedTemplates = useMemo<Array<ScenarioTemplate & { isMarketplace?: boolean }>>(() => {
    const builtinList: Array<ScenarioTemplate & { isMarketplace?: boolean }> =
      SCENARIO_TEMPLATES.map((tpl) => ({ ...tpl, isMarketplace: false }));
    const existingIds = new Set(builtinList.map((tpl) => tpl.id));
    const marketList: Array<ScenarioTemplate & { isMarketplace?: boolean }> = customTemplates
      .filter((tpl) => tpl.enabled && !existingIds.has(tpl.slug))
      .map((tpl) => ({
        id: `market-${tpl.id}`,
        title: tpl.title,
        description: tpl.description,
        category: tpl.tags[0] || '市场模板',
        frontendStack: tpl.frontendStack,
        backendStack: tpl.backendStack,
        prompt: tpl.prompt,
        isMarketplace: true,
      }));
    return [...builtinList, ...marketList];
  }, [customTemplates]);

  const draftRouting = resolveEffectivePlatformRouting({
    providers,
    activeProviderId,
    modelRouting,
    sessionOverride: sessionRoutingOverrides[DRAFT_ROUTING_KEY],
  });

  // 未登录且开启强制登录：无试玩余额时走延迟登录拦截，有试玩余额时直接放行并提示剩余次数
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

  const handleQuickStarterClick = (starter: (typeof QUICK_STARTERS)[number]) => {
    if (submitting) return;
    setDraftFrontendStack(starter.frontendStack);
    setDraftBackendStack(starter.backendStack);
    setPrompt(starter.prompt);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(starter.prompt.length, starter.prompt.length);
      }
    });
  };

  const handleTemplateClick = async (tpl: ScenarioTemplate) => {
    if (submitting) return;
    setDraftFrontendStack(tpl.frontendStack);
    setDraftBackendStack(tpl.backendStack);

    // 若用户尚未手动选择视觉风格，且模板推荐的风格技能已启用，则自动为该模板挂载推荐视觉风格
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

  return (
    <div className="relative h-full w-full overflow-y-auto landing-atmosphere">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col px-4 py-8 pb-[max(3rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-12 md:py-16 space-y-10 sm:space-y-14">
        {/* 首屏主舞台：极简标题 + 标志性悬浮提示词画布 + 快捷灵感胶囊 */}
        <section className="relative z-20 mx-auto flex w-full max-w-[880px] flex-col items-center space-y-6 sm:space-y-7">
          {/* 标题区 */}
          <div className="space-y-3 text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-default)]/80 bg-[var(--bg-surface)]/80 px-3 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-xs backdrop-blur-sm">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              <span>SnapBuild Studio</span>
              <span className="h-3 w-px bg-[var(--border-default)]" aria-hidden="true" />
              <span className="text-[var(--text-muted)]">离线沙箱实时预览</span>
            </div>

            <h1 className="font-display text-[28px] sm:text-[40px] md:text-[46px] font-semibold tracking-[-0.03em] leading-[1.12] text-balance bg-gradient-to-b from-[var(--text-primary)] via-[var(--text-primary)] to-[var(--text-primary)]/70 bg-clip-text text-transparent">
              今天想构建什么产品？
            </h1>

            <p className="mx-auto max-w-[640px] text-[13.5px] sm:text-[14.5px] leading-relaxed text-[var(--text-secondary)] text-balance">
              描述想法、粘贴截图或拖入代码目录，实时产出可交互界面与全栈源码。
            </p>
          </div>

          {/* 隐藏的文件与文件夹选择器 */}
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

          {/* 标志性悬浮主输入画布（融合技术栈浮层、模式切换、风格/技能/模型选择） */}
          <div className="w-full space-y-3">
            <div
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={cn(
                'relative z-20 rounded-2xl border bg-[var(--bg-surface)] transition-all composer-elevated',
                isDraggingFiles
                  ? 'border-[var(--accent-focus)] ring-4 ring-[var(--accent-soft)]'
                  : 'border-[var(--border-default)] focus-within:border-[var(--accent-focus)]/80 focus-within:ring-4 focus-within:ring-[var(--accent-soft)]',
              )}
            >
              {/* 顶部细微高光折射边 */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-[var(--text-primary)]/18 to-transparent"
              />

              {isDraggingFiles && (
                <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 rounded-[15px] border-2 border-dashed border-[var(--accent-focus)] bg-[var(--bg-surface)]/94 px-6 text-center backdrop-blur-xs">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-focus)]">
                    <Upload className="h-4.5 w-4.5" />
                  </div>
                  <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    松开即可上传图片、文件或整个文件夹
                  </p>
                  <p className="text-[12px] text-[var(--text-muted)]">
                    支持直接粘贴设计稿截图或拖入本地项目源码（自动忽略 node_modules / .git）
                  </p>
                </div>
              )}

              {/* 已挂载风格/技能条 */}
              {selectedSkillSlugs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-4 py-2.5">
                  <span className="text-[11px] font-medium text-[var(--text-muted)]">已挂载</span>
                  {selectedSkillSlugs.map((slug) => {
                    const info = skillBySlug.get(slug);
                    const styleSkill = isStyleSkillSlug(slug);
                    const styleMeta = styleSkill ? getStyleSkillVisualMeta(info ?? slug) : null;
                    return (
                      <span
                        key={slug}
                        title={info ? `${info.name}：${info.description}` : `/${slug}`}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border pl-2 pr-1 py-0.5 text-[11px] text-[var(--text-primary)]',
                          styleSkill
                            ? 'border-[var(--accent-focus)]/35 bg-[var(--accent-soft)]/50 font-medium'
                            : 'border-[var(--border-default)] bg-[var(--bg-canvas)] font-mono',
                        )}
                      >
                        {styleMeta ? (
                          <span
                            className="inline-flex shrink-0 items-center -space-x-1"
                            aria-hidden="true"
                          >
                            {styleMeta.swatches.map((hex, swatchIdx) => (
                              <span
                                key={`${hex}-${swatchIdx}`}
                                style={{ backgroundColor: hex }}
                                className="h-2.5 w-2.5 rounded-full border border-black/15 ring-1 ring-[var(--bg-surface)]"
                              />
                            ))}
                          </span>
                        ) : (
                          <span className="text-[var(--text-secondary)]">✦</span>
                        )}
                        <span>{styleSkill ? getStyleSkillLabel(slug, info) : `/${slug}`}</span>
                        <button
                          type="button"
                          onClick={() => removeSkillSlug(slug)}
                          className="rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {/* 附件托盘 */}
              {(draftAttachments.length > 0 || uploadingAttachments || attachmentNotice) && (
                <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-4 py-2.5">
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
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                          {draftRouting.enableVisionBridge && draftRouting.vision ? (
                            <span className="truncate">
                              纯文本模型将自动组合视觉模型（
                              <span className="font-mono text-[var(--text-primary)]">
                                {draftRouting.vision.model || draftRouting.vision.providerName}
                              </span>
                              ）解析图片
                            </span>
                          ) : (
                            <span className="truncate">
                              当前模型不支持多模态，图片将按文件名参考
                            </span>
                          )}
                        </span>
                        {!(draftRouting.enableVisionBridge && draftRouting.vision) && (
                          <button
                            type="button"
                            onClick={() => setSettingsOpen(true)}
                            className="shrink-0 whitespace-nowrap font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
                          >
                            去组合视觉模型
                          </button>
                        )}
                      </div>
                    )}
                </div>
              )}

              {/* 核心输入框 */}
              <textarea
                ref={textareaRef}
                rows={4}
                value={prompt}
                disabled={submitting}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={
                  agentMode === 'plan'
                    ? '描述你想构建的产品或功能，AI 将先输出结构化执行方案，确认后再动手写码…'
                    : '描述你想打造的网站、应用或小游戏… 支持 Ctrl+V 粘贴截图，或直接拖入代码目录'
                }
                className="min-h-[112px] w-full resize-none bg-transparent px-5 pt-4.5 pb-2.5 text-[14.5px] sm:text-[15px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)]/85 outline-none"
              />

              {/* 语音输入录音 / 转写 / 错误提示条 */}
              <VoiceRecordingStatusBar voice={voice} className="mx-3.5 sm:mx-4" />

              {/* 底部精简控制条 */}
              <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/45 px-3 py-2.5 sm:px-3.5 rounded-b-2xl">
                <div className="flex flex-wrap lg:flex-nowrap items-center gap-1.5 min-w-0">
                  {/* 技术栈紧凑选择器（使用 Portal 挂载到 body，杜绝层叠上下文遮挡） */}
                  <button
                    ref={stackTriggerRef}
                    type="button"
                    disabled={submitting}
                    onClick={() => setStackPopoverOpen((prev) => !prev)}
                    title="选择目标前后端技术栈"
                    aria-expanded={stackPopoverOpen}
                    className={cn(
                      'inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50',
                      stackPopoverOpen
                        ? 'border-[var(--accent-focus)]/50 bg-[var(--accent-soft)]/50 text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/60',
                    )}
                  >
                    <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <span className="font-mono text-[11px]">{activeFrontendLabel}</span>
                    {draftBackendStack !== 'none' && (
                      <>
                        <span className="text-[var(--border-strong)]">+</span>
                        <span className="font-mono text-[11px] text-[var(--accent-focus)]">
                          {activeBackendLabel}
                        </span>
                      </>
                    )}
                    <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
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
                        className="fixed z-[80] rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 shadow-2xl space-y-3.5"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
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
                                  onClick={() => setDraftFrontendStack(stack.id)}
                                  className={cn(
                                    'flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition-colors cursor-pointer',
                                    active
                                      ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                                  )}
                                >
                                  <span>{stack.shortLabel}</span>
                                  {active && <Check className="h-3.5 w-3.5" />}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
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
                                  onClick={() => setDraftBackendStack(stack.id)}
                                  className={cn(
                                    'flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition-colors cursor-pointer',
                                    active
                                      ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                                  )}
                                >
                                  <span>{stack.shortLabel}</span>
                                  {active && <Check className="h-3.5 w-3.5" />}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>,
                      document.body,
                    )}

                  {/* 执行模式切换 */}
                  <div
                    className="inline-flex h-7.5 shrink-0 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
                    role="group"
                    aria-label="执行模式切换"
                  >
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setAgentMode('plan')}
                      title="规划模式：只读分析需求并输出结构化方案，确认后再动手改码"
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                        agentMode === 'plan'
                          ? 'bg-[var(--bg-subtle)] text-[var(--accent-focus)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <ClipboardList className="h-3 w-3" />
                      <span>规划</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setAgentMode('agent')}
                      title="构建模式：多步工具探索、增量改码与构建预检自愈"
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                        agentMode === 'agent'
                          ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <Bot className="h-3 w-3" />
                      <span>构建</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setAgentMode('fast')}
                      title="快速模式：单轮流式直出，延迟最低"
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                        agentMode === 'fast'
                          ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <Zap className="h-3 w-3" />
                      <span>快速</span>
                    </button>
                  </div>

                  {/* 附件与文件夹上传 */}
                  <button
                    type="button"
                    disabled={submitting || uploadingAttachments}
                    onClick={() => {
                      if (!guardGuestAttachmentUpload()) {
                        fileInputRef.current?.click();
                      }
                    }}
                    title="上传图片或代码/文本文件（支持 Ctrl+V 粘贴截图）"
                    aria-label="上传图片或文件"
                    className="inline-flex h-7.5 w-7.5 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    disabled={submitting || uploadingAttachments}
                    onClick={() => {
                      if (!guardGuestAttachmentUpload()) {
                        folderInputRef.current?.click();
                      }
                    }}
                    title="上传整个项目文件夹（自动忽略 node_modules/.git）"
                    aria-label="上传文件夹"
                    className="hidden sm:inline-flex h-7.5 w-7.5 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <FolderUp className="h-3.5 w-3.5" />
                  </button>

                  <VisualStylePicker
                    styleSkills={enabledStyleSkills}
                    selectedStyleSlug={selectedStyleSlug}
                    disabled={submitting}
                    placement="bottom"
                    onSelect={selectStyleSkill}
                  />

                  {!selectedStyleSlug && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setSkipStylePreview(!skipStylePreview)}
                      title={
                        skipStylePreview
                          ? '已关闭首版风格预选，点击恢复首版先出 3 套风格 Demo 卡片'
                          : '新建首版默认先出 3 套视觉风格卡片供挑选；点击切换为直接生成'
                      }
                      className={cn(
                        'hidden md:inline-flex h-7.5 items-center rounded-lg border px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                        !skipStylePreview
                          ? 'border-[var(--accent-focus)]/30 bg-[var(--accent-soft)]/55 text-[var(--accent-focus)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      <span>{skipStylePreview ? '3卡预选:关' : '3卡预选'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setSkillsModalOpen(true)}
                    title="选择领域技能包（Skill）"
                    className="inline-flex h-7.5 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11.5px] whitespace-nowrap text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <Sparkles className="h-3 w-3 shrink-0" />
                    <span>
                      Skill
                      {selectedEngineeringSlugs.length > 0
                        ? ` (${selectedEngineeringSlugs.length})`
                        : ''}
                    </span>
                  </button>

                  <ComposerModelPill
                    routingKey={DRAFT_ROUTING_KEY}
                    disabled={submitting}
                    className="h-7.5 shrink-0 rounded-lg bg-[var(--bg-surface)]"
                  />
                </div>

                <div className="ml-auto flex items-center gap-1.5">
                  {isGuestTrialMode && (
                    <button
                      type="button"
                      onClick={() => openAuthModal('login')}
                      title="登录账号解锁每日更多免费额度与云端历史记录"
                      className="hidden sm:inline-flex h-7.5 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <span>免费试玩</span>
                      <span className="font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                        {guestTrialRemaining}
                      </span>
                      <span>次</span>
                    </button>
                  )}

                  <VoiceInputButton voice={voice} disabled={submitting} size="md" />

                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit()}
                    className="inline-flex h-8.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--action-primary-bg)] px-3.5 text-[12.5px] font-medium text-[var(--action-primary-fg)] shadow-xs hover:bg-[var(--action-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
                  >
                    {submitting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ArrowUp className="h-3.5 w-3.5" />
                    )}
                    <span>开始生成</span>
                  </button>
                </div>
              </div>
            </div>

            {/* 快捷灵感提示词胶囊 */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
              <span className="mr-0.5 text-[11.5px] text-[var(--text-muted)]">试试：</span>
              {QUICK_STARTERS.map((starter) => (
                <button
                  key={starter.label}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleQuickStarterClick(starter)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-all cursor-pointer disabled:opacity-50"
                >
                  <span>{starter.label}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* 精选场景模板（带真实美学微缩预览画布） */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
                精选场景模板
              </h2>
              <p className="text-[12px] text-[var(--text-muted)]">
                点击即自动匹配技术栈与专属视觉风格，一键启动生成
              </p>
            </div>
            <button
              type="button"
              onClick={() => openMarketplace('template')}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Blocks className="h-3.5 w-3.5" />
              <span>更多市场模板</span>
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {mergedTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={submitting}
                onClick={() => void handleTemplateClick(tpl)}
                className="group flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 text-left shadow-xs hover:-translate-y-0.5 hover:border-[var(--border-strong)]/70 hover:shadow-md disabled:opacity-50 transition-all duration-200 cursor-pointer"
              >
                <div className="overflow-hidden">
                  <TemplateThumbnail
                    templateId={tpl.id}
                    title={tpl.title}
                    swatches={tpl.swatches}
                    className="transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                </div>

                <div className="flex flex-1 flex-col justify-between p-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[11px] font-medium text-[var(--text-muted)]">
                          {tpl.category}
                        </span>
                        {tpl.swatches && tpl.aestheticTag && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] leading-none text-[var(--text-secondary)]">
                            <span
                              className="inline-flex items-center -space-x-1"
                              aria-hidden="true"
                            >
                              {tpl.swatches.map((hex, idx) => (
                                <span
                                  key={`${hex}-${idx}`}
                                  style={{ backgroundColor: hex }}
                                  className="h-2 w-2 rounded-full border border-black/15 ring-1 ring-[var(--bg-canvas)]"
                                />
                              ))}
                            </span>
                            <span>{tpl.aestheticTag}</span>
                          </span>
                        )}
                        {tpl.isMarketplace && (
                          <span className="shrink-0 rounded-full border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium leading-none text-[var(--accent-focus)]">
                            市场
                          </span>
                        )}
                      </div>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-50 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--text-primary)] group-hover:opacity-100" />
                    </div>

                    <h3 className="text-[14px] font-semibold text-[var(--text-primary)] leading-snug">
                      {tpl.title}
                    </h3>
                    <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                      {tpl.description}
                    </p>
                  </div>

                  <div className="mt-3.5 flex items-center justify-between border-t border-[var(--border-subtle)]/80 pt-2.5">
                    <StackBadge
                      frontendStack={tpl.frontendStack}
                      backendStack={tpl.backendStack}
                      compact
                    />
                    <span className="text-[11px] font-medium text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors">
                      立即生成
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* 最近会话快捷行（无最近会话时展示精选公开作品展廊） */}
        {recentSessions.length > 0 ? (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>继续最近会话</span>
              </div>
              <a
                href="/explore"
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                    e.preventDefault();
                    navigateToExplore();
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Compass className="h-3.5 w-3.5" />
                <span>进入作品广场</span>
                <ArrowUpRight className="h-3 w-3" />
              </a>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {recentSessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => void selectSession(session.id)}
                  className="group flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-4 py-3 text-left shadow-xs hover:-translate-y-0.5 hover:border-[var(--border-strong)]/70 transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {session.title}
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <StackBadge
                      frontendStack={session.frontendStack}
                      backendStack={session.backendStack}
                      compact
                    />
                    <div className="flex items-center gap-1.5 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                      {session.latestVersionNumber > 0 && (
                        <span>v{session.latestVersionNumber}</span>
                      )}
                      <span>·</span>
                      <span>{formatRelativeTime(session.updatedAt)}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        ) : (
          (showcaseLoading || showcaseItems.length > 0) && (
            <section className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                  <Compass className="h-4 w-4 text-[var(--text-muted)]" />
                  <span>精选公开作品</span>
                </div>
                <a
                  href="/explore"
                  onClick={(e) => {
                    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
                      e.preventDefault();
                      navigateToExplore();
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <span>进入作品广场</span>
                  <ArrowUpRight className="h-3 w-3" />
                </a>
              </div>

              {showcaseLoading && showcaseItems.length === 0 ? (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-32 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                  {showcaseItems.map((item) => (
                    <a
                      key={item.slug}
                      href={`/s/${encodeURIComponent(item.slug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-4 text-left shadow-xs hover:-translate-y-0.5 hover:border-[var(--border-strong)]/70 hover:shadow-md transition-all"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {item.featured && (
                              <span className="shrink-0 rounded-full border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium leading-none text-[var(--accent-focus)]">
                                精选
                              </span>
                            )}
                            {item.authorName && (
                              <span className="truncate text-[11px] text-[var(--text-muted)]">
                                {item.authorName}
                              </span>
                            )}
                          </div>
                          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-50 transition-all group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--text-primary)] group-hover:opacity-100" />
                        </div>

                        <h3 className="truncate text-[14px] font-semibold text-[var(--text-primary)] leading-snug">
                          {item.title}
                        </h3>
                        <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                          {item.description || '由 SnapBuild 生成的在线可交互作品，支持沙箱体验与复刻。'}
                        </p>
                      </div>

                      <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/80 pt-2.5">
                        <StackBadge
                          frontendStack={item.frontendStack}
                          backendStack={item.backendStack}
                          compact
                        />
                        <div className="flex shrink-0 items-center gap-2.5 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                          <span className="inline-flex items-center gap-1" title="浏览次数">
                            <Eye className="h-3 w-3" />
                            <span>{item.viewCount}</span>
                          </span>
                          <span className="inline-flex items-center gap-1" title="复刻次数">
                            <GitFork className="h-3 w-3" />
                            <span>{item.forkCount}</span>
                          </span>
                          <span className="inline-flex items-center gap-1" title="点赞次数">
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
            </section>
          )
        )}
      </div>
    </div>
  );
}
