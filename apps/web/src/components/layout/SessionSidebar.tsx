import { useMemo, useState } from 'react';
import {
  Blocks,
  Check,
  Compass,
  MessageSquare,
  Moon,
  Pencil,
  Plus,
  Shield,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { SessionSummary } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { getTimeGroup, TIME_GROUP_LABELS, type TimeGroupKey } from '../../lib/time';
import { useAuthStore } from '../../stores/useAuthStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { StackBadge } from '../common/StackBadge';

const GROUP_ORDER: TimeGroupKey[] = ['today', 'week', 'older'];

export interface SessionSidebarProps {
  onNavigate?: (path: string) => void;
}

export function SessionSidebar({ onNavigate }: SessionSidebarProps = {}) {
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const setSidebarOpen = useWorkspaceStore((s) => s.setSidebarOpen);
  const sessions = useWorkspaceStore((s) => s.sessions);
  const sessionsLoading = useWorkspaceStore((s) => s.sessionsLoading);
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const selectSession = useWorkspaceStore((s) => s.selectSession);
  const goHome = useWorkspaceStore((s) => s.goHome);
  const renameSession = useWorkspaceStore((s) => s.renameSession);
  const deleteSession = useWorkspaceStore((s) => s.deleteSession);
  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const installedPlugins = useWorkspaceStore((s) => s.installedPlugins);
  const openMarketplace = useWorkspaceStore((s) => s.openMarketplace);
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const showAdminEntry = user?.role === 'admin' || isAdminSession;

  const activeExtensionCount = useMemo(() => {
    const enabledMcp = mcpServers.filter((srv) => srv.enabled).length;
    const enabledPlugins = installedPlugins.filter((p) => p.enabled).length;
    return enabledMcp + enabledPlugins;
  }, [mcpServers, installedPlugins]);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const groupedSessions = useMemo(() => {
    const groups: Record<TimeGroupKey, SessionSummary[]> = {
      today: [],
      week: [],
      older: [],
    };
    const now = Date.now();
    for (const item of sessions) {
      groups[getTimeGroup(item.updatedAt, now)].push(item);
    }
    return groups;
  }, [sessions]);

  if (!sidebarOpen) return null;

  const handleSelectSession = (sessionId: string) => {
    setConfirmDeleteId(null);
    void selectSession(sessionId);
    if (window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  };

  const handleNewSession = () => {
    goHome();
    if (window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  };

  const startRename = (session: SessionSummary) => {
    setConfirmDeleteId(null);
    setRenamingId(session.id);
    setRenameDraft(session.title);
  };

  const submitRename = async (sessionId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (trimmed) {
      await renameSession(sessionId, trimmed);
    }
  };

  const navigateToExplore = () => {
    setSidebarOpen(false);
    if (onNavigate) {
      onNavigate('/explore');
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', '/explore');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  const sidebarContent = (
    <aside className="flex h-full w-[min(280px,85vw)] lg:w-[260px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] select-none">
      {/* 顶部新建会话 */}
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] p-3">
        <button
          type="button"
          onClick={handleNewSession}
          className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>新建会话</span>
        </button>
      </div>

      {/* 按时间分组的会话列表 */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4">
        {sessionsLoading && sessions.length === 0 ? (
          <div className="space-y-2 px-2">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded-md bg-[var(--bg-subtle)]"
              />
            ))}
          </div>
        ) : sessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
            <MessageSquare className="h-5 w-5 text-[var(--text-muted)]" />
            <p className="text-[12px] text-[var(--text-muted)]">
              暂无历史会话，在右侧输入想法开始创建。
            </p>
          </div>
        ) : (
          GROUP_ORDER.map((groupKey) => {
            const list = groupedSessions[groupKey];
            if (list.length === 0) return null;

            return (
              <div key={groupKey} className="space-y-1">
                <div className="px-2 text-[11px] font-medium text-[var(--text-muted)]">
                  {TIME_GROUP_LABELS[groupKey]}
                </div>
                {list.map((session) => {
                  const isActive = currentSession?.id === session.id;
                  const isRenaming = renamingId === session.id;
                  const isConfirmingDelete = confirmDeleteId === session.id;

                  return (
                    <div
                      key={session.id}
                      onClick={() => {
                        if (!isRenaming && !isConfirmingDelete) {
                          handleSelectSession(session.id);
                        }
                      }}
                      className={cn(
                        'group relative rounded-lg px-2.5 py-2 transition-colors',
                        isActive
                          ? 'bg-[var(--bg-subtle)] border border-[var(--border-default)]'
                          : 'border border-transparent hover:bg-[var(--bg-hover)] cursor-pointer',
                      )}
                    >
                      {isRenaming ? (
                        <div
                          className="flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void submitRename(session.id);
                              if (e.key === 'Escape') setRenamingId(null);
                            }}
                            className="h-6 min-w-0 flex-1 rounded border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 text-[12px] text-[var(--text-primary)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void submitRename(session.id)}
                            className="rounded p-1 text-[var(--status-success)] hover:bg-[var(--bg-canvas)] cursor-pointer"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : isConfirmingDelete ? (
                        <div
                          className="flex items-center justify-between gap-2"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="text-[11.5px] font-medium text-[var(--status-danger)]">
                            确认删除？
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void deleteSession(session.id);
                              }}
                              className="rounded bg-[var(--status-danger)] px-2 py-0.5 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
                            >
                              删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded border border-[var(--border-default)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                              {session.title}
                            </span>

                            <div
                              className="flex shrink-0 items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                title="重命名"
                                onClick={() => startRename(session)}
                                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                title="删除会话"
                                onClick={() => setConfirmDeleteId(session.id)}
                                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)] cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          <div className="mt-1.5 flex items-center justify-between gap-1.5">
                            <StackBadge
                              frontendStack={session.frontendStack}
                              backendStack={session.backendStack}
                              compact
                            />
                            {session.latestVersionNumber > 0 && (
                              <span className="font-mono tabular-nums text-[10.5px] text-[var(--text-muted)]">
                                v{session.latestVersionNumber}
                              </span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })
        )}
      </div>

      {/* 固定紧凑底栏：移动端快捷入口 + 插件与能力市场入口 */}
      <div className="shrink-0 space-y-2 border-t border-[var(--border-subtle)] p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom,0px))]">
        <div className="flex items-center gap-1.5 lg:hidden">
          <button
            type="button"
            onClick={navigateToExplore}
            className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <Compass className="h-3.5 w-3.5" />
            <span>作品广场</span>
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换亮色主题' : '切换深色主题'}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
          {showAdminEntry && (
            <a
              href="/admin"
              title="管理后台"
              aria-label="管理后台"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              <Shield className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            openMarketplace('all');
            if (window.innerWidth < 1024) {
              setSidebarOpen(false);
            }
          }}
          className="flex h-8.5 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Blocks className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
            <span className="truncate">插件与能力市场</span>
          </span>
          {activeExtensionCount > 0 ? (
            <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] leading-none text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              {activeExtensionCount}
            </span>
          ) : (
            <span className="shrink-0 text-[11px] text-[var(--text-muted)]">→</span>
          )}
        </button>
      </div>
    </aside>
  );

  return (
    <>
      {/* 宽屏内联侧栏 */}
      <div className="hidden lg:block h-full">{sidebarContent}</div>

      {/* 窄屏抽屉化侧栏 */}
      <div className="fixed inset-0 top-12 z-[35] flex lg:hidden">
        {sidebarContent}
        <div
          className="flex-1 bg-black/50 backdrop-blur-[1px]"
          onClick={() => setSidebarOpen(false)}
        />
      </div>
    </>
  );
}
