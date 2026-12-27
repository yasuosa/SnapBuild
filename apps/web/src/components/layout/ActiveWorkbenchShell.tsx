import { useState, type CSSProperties } from 'react';
import { Eye, Loader2, MessageSquare } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { ChatPanel } from '../chat/ChatPanel';
import { ArtifactWorkbench } from './ArtifactWorkbench';
import { SessionSidebar } from './SessionSidebar';
import { SiteAnnouncementBar } from './SiteAnnouncementBar';
import { SplitPaneResizer } from './SplitPaneResizer';
import { TopHeader } from './TopHeader';

const MIN_CHAT_WIDTH = 320;
const MAX_CHAT_WIDTH = 540;

function computeDefaultChatWidth(): number {
  if (typeof window === 'undefined') return 400;
  const available = window.innerWidth >= 1180 ? window.innerWidth - 260 : window.innerWidth;
  return Math.min(MAX_CHAT_WIDTH, Math.max(MIN_CHAT_WIDTH, Math.round(available * 0.36)));
}

function MobileWorkbenchTabBar() {
  const mobilePane = useWorkspaceStore((s) => s.mobilePane);
  const setMobilePane = useWorkspaceStore((s) => s.setMobilePane);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const versions = useWorkspaceStore((s) => s.versions);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const draftFilesCount = useWorkspaceStore(
    (s) => Object.keys(s.draftFiles).length + s.draftDeletedPaths.length,
  );

  const currentVersion =
    versions.find((v) => v.id === (viewingVersionId ?? activeVersionId)) ??
    versions[versions.length - 1] ??
    null;

  return (
    <nav
      aria-label="移动端工作区视图切换"
      className="flex shrink-0 items-center border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom,0px))] backdrop-blur md:hidden select-none"
    >
      <div className="grid w-full grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => setMobilePane('chat')}
          aria-pressed={mobilePane === 'chat'}
          className={cn(
            'relative flex h-9 items-center justify-center gap-1.5 rounded-lg border text-[12.5px] font-medium transition-colors cursor-pointer',
            mobilePane === 'chat'
              ? 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
              : 'border-transparent text-[var(--text-muted)] active:bg-[var(--bg-hover)]',
          )}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>对话</span>
          {isGenerating && mobilePane !== 'chat' && (
            <span
              aria-label="生成中"
              className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-focus)]"
            />
          )}
        </button>

        <button
          type="button"
          onClick={() => setMobilePane('workbench')}
          aria-pressed={mobilePane === 'workbench'}
          className={cn(
            'relative flex h-9 items-center justify-center gap-1.5 rounded-lg border text-[12.5px] font-medium transition-colors cursor-pointer',
            mobilePane === 'workbench'
              ? 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
              : 'border-transparent text-[var(--text-muted)] active:bg-[var(--bg-hover)]',
          )}
        >
          {isGenerating ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
          ) : (
            <Eye className="h-3.5 w-3.5" />
          )}
          <span>{isGenerating ? '实时预览' : '预览与代码'}</span>
          {currentVersion && !isGenerating && (
            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-secondary)]">
              v{currentVersion.versionNumber}
            </span>
          )}
          {draftFilesCount > 0 && (
            <span
              title="存在未保存本地草稿"
              className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]"
            />
          )}
        </button>
      </div>
    </nav>
  );
}

export interface ActiveWorkbenchShellProps {
  onNavigate: (path: string) => void;
}

/**
 * 独立拆分的活跃会话双栏工作台壳层：仅在进入具体会话后按需懒加载，
 * 避免门户首页首屏下载沙箱编译器、代码编辑器与对话时间线。
 */
export function ActiveWorkbenchShell({ onNavigate }: ActiveWorkbenchShellProps) {
  const mobilePane = useWorkspaceStore((s) => s.mobilePane);
  const setResizingPane = useWorkspaceStore((s) => s.setResizingPane);
  const [chatWidth, setChatWidth] = useState<number>(() => computeDefaultChatWidth());

  return (
    <>
      <TopHeader onNavigate={onNavigate} />
      <SiteAnnouncementBar />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <SessionSidebar onNavigate={onNavigate} />

        <main className="flex min-w-0 flex-1 overflow-hidden">
          <div className="flex h-full w-full min-w-0 flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 min-w-0 flex-col md:flex-row overflow-hidden">
              <div
                style={{ '--chat-width': `${chatWidth}px` } as CSSProperties}
                className={cn(
                  'h-full min-h-0 flex-col overflow-hidden md:flex md:flex-none md:w-[var(--chat-width)]',
                  mobilePane === 'chat' ? 'flex w-full flex-1' : 'hidden',
                )}
              >
                <ChatPanel />
              </div>

              <div className="hidden md:flex h-full">
                <SplitPaneResizer
                  currentWidth={chatWidth}
                  minWidth={MIN_CHAT_WIDTH}
                  maxWidth={MAX_CHAT_WIDTH}
                  defaultWidth={computeDefaultChatWidth()}
                  onWidthChange={setChatWidth}
                  onResizingChange={setResizingPane}
                />
              </div>

              <div
                className={cn(
                  'h-full min-h-0 min-w-0 flex-1 overflow-hidden md:flex',
                  mobilePane === 'workbench' ? 'flex' : 'hidden',
                )}
              >
                <ArtifactWorkbench />
              </div>
            </div>

            <MobileWorkbenchTabBar />
          </div>
        </main>
      </div>
    </>
  );
}

export default ActiveWorkbenchShell;
