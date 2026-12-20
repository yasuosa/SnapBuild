import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Compass,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { ExploreCategory, ExploreReviewStatus } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

const EXPIRY_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: '长期', value: null },
  { label: '7 天', value: 7 },
  { label: '30 天', value: 30 },
];

const EXPLORE_CATEGORY_OPTIONS: Array<{ id: ExploreCategory; label: string }> = [
  { id: 'landing', label: '落地页' },
  { id: 'dashboard', label: '数据看板' },
  { id: 'saas', label: 'SaaS' },
  { id: 'tool', label: '效率工具' },
  { id: 'ai', label: 'AI 应用' },
  { id: 'ecommerce', label: '电商' },
  { id: 'other', label: '其他' },
];

function parseExploreTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const tag = part.trim().slice(0, 24);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length >= 5) break;
  }
  return out;
}

function ExploreStatusBadge({ status }: { status?: ExploreReviewStatus }) {
  if (!status || status === 'none') return null;
  const styles: Record<Exclude<ExploreReviewStatus, 'none'>, { label: string; cls: string }> = {
    pending: {
      label: '审核中',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    approved: {
      label: '已上架广场',
      cls: 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)] text-[var(--status-success)]',
    },
    rejected: {
      label: '已驳回',
      cls: 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
    },
  };
  const item = styles[status];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none',
        item.cls,
      )}
    >
      {item.label}
    </span>
  );
}

function formatExpireDate(ts: number | null): string {
  if (!ts) return '长期有效';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `有效期至 ${y}-${m}-${day}`;
}

export function SharePopover() {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const sessionShares = useWorkspaceStore((s) => s.sessionShares);
  const sessionSharesLoading = useWorkspaceStore((s) => s.sessionSharesLoading);
  const sharePopoverOpen = useWorkspaceStore((s) => s.sharePopoverOpen);
  const siteConfig = useWorkspaceStore((s) => s.siteConfig);
  const refreshSiteConfig = useWorkspaceStore((s) => s.refreshSiteConfig);
  const refreshCurrentSessionShares = useWorkspaceStore((s) => s.refreshCurrentSessionShares);
  const upsertSessionShare = useWorkspaceStore((s) => s.upsertSessionShare);
  const removeSessionShare = useWorkspaceStore((s) => s.removeSessionShare);
  const publicSharesAllowed = siteConfig?.allowPublicShares ?? true;

  // 取最新一条非 deleted 状态的分享记录，兼容 active / reported / disabled 状态，避免创作者误以为未发布
  const activeShare = useMemo(() => {
    const candidates = sessionShares.filter((item) => item.status !== 'deleted');
    if (candidates.length === 0) return null;
    return [...candidates].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }, [sessionShares]);

  const isShareActive = activeShare?.status === 'active';
  const isShareReported = activeShare?.status === 'reported';
  const isShareDisabled = activeShare?.status === 'disabled';
  const adminDisableReason = activeShare?.disableReason?.trim() || null;
  const isShareAdminDisabled = isShareDisabled && Boolean(adminDisableReason);
  const isSharePaused = isShareReported || isShareDisabled;

  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );
  const activeVersion = useMemo(
    () => versions.find((v) => v.id === activeVersionId) ?? null,
    [versions, activeVersionId],
  );
  const targetPublishVersion = viewingVersion ?? activeVersion ?? versions[versions.length - 1] ?? null;

  // 未发布表单状态
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [allowCodeView, setAllowCodeView] = useState(true);
  const [allowFork, setAllowFork] = useState(true);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(null);
  const [submitToExplore, setSubmitToExplore] = useState(false);
  const [exploreCategory, setExploreCategory] = useState<ExploreCategory>('other');
  const [exploreTagsInput, setExploreTagsInput] = useState('');
  const [creating, setCreating] = useState(false);

  // 已发布交互状态
  const [copied, setCopied] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [updatingField, setUpdatingField] = useState<string | null>(null);
  const [editingPassword, setEditingPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [editExploreCategory, setEditExploreCategory] = useState<ExploreCategory>('other');
  const [editExploreTagsInput, setEditExploreTagsInput] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    if (!sharePopoverOpen || !currentSession) return;
    void refreshCurrentSessionShares(currentSession.id);
    void refreshSiteConfig();
    setConfirmRevoke(false);
    setEditingPassword(false);
    setNewPassword('');
    setTitle(currentSession.title);
    setDescription(targetPublishVersion?.summary ?? '');
    setPassword('');
    setShowPassword(false);
    setSubmitToExplore(false);
    setExploreCategory('other');
    setExploreTagsInput('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharePopoverOpen, currentSession?.id]);

  // 同步已发布分享的广场分类与标签到本地编辑态
  const activeShareTagsKey = (activeShare?.exploreTags ?? []).join(',');
  useEffect(() => {
    if (!activeShare) return;
    setEditExploreCategory(activeShare.exploreCategory ?? 'other');
    setEditExploreTagsInput((activeShare.exploreTags ?? []).join(', '));
  }, [activeShare?.id, activeShare?.exploreCategory, activeShareTagsKey]);

  if (!sharePopoverOpen || !currentSession || !targetPublishVersion) return null;

  // 检测工作台版本漂移：优先对比当前查看版本，其次对比最新活跃版本
  const driftVersion = activeShare
    ? viewingVersion && viewingVersion.id !== activeShare.sourceVersionId
      ? viewingVersion
      : activeVersion && activeVersion.id !== activeShare.sourceVersionId
        ? activeVersion
        : null
    : null;

  const fullShareUrl = activeShare
    ? `${window.location.origin}/s/${activeShare.slug}`
    : '';

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success('分享链接已复制到剪贴板');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('复制失败，请手动复制链接');
    }
  };

  const hasDraftPassword = password.trim().length > 0;
  const effectiveSubmitToExplore = submitToExplore && !hasDraftPassword;
  const draftParsedTags = parseExploreTagsInput(exploreTagsInput);
  const editParsedTags = parseExploreTagsInput(editExploreTagsInput);
  const activeExploreStatus: ExploreReviewStatus = activeShare?.exploreStatus ?? 'none';
  const isExploreSubmitted =
    activeExploreStatus === 'pending' || activeExploreStatus === 'approved';
  const editExploreMetaDirty = Boolean(
    activeShare &&
      (editExploreCategory !== (activeShare.exploreCategory ?? 'other') ||
        editParsedTags.join(',') !== (activeShare.exploreTags ?? []).join(',')),
  );

  const handleCreateShare = async () => {
    if (creating || !publicSharesAllowed) return;
    setCreating(true);
    try {
      const res = await api.createShare(currentSession.id, targetPublishVersion.id, {
        title: title.trim() || currentSession.title,
        description: description.trim(),
        allowCodeView,
        allowFork: allowCodeView ? allowFork : false,
        password: password.trim() || undefined,
        expiresInDays,
        submitToExplore: effectiveSubmitToExplore,
        ...(effectiveSubmitToExplore
          ? {
              exploreCategory,
              exploreTags: draftParsedTags,
            }
          : {}),
      });
      upsertSessionShare(res.share);
      const url = `${window.location.origin}/s/${res.share.slug}`;
      const exploreHint =
        res.share.exploreStatus === 'approved'
          ? '，并已上架作品广场'
          : res.share.exploreStatus === 'pending'
            ? '，已提交作品广场审核'
            : '';
      try {
        await navigator.clipboard.writeText(url);
        toast.success(`已生成公开预览链接并自动复制${exploreHint}`);
      } catch {
        toast.success(`已生成公开预览链接${exploreHint}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成公开分享链接失败';
      toast.error('发布分享失败', msg);
    } finally {
      setCreating(false);
    }
  };

  const handleSyncVersion = async () => {
    if (!activeShare || !driftVersion || syncing) return;
    setSyncing(true);
    try {
      const res = await api.updateShare(activeShare.id, {
        syncVersionId: driftVersion.id,
      });
      upsertSessionShare(res.share);
      toast.success(`已同步更新线上预览至 v${res.share.versionNumber}（原短链不变）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '同步线上版本失败';
      toast.error('同步失败', msg);
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleCodeView = async () => {
    if (!activeShare || updatingField) return;
    const nextCodeView = !activeShare.allowCodeView;
    setUpdatingField('allowCodeView');
    try {
      const res = await api.updateShare(activeShare.id, {
        allowCodeView: nextCodeView,
        ...(!nextCodeView ? { allowFork: false } : {}),
      });
      upsertSessionShare(res.share);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新权限失败';
      toast.error('更新失败', msg);
    } finally {
      setUpdatingField(null);
    }
  };

  const handleToggleFork = async () => {
    if (!activeShare || !activeShare.allowCodeView || updatingField) return;
    const nextFork = !activeShare.allowFork;
    setUpdatingField('allowFork');
    try {
      const res = await api.updateShare(activeShare.id, {
        allowFork: nextFork,
      });
      upsertSessionShare(res.share);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新复刻权限失败';
      toast.error('更新失败', msg);
    } finally {
      setUpdatingField(null);
    }
  };

  const handleSavePassword = async () => {
    if (!activeShare || updatingField) return;
    const trimmed = newPassword.trim();
    if (!trimmed) {
      toast.warning('请输入新的访问密码');
      return;
    }
    setUpdatingField('password');
    try {
      const res = await api.updateShare(activeShare.id, { password: trimmed });
      upsertSessionShare(res.share);
      setEditingPassword(false);
      setNewPassword('');
      toast.success('访问密码已更新');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新访问密码失败';
      toast.error('更新密码失败', msg);
    } finally {
      setUpdatingField(null);
    }
  };

  const handleClearPassword = async () => {
    if (!activeShare || updatingField) return;
    setUpdatingField('clearPassword');
    try {
      const res = await api.updateShare(activeShare.id, { clearPassword: true });
      upsertSessionShare(res.share);
      setEditingPassword(false);
      setNewPassword('');
      toast.success('已清除访问密码，现在可公开免密访问');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '清除密码失败';
      toast.error('操作失败', msg);
    } finally {
      setUpdatingField(null);
    }
  };

  const handleToggleExploreSubmission = async () => {
    if (!activeShare || updatingField || activeShare.hasPassword || isSharePaused) return;
    const nextSubmit = !isExploreSubmitted;
    setUpdatingField('explore');
    try {
      const res = await api.updateShare(
        activeShare.id,
        nextSubmit
          ? {
              submitToExplore: true,
              exploreCategory: editExploreCategory,
              exploreTags: editParsedTags,
            }
          : { submitToExplore: false },
      );
      upsertSessionShare(res.share);
      if (nextSubmit) {
        toast.success(
          res.share.exploreStatus === 'approved'
            ? '已直接上架作品广场'
            : '已提交作品广场审核，审核通过后将公开展示',
        );
      } else {
        toast.info('已撤回作品广场投稿');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新广场投稿状态失败';
      toast.error('操作失败', msg);
    } finally {
      setUpdatingField(null);
    }
  };

  const handleSaveExploreMeta = async (resubmit = false) => {
    if (!activeShare || updatingField || activeShare.hasPassword || isSharePaused) return;
    setUpdatingField('exploreMeta');
    try {
      const res = await api.updateShare(activeShare.id, {
        ...(resubmit ? { submitToExplore: true } : {}),
        exploreCategory: editExploreCategory,
        exploreTags: editParsedTags,
      });
      upsertSessionShare(res.share);
      toast.success(
        resubmit
          ? res.share.exploreStatus === 'approved'
            ? '已重新上架作品广场'
            : '已更新信息并重新提交广场审核'
          : '广场分类与标签已保存',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存广场投稿信息失败';
      toast.error('保存失败', msg);
    } finally {
      setUpdatingField(null);
    }
  };

  const handleRestorePublic = async () => {
    if (!activeShare || restoring) return;
    setRestoring(true);
    try {
      const res = await api.updateShare(activeShare.id, { status: 'active' });
      upsertSessionShare(res.share);
      toast.success('已恢复公开访问，原短链已重新生效');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '恢复公开访问失败';
      toast.error('恢复失败', msg);
    } finally {
      setRestoring(false);
    }
  };

  const handleRevokeShare = async () => {
    if (!activeShare || revoking) return;
    setRevoking(true);
    try {
      await api.deleteShare(activeShare.id);
      removeSessionShare(activeShare.id);
      setConfirmRevoke(false);
      toast.success('已撤销公开分享，原链接已失效');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '撤销分享失败';
      toast.error('撤销失败', msg);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="fixed inset-x-3 top-14 z-50 max-h-[calc(100dvh-72px)] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl select-text sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-1.5 sm:w-[392px] sm:max-w-[calc(100vw-24px)]">
      {sessionSharesLoading && !activeShare ? (
        <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--text-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>读取分享状态…</span>
        </div>
      ) : activeShare ? (
        /* 已发布态 */
        <div className="divide-y divide-[var(--border-subtle)]">
          {/* 顶部状态与统计 */}
          <div className="flex items-center justify-between gap-2 bg-[var(--bg-canvas)]/70 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  isShareActive
                    ? 'bg-[var(--status-success)]'
                    : isShareReported || isShareAdminDisabled
                      ? 'bg-[var(--status-danger)]'
                      : 'bg-[var(--status-warning)]',
                )}
              />
              <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                {isShareActive
                  ? '公开访问中'
                  : isShareReported
                    ? '已因举报暂停'
                    : isShareAdminDisabled
                      ? '已由管理员下架'
                      : '已暂停公开'}{' '}
                · 绑定{' '}
                <span className="font-mono tabular-nums">v{activeShare.versionNumber}</span>
              </span>
            </div>
            <span className="shrink-0 font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
              {activeShare.viewCount} 浏览 · {activeShare.forkCount} 复刻 ·{' '}
              {activeShare.likeCount ?? 0} 赞
            </span>
          </div>

          {/* 广场审核状态条（审核中 / 已上架 / 已驳回） */}
          {activeExploreStatus !== 'none' && (
            <div
              className={cn(
                'flex items-start justify-between gap-2 px-4 py-2 text-[11.5px]',
                activeExploreStatus === 'approved' && 'bg-[var(--status-success-soft)]/70',
                activeExploreStatus === 'pending' && 'bg-[var(--status-warning-soft)]/70',
                activeExploreStatus === 'rejected' && 'bg-[var(--status-danger-soft)]/70',
              )}
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <Compass className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="font-medium text-[var(--text-primary)]">作品广场投稿</span>
                  <ExploreStatusBadge status={activeExploreStatus} />
                </div>
                {activeExploreStatus === 'rejected' && (
                  <p className="text-[11px] leading-relaxed text-[var(--status-danger)]">
                    驳回原因：{activeShare.exploreRejectReason || '暂不符合作品广场收录标准'}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* 举报/暂停状态警示条与一键恢复入口 */}
          {isSharePaused && (
            <div
              className={cn(
                'space-y-2 px-4 py-2.5',
                isShareReported || isShareAdminDisabled
                  ? 'bg-[var(--status-danger-soft)]'
                  : 'bg-[var(--status-warning-soft)]',
              )}
            >
              <div className="flex items-start gap-2">
                {isShareReported || isShareAdminDisabled ? (
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className={cn(
                      'text-[12px] font-medium',
                      isShareReported || isShareAdminDisabled
                        ? 'text-[var(--status-danger)]'
                        : 'text-[var(--status-warning)]',
                    )}
                  >
                    {isShareReported
                      ? '已因举报自动暂停公开'
                      : isShareAdminDisabled
                        ? '已由管理员审核下架'
                        : '已暂停公开访问'}
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {isShareReported
                      ? `该链接累计收到 ${activeShare.reportCount} 次举报并触发自动保护，已禁止外部访问；当前仅允许彻底删除该分享记录。`
                      : isShareAdminDisabled
                        ? `下架原因：${adminDisableReason}。审核处置的链接不支持创作者自助恢复公开，仅允许彻底删除该分享记录。`
                        : '当前访客无法打开此预览链接，可随时恢复公开或彻底删除。'}
                  </p>
                </div>
              </div>
              {isShareDisabled && !isShareAdminDisabled && (
                <button
                  type="button"
                  disabled={restoring || revoking}
                  onClick={() => void handleRestorePublic()}
                  className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {restoring ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                  <span>恢复公开访问</span>
                </button>
              )}
            </div>
          )}

          {/* 版本漂移同步提示条（仅活跃分享允许同步更新快照） */}
          {isShareActive && driftVersion && (
            <div className="flex items-center justify-between gap-2 bg-[var(--status-warning-soft)] px-4 py-2.5">
              <span className="min-w-0 truncate text-[11.5px] text-[var(--text-primary)]">
                {driftVersion.versionNumber > activeShare.versionNumber ? (
                  <>
                    工作台已更新至{' '}
                    <strong className="font-mono tabular-nums text-[var(--status-warning)]">
                      v{driftVersion.versionNumber}
                    </strong>
                  </>
                ) : (
                  <>
                    当前查看{' '}
                    <strong className="font-mono tabular-nums text-[var(--status-warning)]">
                      v{driftVersion.versionNumber}
                    </strong>
                  </>
                )}
              </span>
              <button
                type="button"
                disabled={syncing}
                onClick={() => void handleSyncVersion()}
                className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-md border border-[var(--status-warning)]/40 bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={cn('h-3 w-3', syncing && 'animate-spin')} />
                <span>同步更新线上版本</span>
              </button>
            </div>
          )}

          {/* 短链只读盒 + 复制 + 新标签打开 */}
          <div className="space-y-2.5 p-4">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                readOnly
                value={fullShareUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="h-8.5 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[11.5px] text-[var(--text-primary)] outline-none"
              />
              <button
                type="button"
                onClick={() => void copyLink(fullShareUrl)}
                className="inline-flex h-8.5 shrink-0 items-center gap-1 rounded-lg bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-[var(--status-success)]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copied ? '已复制' : '复制链接'}</span>
              </button>
              <a
                href={fullShareUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="在新标签页打开公开预览"
                className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>

            {/* 实时权限开关 */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">
                    允许查看源码
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    访客可在预览页只读浏览与复制生成代码
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={activeShare.allowCodeView}
                  disabled={Boolean(updatingField)}
                  onClick={() => void handleToggleCodeView()}
                  className={cn(
                    'relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50',
                    activeShare.allowCodeView
                      ? 'bg-[var(--action-primary-bg)]'
                      : 'bg-[var(--border-strong)]',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform',
                      activeShare.allowCodeView
                        ? 'translate-x-4 bg-[var(--action-primary-fg)]'
                        : 'bg-white',
                    )}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">
                    允许一键复刻
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {activeShare.allowCodeView
                      ? '访客可将该快照复刻为新会话继续迭代'
                      : '需先开启「允许查看源码」'}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={activeShare.allowFork}
                  disabled={Boolean(updatingField) || !activeShare.allowCodeView}
                  onClick={() => void handleToggleFork()}
                  className={cn(
                    'relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                    activeShare.allowFork
                      ? 'bg-[var(--action-primary-bg)]'
                      : 'bg-[var(--border-strong)]',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform',
                      activeShare.allowFork
                        ? 'translate-x-4 bg-[var(--action-primary-fg)]'
                        : 'bg-white',
                    )}
                  />
                </button>
              </div>
            </div>

            {/* 访问密码控制 */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
                  <KeyRound className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>{activeShare.hasPassword ? '已开启密码保护' : '公开免密访问'}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {activeShare.hasPassword && !editingPassword && (
                    <button
                      type="button"
                      disabled={Boolean(updatingField)}
                      onClick={() => void handleClearPassword()}
                      className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] cursor-pointer disabled:opacity-50"
                    >
                      清除密码
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPassword((prev) => !prev);
                      setNewPassword('');
                    }}
                    className="rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-focus)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    {editingPassword
                      ? '收起'
                      : activeShare.hasPassword
                        ? '修改密码'
                        : '设置密码'}
                  </button>
                </div>
              </div>

              {editingPassword && (
                <div className="mt-2 flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSavePassword();
                      }}
                      placeholder="输入新访问密码…"
                      className="h-7.5 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] pl-2.5 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showNewPassword ? (
                        <EyeOff className="h-3 w-3" />
                      ) : (
                        <Eye className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(updatingField) || !newPassword.trim()}
                    onClick={() => void handleSavePassword()}
                    className="inline-flex h-7.5 shrink-0 items-center rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 cursor-pointer"
                  >
                    保存
                  </button>
                </div>
              )}
            </div>

            {/* 投稿到作品广场（编辑态） */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                    <Compass className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>投稿到作品广场</span>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {activeShare.hasPassword
                      ? '密码保护作品不支持投稿'
                      : isSharePaused
                        ? '暂停状态的分享不可投稿至广场'
                        : activeExploreStatus === 'approved'
                          ? '作品已在广场公开展示'
                          : activeExploreStatus === 'pending'
                            ? '审核通过后将展示在作品广场'
                            : '开启后可被社区成员发现、预览与复刻'}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isExploreSubmitted}
                  disabled={Boolean(updatingField) || activeShare.hasPassword || isSharePaused}
                  onClick={() => void handleToggleExploreSubmission()}
                  className={cn(
                    'relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                    isExploreSubmitted
                      ? 'bg-[var(--action-primary-bg)]'
                      : 'bg-[var(--border-strong)]',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform',
                      isExploreSubmitted
                        ? 'translate-x-4 bg-[var(--action-primary-fg)]'
                        : 'bg-white',
                    )}
                  />
                </button>
              </div>

              {!activeShare.hasPassword &&
                !isSharePaused &&
                (isExploreSubmitted || activeExploreStatus === 'rejected') && (
                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
                    <div className="space-y-1">
                      <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                        广场分类
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {EXPLORE_CATEGORY_OPTIONS.map((opt) => {
                          const active = editExploreCategory === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setEditExploreCategory(opt.id)}
                              className={cn(
                                'rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                                active
                                  ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-[var(--text-secondary)]">
                          标签（逗号分隔，最多 5 个）
                        </span>
                        <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                          {editParsedTags.length}/5
                        </span>
                      </div>
                      <input
                        type="text"
                        value={editExploreTagsInput}
                        onChange={(e) => setEditExploreTagsInput(e.target.value)}
                        placeholder="如：极简, 看板, 深色模式"
                        className="h-7.5 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                      />
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                      {activeExploreStatus === 'rejected' ? (
                        <button
                          type="button"
                          disabled={Boolean(updatingField)}
                          onClick={() => void handleSaveExploreMeta(true)}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 cursor-pointer"
                        >
                          {updatingField === 'exploreMeta' && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>重新提交审核</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(updatingField) || !editExploreMetaDirty}
                          onClick={() => void handleSaveExploreMeta(false)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 cursor-pointer"
                        >
                          {updatingField === 'exploreMeta' && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>保存分类与标签</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
            </div>
          </div>

          {/* 底部有效期与撤销分享（内联二次确认） */}
          <div className="flex items-center justify-between gap-2 bg-[var(--bg-canvas)]/50 px-4 py-2.5">
            <span className="font-mono tabular-nums text-[11px] text-[var(--text-muted)]">
              {formatExpireDate(activeShare.expiresAt)}
            </span>

            {confirmRevoke ? (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[var(--status-danger)]">
                  {isSharePaused ? '确认彻底删除？' : '确认撤销？'}
                </span>
                <button
                  type="button"
                  disabled={revoking}
                  onClick={() => void handleRevokeShare()}
                  className="inline-flex h-6 items-center gap-1 rounded bg-[var(--status-danger)] px-2 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {revoking && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>确认</span>
                </button>
                <button
                  type="button"
                  disabled={revoking}
                  onClick={() => setConfirmRevoke(false)}
                  className="inline-flex h-6 items-center rounded border border-[var(--border-default)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmRevoke(true)}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11.5px] text-[var(--text-muted)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                <span>{isSharePaused ? '彻底撤销删除' : '撤销分享'}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        /* 未发布态 */
        <div className="divide-y divide-[var(--border-subtle)]">
          <div className="flex items-center justify-between gap-2 bg-[var(--bg-canvas)]/70 px-4 py-3">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[var(--text-primary)]" />
              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                发布公开预览
              </span>
            </div>
            <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono tabular-nums text-[11px] font-medium text-[var(--text-secondary)]">
              快照 v{targetPublishVersion.versionNumber}
            </span>
          </div>

          <div className="space-y-3 p-4">
            {!publicSharesAllowed && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3 py-2 text-[11.5px] text-[var(--status-warning)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="leading-relaxed">
                  管理员已暂停创建新的公开分享，暂不可发布新的预览链接。
                </span>
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                作品标题
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={currentSession.title}
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                一句话简介（可选）
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="简要说明这个作品的功能亮点…"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>

            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-[var(--text-primary)]">允许查看源码</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={allowCodeView}
                  onClick={() => {
                    const next = !allowCodeView;
                    setAllowCodeView(next);
                    if (!next) setAllowFork(false);
                  }}
                  className={cn(
                    'relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer',
                    allowCodeView ? 'bg-[var(--action-primary-bg)]' : 'bg-[var(--border-strong)]',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform',
                      allowCodeView
                        ? 'translate-x-4 bg-[var(--action-primary-fg)]'
                        : 'bg-white',
                    )}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    'text-[12px]',
                    allowCodeView ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]',
                  )}
                >
                  允许一键复刻
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={allowFork}
                  disabled={!allowCodeView}
                  onClick={() => setAllowFork((prev) => !prev)}
                  className={cn(
                    'relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                    allowFork ? 'bg-[var(--action-primary-bg)]' : 'bg-[var(--border-strong)]',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform',
                      allowFork
                        ? 'translate-x-4 bg-[var(--action-primary-fg)]'
                        : 'bg-white',
                    )}
                  />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-0.5">
              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                  访问密码（可选）
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => {
                      const next = e.target.value;
                      setPassword(next);
                      if (next.trim().length > 0 && submitToExplore) {
                        setSubmitToExplore(false);
                      }
                    }}
                    placeholder="留空则免密"
                    className="h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-2.5 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                  链接有效期
                </label>
                <div className="grid h-8 grid-cols-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5">
                  {EXPIRY_OPTIONS.map((opt) => {
                    const active = expiresInDays === opt.value;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setExpiresInDays(opt.value)}
                        className={cn(
                          'rounded-md text-[11px] font-medium transition-colors cursor-pointer',
                          active
                            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-subtle)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 投稿到作品广场（创建态） */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                    <Compass className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>投稿到作品广场</span>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {hasDraftPassword
                      ? '密码保护作品不支持投稿'
                      : '审核通过后将在社区作品广场公开展示'}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={effectiveSubmitToExplore}
                  disabled={hasDraftPassword}
                  onClick={() => setSubmitToExplore((prev) => !prev)}
                  className={cn(
                    'relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                    effectiveSubmitToExplore
                      ? 'bg-[var(--action-primary-bg)]'
                      : 'bg-[var(--border-strong)]',
                  )}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform',
                      effectiveSubmitToExplore
                        ? 'translate-x-4 bg-[var(--action-primary-fg)]'
                        : 'bg-white',
                    )}
                  />
                </button>
              </div>

              {effectiveSubmitToExplore && (
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
                  <div className="space-y-1">
                    <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                      选择作品分类
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {EXPLORE_CATEGORY_OPTIONS.map((opt) => {
                        const active = exploreCategory === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setExploreCategory(opt.id)}
                            className={cn(
                              'rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                              active
                                ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        标签（逗号分隔，最多 5 个）
                      </span>
                      <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                        {draftParsedTags.length}/5
                      </span>
                    </div>
                    <input
                      type="text"
                      value={exploreTagsInput}
                      onChange={(e) => setExploreTagsInput(e.target.value)}
                      placeholder="如：深色, 仪表盘, SaaS"
                      className="h-7.5 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={creating || !publicSharesAllowed}
              onClick={() => void handleCreateShare()}
              className="mt-1 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {creating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Globe className="h-3.5 w-3.5" />
              )}
              <span>{publicSharesAllowed ? '生成公开预览链接' : '已暂停创建公开分享'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
