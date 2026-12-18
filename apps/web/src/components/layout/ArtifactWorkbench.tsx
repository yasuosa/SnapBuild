import { useState } from 'react';
import {
  Code2,
  Download,
  Eye,
  FileDiff,
  Loader2,
  Maximize2,
  Monitor,
  RotateCw,
  Smartphone,
  Tablet,
} from 'lucide-react';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore, type PreviewViewport } from '../../stores/useWorkspaceStore';
import { CodeViewer } from '../code/CodeViewer';
import { DiffViewer } from '../code/DiffViewer';
import { SandboxPreviewStage } from '../preview/SandboxPreviewStage';
import { HistoryReadonlyBanner } from '../version/HistoryReadonlyBanner';

const VIEWPORT_OPTIONS: Array<{
  id: PreviewViewport;
  label: string;
  sizeHint: string;
  icon: typeof Monitor;
}> = [
  { id: 'desktop', label: '桌面', sizeHint: '100%', icon: Monitor },
  { id: 'tablet', label: '平板', sizeHint: '768px', icon: Tablet },
  { id: 'mobile', label: '手机', sizeHint: '390×844', icon: Smartphone },
];

export function ArtifactWorkbench() {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const rightTab = useWorkspaceStore((s) => s.rightTab);
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const viewport = useWorkspaceStore((s) => s.viewport);
  const setViewport = useWorkspaceStore((s) => s.setViewport);
  const setFullscreenPreview = useWorkspaceStore((s) => s.setFullscreenPreview);
  const restartSandbox = useWorkspaceStore((s) => s.restartSandbox);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const streamingFileOrder = useWorkspaceStore((s) => s.streamingFileOrder);

  const [exporting, setExporting] = useState(false);

  const viewingVersion = versions.find((v) => v.id === viewingVersionId) ?? null;
  const cachedFilesCount = viewingVersionId ? (versionFilesCache[viewingVersionId]?.length ?? 0) : 0;
  const fileCount =
    isGenerating && streamingFileOrder.length > 0
      ? Math.max(cachedFilesCount, streamingFileOrder.length)
      : cachedFilesCount;

  const handleExportZip = async () => {
    if (!currentSession || !viewingVersionId || exporting) return;
    setExporting(true);
    try {
      const verNum = viewingVersion?.versionNumber ?? 1;
      await api.exportVersionZip(
        currentSession.id,
        viewingVersionId,
        `snapbuild-v${verNum}.zip`,
      );
      toast.success(`已导出项目压缩包（v${verNum}）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导出压缩包失败';
      toast.error('导出失败', msg);
    } finally {
      setExporting(false);
    }
  };

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* 右侧工件顶栏 */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 select-none">
        {/* 预览 / 代码 切换分段控制 */}
        <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
          <button
            type="button"
            onClick={() => setRightTab('preview')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
              rightTab === 'preview'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>预览</span>
          </button>

          <button
            type="button"
            onClick={() => setRightTab('code')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
              rightTab === 'code'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>代码</span>
            {fileCount > 0 && (
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-muted)]">
                {fileCount}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={!viewingVersionId}
            onClick={() => setRightTab('diff')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
              rightTab === 'diff'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            <FileDiff className="h-3.5 w-3.5" />
            <span>变更</span>
          </button>
        </div>

        {/* 中间：三端视口切换（仅预览模式展示） */}
        {rightTab === 'preview' ? (
          <div className="hidden sm:flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
            {VIEWPORT_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = viewport === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={`${opt.label}视图（${opt.sizeHint}）`}
                  onClick={() => setViewport(opt.id)}
                  className={cn(
                    'inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] transition-colors cursor-pointer',
                    active
                      ? 'bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                      : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden md:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div />
        )}

        {/* 右侧工具按钮：重启沙箱 / 全屏预览 / 导出 ZIP */}
        <div className="flex items-center gap-1.5">
          {rightTab === 'preview' && (
            <>
              <button
                type="button"
                disabled={!viewingVersionId}
                onClick={restartSandbox}
                title="重启沙箱并重新编译"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                disabled={!viewingVersionId}
                onClick={() => setFullscreenPreview(true)}
                title="全屏预览（Esc 退出）"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}

          {viewingVersionId && (
            <button
              type="button"
              disabled={exporting || isGenerating}
              onClick={() => void handleExportZip()}
              title="导出当前版本项目压缩包"
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-colors cursor-pointer"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span className="hidden lg:inline">导出 ZIP</span>
            </button>
          )}
        </div>
      </div>

      {/* 历史只读预览横幅 */}
      <HistoryReadonlyBanner />

      {/* 主体：保持 SandboxPreviewStage 存活，切换代码、变更与预览无重编译闪烁 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className={cn('h-full w-full', rightTab === 'preview' ? 'flex' : 'hidden')}>
          <SandboxPreviewStage />
        </div>
        {rightTab === 'code' && (
          <div className="flex h-full w-full">
            <CodeViewer />
          </div>
        )}
        {rightTab === 'diff' && (
          <div className="flex h-full w-full">
            <DiffViewer />
          </div>
        )}
      </div>
    </section>
  );
}
