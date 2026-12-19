import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Bot,
  Check,
  FolderUp,
  GitBranch,
  KeyRound,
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
import type { McpTransportType, SkillItem } from '@snapbuild/shared';
import {
  extractClipboardAttachmentFiles,
  extractDataTransferAttachmentFiles,
  prepareFileListForUpload,
} from '../../lib/attachmentFiles';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { AttachmentTray } from './AttachmentTray';

interface ChatComposerProps {
  onSubmitted?: () => void;
}

interface SlashMatch {
  start: number;
  end: number;
  query: string;
}

function detectSlashTrigger(text: string, caret: number): SlashMatch | null {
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
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const sendPrompt = useWorkspaceStore((s) => s.sendPrompt);
  const stopGeneration = useWorkspaceStore((s) => s.stopGeneration);
  const returnToLatestVersion = useWorkspaceStore((s) => s.returnToLatestVersion);

  const agentMode = useWorkspaceStore((s) => s.agentMode);
  const setAgentMode = useWorkspaceStore((s) => s.setAgentMode);
  const skills = useWorkspaceStore((s) => s.skills);
  const selectedSkillSlugs = useWorkspaceStore((s) => s.selectedSkillSlugs);
  const skillPinScope = useWorkspaceStore((s) => s.skillPinScope);
  const toggleSkillSlug = useWorkspaceStore((s) => s.toggleSkillSlug);
  const addSkillSlug = useWorkspaceStore((s) => s.addSkillSlug);
  const removeSkillSlug = useWorkspaceStore((s) => s.removeSkillSlug);
  const setSkillPinScope = useWorkspaceStore((s) => s.setSkillPinScope);
  const setSkillsModalOpen = useWorkspaceStore((s) => s.setSkillsModalOpen);
  const pendingApproval = useWorkspaceStore((s) => s.pendingApproval);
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
  const allowUserByok = useWorkspaceStore((s) => s.allowUserByok);

  const authenticated = useAuthStore((s) => s.authenticated);
  const quota = useAuthStore((s) => s.quota);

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
  const [slashMatch, setSlashMatch] = useState<SlashMatch | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [mcpPickerOpen, setMcpPickerOpen] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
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

  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);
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

  const canSubmit =
    (input.trim().length > 0 || draftAttachments.length > 0) &&
    !isGenerating &&
    !uploadingAttachments;

  const handleSubmit = async () => {
    const trimmed = input.trim();
    if ((!trimmed && draftAttachments.length === 0) || isGenerating || uploadingAttachments) return;
    setInput('');
    setSlashMatch(null);
    setSkillPickerOpen(false);
    setMcpPickerOpen(false);
    onSubmitted?.();
    await sendPrompt(trimmed);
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
        {/* `/` 快捷技能联想浮层 */}
        {showSlashPopover && (
          <div className="absolute bottom-full left-0 right-0 z-40 mb-1.5 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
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
                          <span className="font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                            /{skill.slug}
                          </span>
                          <span className="truncate text-[12px] text-[var(--text-secondary)]">
                            {skill.name}
                          </span>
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
          {/* 基准版本锚点状态条 */}
          <div
            className={cn(
              'flex items-center justify-between gap-2 rounded-t-[11px] border-b px-3 py-1.5 text-[11.5px]',
              isHistoryBranch
                ? 'border-amber-500/25 bg-[var(--status-warning-soft)] text-[var(--text-primary)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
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
            </div>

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

          {/* 已挂载 Skill 胶囊栏 + 作用域切换 */}
          {selectedSkillSlugs.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/45 px-2.5 py-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedSkillSlugs.map((slug) => {
                  const info = skillBySlug.get(slug);
                  return (
                    <span
                      key={slug}
                      title={info ? `${info.name}：${info.description}` : `/${slug}`}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] pl-2 pr-1 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                    >
                      <span className="text-[var(--text-secondary)]">✦</span>
                      <span>/{slug}</span>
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
            </div>
          )}

          {/* 多行输入区 */}
          <textarea
            ref={textareaRef}
            rows={3}
            value={input}
            disabled={isGenerating}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onClick={(e) => {
              const target = e.currentTarget;
              setSlashMatch(detectSlashTrigger(target.value, target.selectionStart ?? target.value.length));
            }}
            placeholder={
              isGenerating
                ? '正在流式生成中，可随时点击右侧按钮停止…'
                : '描述需求，或直接粘贴截图 / 拖入文件与文件夹…（输入 / 快捷挂载 Skill）'
            }
            className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none disabled:opacity-65"
          />

          {/* 底部操作栏：模式切换 + Skill/MCP 快捷挂载 + 发送/停止（窄栏自动折行零重叠） */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 pb-2.5 pt-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {/* Agent / 快速 模式切换胶囊 */}
              <div
                className="inline-flex shrink-0 items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
                role="group"
                aria-label="执行模式切换"
              >
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => setAgentMode('agent')}
                  title="Agent 模式：多步工具探索、增量改码与构建预检自愈"
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                    agentMode === 'agent'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                      : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Bot className="h-3 w-3" />
                  <span>Agent</span>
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

              {/* Skill 快捷挂载按钮与浮层 */}
              <div ref={pickerRef} className="relative">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => {
                    setMcpPickerOpen(false);
                    setSkillPickerOpen((prev) => !prev);
                  }}
                  title="挂载精选或自定义 Skill（最多 3 个）"
                  className={cn(
                    'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                    selectedSkillSlugs.length > 0 || skillPickerOpen
                      ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {selectedSkillSlugs.length > 0 ? (
                    <Sparkles className="h-3 w-3 text-[var(--text-primary)]" />
                  ) : (
                    <Plus className="h-3 w-3" />
                  )}
                  <span>Skill</span>
                  {selectedSkillSlugs.length > 0 && (
                    <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-primary)]">
                      {selectedSkillSlugs.length}
                    </span>
                  )}
                </button>

                {skillPickerOpen && (
                  <div className="absolute bottom-full left-0 z-40 mb-2 w-76 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
                      <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
                        选择挂载 Skill
                      </span>
                      <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                        {selectedSkillSlugs.length}/3
                      </span>
                    </div>

                    <div className="max-h-60 overflow-y-auto p-1.5 space-y-0.5">
                      {enabledSkills.length === 0 ? (
                        <div className="px-3 py-5 text-center text-[11.5px] text-[var(--text-muted)]">
                          暂无已启用的 Skill
                        </div>
                      ) : (
                        enabledSkills.map((skill) => {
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
                  <div className="absolute bottom-full left-0 z-40 mb-2 w-80 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl">
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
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

                    <div className="max-h-60 overflow-y-auto p-1.5 space-y-0.5">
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
              {/* 附件上传按钮：图片/文件 + 文件夹 */}
              <button
                type="button"
                disabled={isGenerating || uploadingAttachments}
                onClick={() => fileInputRef.current?.click()}
                title="上传图片或文本/代码文件（也支持 Ctrl+V 粘贴截图）"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <Paperclip className="h-3 w-3" />
                <span>图片/文件</span>
              </button>

              <button
                type="button"
                disabled={isGenerating || uploadingAttachments}
                onClick={() => folderInputRef.current?.click()}
                title="上传整个文件夹（自动忽略 node_modules/.git 等目录）"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <FolderUp className="h-3 w-3" />
                <span>文件夹</span>
              </button>
            </div>

            {isGenerating ? (
              <button
                type="button"
                onClick={() => stopGeneration()}
                className="ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--status-danger)] hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>停止生成</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void handleSubmit()}
                className="ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--action-primary-bg)] px-3 py-1 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
