import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FileCode2,
  FilePlus2,
  FileText,
  FolderArchive,
  FolderSync,
  Globe,
  Loader2,
  Lock,
  Package,
  Pin,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import {
  BACKEND_STACKS,
  FRONTEND_STACKS,
  getLanguageFromPath,
  type BackendStack,
  type FrontendStack,
  type SkillFileEntry,
  type SkillFileKind,
  type SkillItem,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { highlightCodeToLines } from '../../lib/highlight';
import { toast } from '../../stores/useToastStore';

type SelectableStack = FrontendStack | BackendStack;
type DetailTab = 'skill_md' | 'files';
type SkillFileDir = 'scripts' | 'references' | 'assets';
type AdminSkillScopeFilter = 'global' | 'all';

const ALL_STACK_CHIPS: Array<{ id: SelectableStack; label: string }> = [
  ...FRONTEND_STACKS.map((s) => ({ id: s.id as SelectableStack, label: s.shortLabel })),
  ...BACKEND_STACKS.filter((s) => s.id !== 'none').map((s) => ({
    id: s.id as SelectableStack,
    label: s.shortLabel,
  })),
];

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,47}$/;

const DIR_META: Record<
  SkillFileDir,
  { label: string; placeholder: string; defaultContent: string }
> = {
  scripts: {
    label: 'scripts/',
    placeholder: 'helper.mjs',
    defaultContent:
      '#!/usr/bin/env node\n// Skill 可执行脚本（Agent 调用 run_skill_script 前会触发人工审批确认）\nconsole.log(JSON.stringify({ ok: true }));\n',
  },
  references: {
    label: 'references/',
    placeholder: 'design-guide.md',
    defaultContent: '# 参考文档\n\n在此补充详细规范、对照表或设计参数，供 Agent 按需读取。\n',
  },
  assets: {
    label: 'assets/',
    placeholder: 'tokens.json',
    defaultContent: '{\n  "version": "1.0.0"\n}\n',
  },
};

interface SkillFormState {
  slug: string;
  name: string;
  description: string;
  triggerHint: string;
  stacks: SelectableStack[];
  tagsText: string;
  contentMd: string;
  enabled: boolean;
}

function createEmptyForm(): SkillFormState {
  return {
    slug: '',
    name: '',
    description: '',
    triggerHint: '',
    stacks: ['react-ts'],
    tagsText: '',
    contentMd: '# 技能规则\n\n1. 在此编写需要 AI 遵循的设计或工程约束…',
    enabled: true,
  };
}

function formFromSkill(skill: SkillItem): SkillFormState {
  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    triggerHint: skill.triggerHint,
    stacks: [...skill.stacks],
    tagsText: skill.tags.join(', '),
    contentMd: skill.contentMd,
    enabled: skill.enabled,
  };
}

function parseTagsText(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\n]/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ).slice(0, 10);
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileKindBadge(kind: SkillFileKind): {
  label: string;
  className: string;
  Icon: typeof Terminal;
} {
  if (kind === 'script') {
    return {
      label: '脚本',
      className:
        'border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
      Icon: Terminal,
    };
  }
  if (kind === 'reference') {
    return {
      label: '参考',
      className:
        'border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
      Icon: BookOpen,
    };
  }
  return {
    label: '资源',
    className:
      'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]',
    Icon: Package,
  };
}

function hasSkillScripts(skill: SkillItem): boolean {
  return Boolean(skill.hasScripts || skill.files?.some((f) => f.kind === 'script'));
}

function isPersonalSkill(skill: SkillItem): boolean {
  return skill.scope === 'personal' || Boolean(skill.ownerId);
}

function canEditSkillContent(skill: SkillItem | null, mode: 'admin' | 'user'): boolean {
  if (!skill) return false;
  if (skill.source === 'builtin') return false;
  if (typeof skill.canEdit === 'boolean') return skill.canEdit;
  return mode === 'admin' ? true : isPersonalSkill(skill);
}

function canToggleSkillEnabled(skill: SkillItem, mode: 'admin' | 'user'): boolean {
  if (mode === 'admin') {
    return skill.canEdit !== false;
  }
  if (typeof skill.canEdit === 'boolean') return skill.canEdit;
  return isPersonalSkill(skill);
}

export interface SkillEditorWorkspaceProps {
  mode: 'admin' | 'user';
  /** 可选外部受控列表；不传则由组件按 mode 自动通过 api.listSkills 加载并管理 */
  skills?: SkillItem[];
  loading?: boolean;
  /** 技能列表发生增删改后的回调通知 */
  onSkillsChange?: (skills: SkillItem[]) => void;
  /** 可选外部刷新方法 */
  onRefresh?: () => Promise<void>;
  /** 捕获 401 时的回调 */
  onUnauthorized?: () => void;
  /** C 端可选：已挂载到当前对话的 slug 列表 */
  pinnedSlugs?: string[];
  /** C 端可选：挂载/取消挂载回调 */
  onTogglePin?: (slug: string) => void;
  /** C 端可选：是否允许当前用户新建/上传个人 Skill（默认 true） */
  allowCreate?: boolean;
  /** C 端可选：站点是否允许执行用户个人 Skill 中的脚本 */
  allowUserSkillScripts?: boolean;
  /** C 端可选：管理员点击只读公共技能时跳转后台管理 */
  onOpenAdminManage?: () => void;
  /** 隐藏顶栏标题文案（外层弹窗自带标题时可用） */
  hideTitle?: boolean;
  /** 存在未保存附属文件修改时的状态同步 */
  onDirtyChange?: (dirty: boolean) => void;
  className?: string;
}

export function SkillEditorWorkspace({
  mode,
  skills: controlledSkills,
  loading: controlledLoading,
  onSkillsChange,
  onRefresh,
  onUnauthorized,
  pinnedSlugs,
  onTogglePin,
  allowCreate = true,
  allowUserSkillScripts = false,
  onOpenAdminManage,
  hideTitle = false,
  onDirtyChange,
  className,
}: SkillEditorWorkspaceProps) {
  const isControlled = controlledSkills !== undefined;
  const targetCreateScope: 'global' | 'personal' = mode === 'admin' ? 'global' : 'personal';
  const canCreateOrUpload = mode === 'admin' || allowCreate;

  const [internalSkills, setInternalSkills] = useState<SkillItem[]>([]);
  const [internalLoading, setInternalLoading] = useState(!isControlled);
  const [adminScope, setAdminScope] = useState<AdminSkillScopeFilter>('global');
  const [serverAllowUserScripts, setServerAllowUserScripts] = useState<boolean | undefined>(
    undefined,
  );

  const skills = isControlled ? controlledSkills : internalSkills;
  const skillsLoading = isControlled ? Boolean(controlledLoading) : internalLoading;

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>('skill_md');
  const [form, setForm] = useState<SkillFormState>(() => createEmptyForm());

  const [rescanning, setRescanning] = useState(false);
  const [uploadingZip, setUploadingZip] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // 附属文件查看与编辑状态
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [fileContentCache, setFileContentCache] = useState<Record<string, string>>({});
  const [fileLoading, setFileLoading] = useState(false);
  const [fileLoadError, setFileLoadError] = useState<string | null>(null);
  const [fileDraft, setFileDraft] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [deletingFile, setDeletingFile] = useState(false);
  const [confirmDeleteFile, setConfirmDeleteFile] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);

  // 新增附属文件表单状态
  const [addingFile, setAddingFile] = useState(false);
  const [newFileDir, setNewFileDir] = useState<SkillFileDir>('scripts');
  const [newFileName, setNewFileName] = useState('');
  const [newFileContent, setNewFileContent] = useState(DIR_META.scripts.defaultContent);

  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const handleApiError = useCallback(
    (err: unknown, fallbackTitle: string) => {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized?.();
        return;
      }
      const msg = err instanceof Error ? err.message : undefined;
      toast.error(fallbackTitle, msg);
    },
    [onUnauthorized],
  );

  const commitSkills = useCallback(
    (next: SkillItem[]) => {
      if (!isControlled) {
        setInternalSkills(next);
      }
      onSkillsChange?.(next);
    },
    [isControlled, onSkillsChange],
  );

  const fetchSkillsInternal = useCallback(
    async (scopeOverride?: 'workspace' | 'global' | 'all') => {
      const scope = scopeOverride ?? (mode === 'admin' ? adminScope : 'workspace');
      setInternalLoading(true);
      try {
        const res = await api.listSkills(scope);
        if (typeof res.allowUserSkillScripts === 'boolean') {
          setServerAllowUserScripts(res.allowUserSkillScripts);
        }
        commitSkills(res.skills);
      } catch (err) {
        handleApiError(err, '加载 Skill 技能库失败');
      } finally {
        setInternalLoading(false);
      }
    },
    [mode, adminScope, commitSkills, handleApiError],
  );

  const refreshAll = useCallback(async () => {
    if (onRefresh) {
      await onRefresh();
      return;
    }
    if (!isControlled) {
      await fetchSkillsInternal();
    }
  }, [onRefresh, isControlled, fetchSkillsInternal]);

  useEffect(() => {
    if (isControlled) return;
    void fetchSkillsInternal(mode === 'admin' ? adminScope : 'workspace');
  }, [isControlled, mode, adminScope, fetchSkillsInternal]);

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q)) ||
        (s.ownerId ? s.ownerId.toLowerCase().includes(q) : false),
    );
  }, [skills, query]);

  const selectedSkill = useMemo(() => {
    if (isCreating) return null;
    return skills.find((s) => s.id === selectedId) ?? filteredSkills[0] ?? skills[0] ?? null;
  }, [isCreating, skills, selectedId, filteredSkills]);

  const selectedCanEditContent = canEditSkillContent(selectedSkill, mode);

  const skillFiles: SkillFileEntry[] = useMemo(
    () => selectedSkill?.files ?? [],
    [selectedSkill?.files],
  );

  const currentCacheKey =
    selectedSkill && activeFilePath ? `${selectedSkill.id}:${activeFilePath}` : null;
  const cachedContent = currentCacheKey ? fileContentCache[currentCacheKey] : undefined;
  const fileIsDirty =
    Boolean(
      !isCreating &&
        detailTab === 'files' &&
        !addingFile &&
        selectedCanEditContent &&
        activeFilePath &&
        cachedContent !== undefined,
    ) && fileDraft !== cachedContent;

  useEffect(() => {
    onDirtyChange?.(fileIsDirty);
  }, [fileIsDirty, onDirtyChange]);

  // 切换选中 Skill 时同步表单与附属文件默认选中项
  useEffect(() => {
    if (isCreating || !selectedSkill) return;
    setSelectedId(selectedSkill.id);
    setConfirmDelete(false);
    setConfirmDeleteFile(false);
    setAddingFile(false);
    setFileLoadError(null);
    if (canEditSkillContent(selectedSkill, mode)) {
      setForm(formFromSkill(selectedSkill));
    }
    const nextFiles = selectedSkill.files ?? [];
    setActiveFilePath(nextFiles[0]?.path ?? null);
  }, [isCreating, selectedSkill?.id, mode]);

  // 附属文件列表变化后确保当前路径仍然有效
  useEffect(() => {
    if (!selectedSkill || addingFile) return;
    if (activeFilePath && skillFiles.some((f) => f.path === activeFilePath)) return;
    setActiveFilePath(skillFiles[0]?.path ?? null);
  }, [selectedSkill, skillFiles, activeFilePath, addingFile]);

  // 按需读取选中的附属文件内容
  useEffect(() => {
    if (isCreating || detailTab !== 'files' || addingFile) return;
    if (!selectedSkill || !activeFilePath) return;

    const cacheKey = `${selectedSkill.id}:${activeFilePath}`;
    if (cacheKey in fileContentCache) {
      setFileDraft(fileContentCache[cacheKey]);
      setFileLoadError(null);
      return;
    }

    let cancelled = false;
    setFileLoading(true);
    setFileLoadError(null);
    void api
      .getSkillFile(selectedSkill.id, activeFilePath)
      .then((res) => {
        if (cancelled) return;
        setFileContentCache((prev) => ({ ...prev, [cacheKey]: res.content }));
        setFileDraft(res.content);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        const msg = err instanceof Error ? err.message : '加载附属文件内容失败';
        setFileLoadError(msg);
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    isCreating,
    detailTab,
    addingFile,
    selectedSkill?.id,
    activeFilePath,
    fileContentCache,
    onUnauthorized,
  ]);

  const highlightedLines = useMemo(() => {
    if (!activeFilePath || !selectedSkill || selectedCanEditContent) return [];
    const cacheKey = `${selectedSkill.id}:${activeFilePath}`;
    const content = fileContentCache[cacheKey] ?? '';
    return highlightCodeToLines(content, getLanguageFromPath(activeFilePath));
  }, [activeFilePath, selectedSkill, selectedCanEditContent, fileContentCache]);

  const activeFileEntry = activeFilePath
    ? skillFiles.find((f) => f.path === activeFilePath) ?? null
    : null;

  const confirmDiscardDirtyFile = (actionDesc = '继续操作'): boolean => {
    if (!fileIsDirty) return true;
    return window.confirm(`当前附属文件有未保存的修改，确定放弃修改并${actionDesc}吗？`);
  };

  const handleStartCreate = () => {
    if (!canCreateOrUpload) return;
    if (!confirmDiscardDirtyFile('新建 Skill')) return;
    setIsCreating(true);
    setDetailTab('skill_md');
    setConfirmDelete(false);
    setAddingFile(false);
    setForm(createEmptyForm());
  };

  const handleSelectItem = (skill: SkillItem) => {
    if (!isCreating && selectedSkill?.id === skill.id) return;
    if (!confirmDiscardDirtyFile('切换其他 Skill')) return;
    setIsCreating(false);
    setSelectedId(skill.id);
    setConfirmDelete(false);
    setConfirmDeleteFile(false);
    setAddingFile(false);
    if (canEditSkillContent(skill, mode)) {
      setForm(formFromSkill(skill));
    }
  };

  const handleRescan = async () => {
    if (mode !== 'admin' || rescanning) return;
    setRescanning(true);
    try {
      const res = await api.rescanSkills();
      setFileContentCache({});
      toast.success(`已完成磁盘扫描，共同步 ${res.syncedCount} 个内置 Skill`);
      if (!isControlled && adminScope === 'all') {
        await fetchSkillsInternal('all');
      } else {
        commitSkills(res.skills);
      }
    } catch (err) {
      handleApiError(err, '重新扫描磁盘技能失败');
    } finally {
      setRescanning(false);
    }
  };

  const handleImportZipChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || uploadingZip || !canCreateOrUpload) return;

    if (!file.name.toLowerCase().endsWith('.zip')) {
      toast.warning('请选择 .zip 格式的 Skill 技能压缩包');
      return;
    }

    setUploadingZip(true);
    try {
      const res = await api.importSkillZip(file, targetCreateScope);
      const exists = skills.some((s) => s.id === res.skill.id);
      const merged = exists
        ? skills.map((s) => (s.id === res.skill.id ? res.skill : s))
        : [...skills, res.skill];
      commitSkills(merged);
      setFileContentCache({});
      setIsCreating(false);
      setSelectedId(res.skill.id);
      if (canEditSkillContent(res.skill, mode)) {
        setForm(formFromSkill(res.skill));
      }
      if ((res.skill.files?.length ?? 0) > 0) {
        setDetailTab('files');
        setActiveFilePath(res.skill.files?.[0]?.path ?? null);
      } else {
        setDetailTab('skill_md');
      }
      toast.success(
        `已导入 Skill「${res.skill.name}」`,
        `成功解析并导入 ${res.importedFiles} 个文件`,
      );
      void refreshAll();
    } catch (err) {
      handleApiError(err, '上传 Skill (.zip) 失败');
    } finally {
      setUploadingZip(false);
    }
  };

  const handleToggleEnabled = async (skill: SkillItem) => {
    if (togglingId || !canToggleSkillEnabled(skill, mode)) return;
    setTogglingId(skill.id);
    try {
      const res = await api.updateSkill(skill.id, { enabled: !skill.enabled });
      commitSkills(skills.map((s) => (s.id === res.skill.id ? res.skill : s)));
      if (!isCreating && selectedSkill?.id === res.skill.id && canEditSkillContent(res.skill, mode)) {
        setForm((prev) => ({ ...prev, enabled: res.skill.enabled }));
      }
      toast.success(
        res.skill.enabled ? `已启用「${res.skill.name}」` : `已停用「${res.skill.name}」`,
      );
    } catch (err) {
      handleApiError(err, '更新 Skill 状态失败');
    } finally {
      setTogglingId(null);
    }
  };

  const toggleFormStack = (stackId: SelectableStack) => {
    setForm((prev) => {
      const exists = prev.stacks.includes(stackId);
      return {
        ...prev,
        stacks: exists ? prev.stacks.filter((s) => s !== stackId) : [...prev.stacks, stackId],
      };
    });
  };

  const validateForm = (checkSlug: boolean): string | null => {
    if (checkSlug) {
      const slug = form.slug.trim();
      if (!slug) return '请填写 Skill 标识（slug）';
      if (!SLUG_REGEX.test(slug)) {
        return 'slug 需为 2-48 位小写字母、数字或连字符，且以字母或数字开头';
      }
    }
    if (!form.name.trim()) return '请填写 Skill 名称';
    if (!form.description.trim()) return '请填写 Skill 简介';
    if (!form.contentMd.trim()) return '请填写 Skill 正文规范（Markdown）';
    return null;
  };

  const handleCreateSubmit = async () => {
    if (saving || !canCreateOrUpload) return;
    const errText = validateForm(true);
    if (errText) {
      toast.warning(errText);
      return;
    }

    setSaving(true);
    try {
      const res = await api.createSkill({
        slug: form.slug.trim(),
        name: form.name.trim(),
        description: form.description.trim(),
        triggerHint: form.triggerHint.trim() || undefined,
        stacks: form.stacks,
        tags: parseTagsText(form.tagsText),
        contentMd: form.contentMd.trim(),
        enabled: form.enabled,
        scope: targetCreateScope,
      });
      commitSkills([...skills, res.skill]);
      setIsCreating(false);
      setSelectedId(res.skill.id);
      setForm(formFromSkill(res.skill));
      toast.success(
        targetCreateScope === 'global'
          ? `已创建全站公共 Skill「${res.skill.name}」`
          : `已创建个人 Skill「${res.skill.name}」`,
      );
    } catch (err) {
      handleApiError(err, '创建 Skill 失败');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateSubmit = async () => {
    if (!selectedSkill || !selectedCanEditContent || saving) return;
    const errText = validateForm(false);
    if (errText) {
      toast.warning(errText);
      return;
    }

    setSaving(true);
    try {
      const res = await api.updateSkill(selectedSkill.id, {
        name: form.name.trim(),
        description: form.description.trim(),
        triggerHint: form.triggerHint.trim(),
        stacks: form.stacks,
        tags: parseTagsText(form.tagsText),
        contentMd: form.contentMd.trim(),
        enabled: form.enabled,
      });
      commitSkills(skills.map((s) => (s.id === res.skill.id ? res.skill : s)));
      setForm(formFromSkill(res.skill));
      toast.success(`已保存「${res.skill.name}」`);
    } catch (err) {
      handleApiError(err, '更新 Skill 失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustom = async () => {
    if (!selectedSkill || !selectedCanEditContent || deleting) return;
    setDeleting(true);
    try {
      await api.deleteSkill(selectedSkill.id);
      const remaining = skills.filter((s) => s.id !== selectedSkill.id);
      commitSkills(remaining);
      setSelectedId(remaining[0]?.id ?? null);
      setConfirmDelete(false);
      toast.success(`已删除 Skill「${selectedSkill.name}」`);
    } catch (err) {
      handleApiError(err, '删除 Skill 失败');
    } finally {
      setDeleting(false);
    }
  };

  const handleStartAddFile = () => {
    if (!selectedCanEditContent) return;
    if (!confirmDiscardDirtyFile('新增文件')) return;
    setAddingFile(true);
    setConfirmDeleteFile(false);
    setNewFileDir('scripts');
    setNewFileName('');
    setNewFileContent(DIR_META.scripts.defaultContent);
  };

  const handleCreateSkillFile = async () => {
    if (!selectedSkill || !selectedCanEditContent || savingFile) return;
    const cleanedName = newFileName.trim().replace(/^\/+/, '');
    if (!cleanedName) {
      toast.warning('请填写文件名，例如 generate-palette.mjs 或 guide.md');
      return;
    }
    if (cleanedName.includes('..') || cleanedName.includes('\\')) {
      toast.warning('文件名不能包含非法路径字符');
      return;
    }
    const fullPath = cleanedName.startsWith(`${newFileDir}/`)
      ? cleanedName
      : `${newFileDir}/${cleanedName}`;

    setSavingFile(true);
    try {
      const res = await api.upsertSkillFile(selectedSkill.id, {
        path: fullPath,
        content: newFileContent,
      });
      if (res.skill) {
        commitSkills(skills.map((s) => (s.id === res.skill!.id ? res.skill! : s)));
      } else {
        await refreshAll();
      }
      const cacheKey = `${selectedSkill.id}:${fullPath}`;
      setFileContentCache((prev) => ({ ...prev, [cacheKey]: newFileContent }));
      setFileDraft(newFileContent);
      setAddingFile(false);
      setActiveFilePath(fullPath);
      toast.success(`已保存附属文件 ${fullPath}`);
    } catch (err) {
      handleApiError(err, '保存附属文件失败');
    } finally {
      setSavingFile(false);
    }
  };

  const handleSaveExistingFile = async () => {
    if (!selectedSkill || !selectedCanEditContent || !activeFilePath || savingFile) return;
    setSavingFile(true);
    try {
      const res = await api.upsertSkillFile(selectedSkill.id, {
        path: activeFilePath,
        content: fileDraft,
      });
      if (res.skill) {
        commitSkills(skills.map((s) => (s.id === res.skill!.id ? res.skill! : s)));
      } else {
        await refreshAll();
      }
      const cacheKey = `${selectedSkill.id}:${activeFilePath}`;
      setFileContentCache((prev) => ({ ...prev, [cacheKey]: fileDraft }));
      toast.success(`已更新 ${activeFilePath}`);
    } catch (err) {
      handleApiError(err, '保存附属文件失败');
    } finally {
      setSavingFile(false);
    }
  };

  const handleDeleteSkillFile = async () => {
    if (!selectedSkill || !selectedCanEditContent || !activeFilePath || deletingFile) return;
    const targetPath = activeFilePath;
    setDeletingFile(true);
    try {
      const res = await api.deleteSkillFile(selectedSkill.id, targetPath);
      if (res.skill) {
        commitSkills(skills.map((s) => (s.id === res.skill!.id ? res.skill! : s)));
      } else {
        await refreshAll();
      }
      const cacheKey = `${selectedSkill.id}:${targetPath}`;
      setFileContentCache((prev) => {
        const next = { ...prev };
        delete next[cacheKey];
        return next;
      });
      setConfirmDeleteFile(false);
      toast.success(`已删除文件 ${targetPath}`);
    } catch (err) {
      handleApiError(err, '删除附属文件失败');
    } finally {
      setDeletingFile(false);
    }
  };

  const handleCopyFileContent = async () => {
    const text = selectedCanEditContent ? fileDraft : (cachedContent ?? '');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFile(true);
      setTimeout(() => setCopiedFile(false), 1500);
    } catch {
      toast.error('复制失败');
    }
  };

  const effectiveAllowUserScripts = serverAllowUserScripts ?? allowUserSkillScripts;

  const renderScopeBadge = (skill: SkillItem) => {
    if (skill.source === 'builtin') {
      return (
        <span className="inline-flex items-center gap-0.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
          内置
        </span>
      );
    }
    if (isPersonalSkill(skill)) {
      return (
        <span
          title={skill.ownerId ? `归属用户：${skill.ownerId}` : '个人私有技能'}
          className="inline-flex items-center gap-0.5 rounded border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]"
        >
          <User className="h-2.5 w-2.5" />
          <span>个人私有</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
        <Globe className="h-2.5 w-2.5" />
        <span>全站公共</span>
      </span>
    );
  };

  const renderFormFields = (isCreateMode: boolean) => (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="text-[12px] font-medium text-[var(--text-primary)]">
            唯一标识 (slug) <span className="text-[var(--status-danger)]">*</span>
          </label>
          <input
            type="text"
            disabled={!isCreateMode}
            value={form.slug}
            onChange={(e) => setForm((prev) => ({ ...prev, slug: e.target.value.toLowerCase() }))}
            placeholder="例如：enterprise-table"
            className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-60"
          />
          <p className="text-[11px] text-[var(--text-muted)]">
            用于对话框输入 <code className="font-mono">/{form.slug || 'slug'}</code> 快捷触发
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="text-[12px] font-medium text-[var(--text-primary)]">
            显示名称 <span className="text-[var(--status-danger)]">*</span>
          </label>
          <input
            type="text"
            value={form.name}
            onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="例如：企业级数据表格规范"
            className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="text-[12px] font-medium text-[var(--text-primary)]">
          简介描述 <span className="text-[var(--status-danger)]">*</span>
        </label>
        <input
          type="text"
          value={form.description}
          onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
          placeholder="一句话说明该技能约束的视觉、架构或代码规范"
          className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
        />
      </div>

      <div className="space-y-1.5">
        <label className="text-[12px] font-medium text-[var(--text-primary)]">
          自动触发提示 (triggerHint)
        </label>
        <input
          type="text"
          value={form.triggerHint}
          onChange={(e) => setForm((prev) => ({ ...prev, triggerHint: e.target.value }))}
          placeholder="例如：当需求涉及复杂后台表格、多条件筛选或批量操作时由 Agent 按需加载"
          className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
        />
      </div>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="text-[12px] font-medium text-[var(--text-primary)]">适用技术栈</label>
          <div className="flex flex-wrap gap-1.5">
            {ALL_STACK_CHIPS.map((chip) => {
              const active = form.stacks.includes(chip.id);
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => toggleFormStack(chip.id)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {active && <Check className="h-3 w-3" />}
                  <span>{chip.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-[12px] font-medium text-[var(--text-primary)]">
            分类标签（逗号分隔）
          </label>
          <input
            type="text"
            value={form.tagsText}
            onChange={(e) => setForm((prev) => ({ ...prev, tagsText: e.target.value }))}
            placeholder="例如：视觉规范, 表单, 响应式"
            className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="text-[12px] font-medium text-[var(--text-primary)]">
            技能规则正文 (Markdown) <span className="text-[var(--status-danger)]">*</span>
          </label>
          <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
            {form.contentMd.length} 字符
          </span>
        </div>
        <textarea
          rows={9}
          value={form.contentMd}
          onChange={(e) => setForm((prev) => ({ ...prev, contentMd: e.target.value }))}
          placeholder="在此编写精准、可执行的工程/设计规则，Agent 调用 load_skill 时将全文注入上下文…"
          className="w-full resize-y rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-[1.6] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
        />
      </div>
    </div>
  );

  const renderFilesTab = () => {
    if (!selectedSkill) return null;
    const canEditFiles = selectedCanEditContent;

    return (
      <div className="flex h-full min-h-[380px] flex-col overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] md:flex-row">
        {/* 左侧紧凑文件列表 */}
        <div className="flex shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 md:w-56 md:border-r md:border-b-0">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2.5 py-2">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              文件清单 ({skillFiles.length})
            </span>
            {canEditFiles && (
              <button
                type="button"
                onClick={handleStartAddFile}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <FilePlus2 className="h-3 w-3" />
                <span>新增</span>
              </button>
            )}
          </div>

          <div className="max-h-44 md:max-h-none flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {skillFiles.length === 0 ? (
              <div className="px-2.5 py-6 text-center space-y-2">
                <FolderArchive className="mx-auto h-5 w-5 text-[var(--text-muted)] opacity-70" />
                <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                  {canEditFiles
                    ? '当前技能尚无附属文件，可点击上方新增脚本或参考文档。'
                    : '该技能未附带额外脚本或参考文档。'}
                </p>
              </div>
            ) : (
              skillFiles.map((entry) => {
                const active = !addingFile && activeFilePath === entry.path;
                const badge = getFileKindBadge(entry.kind);
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => {
                      if (!addingFile && activeFilePath === entry.path) return;
                      if (!confirmDiscardDirtyFile('切换文件')) return;
                      setAddingFile(false);
                      setConfirmDeleteFile(false);
                      setActiveFilePath(entry.path);
                    }}
                    className={cn(
                      'flex w-full flex-col gap-1 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer',
                      active
                        ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-default)]'
                        : 'border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/75',
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate font-mono text-[11px] font-medium">
                        {entry.path}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={cn(
                          'inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9.5px] font-medium leading-none',
                          badge.className,
                        )}
                      >
                        <badge.Icon className="h-2.5 w-2.5" />
                        <span>{badge.label}</span>
                      </span>
                      <span className="font-mono tabular-nums text-[10px] text-[var(--text-muted)]">
                        {formatByteSize(entry.sizeBytes)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* 右侧源码查看 / 编辑 / 新增区 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
          {addingFile && canEditFiles ? (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2">
                <span className="text-[12px] font-medium text-[var(--text-primary)]">
                  新增脚本 / 参考文档 / 资源文件
                </span>
                <button
                  type="button"
                  disabled={savingFile}
                  onClick={() => setAddingFile(false)}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  取消
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      目标目录
                    </label>
                    <select
                      value={newFileDir}
                      onChange={(e) => {
                        const dir = e.target.value as SkillFileDir;
                        setNewFileDir(dir);
                        if (!newFileName.trim()) {
                          setNewFileContent(DIR_META[dir].defaultContent);
                        }
                      }}
                      className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                    >
                      <option value="scripts">scripts/（可执行脚本）</option>
                      <option value="references">references/（参考文档）</option>
                      <option value="assets">assets/（静态资源）</option>
                    </select>
                  </div>

                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                      文件名称
                    </label>
                    <input
                      type="text"
                      value={newFileName}
                      onChange={(e) => setNewFileName(e.target.value)}
                      placeholder={DIR_META[newFileDir].placeholder}
                      className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                    />
                  </div>
                </div>

                {mode === 'user' && newFileDir === 'scripts' && !effectiveAllowUserScripts && (
                  <div className="rounded-md border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]">
                    当前站点策略未开放用户个人 Skill 脚本执行，脚本可保存留档，但 Agent 运行时不会自动执行。
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                    文件内容
                  </label>
                  <textarea
                    rows={11}
                    value={newFileContent}
                    onChange={(e) => setNewFileContent(e.target.value)}
                    className="w-full resize-y rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11.5px] leading-[1.6] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3.5 py-2">
                <button
                  type="button"
                  disabled={savingFile}
                  onClick={() => setAddingFile(false)}
                  className="rounded-md border border-[var(--border-default)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingFile}
                  onClick={() => void handleCreateSkillFile()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 cursor-pointer"
                >
                  {savingFile && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>创建并保存</span>
                </button>
              </div>
            </div>
          ) : activeFileEntry ? (
            <div className="flex flex-1 flex-col overflow-hidden">
              {/* 文件头部信息栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                    {activeFileEntry.path}
                  </span>
                  {!canEditFiles && (
                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                      只读
                    </span>
                  )}
                  {fileIsDirty && (
                    <span className="rounded border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-warning)]">
                      未保存
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyFileContent()}
                    className="inline-flex h-6.5 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {copiedFile ? (
                      <Check className="h-3 w-3 text-[var(--status-success)]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedFile ? '已复制' : '复制'}</span>
                  </button>

                  {canEditFiles && (
                    <>
                      {confirmDeleteFile ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingFile}
                            onClick={() => void handleDeleteSkillFile()}
                            className="inline-flex h-6.5 items-center gap-1 rounded bg-[var(--status-danger)] px-2 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                          >
                            {deletingFile && <Loader2 className="h-3 w-3 animate-spin" />}
                            <span>确认删除</span>
                          </button>
                          <button
                            type="button"
                            disabled={deletingFile}
                            onClick={() => setConfirmDeleteFile(false)}
                            className="inline-flex h-6.5 items-center rounded border border-[var(--border-default)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteFile(true)}
                          className="inline-flex h-6.5 items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-muted)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>删除</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={savingFile || !fileIsDirty}
                        onClick={() => void handleSaveExistingFile()}
                        className="inline-flex h-6.5 items-center gap-1 rounded bg-[var(--action-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 cursor-pointer"
                      >
                        {savingFile ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Save className="h-3 w-3" />
                        )}
                        <span>保存修改</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* 文件内容视图 */}
              <div className="flex-1 overflow-auto">
                {fileLoading ? (
                  <div className="flex h-full min-h-[240px] items-center justify-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>正在读取文件内容…</span>
                  </div>
                ) : fileLoadError ? (
                  <div className="p-4 text-[12px] text-[var(--status-danger)]">{fileLoadError}</div>
                ) : canEditFiles ? (
                  <textarea
                    value={fileDraft}
                    onChange={(e) => setFileDraft(e.target.value)}
                    spellCheck={false}
                    className="h-full min-h-[300px] w-full resize-none bg-transparent p-3 font-mono text-[12px] leading-[1.6] text-[var(--text-primary)] outline-none"
                  />
                ) : (
                  <div className="overflow-auto p-3 font-mono text-[11.5px] leading-[1.6]">
                    <table className="w-full border-collapse">
                      <tbody>
                        {highlightedLines.map((html, idx) => (
                          <tr key={idx} className="hover:bg-[var(--bg-hover)]/40">
                            <td className="w-10 select-none pr-3 text-right align-top tabular-nums text-[10.5px] text-[var(--text-disabled)]">
                              {idx + 1}
                            </td>
                            <td
                              className="whitespace-pre-wrap break-all hljs"
                              // highlightCodeToLines 对所有原始源码字符进行了 HTML 转义，仅生成 highlight.js span 标签
                              dangerouslySetInnerHTML={{ __html: html || ' ' }}
                            />
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2.5 p-6 text-center text-[12px] text-[var(--text-muted)]">
              <FileText className="h-6 w-6 opacity-60" />
              <p>
                {skillFiles.length > 0
                  ? '从左侧选择一个文件查看源码内容。'
                  : canEditFiles
                    ? '可为该技能添加 scripts/ 可执行脚本、references/ 参考规范或 assets/ 资源文件。'
                    : '该技能不包含附属文件。'}
              </p>
              {canEditFiles && (
                <button
                  type="button"
                  onClick={handleStartAddFile}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  <span>+ 新增脚本 / 参考文档</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={cn(
        'flex min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]',
        className,
      )}
    >
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(e) => void handleImportZipChange(e)}
      />

      {/* 顶部操作栏 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {!hideTitle && (
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {mode === 'admin' ? '全站 Skill 技能库' : 'Skill 技能库'}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  支持 <code className="font-mono">SKILL.md</code> 与{' '}
                  <code className="font-mono">scripts/</code> ·{' '}
                  <code className="font-mono">references/</code> ·{' '}
                  <code className="font-mono">assets/</code>
                </div>
              </div>
            </div>
          )}

          {/* 仅后台可见：筛选全站公共 / 全部（含用户个人） */}
          {mode === 'admin' && !isControlled && (
            <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
              {(
                [
                  { id: 'global', label: '全站公共' },
                  { id: 'all', label: '全部（含用户个人）' },
                ] as const
              ).map((item) => {
                const active = adminScope === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (adminScope === item.id) return;
                      if (!confirmDiscardDirtyFile('切换筛选视图')) return;
                      setIsCreating(false);
                      setAdminScope(item.id);
                    }}
                    className={cn(
                      'h-7 rounded-md px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap',
                      active
                        ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] shadow-xs border border-[var(--border-subtle)]'
                        : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canCreateOrUpload ? (
            <>
              <button
                type="button"
                disabled={uploadingZip}
                onClick={() => zipInputRef.current?.click()}
                className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {uploadingZip ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>上传 .zip</span>
              </button>

              {mode === 'admin' && (
                <button
                  type="button"
                  disabled={rescanning || skillsLoading}
                  onClick={() => void handleRescan()}
                  className="inline-flex h-7.5 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <FolderSync className={cn('h-3.5 w-3.5', rescanning && 'animate-spin')} />
                  <span>重扫目录</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleStartCreate}
                className="inline-flex h-7.5 items-center gap-1 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{mode === 'admin' ? '新建全站技能' : '新建个人技能'}</span>
              </button>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-muted)]">
              <Lock className="h-3 w-3" />
              <span>当前站点仅开放查看公共技能</span>
            </span>
          )}

          {!isControlled && (
            <button
              type="button"
              disabled={skillsLoading}
              onClick={() => void refreshAll()}
              title="刷新技能列表"
              className="inline-flex h-7.5 w-7.5 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', skillsLoading && 'animate-spin')} />
            </button>
          )}
        </div>
      </div>

      {/* 主体左右双栏 */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row overflow-hidden">
        {/* 左侧技能列表 */}
        <div className="flex max-h-56 lg:max-h-none shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 lg:w-72 lg:border-r lg:border-b-0">
          <div className="border-b border-[var(--border-subtle)] p-2.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索名称、slug 或标签…"
                className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {skillsLoading && skills.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--text-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>加载技能清单…</span>
              </div>
            ) : filteredSkills.length === 0 ? (
              <div className="py-8 text-center text-[12px] text-[var(--text-muted)]">
                没有匹配的 Skill
              </div>
            ) : (
              filteredSkills.map((skill) => {
                const isSelected = !isCreating && selectedSkill?.id === skill.id;
                const isPinned = Boolean(pinnedSlugs?.includes(skill.slug));
                const scriptCapable = hasSkillScripts(skill);
                const attachCount = skill.files?.length ?? 0;
                const allowToggle = canToggleSkillEnabled(skill, mode);

                return (
                  <div
                    key={skill.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectItem(skill)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectItem(skill);
                      }
                    }}
                    className={cn(
                      'flex flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer',
                      isSelected
                        ? 'border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xs'
                        : 'border-transparent hover:bg-[var(--bg-hover)]/75',
                      !skill.enabled && 'opacity-65',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                            {skill.name}
                          </span>
                          {isPinned && (
                            <span
                              title="已挂载到当前对话"
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-focus)]"
                            />
                          )}
                        </div>
                        <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                          /{skill.slug}
                        </div>
                      </div>

                      {allowToggle ? (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={skill.enabled}
                          disabled={togglingId === skill.id}
                          title={skill.enabled ? '点击停用' : '点击启用'}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleEnabled(skill);
                          }}
                          className={cn(
                            'relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50',
                            skill.enabled
                              ? 'bg-[var(--status-success)]'
                              : 'bg-[var(--border-strong)]',
                          )}
                        >
                          <span
                            className={cn(
                              'absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white transition-transform',
                              skill.enabled && 'translate-x-3',
                            )}
                          />
                        </button>
                      ) : (
                        <span
                          title={skill.enabled ? '已启用（全站只读）' : '已停用（全站只读）'}
                          className={cn(
                            'mt-1 h-2 w-2 shrink-0 rounded-full',
                            skill.enabled
                              ? 'bg-[var(--status-success)]'
                              : 'bg-[var(--border-strong)]',
                          )}
                        />
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      {renderScopeBadge(skill)}

                      {scriptCapable && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--status-warning)]">
                          <Terminal className="h-2.5 w-2.5" />
                          <span>含脚本</span>
                        </span>
                      )}

                      {attachCount > 0 && (
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono tabular-nums text-[9.5px] text-[var(--text-secondary)]">
                          {attachCount} 附件
                        </span>
                      )}

                      {skill.stacks.slice(0, 2).map((st) => (
                        <span
                          key={st}
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-muted)]"
                        >
                          {st}
                        </span>
                      ))}
                      {skill.stacks.length > 2 && (
                        <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
                          +{skill.stacks.length - 2}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 右侧详情/编辑区 */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {!isCreating && selectedSkill && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-4 py-2">
              <div className="flex max-w-full items-center gap-1 overflow-x-auto no-scrollbar rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (detailTab === 'skill_md') return;
                    if (!confirmDiscardDirtyFile('切换标签页')) return;
                    setDetailTab('skill_md');
                  }}
                  className={cn(
                    'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                    detailTab === 'skill_md'
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>SKILL.md 规范</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('files')}
                  className={cn(
                    'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                    detailTab === 'files'
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <FolderArchive className="h-3.5 w-3.5" />
                  <span>附属文件</span>
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-secondary)]">
                    {skillFiles.length}
                  </span>
                </button>
              </div>

              {onTogglePin && pinnedSlugs && (
                <button
                  type="button"
                  disabled={!selectedSkill.enabled}
                  onClick={() => onTogglePin(selectedSkill.slug)}
                  className={cn(
                    'inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
                    pinnedSlugs.includes(selectedSkill.slug)
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <Pin className="h-3 w-3" />
                  <span>
                    {pinnedSlugs.includes(selectedSkill.slug) ? '已挂载到对话' : '挂载到当前对话'}
                  </span>
                </button>
              )}
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-4 sm:p-5">
            {isCreating ? (
              <div className="space-y-4">
                <div className="border-b border-[var(--border-subtle)] pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                      {mode === 'admin' ? '新建全站公共 Skill' : '新建个人私有 Skill'}
                    </h3>
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                      {mode === 'admin' ? '全站生效' : '仅自己可见'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    将团队规范、设计系统或业务代码约定沉淀为可复用的技能指令，创建后还可继续添加脚本与参考文档。
                  </p>
                </div>
                {renderFormFields(true)}
              </div>
            ) : selectedSkill ? (
              detailTab === 'files' ? (
                renderFilesTab()
              ) : !selectedCanEditContent ? (
                /* 只读详情视图（内置技能，或 C 端查看全站公共技能） */
                <div className="space-y-4">
                  <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                          {selectedSkill.name}
                        </h3>
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                          /{selectedSkill.slug}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                          <Lock className="h-2.5 w-2.5" />
                          <span>
                            {selectedSkill.source === 'builtin'
                              ? '内置技能（只读）'
                              : '全站公共技能（只读）'}
                          </span>
                        </span>
                        {hasSkillScripts(selectedSkill) && (
                          <span className="inline-flex items-center gap-1 rounded border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--status-warning)]">
                            <Terminal className="h-3 w-3" />
                            <span>含可执行脚本</span>
                          </span>
                        )}
                      </div>

                      {mode === 'user' && onOpenAdminManage && !isPersonalSkill(selectedSkill) && (
                        <button
                          type="button"
                          onClick={onOpenAdminManage}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <span>前往后台管理</span>
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                      {selectedSkill.description}
                    </p>
                  </div>

                  {selectedSkill.triggerHint && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[12px]">
                      <span className="font-medium text-[var(--text-secondary)]">触发时机：</span>
                      <span className="text-[var(--text-muted)]">{selectedSkill.triggerHint}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                    {selectedSkill.stacks.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[var(--text-muted)]">适用栈：</span>
                        {selectedSkill.stacks.map((st) => (
                          <span
                            key={st}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
                          >
                            {st}
                          </span>
                        ))}
                      </div>
                    )}
                    {selectedSkill.tags.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[var(--text-muted)]">标签：</span>
                        {selectedSkill.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        技能正文预览（只读）
                      </span>
                      <span className="font-mono text-[10.5px]">
                        skills/{selectedSkill.slug}/SKILL.md
                      </span>
                    </div>
                    <pre className="max-h-80 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 font-mono text-[12px] leading-[1.65] text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                      {selectedSkill.contentMd}
                    </pre>
                  </div>
                </div>
              ) : (
                /* 可编辑详情视图 */
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                        编辑 Skill
                      </h3>
                      {renderScopeBadge(selectedSkill)}
                      {mode === 'admin' && selectedSkill.ownerId && (
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                          owner: {selectedSkill.ownerId}
                        </span>
                      )}
                    </div>
                  </div>

                  {mode === 'user' &&
                    isPersonalSkill(selectedSkill) &&
                    hasSkillScripts(selectedSkill) &&
                    !effectiveAllowUserScripts && (
                      <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3 py-2 text-[11.5px] text-[var(--status-warning)]">
                        当前站点策略关闭了用户个人 Skill 脚本执行，该技能中的脚本文件仅可查看编辑，不会被 Agent 执行。
                      </div>
                    )}

                  {renderFormFields(false)}
                </div>
              )
            ) : (
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-center text-[12.5px] text-[var(--text-muted)]">
                <Sparkles className="h-6 w-6 opacity-60" />
                <p>
                  {canCreateOrUpload
                    ? '从左侧选择一个 Skill 查看详情，或点击上方上传 .zip / 新建技能。'
                    : '从左侧选择一个 Skill 查看详细规范与参考文档。'}
                </p>
              </div>
            )}
          </div>

          {/* 底部保存/删除操作栏 */}
          {(isCreating || (selectedCanEditContent && detailTab === 'skill_md')) && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3 sm:px-5">
              <div>
                {!isCreating &&
                  selectedCanEditContent &&
                  (confirmDelete ? (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] text-[var(--status-danger)]">确认删除？</span>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => void handleDeleteCustom()}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--status-danger)] px-2.5 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>确认</span>
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => setConfirmDelete(false)}
                        className="inline-flex h-7 items-center rounded-md border border-[var(--border-default)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>删除该 Skill</span>
                    </button>
                  ))}
              </div>

              <div className="flex items-center gap-2">
                {isCreating && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setIsCreating(false)}
                    className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    取消
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void (isCreating ? handleCreateSubmit() : handleUpdateSubmit())
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>
                    {isCreating
                      ? mode === 'admin'
                        ? '创建全站 Skill'
                        : '创建个人 Skill'
                      : '保存修改'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
