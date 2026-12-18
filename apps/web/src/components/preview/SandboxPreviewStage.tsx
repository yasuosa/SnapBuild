import { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Loader2, Minimize2, Sparkles } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useThemeStore } from '../../stores/useThemeStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import { compileSandboxHtml } from './sandboxCompiler';
import { LiveGenerationStage } from './LiveGenerationStage';
import { PreviewErrorOverlay } from './PreviewErrorOverlay';

function createRenderToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tok-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function SandboxPreviewStage() {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const versions = useWorkspaceStore((s) => s.versions);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const loadingVersionId = useWorkspaceStore((s) => s.loadingVersionId);
  const viewport = useWorkspaceStore((s) => s.viewport);
  const isFullscreenPreview = useWorkspaceStore((s) => s.isFullscreenPreview);
  const setFullscreenPreview = useWorkspaceStore((s) => s.setFullscreenPreview);
  const isResizingPane = useWorkspaceStore((s) => s.isResizingPane);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const streamingActiveFilePath = useWorkspaceStore((s) => s.streamingActiveFilePath);
  const streamingFileOrder = useWorkspaceStore((s) => s.streamingFileOrder);
  const streamingReasoning = useWorkspaceStore((s) => s.streamingReasoning);
  const liveBuildOverlayMode = useWorkspaceStore((s) => s.liveBuildOverlayMode);
  const setLiveBuildOverlayMode = useWorkspaceStore((s) => s.setLiveBuildOverlayMode);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const previewError = useWorkspaceStore((s) => s.previewError);
  const sandboxRestartKey = useWorkspaceStore((s) => s.sandboxRestartKey);
  const setPreviewStatus = useWorkspaceStore((s) => s.setPreviewStatus);
  const setPreviewError = useWorkspaceStore((s) => s.setPreviewError);
  const restartSandbox = useWorkspaceStore((s) => s.restartSandbox);
  const fixPreviewError = useWorkspaceStore((s) => s.fixPreviewError);
  const rollbackToPreviousVersion = useWorkspaceStore((s) => s.rollbackToPreviousVersion);
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);
  const theme = useThemeStore((s) => s.theme);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeTokenRef = useRef<string>('');
  const [srcdoc, setSrcdoc] = useState<string>('');
  const [iframeKey, setIframeKey] = useState<number>(0);

  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );

  const viewingFiles = viewingVersionId ? versionFilesCache[viewingVersionId] : undefined;

  const hasPreviousVersion = useMemo(() => {
    if (!viewingVersion) return false;
    return versions.some((v) => v.versionNumber < viewingVersion.versionNumber);
  }, [versions, viewingVersion]);

  // 全屏模式下按 Esc 退出
  useEffect(() => {
    if (!isFullscreenPreview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFullscreenPreview(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreenPreview, setFullscreenPreview]);

  // 严格校验 event.source 与当前 renderToken 后接收沙箱消息
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;
      const data = event.data as
        | {
            source?: string;
            renderToken?: string;
            type?: 'ready' | 'runtime_error' | 'console';
            payload?: { message?: string; stack?: string };
          }
        | null
        | undefined;

      if (!data || data.source !== 'snapbuild-sandbox') return;
      if (!data.renderToken || data.renderToken !== activeTokenRef.current) return;

      if (data.type === 'ready') {
        setPreviewStatus('ready');
      } else if (data.type === 'runtime_error') {
        setPreviewStatus('error');
        setPreviewError({
          phase: 'runtime',
          message: data.payload?.message || '页面运行过程中出现异常',
          stack: data.payload?.stack,
          versionId: viewingVersionId,
        });
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [setPreviewError, setPreviewStatus, viewingVersionId]);

  // 当查看版本、文件列表、手动重启计数或主题变化时编译新沙箱 srcdoc
  useEffect(() => {
    if (!currentSession || !viewingVersionId) {
      setSrcdoc('');
      setPreviewStatus('idle');
      return;
    }

    if (!viewingVersion || !viewingFiles || viewingFiles.length === 0) {
      return;
    }

    let cancelled = false;
    const nextToken = createRenderToken();
    activeTokenRef.current = nextToken;
    setPreviewStatus('compiling');
    setPreviewError(null);

    void compileSandboxHtml({
      frontendStack: viewingVersion.frontendStack,
      backendStack: viewingVersion.backendStack,
      entryFile: viewingVersion.entryFile,
      files: viewingFiles.map((f) => ({ path: f.path, content: f.content })),
      renderToken: nextToken,
      theme,
    })
      .then((result) => {
        if (cancelled) return;
        setSrcdoc(result.srcdoc);
        setIframeKey((k) => k + 1);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        setPreviewStatus('error');
        setPreviewError({
          phase: 'compile',
          message,
          stack,
          versionId: viewingVersion.id,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    currentSession?.id,
    viewingVersion,
    viewingFiles,
    sandboxRestartKey,
    theme,
    viewingVersionId,
    setPreviewError,
    setPreviewStatus,
  ]);

  const handleJumpToCode = (fileHint?: string) => {
    if (fileHint && viewingFiles) {
      const normalizedHint = fileHint.replace(/^\.\/+/, '');
      const matched = viewingFiles.find(
        (f) => f.path === normalizedHint || f.path.endsWith(`/${normalizedHint}`),
      );
      if (matched) {
        setSelectedFilePath(matched.path);
      }
    }
    setRightTab('code');
  };

  const showEmptyPlaceholder = !srcdoc && !previewError;
  // 首版生成、或用户主动切直播、或多轮修改进入流式写码阶段时直接呈现右侧实时编写直播
  const showLiveStage =
    isGenerating &&
    (!srcdoc ||
      liveBuildOverlayMode === 'live' ||
      (liveBuildOverlayMode === 'auto' && streamingFileOrder.length > 0));

  const stageContent = (
    <div
      className={cn(
        'relative flex h-full w-full flex-1 flex-col overflow-hidden stage-dot-grid',
        isFullscreenPreview && 'fixed inset-0 z-50',
      )}
    >
      {showLiveStage ? (
        <div className="relative z-20 flex h-full w-full">
          <LiveGenerationStage
            hasPreviousPreview={Boolean(srcdoc)}
            onShowPreviousPreview={() => setLiveBuildOverlayMode('preview')}
          />
          {isResizingPane && (
            <div className="absolute inset-0 z-30 cursor-col-resize bg-transparent" />
          )}
        </div>
      ) : (
        <>
          {/* 全屏退出悬浮条 */}
          {isFullscreenPreview && (
            <div className="absolute right-4 top-3 z-40 flex items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-3 py-1.5 shadow-lg backdrop-blur">
              <span className="text-[11.5px] text-[var(--text-secondary)]">
                全屏预览 · 按 <kbd className="rounded border border-[var(--border-default)] px-1 font-mono text-[10.5px]">Esc</kbd> 退出
              </span>
              <button
                type="button"
                onClick={() => setFullscreenPreview(false)}
                className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Minimize2 className="h-3 w-3" />
                <span>退出</span>
              </button>
            </div>
          )}

          {/* 多轮生成期间保留旧画布时，右上角提供一键切入实时写码直播 */}
          {isGenerating && srcdoc && (
            <div className="absolute right-4 top-3 z-30 flex items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-3 py-1.5 text-[12px] text-[var(--text-primary)] shadow-md backdrop-blur">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-focus)]" />
              <span>
                {streamingActiveFilePath
                  ? `正在写入 ${streamingActiveFilePath}`
                  : streamingReasoning
                    ? `深度思考中 (${streamingReasoning.length.toLocaleString()} 字)`
                    : '正在生成新版本'}
              </span>
              <button
                type="button"
                onClick={() => setLiveBuildOverlayMode('live')}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-focus)] hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Code2 className="h-3 w-3" />
                <span>实时看写码</span>
              </button>
            </div>
          )}

          {/* 编译或历史版本切换加载胶囊 */}
          {!isGenerating && (previewStatus === 'compiling' || Boolean(loadingVersionId)) && srcdoc && !previewError && (
            <div className="pointer-events-none absolute right-4 top-3 z-30 flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/90 px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] shadow-sm backdrop-blur">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>{loadingVersionId ? '加载版本快照…' : '正在编译沙箱…'}</span>
            </div>
          )}

          {/* 主预览容器：支持桌面 / 平板 / 手机三端视口切换 */}
          <div
            className={cn(
              'relative flex flex-1 items-center justify-center overflow-auto',
              viewport === 'desktop' ? 'p-0' : 'p-6',
            )}
          >
            {showEmptyPlaceholder ? (
              <div className="flex max-w-sm flex-col items-center justify-center gap-3 text-center px-6">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                  {previewStatus === 'compiling' ? (
                    <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-focus)]" />
                  ) : (
                    <Sparkles className="h-5 w-5" />
                  )}
                </div>
                <div className="space-y-1">
                  <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
                    {previewStatus === 'compiling'
                      ? '正在初始化离线编译环境…'
                      : '等待界面生成'}
                  </p>
                  <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                    在左侧输入需求，编写过程将在此实时直播，完成后自动呈现可交互预览。
                  </p>
                </div>
              </div>
            ) : (
              <div
                className={cn(
                  'relative overflow-hidden bg-white transition-all duration-200',
                  viewport === 'desktop' && 'h-full w-full',
                  viewport === 'tablet' &&
                    'h-full max-h-[1024px] w-[768px] max-w-full rounded-xl border border-[var(--border-default)] shadow-2xl',
                  viewport === 'mobile' &&
                    'h-[844px] max-h-full w-[390px] max-w-full rounded-[28px] border-[4px] border-[var(--border-strong)] shadow-2xl',
                )}
              >
                <iframe
                  key={iframeKey}
                  ref={iframeRef}
                  title="SnapBuild 隔离沙箱预览"
                  sandbox="allow-scripts allow-forms allow-modals"
                  srcDoc={srcdoc}
                  className="h-full w-full border-0 bg-white"
                />
              </div>
            )}

            {/* 拖拽双栏时覆盖透明遮罩，防止鼠标滑入 iframe 导致事件丢失卡顿 */}
            {isResizingPane && <div className="absolute inset-0 z-30 cursor-col-resize bg-transparent" />}

            {/* 编译或运行时错误诊断浮层 */}
            {previewError && (
              <PreviewErrorOverlay
                error={previewError}
                isGenerating={isGenerating}
                hasPreviousVersion={hasPreviousVersion}
                onFixWithAI={() => void fixPreviewError()}
                onRetryCompile={restartSandbox}
                onJumpToCode={handleJumpToCode}
                onRollbackPrevious={() => void rollbackToPreviousVersion()}
              />
            )}
          </div>
        </>
      )}
    </div>
  );

  return stageContent;
}
