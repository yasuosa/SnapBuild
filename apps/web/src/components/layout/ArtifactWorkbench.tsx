import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Code2,
  Crosshair,
  Download,
  Eye,
  FileDiff,
  Loader2,
  Maximize2,
  Monitor,
  Palette,
  Rocket,
  RotateCw,
  Server,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Tablet,
} from 'lucide-react';
import type { FullstackRuntimeStatus, VersionFile } from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { useStreamStore } from '../../stores/useStreamStore';
import { useWorkspaceStore, type PreviewViewport } from '../../stores/useWorkspaceStore';
import { SandboxPreviewStage } from '../preview/SandboxPreviewStage';
import { HistoryReadonlyBanner } from '../version/HistoryReadonlyBanner';

const CodeViewer = lazy(() =>
  import('../code/CodeViewer').then((m) => ({ default: m.CodeViewer })),
);
const DiffViewer = lazy(() =>
  import('../code/DiffViewer').then((m) => ({ default: m.DiffViewer })),
);
const DeployExportModal = lazy(() =>
  import('../preview/DeployExportModal').then((m) => ({
    default: m.DeployExportModal,
  })),
);

const POLISH_TO_V0_PROMPT = [
  '请对当前版本执行一次【商用成品级视觉与交互精修】，在不推翻现有业务主题的前提下全面升级到旗舰质感：',
  '1. **真实视觉与去廉价感**：检查页面是否存在手绘简笔画大 SVG、破图、单调空白块或廉价配色；如有，请调用 `generate_image` 并行生成 2~3 张契合品类的真实摄影主视觉/商品图替换，并严格配 `object-cover` 与可读性暗角蒙层。',
  '2. **首屏构图与中文排版精修**：消除首屏大片无意义空白与中文孤字折行（标题加 `text-balance`、严禁中文 `-webkit-text-stroke` 描边），核查全站正文/按钮/徽章对比度满足 WCAG AA（>=4.5:1）。',
  '3. **丰满数据与完整微交互**：确保默认数据饱满（6~12 条地道真实内容，拒绝空白战绩/敬请期待/空按钮），补齐详情抽屉/弹窗、筛选搜索与 `sonner` Toast 反馈，并精选 2~3 处内置 `@/components/motion/*` 焦点动效（如 `BlurFade`、`BorderBeam`、`NumberTicker`、`Marquee`）提升高级手感。',
  '请优先使用增量修补工具完成修改，并确保 `verify_build` 零错误通过。',
].join('\n');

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
  const streamingFileOrder = useStreamStore((s) => s.streamingFileOrder);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const inspectMode = useWorkspaceStore((s) => s.inspectMode);
  const toggleInspectMode = useWorkspaceStore((s) => s.toggleInspectMode);
  const designMode = useWorkspaceStore((s) => s.designMode);
  const toggleDesignMode = useWorkspaceStore((s) => s.toggleDesignMode);
  const themeStudioOpen = useWorkspaceStore((s) => s.themeStudioOpen);
  const toggleThemeStudio = useWorkspaceStore((s) => s.toggleThemeStudio);
  const sendPrompt = useWorkspaceStore((s) => s.sendPrompt);
  const draftFiles = useWorkspaceStore((s) => s.draftFiles);
  const draftDeletedPaths = useWorkspaceStore((s) => s.draftDeletedPaths);
  const allowPublicShares = useWorkspaceStore((s) => s.siteConfig?.allowPublicShares ?? true);

  const [exporting, setExporting] = useState(false);
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [runtimeDrawerOpen, setRuntimeDrawerOpen] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState<FullstackRuntimeStatus>('stopped');
  const [fetchedParentFiles, setFetchedParentFiles] = useState<Record<string, VersionFile[]>>({});
  const fetchingParentIdsRef = useRef<Set<string>>(new Set());

  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );
  const viewingFiles = viewingVersionId ? versionFilesCache[viewingVersionId] : undefined;
  const cachedFilesCount = viewingFiles?.length ?? 0;
  const fileCount =
    isGenerating && streamingFileOrder.length > 0
      ? Math.max(cachedFilesCount, streamingFileOrder.length)
      : cachedFilesCount;

  // 若存在未保存内存草稿，计算相对当前查看版本的变更文件数
  const draftChangedCount = useMemo(() => {
    if (!viewingFiles) return 0;
    const baseMap = new Map<string, string>();
    for (const file of viewingFiles) {
      baseMap.set(file.path, file.content);
    }
    const deletedSet = new Set(draftDeletedPaths);
    let changed = 0;
    for (const deletedPath of deletedSet) {
      if (baseMap.has(deletedPath)) {
        changed++;
      }
    }
    for (const [path, content] of Object.entries(draftFiles)) {
      if (deletedSet.has(path)) continue;
      const original = baseMap.get(path);
      if (original === undefined || original !== content) {
        changed++;
      }
    }
    return changed;
  }, [viewingFiles, draftFiles, draftDeletedPaths]);

  // 无草稿且父版本快照尚未命中缓存时，静默预取一次父版本文件以准确计算变更文件数徽标
  useEffect(() => {
    const sessionId = currentSession?.id;
    const parentId = viewingVersion?.parentVersionId;
    if (!sessionId || !parentId || draftChangedCount > 0) return;
    if (versionFilesCache[parentId] || fetchedParentFiles[parentId]) return;
    if (fetchingParentIdsRef.current.has(parentId)) return;

    let cancelled = false;
    fetchingParentIdsRef.current.add(parentId);
    void api
      .getVersionDetail(sessionId, parentId)
      .then((res) => {
        if (cancelled) return;
        setFetchedParentFiles((prev) => ({ ...prev, [parentId]: res.files }));
      })
      .catch(() => {})
      .finally(() => {
        fetchingParentIdsRef.current.delete(parentId);
      });

    return () => {
      cancelled = true;
    };
  }, [
    currentSession?.id,
    draftChangedCount,
    fetchedParentFiles,
    versionFilesCache,
    viewingVersion?.parentVersionId,
  ]);

  const parentFiles = viewingVersion?.parentVersionId
    ? (versionFilesCache[viewingVersion.parentVersionId] ??
      fetchedParentFiles[viewingVersion.parentVersionId])
    : undefined;

  const diffFileCount = useMemo(() => {
    if (!viewingVersion || !viewingFiles) return 0;
    if (draftChangedCount > 0) return draftChangedCount;
    if (!viewingVersion.parentVersionId) {
      return viewingFiles.length;
    }
    if (!parentFiles) return 0;

    const oldMap = new Map<string, string>();
    for (const file of parentFiles) {
      oldMap.set(file.path, file.content);
    }
    const newMap = new Map<string, string>();
    for (const file of viewingFiles) {
      newMap.set(file.path, file.content);
    }

    const allPaths = new Set([...oldMap.keys(), ...newMap.keys()]);
    let changed = 0;
    for (const path of allPaths) {
      if (oldMap.get(path) !== newMap.get(path)) {
        changed++;
      }
    }
    return changed;
  }, [draftChangedCount, parentFiles, viewingFiles, viewingVersion]);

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

  const handlePolishVersion = () => {
    if (!currentSession || !viewingVersionId || isGenerating) return;
    void sendPrompt(POLISH_TO_V0_PROMPT, {
      baseVersionId: viewingVersionId,
      ignoreDraftAttachments: true,
      modeOverride: 'agent',
    });
  };

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* 右侧工件顶栏 */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-1.5 sm:gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 sm:px-3 select-none">
        {/* 预览 / 代码 切换分段控制 */}
        <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
          <button
            type="button"
            onClick={() => setRightTab('preview')}
            className={cn(
              'inline-flex h-7 items-center gap-1 sm:gap-1.5 rounded-md px-2 sm:px-2.5 text-[11.5px] sm:text-[12px] font-medium transition-colors cursor-pointer',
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
              'inline-flex h-7 items-center gap-1 sm:gap-1.5 rounded-md px-2 sm:px-2.5 text-[11.5px] sm:text-[12px] font-medium transition-colors cursor-pointer',
              rightTab === 'code'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>代码</span>
            {fileCount > 0 && (
              <span className="rounded bg-[var(--bg-subtle)] px-1 sm:px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-muted)]">
                {fileCount}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={!viewingVersionId}
            onClick={() => setRightTab('diff')}
            className={cn(
              'inline-flex h-7 items-center gap-1 sm:gap-1.5 rounded-md px-2 sm:px-2.5 text-[11.5px] sm:text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
              rightTab === 'diff'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-default)]'
                : 'border border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            )}
          >
            <FileDiff className="h-3.5 w-3.5" />
            <span>变更</span>
            {diffFileCount > 0 && (
              <span className="rounded bg-[var(--bg-subtle)] px-1 sm:px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-muted)]">
                {diffFileCount}
              </span>
            )}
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

        {/* 右侧工具按钮：视觉点选 / 重启沙箱 / 全屏预览 / 导出 ZIP */}
        <div className="flex items-center gap-1.5">
          {rightTab === 'preview' && (
            <>
              <button
                type="button"
                disabled={!viewingVersionId || previewStatus !== 'ready' || isGenerating}
                onClick={handlePolishVersion}
                title="一键精修质感：补齐真实摄影图、修复排版对比度、丰富交互与克制动效"
                aria-label="一键精修质感"
                className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 text-[11.5px] font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-500/15 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span className="hidden md:inline">精修</span>
              </button>

              <button
                type="button"
                disabled={!viewingVersionId || previewStatus !== 'ready' || isGenerating}
                onClick={toggleInspectMode}
                title="视觉点选交由 AI 改码 (Alt+I)"
                aria-label="视觉点选交由 AI 改码 (Alt+I)"
                aria-pressed={inspectMode}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                  inspectMode
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <Crosshair className="h-3.5 w-3.5" />
                <span>AI点选</span>
              </button>

              <button
                type="button"
                disabled={!viewingVersionId || previewStatus !== 'ready' || isGenerating}
                onClick={toggleDesignMode}
                title="设计直调：实时调整字号/颜色/间距与双击改文案（AST 写回源码）"
                aria-label="设计直调"
                aria-pressed={designMode}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                  designMode
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">设计直调</span>
              </button>

              <button
                type="button"
                disabled={!viewingVersionId || previewStatus !== 'ready' || isGenerating}
                onClick={toggleThemeStudio}
                title="Theme Studio：全局主题预设、主色、圆角与字体实时直调"
                aria-label="Theme Studio 全局主题"
                aria-pressed={themeStudioOpen}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                  themeStudioOpen
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <Palette className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">主题</span>
              </button>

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
                className="hidden sm:flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}

          {viewingVersionId && viewingVersion && viewingVersion.backendStack !== 'none' && (
            <button
              type="button"
              onClick={() => {
                setRightTab('preview');
                setRuntimeDrawerOpen((v) => !v);
              }}
              title="打开 L2 全栈后端运行控制台与 API 联调"
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11.5px] font-medium transition-colors cursor-pointer',
                runtimeStatus === 'running'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : runtimeDrawerOpen
                    ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <Server className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">
                {runtimeStatus === 'running' ? '后端运行中' : '全栈后端'}
              </span>
            </button>
          )}

          {viewingVersionId && (
            <>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => setDeployModalOpen(true)}
                title="推送到 GitHub、Docker 部署包或公开托管"
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--accent-focus)]/40 bg-[var(--accent-soft)] px-2 sm:px-2.5 text-[11.5px] font-medium text-[var(--accent-focus)] hover:opacity-90 disabled:opacity-40 transition-opacity cursor-pointer"
              >
                <Rocket className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">发布</span>
              </button>

              <button
                type="button"
                disabled={exporting || isGenerating}
                onClick={() => void handleExportZip()}
                title="快速导出当前版本项目压缩包"
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 sm:px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-colors cursor-pointer"
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span className="hidden xl:inline">导出 ZIP</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* 历史只读预览横幅 */}
      <HistoryReadonlyBanner />

      {/* 主体：保持 SandboxPreviewStage 存活，切换代码、变更与预览无重编译闪烁 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className={cn('h-full w-full', rightTab === 'preview' ? 'flex' : 'hidden')}>
          <SandboxPreviewStage
            runtimeDrawerOpen={runtimeDrawerOpen}
            onRuntimeDrawerOpenChange={setRuntimeDrawerOpen}
            onRuntimeStatusChange={setRuntimeStatus}
          />
        </div>
        {rightTab === 'code' && (
          <div className="flex h-full w-full">
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
                  <span>正在载入代码视图…</span>
                </div>
              }
            >
              <CodeViewer />
            </Suspense>
          </div>
        )}
        {rightTab === 'diff' && (
          <div className="flex h-full w-full">
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
                  <span>正在载入变更对比…</span>
                </div>
              }
            >
              <DiffViewer />
            </Suspense>
          </div>
        )}
      </div>

      {deployModalOpen && currentSession && viewingVersion && (
        <Suspense fallback={null}>
          <DeployExportModal
            open={deployModalOpen}
            onClose={() => setDeployModalOpen(false)}
            sessionId={currentSession.id}
            sessionTitle={currentSession.title}
            versionId={viewingVersion.id}
            versionNumber={viewingVersion.versionNumber}
            frontendStack={viewingVersion.frontendStack}
            backendStack={viewingVersion.backendStack}
            allowPublicShares={allowPublicShares}
          />
        </Suspense>
      )}
    </section>
  );
}
