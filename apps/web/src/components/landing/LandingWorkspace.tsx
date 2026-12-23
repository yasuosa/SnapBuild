import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Bot,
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

const PREFILL_PROMPT_STORAGE_KEY = 'snapbuild_prefill_prompt';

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
  const [showcaseItems, setShowcaseItems] = useState<PublicShowcaseItem[]>([]);
  const [showcaseLoading, setShowcaseLoading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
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
  const skillBySlug = useMemo(() => {
    const map = new Map(skills.map((s) => [s.slug, s]));
    return map;
  }, [skills]);
  const selectedStyleSlug = useMemo(
    () => selectedSkillSlugs.find(isStyleSkillSlug) ?? null,
    [selectedSkillSlugs],
  );
  const selectedEngineeringSlugs = useMemo(
    () => selectedSkillSlugs.filter((slug) => !isStyleSkillSlug(slug)),
    [selectedSkillSlugs],
  );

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
  const isByokActive = Boolean(authenticated && quota?.isByokActive);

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
    <div className="h-full w-full overflow-y-auto bg-[var(--bg-canvas)]">
      <div className="mx-auto flex w-full max-w-4xl flex-col px-3.5 py-6 pb-[max(2.5rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-10 md:py-14 space-y-6 sm:space-y-8">
        {/* 头部标题区 */}
        <div className="space-y-2.5 sm:space-y-3 text-center">
          <div className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] sm:text-[11.5px] text-[var(--text-secondary)]">
            <Sparkles className="h-3 w-3 shrink-0 text-[var(--text-primary)]" />
            <span className="truncate">离线隔离沙箱 · 多栈代码生成 · 版本可回溯</span>
          </div>
          <h1 className="text-[22px] sm:text-[28px] md:text-[34px] font-semibold tracking-tight text-[var(--text-primary)] leading-tight">
            你想构建什么界面或应用？
          </h1>
          <p className="mx-auto max-w-xl text-[12.5px] sm:text-[13.5px] text-[var(--text-secondary)] leading-relaxed">
            选好目标前后端技术栈，用自然语言描述需求，实时生成可交互界面并自动保留每一次版本快照。
          </p>
        </div>

        {/* 技术栈选择器 + 主提示词输入卡 */}
        <div className="space-y-3">
          {/* 前后端目标语言栈选择器（移动端单行横向滑动避免纵向占用过多高度） */}
          <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 sm:p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap sm:overflow-visible">
              <span className="mr-1 inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-[var(--text-muted)]">
                <Layers className="h-3.5 w-3.5" />
                前端
              </span>
              {FRONTEND_STACKS.map((stack) => {
                const active = draftFrontendStack === stack.id;
                return (
                  <button
                    key={stack.id}
                    type="button"
                    title={stack.description}
                    onClick={() => setDraftFrontendStack(stack.id)}
                    className={cn(
                      'shrink-0 rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {stack.shortLabel}
                  </button>
                );
              })}
            </div>

            <div className="h-px w-full bg-[var(--border-subtle)] sm:h-5 sm:w-px" />

            <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap sm:overflow-visible">
              <span className="mr-1 inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-[var(--text-muted)]">
                <Server className="h-3.5 w-3.5" />
                后端
              </span>
              {BACKEND_STACKS.map((stack) => {
                const active = draftBackendStack === stack.id;
                return (
                  <button
                    key={stack.id}
                    type="button"
                    title={stack.description}
                    onClick={() => setDraftBackendStack(stack.id)}
                    className={cn(
                      'shrink-0 rounded-md border px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {stack.shortLabel}
                  </button>
                );
              })}
            </div>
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

          {/* 主提示词输入框（支持 Ctrl+V 粘贴截图、拖拽文件或整个文件夹） */}
          <div
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={cn(
              'relative rounded-xl border bg-[var(--bg-surface)] shadow-sm transition-all',
              isDraggingFiles
                ? 'border-[var(--accent-focus)] ring-2 ring-[var(--accent-soft)]'
                : 'border-[var(--border-default)] focus-within:border-[var(--accent-focus)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]',
            )}
          >
            {isDraggingFiles && (
              <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-1.5 rounded-[11px] border-2 border-dashed border-[var(--accent-focus)] bg-[var(--bg-surface)]/92 px-6 text-center backdrop-blur-[2px]">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-focus)]">
                  <Upload className="h-4 w-4" />
                </div>
                <p className="text-[13px] font-medium text-[var(--text-primary)]">
                  松开即可上传图片、文件或整个文件夹
                </p>
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  支持直接粘贴设计稿截图或拖入本地项目源码（自动忽略 node_modules / .git 等目录）
                </p>
              </div>
            )}

            {selectedSkillSlugs.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
                <span className="text-[11px] text-[var(--text-muted)]">已挂载</span>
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
                          ? 'border-[var(--accent-focus)]/35 bg-[var(--accent-soft)]/45 font-medium'
                          : 'border-[var(--border-default)] bg-[var(--bg-canvas)] font-mono',
                      )}
                    >
                      {styleMeta ? (
                        <span className="inline-flex shrink-0 items-center -space-x-1" aria-hidden="true">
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
                      <span>
                        {styleSkill ? getStyleSkillLabel(slug, info) : `/${slug}`}
                      </span>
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

            {(draftAttachments.length > 0 || uploadingAttachments || attachmentNotice) && (
              <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-2.5">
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
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                        {draftRouting.enableVisionBridge && draftRouting.vision ? (
                          <span className="truncate">
                            当前为纯文本模型 · 将自动组合视觉模型（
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
                  ? '描述你想构建的产品或功能，AI 将先输出结构化执行计划，确认后再开始写码…'
                  : '例如：帮我做一个深色极简风格的 SaaS 财务与订阅看板，或直接 Ctrl+V 粘贴参考设计稿截图 / 拖入整个本地项目文件夹…'
              }
              className="w-full resize-none bg-transparent px-4 pt-4 pb-2 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />

            {/* 语音输入录音 / 转写 / 错误提示条 */}
            <VoiceRecordingStatusBar voice={voice} className="mx-3 sm:mx-3.5" />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2.5 sm:px-3.5">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <div
                  className="inline-flex shrink-0 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5"
                  role="group"
                  aria-label="执行模式切换"
                >
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setAgentMode('plan')}
                    title="规划模式：只读分析需求并输出结构化方案，确认后再动手改码"
                    className={cn(
                      'inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                      agentMode === 'plan'
                        ? 'bg-[var(--bg-elevated)] text-[var(--accent-focus)] shadow-xs border border-[var(--accent-focus)]/35'
                        : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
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
                      'inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                      agentMode === 'agent'
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                        : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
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
                      'inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                      agentMode === 'fast'
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                        : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <Zap className="h-3 w-3" />
                    <span>快速</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={submitting || uploadingAttachments}
                  onClick={() => {
                    if (!guardGuestAttachmentUpload()) {
                      fileInputRef.current?.click();
                    }
                  }}
                  title="上传图片或代码/文本文件（支持 Ctrl+V 粘贴截图）"
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 sm:px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Paperclip className="h-3 w-3" />
                  <span className="sm:hidden">附件</span>
                  <span className="hidden sm:inline">图片/文件</span>
                </button>

                <button
                  type="button"
                  disabled={submitting || uploadingAttachments}
                  onClick={() => {
                    if (!guardGuestAttachmentUpload()) {
                      folderInputRef.current?.click();
                    }
                  }}
                  title="上传整个项目文件夹（自动忽略 node_modules/.git 等目录）"
                  className="hidden sm:inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <FolderUp className="h-3 w-3" />
                  <span>文件夹</span>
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
                        ? '已开启「记住跳过」直接生成；点击恢复首版先出 3 套视觉 Demo 卡片'
                        : '新建首版默认先出 3 套风格 Demo 卡片供挑选（支持微调亮暗与主色）；点击可切换直接生成'
                    }
                    className={cn(
                      'hidden sm:inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                      !skipStylePreview
                        ? 'border-[var(--accent-focus)]/35 bg-[var(--accent-soft)]/70 text-[var(--accent-focus)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <span>{skipStylePreview ? '风格预选:关' : '风格预选:开'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setSkillsModalOpen(true)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 sm:px-2.5 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <Sparkles className="h-3 w-3" />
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
                  className="rounded-full bg-[var(--bg-subtle)]"
                />
              </div>

              <div className="ml-auto flex items-center gap-2">
                {isGuestTrialMode && (
                  <button
                    type="button"
                    onClick={() => openAuthModal('login')}
                    title="登录账号解锁每日更多免费额度与云端历史记录"
                    className="hidden sm:inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <span>游客免费试玩剩余</span>
                    <span className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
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
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--action-primary-bg)] px-4 text-[13px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArrowRight className="h-3.5 w-3.5" />
                  )}
                  <span>开始生成</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 精选场景模板与已安装市场模板卡片 */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[12.5px] font-medium text-[var(--text-secondary)]">
              精选场景模板（点击一键选择技术栈并启动生成）
            </h2>
            <button
              type="button"
              onClick={() => openMarketplace('template')}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Blocks className="h-3 w-3" />
              <span>更多市场模板 →</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {mergedTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={submitting}
                onClick={() => void handleTemplateClick(tpl)}
                className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-left hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] disabled:opacity-50 transition-all cursor-pointer"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-[11px] font-medium text-[var(--text-muted)]">
                        {tpl.category}
                      </span>
                      {tpl.swatches && tpl.aestheticTag && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] leading-none text-[var(--text-secondary)]">
                          <span className="inline-flex items-center -space-x-1" aria-hidden="true">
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
                        <span className="shrink-0 rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium leading-none text-[var(--accent-focus)]">
                          市场模板
                        </span>
                      )}
                    </div>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60 sm:opacity-0 sm:group-hover:opacity-100 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all" />
                  </div>
                  <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)] leading-snug">
                    {tpl.title}
                  </h3>
                  <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                    {tpl.description}
                  </p>
                </div>

                <div className="mt-3.5 pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between">
                  <StackBadge
                    frontendStack={tpl.frontendStack}
                    backendStack={tpl.backendStack}
                    compact
                  />
                  <span className="text-[11px] text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors">
                    立即生成
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* 最近会话快捷行（无最近会话时展示精选公开作品展廊） */}
        {recentSessions.length > 0 ? (
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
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
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Compass className="h-3 w-3" />
                <span>进入作品广场 →</span>
              </a>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {recentSessions.map((session) => (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => void selectSession(session.id)}
                  className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/50 transition-colors cursor-pointer"
                >
                  <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                    {session.title}
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <StackBadge
                      frontendStack={session.frontendStack}
                      backendStack={session.backendStack}
                      compact
                    />
                    <div className="flex items-center gap-1.5 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
                      {session.latestVersionNumber > 0 && <span>v{session.latestVersionNumber}</span>}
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
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-secondary)]">
                  <Compass className="h-3.5 w-3.5 text-[var(--text-muted)]" />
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
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <span>进入作品广场 →</span>
                </a>
              </div>

              {showcaseLoading && showcaseItems.length === 0 ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="h-32 animate-pulse rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {showcaseItems.map((item) => (
                    <a
                      key={item.slug}
                      href={`/s/${encodeURIComponent(item.slug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-left hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] transition-all"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {item.featured && (
                              <span className="shrink-0 rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium leading-none text-[var(--accent-focus)]">
                                精选
                              </span>
                            )}
                            {item.authorName && (
                              <span className="truncate text-[11px] text-[var(--text-muted)]">
                                {item.authorName}
                              </span>
                            )}
                          </div>
                          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60 sm:opacity-0 sm:group-hover:opacity-100 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all" />
                        </div>

                        <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)] leading-snug">
                          {item.title}
                        </h3>
                        <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
                          {item.description || '由 SnapBuild 生成的在线可交互作品，支持沙箱体验与复刻。'}
                        </p>
                      </div>

                      <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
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
