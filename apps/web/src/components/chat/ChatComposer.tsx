import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  ClipboardList,
  Crosshair,
  Eye,
  FileCode2,
  FolderUp,
  GitBranch,
  KeyRound,
  ListChecks,
  Loader2,
  MessageCircleQuestion,
  Minimize2,
  Paperclip,
  Pin,
  Plug,
  Plus,
  Settings2,
  ShieldAlert,
  Sparkles,
  Square,
  Store,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { McpTransportType, SkillItem, VisualInspectAnchor } from '@snapbuild/shared';
import {
  extractClipboardAttachmentFiles,
  extractDataTransferAttachmentFiles,
  prepareFileListForUpload,
} from '../../lib/attachmentFiles';
import { cn } from '../../lib/cn';
import { getFileBadgeInfo } from '../../lib/fileDiff';
import {
  getStyleSkillLabel,
  getStyleSkillVisualMeta,
  isStyleSkill,
  isStyleSkillSlug,
  partitionSkills,
} from '../../lib/styleSkills';
import { useAuthStore } from '../../stores/useAuthStore';
import { useStreamStore } from '../../stores/useStreamStore';
import {
  DRAFT_ROUTING_KEY,
  resolveEffectivePlatformRouting,
  useWorkspaceStore,
} from '../../stores/useWorkspaceStore';
import { useVoiceInput } from '../../hooks/useVoiceInput';
import { AttachmentTray } from './AttachmentTray';
import { ComposerModelPill } from './ComposerModelPill';
import { VisualStylePicker } from './VisualStylePicker';
import {
  insertTranscriptAtTextareaCursor,
  VoiceInputButton,
  VoiceRecordingStatusBar,
} from './VoiceInputButton';

interface ChatComposerProps {
  onSubmitted?: () => void;
}

interface TriggerMatch {
  start: number;
  end: number;
  query: string;
}

function detectSlashTrigger(text: string, caret: number): TriggerMatch | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s\n])\/([a-zA-Z0-9_-]*)$/.exec(before);
  if (!match) return null;
  const prefixLen = match[1].length;
  const start = before.length - match[0].length + prefixLen;
  return {
    start,
    end: caret,
    query: match[2] ?? '',
  };
}

function detectMentionTrigger(text: string, caret: number): TriggerMatch | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s\n])@([a-zA-Z0-9_./-]*)$/.exec(before);
  if (!match) return null;
  const prefixLen = match[1].length;
  const start = before.length - match[0].length + prefixLen;
  return {
    start,
    end: caret,
    query: match[2] ?? '',
  };
}

function extractMentionedFilesFromText(text: string, availablePaths: string[]): string[] {
  if (!text || availablePaths.length === 0) return [];
  const availableSet = new Set(availablePaths);
  const found: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|[\s\n])@([a-zA-Z0-9_./-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const raw = match[1]?.replace(/[.,;:!?)\]]+$/, '') ?? '';
    if (!raw || seen.has(raw)) continue;
    if (availableSet.has(raw)) {
      seen.add(raw);
      found.push(raw);
      if (found.length >= 10) break;
    }
  }
  return found;
}

function formatAnchorChipLabel(anchor: VisualInspectAnchor): string {
  if (anchor.sourceLoc && anchor.sourceLoc.trim()) {
    const loc = anchor.sourceLoc.trim();
    const parts = loc.split('/');
    return parts.length > 2 ? parts.slice(-2).join('/') : loc;
  }
  const tag = `<${(anchor.tagName || 'el').toLowerCase()}>`;
  if (anchor.textPreview && anchor.textPreview.trim()) {
    const short = anchor.textPreview.trim().slice(0, 14);
    return `${tag} ${short}${anchor.textPreview.trim().length > 14 ? '…' : ''}`;
  }
  return tag;
}

function formatAnchorTooltip(anchor: VisualInspectAnchor): string {
  const lines: string[] = [`元素：<${anchor.tagName}>`];
  if (anchor.sourceLoc) lines.push(`源码：${anchor.sourceLoc}`);
  if (anchor.textPreview) lines.push(`文本：${anchor.textPreview}`);
  if (anchor.selectorHint) lines.push(`选择器：${anchor.selectorHint}`);
  lines.push('悬停可在右侧预览画布高亮定位');
  return lines.join('\n');
}

function formatTransportShort(transport: McpTransportType): string {
  if (transport === 'streamable-http') return 'HTTP';
  if (transport === 'sse') return 'SSE';
  return 'STDIO';
}

export function ChatComposer({ onSubmitted }: ChatComposerProps) {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const draftFiles = useWorkspaceStore((s) => s.draftFiles);
  const draftDeletedPaths = useWorkspaceStore((s) => s.draftDeletedPaths);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const sendPrompt = useWorkspaceStore((s) => s.sendPrompt);
  const skipStylePreview = useWorkspaceStore((s) => s.skipStylePreview);
  const setSkipStylePreview = useWorkspaceStore((s) => s.setSkipStylePreview);
  const stopGeneration = useWorkspaceStore((s) => s.stopGeneration);
  const returnToLatestVersion = useWorkspaceStore((s) => s.returnToLatestVersion);

  const inspectAnchors = useWorkspaceStore((s) => s.inspectAnchors);
  const removeInspectAnchor = useWorkspaceStore((s) => s.removeInspectAnchor);
  const clearInspectAnchors = useWorkspaceStore((s) => s.clearInspectAnchors);
  const setHoveredInspectAnchor = useWorkspaceStore((s) => s.setHoveredInspectAnchor);
  const focusComposerSignal = useWorkspaceStore((s) => s.focusComposerSignal);
  const composerPrefill = useWorkspaceStore((s) => s.composerPrefill);
  const liveTasks = useStreamStore((s) => s.liveTasks);
  const contextStatus = useWorkspaceStore((s) => s.contextStatus);
  const compactingContext = useWorkspaceStore((s) => s.compactingContext);
  const compactCurrentSession = useWorkspaceStore((s) => s.compactCurrentSession);

  const agentMode = useWorkspaceStore((s) => s.agentMode);
  const setAgentMode = useWorkspaceStore((s) => s.setAgentMode);
  const skills = useWorkspaceStore((s) => s.skills);
  const selectedSkillSlugs = useWorkspaceStore((s) => s.selectedSkillSlugs);
  const skillPinScope = useWorkspaceStore((s) => s.skillPinScope);
  const toggleSkillSlug = useWorkspaceStore((s) => s.toggleSkillSlug);
  const selectStyleSkill = useWorkspaceStore((s) => s.selectStyleSkill);
  const addSkillSlug = useWorkspaceStore((s) => s.addSkillSlug);
  const removeSkillSlug = useWorkspaceStore((s) => s.removeSkillSlug);
  const setSkillPinScope = useWorkspaceStore((s) => s.setSkillPinScope);
  const setSkillsModalOpen = useWorkspaceStore((s) => s.setSkillsModalOpen);
  const pendingApproval = useWorkspaceStore((s) => s.pendingApproval);
  const pendingQuestion = useWorkspaceStore((s) => s.pendingQuestion);
  const submittingQuestion = useWorkspaceStore((s) => s.submittingQuestion);
  const submitQuestionAnswer = useWorkspaceStore((s) => s.submitQuestionAnswer);
  const hasLatestPausedQuestion = useWorkspaceStore((s) => {
    if (s.isGenerating || s.messages.length === 0) return false;
    const lastMsg = s.messages[s.messages.length - 1];
    if (lastMsg.role !== 'assistant') return false;
    const run = s.runsByMessageId[lastMsg.id];
    const runId = lastMsg.runId ?? run?.id ?? null;
    const outcome = runId ? s.runOutcomeByRunId[runId] : undefined;
    const stopReason = outcome?.stopReason ?? run?.stopReason;
    const pausedQ =
      outcome?.checkpointSummary?.pausedQuestion ?? run?.checkpointSummary?.pausedQuestion;
    return stopReason === 'awaiting_question' && Boolean(pausedQ);
  });
  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const selectedMcpSlugs = useWorkspaceStore((s) => s.selectedMcpSlugs);
  const mcpSelectionCustomized = useWorkspaceStore((s) => s.mcpSelectionCustomized);
  const toggleMcpSlug = useWorkspaceStore((s) => s.toggleMcpSlug);
  const resetMcpSelection = useWorkspaceStore((s) => s.resetMcpSelection);
  const openMarketplace = useWorkspaceStore((s) => s.openMarketplace);
  const draftAttachments = useWorkspaceStore((s) => s.draftAttachments);
  const uploadingAttachments = useWorkspaceStore((s) => s.uploadingAttachments);
  const attachmentNotice = useWorkspaceStore((s) => s.attachmentNotice);
  const addDraftFiles = useWorkspaceStore((s) => s.addDraftFiles);
  const removeDraftAttachment = useWorkspaceStore((s) => s.removeDraftAttachment);
  const removeDraftFolder = useWorkspaceStore((s) => s.removeDraftFolder);
  const clearDraftNotice = useWorkspaceStore((s) => s.clearDraftNotice);
  const openByokSettings = useWorkspaceStore((s) => s.openByokSettings);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const allowUserByok = useWorkspaceStore((s) => s.allowUserByok);
  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const modelRouting = useWorkspaceStore((s) => s.modelRouting);
  const sessionRoutingOverrides = useWorkspaceStore((s) => s.sessionRoutingOverrides);

  const authenticated = useAuthStore((s) => s.authenticated);
  const quota = useAuthStore((s) => s.quota);

  const effectiveRouting = useMemo(
    () =>
      resolveEffectivePlatformRouting({
        providers,
        activeProviderId,
        modelRouting,
        sessionOverride: sessionRoutingOverrides[currentSession?.id ?? DRAFT_ROUTING_KEY],
      }),
    [providers, activeProviderId, modelRouting, sessionRoutingOverrides, currentSession?.id],
  );

  const hasDraftImage = useMemo(
    () => draftAttachments.some((item) => item.kind === 'image'),
    [draftAttachments],
  );

  const needsVisionBridge = useMemo(() => {
    if (!hasDraftImage || quota?.isByokActive) return false;
    if (agentMode === 'plan') {
      return !effectiveRouting.thinking.supportsVision;
    }
    if (agentMode === 'fast') {
      return !effectiveRouting.execution.supportsVision;
    }
    return (
      !effectiveRouting.execution.supportsVision ||
      (effectiveRouting.dualAgentEnabled &&
        effectiveRouting.isDualDistinct &&
        !effectiveRouting.thinking.supportsVision)
    );
  }, [hasDraftImage, quota?.isByokActive, agentMode, effectiveRouting]);

  const lowQuotaNotice = useMemo(() => {
    if (
      !authenticated ||
      !quota ||
      quota.isByokActive ||
      quota.unlimited ||
      quota.dailyRunLimit <= 0
    ) {
      return null;
    }
    const remaining =
      quota.remainingRuns ?? Math.max(0, quota.dailyRunLimit - quota.usedRuns);
    const ratio = remaining / quota.dailyRunLimit;
    if (remaining > 0 && ratio >= 0.15) {
      return null;
    }
    return {
      remaining,
      limit: quota.dailyRunLimit,
      exhausted: remaining <= 0,
      canSwitchByok: allowUserByok !== false && quota.allowUserByok !== false,
    };
  }, [authenticated, quota, allowUserByok]);

  const [input, setInput] = useState('');
  const [slashMatch, setSlashMatch] = useState<TriggerMatch | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionMatch, setMentionMatch] = useState<TriggerMatch | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [tasksExpanded, setTasksExpanded] = useState(false);
  const [stylePickerOpen, setStylePickerOpen] = useState(false);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [mcpPickerOpen, setMcpPickerOpen] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inputRef = useRef(input);
  inputRef.current = input;
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const mcpPickerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  // 响应外部聚焦信号（如画布视觉点选、执行计划卡「补充调整」）
  useEffect(() => {
    if (focusComposerSignal > 0) {
      textareaRef.current?.focus();
    }
  }, [focusComposerSignal]);

  // 响应撤回用户消息后的原文回填，自动定位光标至末尾方便立即微调重发
  useEffect(() => {
    if (!composerPrefill) return;
    setInput(composerPrefill.text);
    setSlashMatch(null);
    setMentionMatch(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
    });
  }, [composerPrefill]);

  // 任务清单清空时收拢展开状态，避免下次复用残留
  useEffect(() => {
    if (liveTasks.length === 0) {
      setTasksExpanded(false);
    }
  }, [liveTasks.length]);

  const currentVersionFilePaths = useMemo(() => {
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const deletedSet = new Set(draftDeletedPaths);
    const paths = new Set<string>();
    for (const f of baseFiles) {
      if (!deletedSet.has(f.path)) paths.add(f.path);
    }
    for (const p of Object.keys(draftFiles)) {
      paths.add(p);
    }
    return Array.from(paths).sort((a, b) => a.localeCompare(b));
  }, [viewingVersionId, versionFilesCache, draftFiles, draftDeletedPaths]);

  const hasUnsavedCodeDrafts = useMemo(() => {
    const baseFiles = viewingVersionId ? (versionFilesCache[viewingVersionId] ?? []) : [];
    const baseMap = new Map(baseFiles.map((f) => [f.path, f.content]));
    for (const [p, content] of Object.entries(draftFiles)) {
      if (!baseMap.has(p) || baseMap.get(p) !== content) return true;
    }
    for (const delPath of draftDeletedPaths) {
      if (baseMap.has(delPath) && !(delPath in draftFiles)) return true;
    }
    return false;
  }, [viewingVersionId, versionFilesCache, draftFiles, draftDeletedPaths]);

  const mentionCandidates = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query.trim().toLowerCase();
    const matched = q
      ? currentVersionFilePaths.filter((p) => p.toLowerCase().includes(q))
      : currentVersionFilePaths;
    return matched.slice(0, 12);
  }, [mentionMatch, currentVersionFilePaths]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionMatch?.query, mentionCandidates.length]);

  const liveTaskStats = useMemo(() => {
    if (liveTasks.length === 0) return null;
    const completed = liveTasks.filter((t) => t.status === 'completed').length;
    const total = liveTasks.length;
    const activeTask =
      liveTasks.find((t) => t.status === 'in_progress') ??
      liveTasks.find((t) => t.status === 'pending') ??
      liveTasks[liveTasks.length - 1];
    const progressPct = Math.round((completed / total) * 100);
    return { completed, total, activeTask, progressPct };
  }, [liveTasks]);

  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);
  const { styleSkills: enabledStyleSkills, engineeringSkills: enabledEngineeringSkills } = useMemo(
    () => partitionSkills(enabledSkills),
    [enabledSkills],
  );
  const selectedStyleSlug = useMemo(
    () => selectedSkillSlugs.find(isStyleSkillSlug) ?? null,
    [selectedSkillSlugs],
  );
  const selectedEngineeringSlugs = useMemo(
    () => selectedSkillSlugs.filter((slug) => !isStyleSkillSlug(slug)),
    [selectedSkillSlugs],
  );
  const enabledMcpServers = useMemo(() => mcpServers.filter((srv) => srv.enabled), [mcpServers]);
  const activeMcpSlugs = useMemo(() => {
    if (mcpSelectionCustomized) return selectedMcpSlugs;
    return enabledMcpServers.map((srv) => srv.slug);
  }, [mcpSelectionCustomized, selectedMcpSlugs, enabledMcpServers]);

  const activeMcpList = useMemo(() => {
    const slugSet = new Set(activeMcpSlugs);
    return enabledMcpServers.filter((srv) => slugSet.has(srv.slug));
  }, [enabledMcpServers, activeMcpSlugs]);

  const mcpDotStatus: 'connected' | 'error' | 'idle' = useMemo(() => {
    if (activeMcpList.length === 0) return 'idle';
    if (activeMcpList.some((srv) => srv.lastStatus === 'connected')) return 'connected';
    if (activeMcpList.some((srv) => srv.lastStatus === 'error')) return 'error';
    return 'idle';
  }, [activeMcpList]);

  const skillBySlug = useMemo(() => {
    const map = new Map<string, SkillItem>();
    for (const item of skills) {
      map.set(item.slug, item);
    }
    return map;
  }, [skills]);

  const slashCandidates = useMemo(() => {
    if (!slashMatch) return [];
    const q = slashMatch.query.trim().toLowerCase();
    if (!q) return enabledSkills;
    return enabledSkills.filter(
      (s) =>
        s.slug.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [slashMatch, enabledSkills]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashMatch?.query, slashCandidates.length]);

  useEffect(() => {
    if (!skillPickerOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setSkillPickerOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSkillPickerOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [skillPickerOpen]);

  useEffect(() => {
    if (!mcpPickerOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (mcpPickerRef.current && !mcpPickerRef.current.contains(e.target as Node)) {
        setMcpPickerOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMcpPickerOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [mcpPickerOpen]);

  const viewingVersion = viewingVersionId
    ? versions.find((v) => v.id === viewingVersionId) ?? null
    : null;
  const activeVersion = activeVersionId
    ? versions.find((v) => v.id === activeVersionId) ?? null
    : null;

  const isHistoryBranch =
    Boolean(viewingVersion) &&
    Boolean(activeVersion) &&
    viewingVersion!.id !== activeVersion!.id;

  const nextVersionNumber =
    Math.max(
      currentSession?.latestVersionNumber ?? 0,
      ...versions.map((v) => v.versionNumber),
      0,
    ) + 1;

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextVal = e.target.value;
    const caret = e.target.selectionStart ?? nextVal.length;
    setInput(nextVal);
    setSlashMatch(detectSlashTrigger(nextVal, caret));
    setMentionMatch(detectMentionTrigger(nextVal, caret));
  };

  const handleSelectSlashSkill = (skill: SkillItem) => {
    const added = addSkillSlug(skill.slug);
    if (added && slashMatch) {
      const before = input.slice(0, slashMatch.start);
      const after = input.slice(slashMatch.end);
      const nextText = `${before}${after}`;
      setInput(nextText);
      const nextCaret = before.length;
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextCaret, nextCaret);
        }
      });
    }
    setSlashMatch(null);
  };

  const handleSelectMentionFile = (filePath: string) => {
    if (!mentionMatch) return;
    const before = input.slice(0, mentionMatch.start);
    const after = input.slice(mentionMatch.end);
    const inserted = `@${filePath} `;
    const nextText = `${before}${inserted}${after}`;
    setInput(nextText);
    setMentionMatch(null);
    const nextCaret = before.length + inserted.length;
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const isReplyingToLiveQuestion = Boolean(isGenerating && pendingQuestion && !pendingApproval);

  const voice = useVoiceInput({
    onResult: (transcript) => {
      insertTranscriptAtTextareaCursor({
        textarea: textareaRef.current,
        currentValue: inputRef.current,
        transcript,
        onChange: (nextVal, nextCaret) => {
          setInput(nextVal);
          setSlashMatch(detectSlashTrigger(nextVal, nextCaret));
          setMentionMatch(detectMentionTrigger(nextVal, nextCaret));
        },
      });
    },
  });

  // 切换到非反问态流式生成时自动停止未结束的语音录音，释放麦克风
  const voiceCancelRef = useRef(voice.cancel);
  voiceCancelRef.current = voice.cancel;
  useEffect(() => {
    if (isGenerating && !isReplyingToLiveQuestion) {
      voiceCancelRef.current();
    }
  }, [isGenerating, isReplyingToLiveQuestion]);

  const canSubmit =
    (input.trim().length > 0 || draftAttachments.length > 0) &&
    !isGenerating &&
    !uploadingAttachments;
  const canSubmitQuestionReply = input.trim().length > 0 && !submittingQuestion;

  const handleSubmit = async () => {
    const trimmed = input.trim();
    if (isReplyingToLiveQuestion) {
      if (!trimmed || submittingQuestion) return;
      setInput('');
      setSlashMatch(null);
      setMentionMatch(null);
      onSubmitted?.();
      await submitQuestionAnswer('submit', [], trimmed);
      return;
    }

    if ((!trimmed && draftAttachments.length === 0) || isGenerating || uploadingAttachments) return;

    if (hasUnsavedCodeDrafts) {
      const confirmed = window.confirm(
        '代码视图中还有未保存的本地草稿，直接发起 AI 生成将基于已保存版本执行并可能覆盖未保存改动，确定继续吗？',
      );
      if (!confirmed) return;
    }

    const mentionedFiles = extractMentionedFilesFromText(trimmed, currentVersionFilePaths);
    setInput('');
    setSlashMatch(null);
    setMentionMatch(null);
    setStylePickerOpen(false);
    setSkillPickerOpen(false);
    setMcpPickerOpen(false);
    onSubmitted?.();
    await sendPrompt(trimmed, {
      ...(mentionedFiles.length > 0 ? { mentionedFiles } : {}),
      ...(hasUnsavedCodeDrafts ? { confirmOverwriteDrafts: true } : {}),
    });
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      const prepared = prepareFileListForUpload(fileList);
      void addDraftFiles(prepared.files, prepared.relativePaths, prepared.skipped);
    }
    e.target.value = '';
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (isGenerating) return;
    const batch = extractClipboardAttachmentFiles(e.clipboardData);
    if (!batch) return;
    const plainText = e.clipboardData.getData('text/plain');
    if (!plainText) {
      e.preventDefault();
    }
    void addDraftFiles(batch.files, batch.relativePaths, batch.skipped);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (isGenerating || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (isGenerating || !e.dataTransfer.types.includes('Files')) return;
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
    if (isGenerating || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    void extractDataTransferAttachmentFiles(e.dataTransfer).then((prepared) => {
      if (prepared.files.length > 0 || prepared.skipped.length > 0) {
        void addDraftFiles(prepared.files, prepared.relativePaths, prepared.skipped);
      }
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionMatch && !e.nativeEvent.isComposing && currentVersionFilePaths.length > 0) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionMatch(null);
        return;
      }
      if (mentionCandidates.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setMentionIndex((prev) => (prev + 1) % mentionCandidates.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setMentionIndex(
            (prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length,
          );
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const chosen = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
          if (chosen) handleSelectMentionFile(chosen);
          return;
        }
      }
    }

    if (slashMatch && !e.nativeEvent.isComposing) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashMatch(null);
        return;
      }
      if (slashCandidates.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashIndex((prev) => (prev + 1) % slashCandidates.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashIndex((prev) => (prev - 1 + slashCandidates.length) % slashCandidates.length);
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const chosen = slashCandidates[slashIndex] ?? slashCandidates[0];
          if (chosen) handleSelectSlashSkill(chosen);
          return;
        }
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const showSlashPopover = Boolean(slashMatch) && !isGenerating && enabledSkills.length > 0;
  const showMentionPopover =
    Boolean(mentionMatch) && !isGenerating && currentVersionFilePaths.length > 0;

  const contextUsagePct = contextStatus?.usagePercent ?? null;
  const isContextHigh = contextUsagePct !== null && contextUsagePct >= 85;
  const isContextMedium = contextUsagePct !== null && contextUsagePct >= 70 && contextUsagePct < 85;

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
      {/* 等待人工审批时的温和提示条 */}
      {pendingApproval && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-3 py-1.5 text-[11.5px] text-[var(--status-warning)]">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-medium">
            请先处理上方工具/脚本执行确认（或点击停止生成）
          </span>
        </div>
      )}

      {/* 等待 Agent 反问回复时的提示条（输入框保持开放，支持直接敲字补充回复） */}
      {isReplyingToLiveQuestion && pendingQuestion && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border border-[var(--accent-focus)]/35 bg-[var(--accent-soft)]/70 px-3 py-1.5 text-[11.5px] text-[var(--accent-focus)]">
          <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-medium">
            Agent 正在等待回复：可在上方卡片勾选，或直接在下方输入补充说明并回车继续
          </span>
        </div>
      )}

      {/* 单实例可折叠实时任务清单条（与审批条同位挂载） */}
      {liveTaskStats && (
        <div className="mb-2 overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]">
          <button
            type="button"
            onClick={() => setTasksExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
          >
            <div className="flex min-w-0 items-center gap-2">
              {liveTaskStats.completed === liveTaskStats.total ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
              ) : isGenerating ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />
              ) : (
                <ListChecks className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              )}
              <span className="truncate font-medium text-[var(--text-primary)]">
                {liveTaskStats.activeTask?.title || '正在推进任务清单'}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <div className="hidden sm:block h-1 w-14 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                <div
                  style={{ width: `${liveTaskStats.progressPct}%` }}
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    liveTaskStats.completed === liveTaskStats.total
                      ? 'bg-[var(--status-success)]'
                      : 'bg-[var(--accent-focus)]',
                  )}
                />
              </div>
              <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                {liveTaskStats.completed}/{liveTaskStats.total}
              </span>
              {tasksExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              )}
            </div>
          </button>

          {tasksExpanded && (
            <div className="max-h-40 space-y-1 overflow-y-auto border-t border-[var(--border-subtle)] px-3 py-2">
              {liveTasks.map((task) => (
                <div
                  key={task.id}
                  className="flex items-start gap-2 text-[11.5px] leading-snug"
                >
                  {task.status === 'completed' ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                  ) : task.status === 'in_progress' ? (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />
                  ) : (
                    <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )}
                  <span
                    className={cn(
                      'min-w-0 flex-1 break-words',
                      task.status === 'completed'
                        ? 'text-[var(--text-muted)] line-through decoration-[var(--border-strong)]'
                        : task.status === 'in_progress'
                          ? 'font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)]',
                    )}
                  >
                    {task.title}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 仅在已登录、非 BYOK、非无限额度且剩余次数低于 15%（或为 0）时克制提示余量 */}
      {lowQuotaNotice && (
        <div
          className={cn(
            'mb-2 flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-[11.5px]',
            lowQuotaNotice.exhausted
              ? 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
              : 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
          )}
        >
          <span className="truncate font-medium tabular-nums">
            {lowQuotaNotice.exhausted
              ? `今日免费生成次数已用尽（0 / ${lowQuotaNotice.limit}）`
              : `今日免费额度余量不足（剩余 ${lowQuotaNotice.remaining} / ${lowQuotaNotice.limit} 次）`}
          </span>
          {lowQuotaNotice.canSwitchByok && (
            <button
              type="button"
              onClick={() => openByokSettings()}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-current/30 bg-[var(--bg-surface)] px-2 text-[11px] font-medium hover:opacity-90 transition-opacity cursor-pointer"
            >
              <KeyRound className="h-3 w-3" />
              <span>切个人 Key</span>
            </button>
          )}
        </div>
      )}

      <div className="relative">
        {/* `@` 快捷文件引用联想浮层 */}
        {showMentionPopover && (
          <div className="absolute bottom-full left-0 right-0 z-30 mb-1.5 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                <FileCode2 className="h-3 w-3" />
                <span>@ 引用当前版本文件</span>
              </span>
              <span className="font-mono tabular-nums">
                {mentionCandidates.length}/{currentVersionFilePaths.length}
              </span>
            </div>

            {mentionCandidates.length === 0 ? (
              <div className="px-3 py-3 text-center text-[12px] text-[var(--text-muted)]">
                未找到匹配 <code className="font-mono">@{mentionMatch?.query}</code> 的文件
              </div>
            ) : (
              <div className="max-h-52 overflow-y-auto p-1">
                {mentionCandidates.map((filePath, idx) => {
                  const active = idx === mentionIndex;
                  const badge = getFileBadgeInfo(filePath);
                  return (
                    <button
                      key={filePath}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectMentionFile(filePath);
                      }}
                      onMouseEnter={() => setMentionIndex(idx)}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer',
                        active ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]/60',
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className={cn('shrink-0 font-mono text-[10px] font-bold', badge.colorClass)}>
                          {badge.tag}
                        </span>
                        <span className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                          {badge.fileName}
                        </span>
                      </div>
                      {badge.dirPath && (
                        <span className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                          {badge.dirPath}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-1 text-[10.5px] text-[var(--text-muted)]">
              <span>↑↓ 选择 · Enter 插入 · Esc 关闭</span>
              <span>最多引用 10 个文件</span>
            </div>
          </div>
        )}

        {/* `/` 快捷技能联想浮层 */}
        {showSlashPopover && (
          <div className="absolute bottom-full left-0 right-0 z-30 mb-1.5 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                <Sparkles className="h-3 w-3" />
                <span>挂载 Skill 技能</span>
              </span>
              <span className="font-mono tabular-nums">
                已挂载 {selectedSkillSlugs.length}/3
              </span>
            </div>

            {slashCandidates.length === 0 ? (
              <div className="px-3 py-3 text-center text-[12px] text-[var(--text-muted)]">
                未找到匹配 <code className="font-mono">/{slashMatch?.query}</code> 的已启用技能
              </div>
            ) : (
              <div className="max-h-52 overflow-y-auto p-1">
                {slashCandidates.map((skill, idx) => {
                  const active = idx === slashIndex;
                  const pinned = selectedSkillSlugs.includes(skill.slug);
                  const styleSkill = isStyleSkill(skill);
                  const styleMeta = styleSkill ? getStyleSkillVisualMeta(skill) : null;
                  return (
                    <button
                      key={skill.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectSlashSkill(skill);
                      }}
                      onMouseEnter={() => setSlashIndex(idx)}
                      className={cn(
                        'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                        active ? 'bg-[var(--bg-hover)]' : 'hover:bg-[var(--bg-hover)]/60',
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {styleMeta && (
                            <span className="inline-flex shrink-0 items-center -space-x-1" aria-hidden="true">
                              {styleMeta.swatches.map((hex, swatchIdx) => (
                                <span
                                  key={`${hex}-${swatchIdx}`}
                                  style={{ backgroundColor: hex }}
                                  className="h-2.5 w-2.5 rounded-full border border-black/15 ring-1 ring-[var(--bg-surface)]"
                                />
                              ))}
                            </span>
                          )}
                          <span className="font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                            /{skill.slug}
                          </span>
                          <span className="truncate text-[12px] text-[var(--text-secondary)]">
                            {styleSkill ? getStyleSkillLabel(skill.slug, skill) : skill.name}
                          </span>
                          {styleSkill && (
                            <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[9.5px] leading-none text-[var(--text-muted)]">
                              风格
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                          {skill.description}
                        </p>
                      </div>
                      {pinned && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
                          <Check className="h-2.5 w-2.5" />
                          已挂
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-1.5 text-[10.5px] text-[var(--text-muted)]">
              <span>↑↓ 选择 · Enter 挂载 · Esc 关闭</span>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setSlashMatch(null);
                  setSkillsModalOpen(true);
                }}
                className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                管理 Skill →
              </button>
            </div>
          </div>
        )}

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

        <div
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            'relative rounded-xl border bg-[var(--bg-canvas)] transition-all',
            isDraggingFiles
              ? 'border-[var(--accent-focus)] ring-2 ring-[var(--accent-soft)]'
              : isReplyingToLiveQuestion
                ? 'border-[var(--accent-focus)]/60 focus-within:border-[var(--accent-focus)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]'
                : isHistoryBranch
                  ? 'border-amber-500/45 focus-within:border-amber-500'
                  : 'border-[var(--border-default)] focus-within:border-[var(--accent-focus)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]',
          )}
        >
          {/* 拖拽上传高亮浮层 */}
          {isDraggingFiles && (
            <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-1.5 rounded-[11px] border-2 border-dashed border-[var(--accent-focus)] bg-[var(--bg-surface)]/92 px-4 text-center backdrop-blur-[2px]">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-focus)]">
                <Upload className="h-4 w-4" />
              </div>
              <p className="text-[12.5px] font-medium text-[var(--text-primary)]">
                松开即可上传图片、文件或整个文件夹
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                自动忽略 node_modules / .git 等构建目录 · 最多 4 张图 + 40 个代码文件
              </p>
            </div>
          )}
          {/* 基准版本锚点状态条 + 规划提示 + 上下文占比微标 */}
          <div
            className={cn(
              'flex items-center justify-between gap-2 rounded-t-[11px] border-b px-3 py-1.5 text-[11.5px]',
              isHistoryBranch
                ? 'border-amber-500/25 bg-[var(--status-warning-soft)] text-[var(--text-primary)]'
                : agentMode === 'plan'
                  ? 'border-[var(--accent-focus)]/20 bg-[var(--accent-soft)]/50 text-[var(--text-secondary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {agentMode === 'plan' && !isHistoryBranch ? (
                <>
                  <ClipboardList className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                  <span className="truncate text-[var(--accent-focus)] font-medium">
                    只读分析出方案，确认后再动手改码
                  </span>
                </>
              ) : (
                <>
                  <GitBranch
                    className={cn(
                      'h-3 w-3 shrink-0',
                      isHistoryBranch ? 'text-[var(--status-warning)]' : 'text-[var(--text-muted)]',
                    )}
                  />
                  {isHistoryBranch && viewingVersion ? (
                    <span className="truncate font-medium">
                      将基于{' '}
                      <strong className="font-mono tabular-nums text-[var(--status-warning)]">
                        v{viewingVersion.versionNumber}
                      </strong>{' '}
                      生成{' '}
                      <strong className="font-mono tabular-nums">v{nextVersionNumber}</strong>
                    </span>
                  ) : viewingVersion ? (
                    <span className="truncate">
                      当前基于{' '}
                      <strong className="font-mono tabular-nums text-[var(--text-secondary)]">
                        v{viewingVersion.versionNumber}
                      </strong>{' '}
                      继续修改
                    </span>
                  ) : (
                    <span className="truncate">
                      准备生成首个版本{' '}
                      <strong className="font-mono tabular-nums text-[var(--text-secondary)]">v1</strong>
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {/* 极简上下文占比微标：<70% 静音灰，>=85% 琥珀色并支持点击压缩 */}
              {contextUsagePct !== null && (
                isContextHigh || isContextMedium ? (
                  <button
                    type="button"
                    disabled={isGenerating || compactingContext}
                    onClick={() => void compactCurrentSession()}
                    title={`上下文估算占比 ${contextUsagePct}%（${contextStatus?.estimatedTokens.toLocaleString() ?? 0} / ${contextStatus?.contextBudgetTokens.toLocaleString() ?? 100000} tok），点击立即压缩历史记忆`}
                    className={cn(
                      'inline-flex h-5 shrink-0 items-center gap-1 rounded-full border px-1.5 font-mono tabular-nums text-[10px] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed',
                      isContextHigh
                        ? 'border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)] text-[var(--status-warning)] hover:brightness-105'
                        : 'border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {compactingContext ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : (
                      <Minimize2 className="h-2.5 w-2.5" />
                    )}
                    <span>
                      {compactingContext
                        ? '压缩中…'
                        : isContextHigh
                          ? `上下文 ${contextUsagePct}% · 压缩`
                          : `上下文 ${contextUsagePct}%`}
                    </span>
                  </button>
                ) : (
                  <span
                    title={`上下文估算占比 ${contextUsagePct}%（${contextStatus?.estimatedTokens.toLocaleString() ?? 0} / ${contextStatus?.contextBudgetTokens.toLocaleString() ?? 100000} tok）`}
                    className="inline-flex shrink-0 items-center font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]"
                  >
                    上下文 {contextUsagePct}%
                  </span>
                )
              )}

              {isHistoryBranch && activeVersion && (
                <button
                  type="button"
                  onClick={() => void returnToLatestVersion()}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <span>切回最新 v{activeVersion.versionNumber}</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {/* 视觉点选定位锚点芯片栏（悬停反向高亮预览元素） */}
          {inspectAnchors.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)]/70 bg-[var(--accent-soft)]/35 px-2.5 py-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {inspectAnchors.map((anchor) => (
                  <span
                    key={anchor.id}
                    title={formatAnchorTooltip(anchor)}
                    onMouseEnter={() => setHoveredInspectAnchor(anchor)}
                    onMouseLeave={() => setHoveredInspectAnchor(null)}
                    className="inline-flex max-w-[230px] items-center gap-1 rounded-full border border-[var(--accent-focus)]/35 bg-[var(--bg-surface)] pl-2 pr-1 py-0.5 font-mono text-[11px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] transition-colors"
                  >
                    <Crosshair className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                    <span className="truncate">{formatAnchorChipLabel(anchor)}</span>
                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={() => removeInspectAnchor(anchor.id)}
                      aria-label={`移除定位元素 ${anchor.tagName}`}
                      className="rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-40"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
              {inspectAnchors.length > 1 && (
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => clearInspectAnchors()}
                  className="shrink-0 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-40"
                >
                  清空
                </button>
              )}
            </div>
          )}

          {/* 已挂载 Skill 胶囊栏 + 作用域切换 */}
          {selectedSkillSlugs.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/45 px-2.5 py-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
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
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)] font-mono',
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
                        disabled={isGenerating}
                        onClick={() => removeSkillSlug(slug)}
                        aria-label={`移除 ${slug}`}
                        className="rounded-full p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-40"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={isGenerating}
                onClick={() =>
                  setSkillPinScope(skillPinScope === 'turn' ? 'session' : 'turn')
                }
                title={
                  skillPinScope === 'turn'
                    ? '当前为仅本轮生效（发送后自动清空），点击切换为会话常驻'
                    : '当前为会话常驻（每轮自动携带），点击切换为仅本轮生效'
                }
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] transition-colors cursor-pointer disabled:opacity-40',
                  skillPinScope === 'session'
                    ? 'border-[var(--accent-focus)]/40 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                )}
              >
                <Pin className="h-2.5 w-2.5" />
                <span>{skillPinScope === 'turn' ? '仅本轮' : '会话常驻'}</span>
              </button>
            </div>
          )}

          {/* 草稿附件托盘（图片缩略图 + 折叠文件夹胶囊 + 独立文件芯片） */}
          {(draftAttachments.length > 0 || uploadingAttachments || attachmentNotice) && (
            <div className="border-b border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/45 px-2.5 py-2">
              <AttachmentTray
                attachments={draftAttachments}
                uploading={uploadingAttachments}
                notice={attachmentNotice}
                disabled={isGenerating}
                onRemoveAttachment={(id) => void removeDraftAttachment(id)}
                onRemoveFolder={(folder) => void removeDraftFolder(folder)}
                onClearNotice={clearDraftNotice}
              />
              {needsVisionBridge && (
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <Eye className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                    {effectiveRouting.enableVisionBridge && effectiveRouting.vision ? (
                      <span className="truncate">
                        当前为纯文本模型 · 将自动组合视觉模型（
                        <span className="font-mono text-[var(--text-primary)]">
                          {effectiveRouting.vision.model || effectiveRouting.vision.providerName}
                        </span>
                        ）解析图片
                      </span>
                    ) : (
                      <span className="truncate">
                        当前模型不支持多模态，图片将按文件名参考
                      </span>
                    )}
                  </span>
                  {!(effectiveRouting.enableVisionBridge && effectiveRouting.vision) && (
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

          {/* 多行输入区 */}
          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            disabled={(isGenerating && !isReplyingToLiveQuestion) || submittingQuestion}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onClick={(e) => {
              const target = e.currentTarget;
              const caret = target.selectionStart ?? target.value.length;
              setSlashMatch(detectSlashTrigger(target.value, caret));
              setMentionMatch(detectMentionTrigger(target.value, caret));
            }}
            placeholder={
              isReplyingToLiveQuestion
                ? '也可直接输入补充说明回复上方提问（Enter 发送）…'
                : isGenerating
                  ? '正在流式生成中，可随时点击右侧按钮停止…'
                  : hasLatestPausedQuestion
                    ? '可在上方卡片勾选回答并续跑，或直接输入新要求发起下一轮…'
                    : agentMode === 'plan'
                      ? '描述想改造的功能，AI 将只读分析并先给出执行计划…（支持 @ 引用文件、/ 挂载 Skill）'
                      : '描述需求，或直接粘贴截图 / 拖入文件…（输入 @ 引用文件，/ 挂载 Skill）'
            }
            className="min-h-[60px] w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none disabled:opacity-65"
          />

          {/* 语音输入录音 / 转写 / 错误提示条 */}
          <VoiceRecordingStatusBar voice={voice} />

          {/* 底部操作栏：精简两层对齐布局（上层模式+模型，下层扩展/附件+语音/发送） */}
          <div className="space-y-1.5 px-2.5 pb-2.5 pt-1">
            {/* 第一层：左侧三段模式切换 + 右侧模型切换胶囊 */}
            <div className="flex items-center justify-between gap-2">
              {/* 规划 / 构建 / 快速 三段模式切换胶囊 */}
              <div
                className="inline-flex shrink-0 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
                role="group"
                aria-label="执行模式切换"
              >
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => setAgentMode('plan')}
                  title="规划模式：只读分析项目并输出结构化方案，确认后再动手改码"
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
                  disabled={isGenerating}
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
                  disabled={isGenerating}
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

              {/* 对话框内模型状态与切换胶囊 */}
              <ComposerModelPill disabled={isGenerating} />
            </div>

            {/* 第二层：左侧 Skill / MCP / 紧凑图标附件 + 右侧语音与发送按钮 */}
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <div className="flex min-w-0 items-center gap-1.5">

              {/* 视觉风格单选器（与工程 Skill 分区呈现） */}
              <VisualStylePicker
                styleSkills={enabledStyleSkills}
                selectedStyleSlug={selectedStyleSlug}
                disabled={isGenerating}
                placement="top"
                open={stylePickerOpen}
                onOpenChange={(next) => {
                  if (next) {
                    setSkillPickerOpen(false);
                    setMcpPickerOpen(false);
                  }
                  setStylePickerOpen(next);
                }}
                onSelect={selectStyleSkill}
              />

              {/* 首版风格 Demo 预选开关（未手动锁定风格包时可见，方便用户随时重新开启或关闭） */}
              {!selectedStyleSlug && versions.length === 0 && (
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => setSkipStylePreview(!skipStylePreview)}
                  title={
                    skipStylePreview
                      ? '已关闭首版风格预选卡片（点击重新开启：新建时先出 3 套视觉方案挑选）'
                      : '已开启首版风格预选卡片（新建时先出 3 套 Demo 卡片供挑选，点击可跳过）'
                  }
                  className={cn(
                    'hidden sm:inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                    !skipStylePreview
                      ? 'border-[var(--accent-focus)]/35 bg-[var(--accent-soft)]/70 text-[var(--accent-focus)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span>{skipStylePreview ? '风格预选:关' : '风格预选:开'}</span>
                </button>
              )}

              {/* 工程 Skill 快捷挂载按钮与浮层 */}
              <div ref={pickerRef} className="relative">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => {
                    setStylePickerOpen(false);
                    setMcpPickerOpen(false);
                    setSkillPickerOpen((prev) => !prev);
                  }}
                  title="挂载工程与领域 Skill（与视觉风格合计最多 3 个）"
                  className={cn(
                    'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                    selectedEngineeringSlugs.length > 0 || skillPickerOpen
                      ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {selectedEngineeringSlugs.length > 0 ? (
                    <Sparkles className="h-3 w-3 text-[var(--text-primary)]" />
                  ) : (
                    <Plus className="h-3 w-3" />
                  )}
                  <span>Skill</span>
                  {selectedEngineeringSlugs.length > 0 && (
                    <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-primary)]">
                      {selectedEngineeringSlugs.length}
                    </span>
                  )}
                </button>

                {skillPickerOpen && (
                  <div className="fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] z-30 flex max-h-[calc(100dvh-6rem)] flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-full sm:left-0 sm:mb-2 sm:w-76">
                    <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                      <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
                        {enabledStyleSkills.length > 0 ? '工程与领域 Skill' : '选择挂载 Skill'}
                      </span>
                      <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                        {selectedSkillSlugs.length}/3
                      </span>
                    </div>

                    <div className="min-h-0 flex-1 max-h-60 overflow-y-auto p-1.5 space-y-0.5">
                      {enabledEngineeringSkills.length === 0 ? (
                        <div className="px-3 py-5 text-center text-[11.5px] text-[var(--text-muted)]">
                          暂无已启用的工程 Skill
                        </div>
                      ) : (
                        enabledEngineeringSkills.map((skill) => {
                          const checked = selectedSkillSlugs.includes(skill.slug);
                          return (
                            <button
                              key={skill.id}
                              type="button"
                              onClick={() => toggleSkillSlug(skill.slug)}
                              className={cn(
                                'flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                                checked
                                  ? 'bg-[var(--bg-subtle)]'
                                  : 'hover:bg-[var(--bg-hover)]/75',
                              )}
                            >
                              <span
                                className={cn(
                                  'mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border',
                                  checked
                                    ? 'border-[var(--action-primary-bg)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                                    : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]',
                                )}
                              >
                                {checked && <Check className="h-2.5 w-2.5" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                    {skill.name}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                                    /{skill.slug}
                                  </span>
                                </div>
                                <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-muted)]">
                                  {skill.description}
                                </p>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>

                    <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSkillPickerOpen(false);
                          setSkillsModalOpen(true);
                        }}
                        className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Settings2 className="h-3.5 w-3.5" />
                          <span>管理与自定义 Skill</span>
                        </span>
                        <span>→</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* MCP 连接器能力按钮与勾选浮层 */}
              <div ref={mcpPickerRef} className="relative">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => {
                    setStylePickerOpen(false);
                    setSkillPickerOpen(false);
                    setMcpPickerOpen((prev) => !prev);
                  }}
                  title="管理本会话挂载的 MCP 连接器"
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                    activeMcpList.length > 0 || mcpPickerOpen
                      ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 shrink-0 rounded-full',
                      mcpDotStatus === 'connected'
                        ? 'bg-[var(--status-success)]'
                        : mcpDotStatus === 'error'
                          ? 'bg-[var(--status-danger)]'
                          : activeMcpList.length > 0
                            ? 'bg-[var(--accent-focus)]'
                            : 'bg-[var(--border-strong)]',
                    )}
                  />
                  <Plug className="h-3 w-3" />
                  <span>MCP</span>
                  {enabledMcpServers.length > 0 && (
                    <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-primary)]">
                      {activeMcpList.length}
                    </span>
                  )}
                </button>

                {mcpPickerOpen && (
                  <div className="fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] z-30 flex max-h-[calc(100dvh-6rem)] flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-full sm:left-0 sm:mb-2 sm:w-80">
                    <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                      <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
                        本会话 MCP 连接器
                      </span>
                      <div className="flex items-center gap-2">
                        {mcpSelectionCustomized && (
                          <button
                            type="button"
                            onClick={() => resetMcpSelection()}
                            className="text-[10.5px] text-[var(--accent-focus)] hover:underline cursor-pointer"
                          >
                            恢复全部
                          </button>
                        )}
                        <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                          {activeMcpList.length}/{enabledMcpServers.length}
                        </span>
                      </div>
                    </div>

                    <div className="min-h-0 flex-1 max-h-60 overflow-y-auto p-1.5 space-y-0.5">
                      {enabledMcpServers.length === 0 ? (
                        <div className="px-3 py-5 text-center space-y-1">
                          <div className="text-[11.5px] text-[var(--text-secondary)]">
                            尚未启用任何 MCP 服务
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            可在插件市场中接入 HTTP / SSE / STDIO 工具服务
                          </div>
                        </div>
                      ) : (
                        enabledMcpServers.map((server) => {
                          const checked = activeMcpSlugs.includes(server.slug);
                          return (
                            <button
                              key={server.id}
                              type="button"
                              onClick={() => toggleMcpSlug(server.slug)}
                              className={cn(
                                'flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                                checked
                                  ? 'bg-[var(--bg-subtle)]'
                                  : 'hover:bg-[var(--bg-hover)]/75',
                              )}
                            >
                              <span
                                className={cn(
                                  'mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border',
                                  checked
                                    ? 'border-[var(--action-primary-bg)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                                    : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]',
                                )}
                              >
                                {checked && <Check className="h-2.5 w-2.5" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1.5">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      className={cn(
                                        'h-1.5 w-1.5 shrink-0 rounded-full',
                                        server.lastStatus === 'connected'
                                          ? 'bg-[var(--status-success)]'
                                          : server.lastStatus === 'error'
                                            ? 'bg-[var(--status-danger)]'
                                            : 'bg-[var(--border-strong)]',
                                      )}
                                    />
                                    <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                      {server.name}
                                    </span>
                                  </div>
                                  <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[9.5px] text-[var(--text-muted)]">
                                    {formatTransportShort(server.transport)}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                                  <span className="truncate font-mono">/{server.slug}</span>
                                  <span className="shrink-0 font-mono tabular-nums">
                                    {server.cachedTools.length} 工具
                                  </span>
                                </div>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>

                    <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setMcpPickerOpen(false);
                          openMarketplace('mcp');
                        }}
                        className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Store className="h-3.5 w-3.5" />
                          <span>打开插件与能力市场</span>
                        </span>
                        <span>→</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
              {/* 轻量分隔线 + 紧凑图标附件/文件夹按钮（悬停显示详细提示，释放水平空间防折三行） */}
              <span className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />
              <button
                type="button"
                disabled={isGenerating || uploadingAttachments}
                onClick={() => fileInputRef.current?.click()}
                title="上传图片或文本/代码文件（支持 Ctrl+V 粘贴截图）"
                aria-label="上传图片或文件"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <Paperclip className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                disabled={isGenerating || uploadingAttachments}
                onClick={() => folderInputRef.current?.click()}
                title="上传整个文件夹（自动忽略 node_modules/.git 等目录）"
                aria-label="上传文件夹"
                className="hidden sm:inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <FolderUp className="h-3.5 w-3.5" />
              </button>
              </div>

              {isReplyingToLiveQuestion ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => stopGeneration()}
                    title="停止当前生成"
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-2 text-[11.5px] font-medium text-[var(--status-danger)] hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>停止</span>
                  </button>
                  <VoiceInputButton voice={voice} disabled={submittingQuestion} size="sm" />
                  <button
                    type="button"
                    disabled={!canSubmitQuestionReply}
                    onClick={() => void handleSubmit()}
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    {submittingQuestion ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ArrowUp className="h-3.5 w-3.5" />
                    )}
                    <span>回复并继续</span>
                  </button>
                </div>
              ) : isGenerating ? (
                <button
                  type="button"
                  onClick={() => stopGeneration()}
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-2.5 text-[12px] font-medium text-[var(--status-danger)] hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>停止生成</span>
                </button>
              ) : (
                <div className="flex shrink-0 items-center gap-1.5">
                  <VoiceInputButton voice={voice} disabled={uploadingAttachments} size="sm" />
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit()}
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                    <span>发送</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
