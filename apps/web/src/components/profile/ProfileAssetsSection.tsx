import { useEffect, useState } from 'react';
import {
  ArchiveRestore,
  CheckCircle2,
  Eye,
  FolderKanban,
  GitBranch,
  GitFork,
  Info,
  Loader2,
  Paperclip,
  Share2,
  Sparkles,
} from 'lucide-react';
import type { LegacyAssetsStatusResponse, UserProfileStats } from '@snapbuild/shared';
import { authApi } from '../../lib/authApi';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { formatClaimedAssetsSummary } from '../auth/authHelpers';

interface ProfileAssetsSectionProps {
  stats: UserProfileStats;
  legacyAssets: LegacyAssetsStatusResponse;
  onClaimedRefresh: () => Promise<void>;
  onNavigateProfile: () => void;
}

export function ProfileAssetsSection({
  stats,
  legacyAssets,
  onClaimedRefresh,
  onNavigateProfile,
}: ProfileAssetsSectionProps) {
  const handleAuthError = useAuthStore((s) => s.handleAuthError);
  const refreshSessions = useWorkspaceStore((s) => s.refreshSessions);

  const [claimSessions, setClaimSessions] = useState(legacyAssets.sessionsCount > 0);
  const [claimShares, setClaimShares] = useState(legacyAssets.sharesCount > 0);
  const [claimAttachments, setClaimAttachments] = useState(legacyAssets.attachmentsCount > 0);
  const [claiming, setClaiming] = useState(false);

  useEffect(() => {
    setClaimSessions(legacyAssets.sessionsCount > 0);
    setClaimShares(legacyAssets.sharesCount > 0);
    setClaimAttachments(legacyAssets.attachmentsCount > 0);
  }, [legacyAssets.sessionsCount, legacyAssets.sharesCount, legacyAssets.attachmentsCount]);

  const totalPending =
    legacyAssets.sessionsCount + legacyAssets.sharesCount + legacyAssets.attachmentsCount;

  const hasSelectedTarget =
    (claimSessions && legacyAssets.sessionsCount > 0) ||
    (claimShares && legacyAssets.sharesCount > 0) ||
    (claimAttachments && legacyAssets.attachmentsCount > 0);

  const handleClaim = async () => {
    if (!legacyAssets.canClaim || !hasSelectedTarget || claiming) return;
    setClaiming(true);
    try {
      const res = await authApi.claimLegacyAssets({
        claimSessions: claimSessions && legacyAssets.sessionsCount > 0,
        claimShares: claimShares && legacyAssets.sharesCount > 0,
        claimAttachments: claimAttachments && legacyAssets.attachmentsCount > 0,
      });
      const summary = formatClaimedAssetsSummary(res.claimed);
      toast.success('本机历史作品已认领', summary ?? '数据已归属至当前账号');
      await Promise.all([onClaimedRefresh(), refreshSessions()]);
    } catch (err) {
      if (handleAuthError(err)) return;
      toast.error('认领历史作品失败', err instanceof Error ? err.message : '请稍后重试');
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* 4 格统计卡片 */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">我的会话</span>
            <FolderKanban className="h-4 w-4" />
          </div>
          <div className="text-[24px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.sessionsCount}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">工作台应用与对话项目</div>
        </div>

        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">代码版本</span>
            <GitBranch className="h-4 w-4" />
          </div>
          <div className="text-[24px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.versionsCount}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">已保存的可回滚快照</div>
        </div>

        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">AI 生成次数</span>
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="text-[24px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.runsCount}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">累计构建与迭代运行</div>
        </div>

        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">公开分享</span>
            <Share2 className="h-4 w-4" />
          </div>
          <div className="text-[24px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {stats.activeSharesCount}
          </div>
          <div className="flex items-center gap-2.5 text-[11px] text-[var(--text-muted)] tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Eye className="h-3 w-3" />
              {stats.totalShareViews}
            </span>
            <span className="inline-flex items-center gap-1">
              <GitFork className="h-3 w-3" />
              {stats.totalShareForks}
            </span>
          </div>
        </div>
      </section>

      {/* 本机历史未归属作品认领卡片 */}
      <section
        className={cn(
          'rounded-xl border bg-[var(--bg-surface)] overflow-hidden',
          totalPending > 0 && legacyAssets.canClaim
            ? 'border-[var(--accent-focus)]/45 shadow-sm'
            : 'border-[var(--border-default)]',
        )}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div
              className={cn(
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border',
                totalPending > 0 && legacyAssets.canClaim
                  ? 'border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
              )}
            >
              <ArchiveRestore className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                本机历史未归属作品认领
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)]">
                将账号体系启用前或匿名状态下在本机创建的历史项目一键合并至当前账号。
              </p>
            </div>
          </div>

          {totalPending > 0 && legacyAssets.canClaim && (
            <span className="shrink-0 rounded-full border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--accent-focus)] tabular-nums">
              待认领 {totalPending} 项
            </span>
          )}
        </div>

        <div className="p-5">
          {totalPending === 0 ? (
            <div className="flex items-center gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3.5 text-[12.5px] text-[var(--text-secondary)]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-success)]" />
              <span>当前没有待认领的本机历史未归属数据，你的工作区资产均已归档至账号名下。</span>
            </div>
          ) : !legacyAssets.canClaim ? (
            <div className="flex flex-col gap-3 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5 text-[12.5px] text-[var(--text-primary)]">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" />
                <div className="space-y-1">
                  <div className="font-medium">
                    检测到本机存在 {totalPending} 项历史未归属数据（{legacyAssets.sessionsCount}{' '}
                    个会话、{legacyAssets.sharesCount} 个分享、{legacyAssets.attachmentsCount}{' '}
                    个附件）
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    {legacyAssets.reason || '当前账号暂不满足认领权限或需先完成邮箱验证。'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onNavigateProfile}
                className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                检查账号状态
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <label
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 transition-colors select-none',
                    legacyAssets.sessionsCount > 0
                      ? claimSessions
                        ? 'border-[var(--accent-focus)]/50 bg-[var(--accent-soft)]/50 cursor-pointer'
                        : 'border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] cursor-pointer'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 opacity-55 cursor-not-allowed',
                  )}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      disabled={legacyAssets.sessionsCount === 0 || claiming}
                      checked={claimSessions && legacyAssets.sessionsCount > 0}
                      onChange={(e) => setClaimSessions(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent-focus)]"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                        <FolderKanban className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <span>历史会话</span>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">含消息与版本快照</div>
                    </div>
                  </div>
                  <span className="font-mono text-[13px] font-semibold text-[var(--text-primary)] tabular-nums">
                    {legacyAssets.sessionsCount}
                  </span>
                </label>

                <label
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 transition-colors select-none',
                    legacyAssets.sharesCount > 0
                      ? claimShares
                        ? 'border-[var(--accent-focus)]/50 bg-[var(--accent-soft)]/50 cursor-pointer'
                        : 'border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] cursor-pointer'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 opacity-55 cursor-not-allowed',
                  )}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      disabled={legacyAssets.sharesCount === 0 || claiming}
                      checked={claimShares && legacyAssets.sharesCount > 0}
                      onChange={(e) => setClaimShares(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent-focus)]"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                        <Share2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <span>公开分享</span>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">保留原链接与数据</div>
                    </div>
                  </div>
                  <span className="font-mono text-[13px] font-semibold text-[var(--text-primary)] tabular-nums">
                    {legacyAssets.sharesCount}
                  </span>
                </label>

                <label
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 transition-colors select-none',
                    legacyAssets.attachmentsCount > 0
                      ? claimAttachments
                        ? 'border-[var(--accent-focus)]/50 bg-[var(--accent-soft)]/50 cursor-pointer'
                        : 'border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] cursor-pointer'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 opacity-55 cursor-not-allowed',
                  )}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      disabled={legacyAssets.attachmentsCount === 0 || claiming}
                      checked={claimAttachments && legacyAssets.attachmentsCount > 0}
                      onChange={(e) => setClaimAttachments(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent-focus)]"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                        <Paperclip className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <span>上传附件</span>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">图片与代码素材</div>
                    </div>
                  </div>
                  <span className="font-mono text-[13px] font-semibold text-[var(--text-primary)] tabular-nums">
                    {legacyAssets.attachmentsCount}
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5">
                <span className="text-[11.5px] text-[var(--text-muted)]">
                  认领后将立即同步刷新个人统计与工作台左侧会话列表。
                </span>
                <button
                  type="button"
                  disabled={!hasSelectedTarget || claiming}
                  onClick={() => void handleClaim()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {claiming ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArchiveRestore className="h-3.5 w-3.5" />
                  )}
                  <span>{claiming ? '正在认领…' : '认领到我的账号'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
