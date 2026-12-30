import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  Crosshair,
  ExternalLink,
  Home,
  Loader2,
  Minimize2,
  PencilLine,
  RotateCw,
  Save,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import type {
  FullstackRuntimeStatus,
  VisualInspectAnchor,
  WorkspaceSandboxStatusResponse,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useThemeStore } from '../../stores/useThemeStore';
import { toast } from '../../stores/useToastStore';
import { useStreamStore } from '../../stores/useStreamStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';
import {
  compileSandboxHtml,
  type SandboxBrokenImageInfo,
  type SandboxVisualHealthReport,
} from './sandboxCompiler';
import {
  parseSourceLoc,
  updateCssThemeTokensInSource,
  updateElementClassNameInSource,
  updateElementDirectTextInSource,
} from './designAstWriter';
import type { SelectedDesignElement } from './DesignInspectorPanel';
import { PreviewErrorOverlay } from './PreviewErrorOverlay';
import { SandboxConsoleDrawer } from './SandboxConsoleDrawer';

const DesignInspectorPanel = lazy(() =>
  import('./DesignInspectorPanel').then((m) => ({ default: m.DesignInspectorPanel })),
);
const ThemeStudioPanel = lazy(() =>
  import('./ThemeStudioPanel').then((m) => ({ default: m.ThemeStudioPanel })),
);
const FullstackRuntimeDrawer = lazy(() =>
  import('./FullstackRuntimeDrawer').then((m) => ({ default: m.FullstackRuntimeDrawer })),
);
const LiveGenerationStage = lazy(() =>
  import('./LiveGenerationStage').then((m) => ({ default: m.LiveGenerationStage })),
);

const DRAFT_DEBOUNCE_MS = 400;
const LIVE_DRAFT_SYNC_DEBOUNCE_MS = 160;
const AUTO_HEAL_RENDER_WINDOW_MS = 3_000;
const AUTO_HEAL_VERSION_FRESH_MS = 30_000;

function createRenderToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tok-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

interface RenderStartMeta {
  versionId: string;
  token: string;
  startedAt: number;
}

// 独立高频胶囊子组件，隔离 reasoning_delta / file_delta 订阅，避免宿主 SandboxPreviewStage 与 iframe 容器重渲染
function GeneratingOverlayPill() {
  const streamingActiveFilePath = useStreamStore((s) => s.streamingActiveFilePath);
  const streamingReasoningLength = useStreamStore((s) => s.streamingReasoning.length);
  const setLiveBuildOverlayMode = useStreamStore((s) => s.setLiveBuildOverlayMode);

  return (
    <div className="absolute right-3 sm:right-4 top-3 z-30 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-[12px] text-[var(--text-primary)] shadow-md backdrop-blur">
      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-focus)]" />
      <span className="truncate">
        {streamingActiveFilePath
          ? `正在写入 ${streamingActiveFilePath}`
          : streamingReasoningLength > 0
            ? `深度思考中 (${streamingReasoningLength.toLocaleString()} 字)`
            : '正在生成新版本'}
      </span>
      <button
        type="button"
        onClick={() => setLiveBuildOverlayMode('live')}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-focus)] hover:opacity-90 transition-opacity cursor-pointer"
      >
        <Code2 className="h-3 w-3" />
        <span>看写码</span>
      </button>
    </div>
  );
}

interface SandboxPreviewStageProps {
  runtimeDrawerOpen?: boolean;
  onRuntimeDrawerOpenChange?: (open: boolean) => void;
  onRuntimeStatusChange?: (status: FullstackRuntimeStatus) => void;
}

export function SandboxPreviewStage({
  runtimeDrawerOpen,
  onRuntimeDrawerOpenChange,
  onRuntimeStatusChange,
}: SandboxPreviewStageProps = {}) {
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const enableSandboxCjkFonts = useWorkspaceStore(
    (s) => s.siteConfig?.enableSandboxCjkFonts ?? true,
  );
  const enableFullstackRuntime = useWorkspaceStore(
    (s) => s.siteConfig?.enableFullstackRuntime ?? true,
  );
  const versions = useWorkspaceStore((s) => s.versions);
  const activeVersionId = useWorkspaceStore((s) => s.activeVersionId);
  const viewingVersionId = useWorkspaceStore((s) => s.viewingVersionId);
  const versionFilesCache = useWorkspaceStore((s) => s.versionFilesCache);
  const loadingVersionId = useWorkspaceStore((s) => s.loadingVersionId);
  const rightTab = useWorkspaceStore((s) => s.rightTab);
  const viewport = useWorkspaceStore((s) => s.viewport);
  const isFullscreenPreview = useWorkspaceStore((s) => s.isFullscreenPreview);
  const setFullscreenPreview = useWorkspaceStore((s) => s.setFullscreenPreview);
  const isResizingPane = useWorkspaceStore((s) => s.isResizingPane);
  const isGenerating = useWorkspaceStore((s) => s.isGenerating);
  const hasStreamingFiles = useStreamStore((s) => s.streamingFileOrder.length > 0);
  const liveBuildOverlayMode = useStreamStore((s) => s.liveBuildOverlayMode);
  const setLiveBuildOverlayMode = useStreamStore((s) => s.setLiveBuildOverlayMode);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const previewError = useWorkspaceStore((s) => s.previewError);
  const sandboxRestartKey = useWorkspaceStore((s) => s.sandboxRestartKey);
  const setPreviewStatus = useWorkspaceStore((s) => s.setPreviewStatus);
  const setPreviewError = useWorkspaceStore((s) => s.setPreviewError);
  const setVisualHealth = useWorkspaceStore((s) => s.setVisualHealth);
  const restartSandbox = useWorkspaceStore((s) => s.restartSandbox);
  const fixPreviewError = useWorkspaceStore((s) => s.fixPreviewError);
  const rollbackToPreviousVersion = useWorkspaceStore((s) => s.rollbackToPreviousVersion);
  const setRightTab = useWorkspaceStore((s) => s.setRightTab);
  const setSelectedFilePath = useWorkspaceStore((s) => s.setSelectedFilePath);

  // M4.2 + v0.16.0: 视觉点选、设计直调、Theme Studio、Console 日志、内存草稿与受控首渲自愈
  const inspectMode = useWorkspaceStore((s) => s.inspectMode);
  const setInspectMode = useWorkspaceStore((s) => s.setInspectMode);
  const toggleInspectMode = useWorkspaceStore((s) => s.toggleInspectMode);
  const designMode = useWorkspaceStore((s) => s.designMode);
  const setDesignMode = useWorkspaceStore((s) => s.setDesignMode);
  const themeStudioOpen = useWorkspaceStore((s) => s.themeStudioOpen);
  const setThemeStudioOpen = useWorkspaceStore((s) => s.setThemeStudioOpen);
  const inspectAnchors = useWorkspaceStore((s) => s.inspectAnchors);
  const hoveredInspectAnchor = useWorkspaceStore((s) => s.hoveredInspectAnchor);
  const addInspectAnchor = useWorkspaceStore((s) => s.addInspectAnchor);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);
  const clearConsoleLogs = useWorkspaceStore((s) => s.clearConsoleLogs);
  const draftFiles = useWorkspaceStore((s) => s.draftFiles);
  const draftDeletedPaths = useWorkspaceStore((s) => s.draftDeletedPaths);
  const setDraftFile = useWorkspaceStore((s) => s.setDraftFile);
  const discardDraftFiles = useWorkspaceStore((s) => s.discardDraftFiles);
  const commitDraftFiles = useWorkspaceStore((s) => s.commitDraftFiles);
  const requestFocusComposer = useWorkspaceStore((s) => s.requestFocusComposer);
  const theme = useThemeStore((s) => s.theme);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeTokenRef = useRef<string>('');
  const liveTokenRef = useRef<string>('');
  const activeLiveUrlRef = useRef<string | null>(null);
  const renderStartedAtRef = useRef<RenderStartMeta | null>(null);
  const autoHealDispatchedRef = useRef<Set<string>>(new Set());
  const prevImmediateCompileKeyRef = useRef<string>('');
  const unsavedFileCountRef = useRef<number>(0);
  const syncedLiveDraftVersionRef = useRef<string | null>(null);
  const lastSyncedDraftSigRef = useRef<string>('');
  /** 已发出过草稿同步的「会话|版本」。在请求发出前记录，放弃草稿时即使同步尚未返回也必须恢复基准版本。 */
  const issuedLiveDraftKeyRef = useRef<string | null>(null);
  const liveDraftEpochRef = useRef<number | undefined>(undefined);
  const clearLiveOverrideTimerRef = useRef<number | null>(null);

  const [srcdoc, setSrcdoc] = useState<string>('');
  const [iframeKey, setIframeKey] = useState<number>(0);
  const [sandboxReadySeq, setSandboxReadySeq] = useState<number>(0);
  const [preferLiveSandbox, setPreferLiveSandbox] = useState<boolean>(true);
  const [liveSandbox, setLiveSandbox] = useState<WorkspaceSandboxStatusResponse | null>(null);
  const [liveSandboxStarting, setLiveSandboxStarting] = useState<boolean>(false);
  const [committingDraft, setCommittingDraft] = useState<boolean>(false);
  const [selectedDesignEl, setSelectedDesignEl] = useState<SelectedDesignElement | null>(null);
  const [activeRuntimeProxyUrl, setActiveRuntimeProxyUrl] = useState<string | null>(null);
  const [internalRuntimeDrawerOpen, setInternalRuntimeDrawerOpen] = useState<boolean>(false);
  const [navState, setNavState] = useState<{
    canGoBack: boolean;
    canGoForward: boolean;
    currentPath: string;
    index: number;
    length: number;
  }>({
    canGoBack: false,
    canGoForward: false,
    currentPath: '/',
    index: 0,
    length: 1,
  });
  const [addressInput, setAddressInput] = useState<string>('/');
  const addressFocusedRef = useRef<boolean>(false);

  const isRuntimeDrawerOpen = runtimeDrawerOpen ?? internalRuntimeDrawerOpen;
  const setRuntimeDrawerOpen = onRuntimeDrawerOpenChange ?? setInternalRuntimeDrawerOpen;

  const viewingVersion = useMemo(
    () => versions.find((v) => v.id === viewingVersionId) ?? null,
    [versions, viewingVersionId],
  );

  const viewingFiles = viewingVersionId ? versionFilesCache[viewingVersionId] : undefined;

  const isViewingHistory = Boolean(
    activeVersionId && viewingVersionId && viewingVersionId !== activeVersionId,
  );

  // 合并当前版本快照与编辑器内存草稿，计算热预览文件集与未保存文件数
  const { effectiveFiles, unsavedFileCount } = useMemo(() => {
    if (!viewingFiles) {
      return {
        effectiveFiles: [] as Array<{ path: string; content: string }>,
        unsavedFileCount: 0,
      };
    }

    const baseMap = new Map<string, string>();
    for (const file of viewingFiles) {
      baseMap.set(file.path, file.content);
    }

    const deletedSet = new Set(draftDeletedPaths);
    const mergedMap = new Map<string, string>(baseMap);
    let dirtyCount = 0;

    for (const deletedPath of deletedSet) {
      if (mergedMap.has(deletedPath)) {
        mergedMap.delete(deletedPath);
        dirtyCount++;
      }
    }

    for (const [path, content] of Object.entries(draftFiles)) {
      if (deletedSet.has(path)) continue;
      const original = baseMap.get(path);
      mergedMap.set(path, content);
      if (original === undefined || original !== content) {
        dirtyCount++;
      }
    }

    return {
      effectiveFiles: Array.from(mergedMap.entries()).map(([path, content]) => ({
        path,
        content,
      })),
      unsavedFileCount: dirtyCount,
    };
  }, [viewingFiles, draftFiles, draftDeletedPaths]);

  unsavedFileCountRef.current = unsavedFileCount;

  const hasPreviousVersion = useMemo(() => {
    if (!viewingVersion) return false;
    return versions.some((v) => v.versionNumber < viewingVersion.versionNumber);
  }, [versions, viewingVersion]);

  // AI 点选（inspectMode）、设计直调（designMode）、Theme Studio 与草稿编辑均原生运行于 Vite 实时模式：
  // 后端开发插件注入源码行列坐标，桥接脚本同步选中态/原地改文案，草稿增量落盘直接触发毫秒级 Vite HMR。
  const shouldUseLiveSandbox =
    preferLiveSandbox &&
    Boolean(currentSession?.id) &&
    Boolean(viewingVersion?.id) &&
    !isGenerating;

  // 生成期间定期探测 Disk-First 后台预热的 Vite 实时沙箱，一旦就绪即可一键切看实时 HMR 画布
  useEffect(() => {
    if (!isGenerating || !preferLiveSandbox || !currentSession?.id) {
      return;
    }
    const sid = currentSession.id;
    let cancelled = false;
    const poll = () => {
      void api
        .getWorkspaceSandboxStatus(sid)
        .then((st) => {
          if (cancelled) return;
          setLiveSandbox(st);
          if (st.engineMode === 'legacy') {
            setPreferLiveSandbox(false);
          }
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 3500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isGenerating, preferLiveSandbox, currentSession?.id]);

  const refreshLiveSandboxStatus = useCallback(() => {
    if (!currentSession?.id) return;
    void api
      .getWorkspaceSandboxStatus(currentSession.id)
      .then((st) => setLiveSandbox(st))
      .catch(() => {});
  }, [currentSession?.id]);

  // 自动拉起或增量热同步真实 Vite 工作区沙箱（支持实时 HMR、全栈 /api 代理与 public/ 真实静态资源）
  useEffect(() => {
    if (!shouldUseLiveSandbox || !currentSession?.id || !viewingVersion?.id) {
      return;
    }
    let cancelled = false;
    setLiveSandboxStarting(true);
    void api
      .startWorkspaceSandbox(currentSession.id, viewingVersion.id)
      .then((status) => {
        if (cancelled) return;
        setLiveSandbox(status);
        setLiveSandboxStarting(false);
        if (status.engineMode === 'legacy') {
          setPreferLiveSandbox(false);
        } else if (status.status === 'running' && (status.previewUrl || status.proxyPreviewUrl)) {
          setPreviewStatus('ready');
          setPreviewError(null);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLiveSandboxStarting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    shouldUseLiveSandbox,
    currentSession?.id,
    viewingVersion?.id,
    sandboxRestartKey,
    setPreviewStatus,
    setPreviewError,
  ]);

  const activeLivePreviewUrl = useMemo(() => {
    const canAttachLiveWhileGenerating =
      isGenerating && preferLiveSandbox && !designMode && unsavedFileCount === 0;
    if (
      (!shouldUseLiveSandbox && !canAttachLiveWhileGenerating) ||
      !liveSandbox ||
      liveSandbox.status !== 'running' ||
      liveSandbox.sessionId !== currentSession?.id
    ) {
      return null;
    }
    const rawCandidate = liveSandbox.previewUrl || liveSandbox.proxyPreviewUrl;
    if (!rawCandidate) {
      return null;
    }
    const isLoopbackUrl = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(
      rawCandidate,
    );
    const pageIsLocalhost =
      typeof window !== 'undefined' &&
      /^(?:127\.0\.0\.1|localhost|\[::1\])$/i.test(window.location.hostname);
    // 公网或 HTTPS 页面严禁将 iframe 指向 127.0.0.1，强制回退到同源反向代理路径 proxyPreviewUrl
    const resolvedBase =
      isLoopbackUrl && !pageIsLocalhost && liveSandbox.proxyPreviewUrl
        ? liveSandbox.proxyPreviewUrl
        : rawCandidate;
    const base = resolvedBase.replace(/\/+$/, '');
    return `${base}/`;
  }, [shouldUseLiveSandbox, isGenerating, preferLiveSandbox, designMode, unsavedFileCount, liveSandbox, currentSession?.id]);

  const liveProxyToken = useMemo(() => {
    const candidate = liveSandbox?.proxyPreviewUrl || liveSandbox?.previewUrl || '';
    const match = /\/preview\/[^/]+\/([0-9a-f]+)\//i.exec(candidate);
    return match?.[1] ?? '';
  }, [liveSandbox?.proxyPreviewUrl, liveSandbox?.previewUrl]);

  liveTokenRef.current = activeLivePreviewUrl ? liveProxyToken : '';
  activeLiveUrlRef.current = activeLivePreviewUrl;

  useEffect(() => {
    if (activeLivePreviewUrl && previewStatus !== 'ready') {
      setPreviewStatus('ready');
    }
  }, [activeLivePreviewUrl, previewStatus, setPreviewStatus]);

  const postToSandbox = useCallback((type: string, payload: Record<string, unknown>) => {
    const iframeWindow = iframeRef.current?.contentWindow;
    const token =
      activeLiveUrlRef.current && liveTokenRef.current
        ? liveTokenRef.current
        : activeTokenRef.current;
    if (!iframeWindow || !token) return;
    // 无 allow-same-origin 的 srcdoc iframe 源为 null，统一用 '*' 投递并在沙箱内严校 source 与 renderToken
    iframeWindow.postMessage(
      {
        source: 'snapbuild-host',
        renderToken: token,
        type,
        payload,
      },
      '*',
    );
  }, []);

  // 全局快捷键：Alt+I 切换视觉点选，Esc 优先退出点选/设计直调再退出全屏
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inspectMode || designMode) {
          e.preventDefault();
          if (inspectMode) setInspectMode(false);
          if (designMode) setDesignMode(false);
          return;
        }
        if (isFullscreenPreview) {
          setFullscreenPreview(false);
        }
        return;
      }

      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.key === 'i' || e.key === 'I' || e.code === 'KeyI')
      ) {
        if (
          rightTab === 'preview' &&
          !isFullscreenPreview &&
          previewStatus === 'ready' &&
          !isGenerating &&
          Boolean(viewingVersionId)
        ) {
          e.preventDefault();
          toggleInspectMode();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    designMode,
    inspectMode,
    isFullscreenPreview,
    isGenerating,
    previewStatus,
    rightTab,
    setDesignMode,
    setFullscreenPreview,
    setInspectMode,
    toggleInspectMode,
    viewingVersionId,
  ]);

  // 切走预览 Tab、进入生成/全屏或切换版本时自动退出点选与设计直调模式
  useEffect(() => {
    if (
      (inspectMode || designMode) &&
      (isGenerating || isFullscreenPreview || rightTab !== 'preview' || previewStatus !== 'ready')
    ) {
      if (inspectMode) setInspectMode(false);
      if (designMode) setDesignMode(false);
    }
  }, [
    designMode,
    inspectMode,
    isFullscreenPreview,
    isGenerating,
    previewStatus,
    rightTab,
    setDesignMode,
    setInspectMode,
  ]);

  useEffect(() => {
    setActiveRuntimeProxyUrl(null);
    onRuntimeStatusChange?.('stopped');
  }, [currentSession?.id, onRuntimeStatusChange]);

  useEffect(() => {
    if (inspectMode) {
      setInspectMode(false);
    }
    if (designMode) {
      setDesignMode(false);
    }
    setSelectedDesignEl(null);
    syncedLiveDraftVersionRef.current = null;
    lastSyncedDraftSigRef.current = '';
    issuedLiveDraftKeyRef.current = null;
    // 仅在切换查看版本时重置点选与设计选中态
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewingVersionId]);

  useEffect(() => {
    return () => {
      if (clearLiveOverrideTimerRef.current !== null) {
        window.clearTimeout(clearLiveOverrideTimerRef.current);
      }
    };
  }, []);

  // Vite 实时模式下：将未保存草稿（设计直调 / Theme Studio / 代码编辑）增量落盘触发毫秒级 Vite HMR；
  // 放弃草稿时自动恢复基准版本磁盘文件，并清理临时内联预览样式让 HMR 后的真实样式生效。
  // 每次同步发送当前剩余草稿的完整集合，服务端据此把已消失的草稿路径恢复为基准状态。
  useEffect(() => {
    if (typeof liveSandbox?.workspaceEpoch === 'number') {
      liveDraftEpochRef.current = liveSandbox.workspaceEpoch;
    }

    if (
      !activeLivePreviewUrl ||
      liveSandboxStarting ||
      !currentSession?.id ||
      !viewingVersion?.id ||
      isGenerating
    ) {
      if (!activeLivePreviewUrl) {
        lastSyncedDraftSigRef.current = '';
      }
      return;
    }

    const sessionId = currentSession.id;
    const versionId = viewingVersion.id;
    const draftKey = `${sessionId}|${versionId}`;

    const scheduleClearInlineOverrides = () => {
      if (clearLiveOverrideTimerRef.current !== null) {
        window.clearTimeout(clearLiveOverrideTimerRef.current);
      }
      clearLiveOverrideTimerRef.current = window.setTimeout(() => {
        clearLiveOverrideTimerRef.current = null;
        postToSandbox('design_clear_inline_style', {});
        postToSandbox('design_clear_theme_tokens', {});
      }, 180);
    };

    if (unsavedFileCount === 0) {
      if (issuedLiveDraftKeyRef.current === draftKey) {
        issuedLiveDraftKeyRef.current = null;
        syncedLiveDraftVersionRef.current = null;
        lastSyncedDraftSigRef.current = '';
        const epoch = liveDraftEpochRef.current;
        void api
          .syncWorkspaceSandboxDrafts(sessionId, {
            versionId,
            restoreBaseVersion: true,
            ...(typeof epoch === 'number' ? { workspaceEpoch: epoch } : {}),
          })
          .then((res) => {
            if (typeof res.workspaceEpoch === 'number') {
              liveDraftEpochRef.current = res.workspaceEpoch;
            }
            if (res.skipped) {
              // 工作区已被版本快照整体重写，磁盘已是新的基准状态，无需再用旧恢复覆盖。
              return;
            }
            scheduleClearInlineOverrides();
          })
          .catch(() => {
            // 恢复失败时保留“已发出同步”标记，后续草稿状态变化时仍会再次恢复。
            issuedLiveDraftKeyRef.current = draftKey;
          });
      }
      return;
    }

    const sortedPaths = Object.keys(draftFiles).sort();
    const sortedDeleted = [...draftDeletedPaths].sort();
    const sig = `${versionId}|${sandboxRestartKey}|${JSON.stringify(sortedDeleted)}|${sortedPaths.map((p) => `${p}:${draftFiles[p]}`).join('\u0000')}`;
    if (sig === lastSyncedDraftSigRef.current) {
      return;
    }

    let cancelled = false;
    const timerId = window.setTimeout(() => {
      if (cancelled) return;
      issuedLiveDraftKeyRef.current = draftKey;
      const epoch = liveDraftEpochRef.current;
      void api
        .syncWorkspaceSandboxDrafts(sessionId, {
          versionId,
          files: draftFiles,
          deletedPaths: draftDeletedPaths,
          ...(typeof epoch === 'number' ? { workspaceEpoch: epoch } : {}),
        })
        .then((res) => {
          if (typeof res.workspaceEpoch === 'number' && !res.skipped) {
            liveDraftEpochRef.current = res.workspaceEpoch;
          }
          if (cancelled) return;
          if (res.skipped) {
            // 过期写入被丢弃：不记为已同步，等待工作区代数更新后重新同步当前草稿。
            return;
          }
          syncedLiveDraftVersionRef.current = versionId;
          lastSyncedDraftSigRef.current = sig;
          scheduleClearInlineOverrides();
        })
        .catch(() => {
          // 同步失败不记为已同步，下一次草稿变更会自动重试
        });
    }, LIVE_DRAFT_SYNC_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [
    activeLivePreviewUrl,
    currentSession?.id,
    draftDeletedPaths,
    draftFiles,
    isGenerating,
    liveSandbox?.workspaceEpoch,
    liveSandboxStarting,
    postToSandbox,
    sandboxRestartKey,
    unsavedFileCount,
    viewingVersion?.id,
  ]);

  useEffect(() => {
    if (!designMode) {
      setSelectedDesignEl(null);
    }
  }, [designMode]);

  // 同步宿主点选状态到沙箱 iframe（同时监听 sandboxReadySeq 与 activeLivePreviewUrl，杜绝切屏/热加载竞态丢消息）
  useEffect(() => {
    if (previewStatus !== 'ready') return;
    const enabled = inspectMode && !isGenerating && !isFullscreenPreview && rightTab === 'preview';
    postToSandbox('toggle_inspect', { enabled });
  }, [
    activeLivePreviewUrl,
    inspectMode,
    isFullscreenPreview,
    isGenerating,
    iframeKey,
    postToSandbox,
    previewStatus,
    rightTab,
    sandboxReadySeq,
  ]);

  // 同步宿主 Design Mode 状态到沙箱 iframe
  useEffect(() => {
    if (previewStatus !== 'ready') return;
    const enabled = designMode && !isGenerating && !isFullscreenPreview && rightTab === 'preview';
    postToSandbox('toggle_design_mode', { enabled });
  }, [
    activeLivePreviewUrl,
    designMode,
    isFullscreenPreview,
    isGenerating,
    iframeKey,
    postToSandbox,
    previewStatus,
    rightTab,
    sandboxReadySeq,
  ]);

  // 同步悬浮锚点高亮指令到沙箱 iframe
  useEffect(() => {
    if (previewStatus !== 'ready') return;
    if (hoveredInspectAnchor) {
      postToSandbox('highlight_anchor', {
        sourceLoc: hoveredInspectAnchor.sourceLoc ?? null,
        selectorHint: hoveredInspectAnchor.selectorHint ?? null,
      });
    } else {
      postToSandbox('highlight_anchor', {});
    }
  }, [activeLivePreviewUrl, hoveredInspectAnchor, iframeKey, postToSandbox, previewStatus, sandboxReadySeq]);

  // 严格校验 event.source 与当前 renderToken 后接收沙箱消息
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) return;
      const data = event.data as
        | {
            source?: string;
            renderToken?: string;
            type?:
              | 'ready'
              | 'nav_state'
              | 'runtime_error'
              | 'console'
              | 'visual_health'
              | 'inspect_select'
              | 'inspect_escape'
              | 'inspect_toggle_shortcut'
              | 'design_select'
              | 'design_inline_text_commit';
            payload?: Record<string, unknown>;
          }
        | null
        | undefined;

      if (!data || data.source !== 'snapbuild-sandbox') return;
      const expectedToken =
        activeLiveUrlRef.current && liveTokenRef.current
          ? liveTokenRef.current
          : activeTokenRef.current;
      if (!data.renderToken || data.renderToken !== expectedToken) return;

      if (data.type === 'ready') {
        setPreviewStatus('ready');
        setSandboxReadySeq((n) => n + 1);
        return;
      }

      if (data.type === 'nav_state') {
        const p = data.payload ?? {};
        const currentPath =
          typeof p.currentPath === 'string' && p.currentPath.trim()
            ? p.currentPath.trim()
            : '/';
        const nextIndex = typeof p.index === 'number' && p.index >= 0 ? p.index : 0;
        const nextLength = typeof p.length === 'number' && p.length >= 1 ? p.length : 1;
        setNavState({
          canGoBack: Boolean(p.canGoBack),
          canGoForward: Boolean(p.canGoForward),
          currentPath,
          index: nextIndex,
          length: nextLength,
        });
        if (!addressFocusedRef.current) {
          setAddressInput(currentPath);
        }
        return;
      }

      if (data.type === 'visual_health') {
        const p = data.payload ?? {};
        const rawBroken = Array.isArray(p.brokenImages) ? p.brokenImages : [];
        const brokenImages: SandboxBrokenImageInfo[] = rawBroken
          .map((item) => {
            if (!item || typeof item !== 'object') return null;
            const rec = item as Record<string, unknown>;
            return {
              src: typeof rec.src === 'string' ? rec.src.slice(0, 140) : '',
              alt: typeof rec.alt === 'string' ? rec.alt.slice(0, 40) : '',
            };
          })
          .filter((item): item is SandboxBrokenImageInfo => Boolean(item && item.src));
        const loadedFontFamilies = Array.isArray(p.loadedFontFamilies)
          ? p.loadedFontFamilies.filter((f): f is string => typeof f === 'string').slice(0, 10)
          : [];
        const cspViolations = Array.isArray(p.cspViolations)
          ? p.cspViolations.filter((v): v is string => typeof v === 'string').slice(0, 5)
          : [];

        const report: SandboxVisualHealthReport = {
          rootHeight: typeof p.rootHeight === 'number' ? p.rootHeight : 0,
          isEmptyRoot: Boolean(p.isEmptyRoot),
          horizontalOverflowPx:
            typeof p.horizontalOverflowPx === 'number' ? p.horizontalOverflowPx : 0,
          hasHorizontalOverflow: Boolean(p.hasHorizontalOverflow),
          brokenImages,
          loadedFontsCount: typeof p.loadedFontsCount === 'number' ? p.loadedFontsCount : 0,
          loadedFontFamilies,
          cspViolationCount: typeof p.cspViolationCount === 'number' ? p.cspViolationCount : 0,
          cspViolations,
          largeEmojiNodesCount:
            typeof p.largeEmojiNodesCount === 'number' ? p.largeEmojiNodesCount : 0,
          viewportWidth: typeof p.viewportWidth === 'number' ? p.viewportWidth : 0,
          viewportHeight: typeof p.viewportHeight === 'number' ? p.viewportHeight : 0,
          timestamp: typeof p.timestamp === 'number' ? p.timestamp : Date.now(),
        };
        setVisualHealth(report);

        const issues: string[] = [];
        if (report.isEmptyRoot) {
          issues.push('页面根节点 #root 渲染高度为 0（疑似白屏）');
        }
        if (report.hasHorizontalOverflow) {
          issues.push(`页面存在水平溢出 (+${report.horizontalOverflowPx}px)`);
        }
        if (report.brokenImages.length > 0) {
          issues.push(
            `${report.brokenImages.length} 张图片加载失败（${report.brokenImages[0].src}）`,
          );
        }
        if (report.cspViolationCount > 0) {
          issues.push(
            `拦截 ${report.cspViolationCount} 次 CSP 外链请求（${report.cspViolations[0] || 'policy'}）`,
          );
        }
        if (report.largeEmojiNodesCount > 0) {
          issues.push(
            `检测到 ${report.largeEmojiNodesCount} 处大号 Emoji（>=28px），建议替换为 Lucide 图标或精致 SVG`,
          );
        }
        if (issues.length > 0) {
          appendConsoleLog({
            level: 'warn',
            args: [`[视觉健康巡检] ${issues.join('；')}`],
            timestamp: report.timestamp,
          });
        }

        // 前端零成本视觉硬伤受控自愈（作为无头 Render Critic 未部署时的实时兜底，同一版本最多触发 1 次且不级联）
        const severeVisualIssues: string[] = [];
        if (report.isEmptyRoot) {
          severeVisualIssues.push('页面根节点 #root 高度为 0（渲染白屏）');
        }
        if (report.brokenImages.length > 0) {
          severeVisualIssues.push(
            `存在 ${report.brokenImages.length} 张破损图片（${report.brokenImages[0].src}）`,
          );
        }
        if (report.horizontalOverflowPx > 24) {
          severeVisualIssues.push(
            `页面存在明显横向溢出 (+${report.horizontalOverflowPx}px，视口宽 ${report.viewportWidth}px)`,
          );
        }

        if (severeVisualIssues.length > 0) {
          const state = useWorkspaceStore.getState();
          const currentVer = state.versions.find((v) => v.id === state.viewingVersionId);
          const now = Date.now();
          const hasUnsavedDraft =
            unsavedFileCountRef.current > 0 ||
            Object.keys(state.draftFiles).length > 0 ||
            state.draftDeletedPaths.length > 0;
          const isLatestAiVersion = Boolean(
            currentVer &&
              state.activeVersionId &&
              currentVer.id === state.activeVersionId &&
              currentVer.source === 'ai',
          );
          const receivedAt = currentVer
            ? state.freshAiVersionAtById[currentVer.id]
            : undefined;
          const isWithinFreshVersionWindow =
            typeof receivedAt === 'number' &&
            now - receivedAt >= 0 &&
            now - receivedAt <= AUTO_HEAL_VERSION_FRESH_MS;
          const parentAlreadyAutoHealed = Boolean(
            currentVer?.parentVersionId && state.autoHealedVersionIds[currentVer.parentVersionId],
          );

          if (
            currentVer &&
            isLatestAiVersion &&
            !hasUnsavedDraft &&
            isWithinFreshVersionWindow &&
            state.autoHealEnabled &&
            !state.isGenerating &&
            !state.autoHealedVersionIds[currentVer.id] &&
            !parentAlreadyAutoHealed &&
            !autoHealDispatchedRef.current.has(currentVer.id)
          ) {
            autoHealDispatchedRef.current.add(currentVer.id);
            state.markVersionAutoHealed(currentVer.id);
            const visualMsg = `首渲视觉巡检发现严重问题：${severeVisualIssues.join('；')}。请精准定位修复（确保根容器可见、图片路径有效或改用 /placeholder.svg、消除横向溢出）。`;
            toast.info('检测到首渲视觉硬伤，正在自动交由 AI 修复…', severeVisualIssues[0]);
            void state.fixPreviewError({
              message: visualMsg,
              autoHeal: true,
            });
          }
        }
        return;
      }

      if (data.type === 'console') {
        const level = data.payload?.level;
        const rawArgs = data.payload?.args;
        const timestamp =
          typeof data.payload?.timestamp === 'number' ? data.payload.timestamp : undefined;
        if (
          (level === 'log' || level === 'warn' || level === 'error') &&
          Array.isArray(rawArgs)
        ) {
          appendConsoleLog({
            level,
            args: rawArgs.map((item) => String(item)),
            ...(timestamp !== undefined ? { timestamp } : {}),
          });
        }
        return;
      }

      if (data.type === 'inspect_select') {
        const p = data.payload ?? {};
        const tagName =
          typeof p.tagName === 'string' && p.tagName.trim() ? p.tagName.trim() : 'element';
        const sourceLoc =
          typeof p.sourceLoc === 'string' && p.sourceLoc.trim() ? p.sourceLoc.trim() : null;
        const textPreview =
          typeof p.textPreview === 'string' && p.textPreview.trim()
            ? p.textPreview.trim()
            : undefined;
        const selectorHint =
          typeof p.selectorHint === 'string' && p.selectorHint.trim()
            ? p.selectorHint.trim()
            : undefined;
        const classPreview =
          typeof p.classPreview === 'string' && p.classPreview.trim()
            ? p.classPreview.trim()
            : undefined;
        const shiftKey = Boolean(p.shiftKey);

        const anchor: VisualInspectAnchor = {
          id: createRenderToken(),
          tagName,
          sourceLoc,
          ...(textPreview ? { textPreview } : {}),
          ...(selectorHint ? { selectorHint } : {}),
          ...(classPreview ? { classPreview } : {}),
        };
        addInspectAnchor(anchor);

        if (!shiftKey) {
          setInspectMode(false);
          requestFocusComposer();
        }
        return;
      }

      if (data.type === 'inspect_escape') {
        setInspectMode(false);
        setDesignMode(false);
        setSelectedDesignEl(null);
        return;
      }

      if (data.type === 'design_select') {
        const p = data.payload ?? {};
        const cs = (p.computedStyles && typeof p.computedStyles === 'object'
          ? p.computedStyles
          : {}) as SelectedDesignElement['computedStyles'];
        setSelectedDesignEl({
          tagName: typeof p.tagName === 'string' && p.tagName ? p.tagName : 'div',
          sourceLoc: typeof p.sourceLoc === 'string' && p.sourceLoc.trim() ? p.sourceLoc.trim() : null,
          selectorHint: typeof p.selectorHint === 'string' ? p.selectorHint : '',
          className: typeof p.className === 'string' ? p.className : '',
          directText: typeof p.directText === 'string' ? p.directText : '',
          isDirectTextEditable: Boolean(p.isDirectTextEditable),
          computedStyles: cs,
        });
        return;
      }

      if (data.type === 'design_inline_text_commit') {
        const p = data.payload ?? {};
        const sourceLocStr = typeof p.sourceLoc === 'string' ? p.sourceLoc : null;
        const newText = typeof p.newText === 'string' ? p.newText : '';
        const tagName = typeof p.tagName === 'string' ? p.tagName : undefined;
        const parsed = parseSourceLoc(sourceLocStr);
        if (!parsed) {
          toast.warning('该元素缺少源码行号定位，请使用「AI 改码」修改');
          return;
        }
        const st = useWorkspaceStore.getState();
        const verFiles = st.viewingVersionId ? st.versionFilesCache[st.viewingVersionId] : undefined;
        const matched =
          st.draftFiles[parsed.filePath] ??
          verFiles?.find((f) => f.path === parsed.filePath || f.path.endsWith(`/${parsed.filePath}`))?.content;
        const targetFilePath =
          st.draftFiles[parsed.filePath] !== undefined
            ? parsed.filePath
            : verFiles?.find((f) => f.path === parsed.filePath || f.path.endsWith(`/${parsed.filePath}`))?.path;
        if (!targetFilePath || typeof matched !== 'string') {
          toast.warning(`未找到对应源码文件：${parsed.filePath}`);
          return;
        }
        const writeRes = updateElementDirectTextInSource(matched, parsed, newText, {
          tagNameHint: tagName,
        });
        if (!writeRes.ok) {
          toast.warning('原地文本写回受限', writeRes.reason);
          return;
        }
        st.setDraftFile(targetFilePath, writeRes.content);
        toast.success('文案已原地写回草稿源码');
        return;
      }

      if (data.type === 'inspect_toggle_shortcut') {
        const st = useWorkspaceStore.getState();
        if (
          st.rightTab === 'preview' &&
          !st.isFullscreenPreview &&
          st.previewStatus === 'ready' &&
          !st.isGenerating &&
          Boolean(st.viewingVersionId)
        ) {
          st.toggleInspectMode();
        }
        return;
      }

      if (data.type === 'runtime_error') {
        const message =
          typeof data.payload?.message === 'string' && data.payload.message.trim()
            ? data.payload.message
            : '页面运行过程中出现异常';
        const stack =
          typeof data.payload?.stack === 'string' && data.payload.stack.trim()
            ? data.payload.stack
            : undefined;

        setPreviewStatus('error');
        setPreviewError({
          phase: 'runtime',
          message,
          stack,
          versionId: viewingVersionId,
        });

        // 首渲 3 秒内崩溃 1 次受控自愈（仅针对最新 AI 生成、非草稿、非历史只读、30 秒内产出的版本，且不级联二次自愈）
        const state = useWorkspaceStore.getState();
        const currentVer = state.versions.find((v) => v.id === state.viewingVersionId);
        const renderMeta = renderStartedAtRef.current;
        const now = Date.now();
        const hasUnsavedDraft =
          unsavedFileCountRef.current > 0 ||
          Object.keys(state.draftFiles).length > 0 ||
          state.draftDeletedPaths.length > 0;
        const isLatestAiVersion = Boolean(
          currentVer &&
            state.activeVersionId &&
            currentVer.id === state.activeVersionId &&
            currentVer.source === 'ai',
        );
        const receivedAt = currentVer
          ? useWorkspaceStore.getState().freshAiVersionAtById[currentVer.id]
          : undefined;
        const isWithinFreshVersionWindow =
          typeof receivedAt === 'number' &&
          now - receivedAt >= 0 &&
          now - receivedAt <= AUTO_HEAL_VERSION_FRESH_MS;
        const isWithinFirstRenderWindow = Boolean(
          currentVer &&
            renderMeta &&
            renderMeta.versionId === currentVer.id &&
            renderMeta.token === data.renderToken &&
            now - renderMeta.startedAt >= 0 &&
            now - renderMeta.startedAt <= AUTO_HEAL_RENDER_WINDOW_MS,
        );
        const parentAlreadyAutoHealed = Boolean(
          currentVer?.parentVersionId && state.autoHealedVersionIds[currentVer.parentVersionId],
        );

        if (
          currentVer &&
          isLatestAiVersion &&
          !hasUnsavedDraft &&
          isWithinFreshVersionWindow &&
          isWithinFirstRenderWindow &&
          state.autoHealEnabled &&
          !state.isGenerating &&
          !state.autoHealedVersionIds[currentVer.id] &&
          !parentAlreadyAutoHealed &&
          !autoHealDispatchedRef.current.has(currentVer.id)
        ) {
          autoHealDispatchedRef.current.add(currentVer.id);
          state.markVersionAutoHealed(currentVer.id);
          const recentLines = state.consoleLogs
            .slice(-15)
            .map((entry) => `[${entry.level.toUpperCase()}] ${entry.args.join(' ')}`);
          toast.info('检测到首渲运行时崩溃，正在自动交由 AI 修复…', message.slice(0, 120));
          void state.fixPreviewError({
            message,
            ...(stack ? { stack } : {}),
            ...(recentLines.length > 0 ? { consoleLogs: recentLines } : {}),
            autoHeal: true,
          });
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    addInspectAnchor,
    appendConsoleLog,
    requestFocusComposer,
    setInspectMode,
    setDesignMode,
    setPreviewError,
    setPreviewStatus,
    setVisualHealth,
    viewingVersionId,
  ]);

  // 当查看版本、草稿文件、重启计数或主题变化时编译新沙箱 srcdoc（草稿改动 400ms 防抖，版本切换立即编译）
  useEffect(() => {
    if (!currentSession || !viewingVersionId) {
      setSrcdoc('');
      setPreviewStatus('idle');
      setVisualHealth(null);
      renderStartedAtRef.current = null;
      return;
    }

    if (!viewingVersion || !viewingFiles) {
      return;
    }

    // 处于 Vite 实时沙箱模式（且未报错降级）时跳过后台离线编译，避免双轨重复编译消耗 CPU 与内存
    if (shouldUseLiveSandbox && (!liveSandbox || liveSandbox.status !== 'error')) {
      return;
    }

    if (effectiveFiles.length === 0) {
      setSrcdoc('');
      setPreviewStatus('error');
      setPreviewError({
        phase: 'compile',
        message: '当前草稿已移除全部前端文件，请恢复或新增入口文件后预览',
        versionId: viewingVersion.id,
      });
      renderStartedAtRef.current = null;
      return;
    }

    const immediateKey = `${currentSession.id}|${viewingVersionId}|${sandboxRestartKey}|${theme}|${enableSandboxCjkFonts ? 1 : 0}|${activeRuntimeProxyUrl ?? ''}|${viewingFiles.length}`;
    const shouldDebounce =
      unsavedFileCount > 0 && immediateKey === prevImmediateCompileKeyRef.current;
    prevImmediateCompileKeyRef.current = immediateKey;

    let cancelled = false;
    let timerId: number | null = null;

    const runCompile = () => {
      if (cancelled) return;
      const nextToken = createRenderToken();
      activeTokenRef.current = nextToken;
      renderStartedAtRef.current = null;
      clearConsoleLogs();
      setVisualHealth(null);
      setNavState({
        canGoBack: false,
        canGoForward: false,
        currentPath: '/',
        index: 0,
        length: 1,
      });
      setAddressInput('/');
      if (!activeLiveUrlRef.current) {
        setPreviewStatus('compiling');
      }
      setPreviewError(null);

      void compileSandboxHtml({
        frontendStack: viewingVersion.frontendStack,
        backendStack: viewingVersion.backendStack,
        entryFile: viewingVersion.entryFile,
        files: effectiveFiles,
        renderToken: nextToken,
        theme,
        enableInspect: true,
        enableTelemetry: true,
        enableCjkFonts: enableSandboxCjkFonts,
        runtimeProxyBaseUrl:
          viewingVersion.backendStack !== 'none' ? activeRuntimeProxyUrl : null,
      })
        .then((result) => {
          if (cancelled) return;
          if (unsavedFileCount === 0 && !isViewingHistory && viewingVersion.source === 'ai') {
            renderStartedAtRef.current = {
              versionId: viewingVersion.id,
              token: nextToken,
              startedAt: Date.now(),
            };
          } else {
            renderStartedAtRef.current = null;
          }
          setSrcdoc(result.srcdoc);
          setIframeKey((k) => k + 1);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          renderStartedAtRef.current = null;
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
    };

    if (shouldDebounce) {
      timerId = window.setTimeout(runCompile, DRAFT_DEBOUNCE_MS);
    } else {
      runCompile();
    }

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [
    activeRuntimeProxyUrl,
    clearConsoleLogs,
    currentSession?.id,
    effectiveFiles,
    enableSandboxCjkFonts,
    isViewingHistory,
    liveSandbox?.status,
    sandboxRestartKey,
    shouldUseLiveSandbox,
    setPreviewError,
    setPreviewStatus,
    setVisualHealth,
    theme,
    unsavedFileCount,
    viewingFiles,
    viewingVersion,
    viewingVersionId,
  ]);

  const handleJumpToCode = (fileHint?: string) => {
    if (fileHint && effectiveFiles.length > 0) {
      const normalizedHint = fileHint.replace(/^\.\/+/, '');
      const matched = effectiveFiles.find(
        (f) => f.path === normalizedHint || f.path.endsWith(`/${normalizedHint}`),
      );
      if (matched) {
        setSelectedFilePath(matched.path);
      }
    }
    setRightTab('code');
  };

  const resolveEffectiveFileByLoc = useCallback(
    (rawPath: string): { path: string; content: string } | null => {
      const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
      const hit = effectiveFiles.find(
        (f) => f.path === normalized || f.path.endsWith(`/${normalized}`),
      );
      return hit ?? null;
    },
    [effectiveFiles],
  );

  const handlePreviewLiveStyle = useCallback(
    (styles: Record<string, string>, directText?: string) => {
      postToSandbox('design_live_style', {
        sourceLoc: selectedDesignEl?.sourceLoc ?? null,
        styles,
        ...(directText !== undefined ? { directText } : {}),
      });
    },
    [postToSandbox, selectedDesignEl?.sourceLoc],
  );

  const handleApplyDesignClasses = useCallback(
    (classes: string[]) => {
      if (!selectedDesignEl) return;
      const parsed = parseSourceLoc(selectedDesignEl.sourceLoc);
      if (!parsed) {
        toast.warning('当前元素缺少源码位置信息，请点击「AI 改码」处理');
        return;
      }
      const target = resolveEffectiveFileByLoc(parsed.filePath);
      if (!target) {
        toast.warning(`未找到源码文件：${parsed.filePath}`);
        return;
      }
      const res = updateElementClassNameInSource(target.content, parsed, classes, {
        tagNameHint: selectedDesignEl.tagName,
        isHtmlFile:
          target.path.toLowerCase().endsWith('.html') ||
          target.path.toLowerCase().endsWith('.vue'),
      });
      if (!res.ok) {
        toast.warning('样式写回受限', res.reason);
        return;
      }
      setDraftFile(target.path, res.content);
    },
    [resolveEffectiveFileByLoc, selectedDesignEl, setDraftFile],
  );

  const handleCommitDesignText = useCallback(
    (newText: string) => {
      if (!selectedDesignEl) return;
      const parsed = parseSourceLoc(selectedDesignEl.sourceLoc);
      if (!parsed) {
        toast.warning('当前元素缺少源码位置信息，请点击「AI 改码」处理');
        return;
      }
      const target = resolveEffectiveFileByLoc(parsed.filePath);
      if (!target) {
        toast.warning(`未找到源码文件：${parsed.filePath}`);
        return;
      }
      const res = updateElementDirectTextInSource(target.content, parsed, newText, {
        tagNameHint: selectedDesignEl.tagName,
      });
      if (!res.ok) {
        toast.warning('文案写回受限', res.reason);
        return;
      }
      setDraftFile(target.path, res.content);
      toast.success('文案已写回草稿源码');
    },
    [resolveEffectiveFileByLoc, selectedDesignEl, setDraftFile],
  );

  const handleConvertDesignToAiAnchor = useCallback(
    (el: SelectedDesignElement) => {
      addInspectAnchor({
        id: createRenderToken(),
        tagName: el.tagName,
        sourceLoc: el.sourceLoc,
        textPreview: el.directText.slice(0, 60) || undefined,
        selectorHint: el.selectorHint || undefined,
        classPreview: el.className.slice(0, 80) || undefined,
      });
      setDesignMode(false);
      requestFocusComposer();
    },
    [addInspectAnchor, requestFocusComposer, setDesignMode],
  );

  const handlePreviewThemeTokens = useCallback(
    (tokens: Record<string, string>) => {
      postToSandbox('design_live_theme_tokens', { tokens });
    },
    [postToSandbox],
  );

  const handleCommitThemeTokens = useCallback(
    (selector: ':root' | '.dark', tokens: Record<string, string>) => {
      const hasFrontendPrefix = effectiveFiles.some((f) => f.path.startsWith('frontend/'));
      const prefix = hasFrontendPrefix ? 'frontend/' : '';
      const existingCss =
        effectiveFiles.find((f) => f.path === `${prefix}src/index.css`) ??
        effectiveFiles.find((f) => f.path === `${prefix}src/styles.css`) ??
        effectiveFiles.find((f) => f.path.endsWith('.css'));

      const targetPath = existingCss ? existingCss.path : `${prefix}src/index.css`;
      const baseContent = existingCss
        ? existingCss.content
        : '@import "tailwindcss";\n@custom-variant dark (&:where(.dark, .dark *));\n';

      const updatedCss = updateCssThemeTokensInSource(baseContent, selector, tokens);
      setDraftFile(targetPath, updatedCss);
    },
    [effectiveFiles, setDraftFile],
  );

  const handleNavBack = useCallback(() => {
    if (!navState.canGoBack || previewStatus !== 'ready') return;
    postToSandbox('nav_back', {});
  }, [navState.canGoBack, postToSandbox, previewStatus]);

  const handleNavForward = useCallback(() => {
    if (!navState.canGoForward || previewStatus !== 'ready') return;
    postToSandbox('nav_forward', {});
  }, [navState.canGoForward, postToSandbox, previewStatus]);

  const handleNavHome = useCallback(() => {
    if (previewStatus !== 'ready') return;
    if (activeLivePreviewUrl) {
      setAddressInput('/');
      postToSandbox('nav_go', { path: '/' });
      return;
    }
    postToSandbox('nav_go', { path: '/' });
  }, [activeLivePreviewUrl, postToSandbox, previewStatus]);

  const handleNavAddressSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const target = addressInput.trim() || '/';
      if (previewStatus !== 'ready') return;
      if (activeLivePreviewUrl) {
        postToSandbox('nav_go', { path: target });
        return;
      }
      postToSandbox('nav_go', { path: target });
    },
    [activeLivePreviewUrl, addressInput, postToSandbox, previewStatus],
  );

  const handleDiscardDrafts = useCallback(() => {
    discardDraftFiles();
    postToSandbox('design_clear_inline_style', {});
    postToSandbox('design_clear_theme_tokens', {});
  }, [discardDraftFiles, postToSandbox]);

  const handleCommitDraft = async () => {
    if (committingDraft || isGenerating) return;
    setCommittingDraft(true);
    try {
      await commitDraftFiles();
    } finally {
      setCommittingDraft(false);
    }
  };

  const showEmptyPlaceholder = !srcdoc && !activeLivePreviewUrl && !previewError;
  // 首版生成、或用户主动切直播、或多轮修改进入流式写码阶段时直接呈现右侧实时编写直播
  const showLiveStage =
    isGenerating &&
    ((!srcdoc && !activeLivePreviewUrl) ||
      liveBuildOverlayMode === 'live' ||
      (liveBuildOverlayMode === 'auto' && hasStreamingFiles));

  const stageContent = (
    <div
      className={cn(
        'relative flex h-full w-full flex-1 flex-col overflow-hidden stage-dot-grid',
        isFullscreenPreview && 'fixed inset-0 z-50',
      )}
    >
      {showLiveStage ? (
        <div className="relative z-20 flex h-full w-full">
          <Suspense
            fallback={
              <div className="flex h-full w-full items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
                <span>正在载入实时写码视图…</span>
              </div>
            }
          >
            <LiveGenerationStage
              hasPreviousPreview={Boolean(srcdoc || activeLivePreviewUrl)}
              previewToggleLabel={activeLivePreviewUrl ? '看实时预览' : '看上一版预览'}
              onShowPreviousPreview={() => setLiveBuildOverlayMode('preview')}
            />
          </Suspense>
          {isResizingPane && (
            <div className="absolute inset-0 z-30 cursor-col-resize bg-transparent" />
          )}
        </div>
      ) : (
        <>
          {/* 浏览器风格导航栏：上一步 / 下一步 / 刷新 / 路径地址栏（全屏与普通预览均可用） */}
          {viewingVersion && !showEmptyPlaceholder && (
            <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 select-none">
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  disabled={!navState.canGoBack || previewStatus !== 'ready'}
                  onClick={handleNavBack}
                  title="上一步（预览后退）"
                  aria-label="上一步（预览后退）"
                  className="flex h-6.5 w-6.5 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!navState.canGoForward || previewStatus !== 'ready'}
                  onClick={handleNavForward}
                  title="下一步（预览前进）"
                  aria-label="下一步（预览前进）"
                  className="flex h-6.5 w-6.5 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!viewingVersionId}
                  onClick={restartSandbox}
                  title="刷新预览（重新编译沙箱）"
                  aria-label="刷新预览"
                  className="flex h-6.5 w-6.5 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <RotateCw
                    className={cn(
                      'h-3.5 w-3.5',
                      previewStatus === 'compiling' && 'animate-spin text-[var(--accent-focus)]',
                    )}
                  />
                </button>
              </div>

              <form
                onSubmit={handleNavAddressSubmit}
                className="flex h-6.5 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 focus-within:border-[var(--accent-focus)] transition-colors"
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    previewStatus === 'ready'
                      ? 'bg-emerald-500'
                      : previewStatus === 'error'
                        ? 'bg-[var(--status-danger)]'
                        : 'bg-amber-500 animate-pulse',
                  )}
                />
                <span className="hidden sm:inline shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                  preview
                </span>
                <input
                  type="text"
                  value={addressInput}
                  onChange={(e) => setAddressInput(e.target.value)}
                  onFocus={() => {
                    addressFocusedRef.current = true;
                  }}
                  onBlur={() => {
                    addressFocusedRef.current = false;
                    setAddressInput(navState.currentPath);
                  }}
                  aria-label="预览路由地址"
                  title="当前预览路径，可输入 #锚点 或 /路由 按回车跳转"
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                  placeholder="/"
                />
                {navState.currentPath !== '/' && previewStatus === 'ready' && (
                  <button
                    type="button"
                    onClick={handleNavHome}
                    title="回到首页 /"
                    aria-label="回到首页"
                    className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Home className="h-3 w-3" />
                  </button>
                )}
                {navState.length > 1 && (
                  <span
                    title={`预览浏览历史：第 ${navState.index + 1} 步 / 共 ${navState.length} 步`}
                    className="shrink-0 rounded bg-[var(--bg-subtle)] px-1 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-muted)]"
                  >
                    {navState.index + 1}/{navState.length}
                  </span>
                )}
              </form>

              {currentSession && viewingVersion && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPreferLiveSandbox((v) => !v)}
                    title={
                      activeLivePreviewUrl
                        ? `当前为真实 Vite 工作区沙箱（${liveSandbox?.providerKind ?? 'local'}），点击可切换离线快照`
                        : '点击切换至真实 Vite 工作区沙箱（支持实时 HMR、全栈代理与完整 npm 生态）'
                    }
                    className={cn(
                      'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-colors cursor-pointer',
                      activeLivePreviewUrl
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/15'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {liveSandboxStarting && preferLiveSandbox ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : (
                      <span
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          activeLivePreviewUrl ? 'bg-emerald-500' : 'bg-[var(--text-muted)]',
                        )}
                      />
                    )}
                    <span className="hidden md:inline">
                      {activeLivePreviewUrl ? 'Vite 实时' : '离线快照'}
                    </span>
                  </button>
                  {activeLivePreviewUrl && (
                    <a
                      href={activeLivePreviewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="在新标签页打开实时预览"
                      aria-label="在新标签页打开实时预览"
                      className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              )}

              {isFullscreenPreview && (
                <button
                  type="button"
                  onClick={() => setFullscreenPreview(false)}
                  className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <Minimize2 className="h-3 w-3" />
                  <span>退出全屏</span>
                </button>
              )}
            </div>
          )}

          {/* 未保存草稿琥珀色热预览横幅（与 HistoryReadonlyBanner 视觉一致） */}
          {unsavedFileCount > 0 && !isFullscreenPreview && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-[var(--status-warning-soft)] px-4 py-2 text-[12px]">
              <div className="flex items-center gap-2 text-[var(--text-primary)]">
                <PencilLine className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
                <span>
                  正在热预览未保存的本地草稿（
                  <strong className="font-mono tabular-nums font-semibold">
                    {unsavedFileCount}
                  </strong>{' '}
                  个文件已修改）
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={committingDraft || isGenerating}
                  onClick={handleDiscardDrafts}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Undo2 className="h-3 w-3" />
                  <span>放弃草稿</span>
                </button>

                <button
                  type="button"
                  disabled={committingDraft || isGenerating}
                  onClick={() => void handleCommitDraft()}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--action-primary-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {committingDraft ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Save className="h-3 w-3" />
                  )}
                  <span>保存为新版本</span>
                </button>
              </div>
            </div>
          )}

          {/* 主预览容器 + 右侧 Figma 级设计直调 / Theme Studio 侧栏 */}
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div
            className={cn(
              'relative flex min-h-0 flex-1 items-center justify-center overflow-auto',
              viewport === 'desktop' ? 'p-0' : 'p-0 sm:p-6',
            )}
          >
            {/* 全屏退出悬浮条（仅当无顶部浏览器导航栏时兜底展示） */}
            {isFullscreenPreview && (!viewingVersion || showEmptyPlaceholder) && (
              <div className="absolute right-4 top-3 z-40 flex items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/95 px-3 py-1.5 shadow-lg backdrop-blur">
                <span className="text-[11.5px] text-[var(--text-secondary)]">
                  全屏预览 · 按{' '}
                  <kbd className="rounded border border-[var(--border-default)] px-1 font-mono text-[10.5px]">
                    Esc
                  </kbd>{' '}
                  退出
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

            {/* 视觉点选激活提示胶囊（全屏时隐藏） */}
            {!isFullscreenPreview && inspectMode && previewStatus === 'ready' && !isGenerating && (
              <div className="absolute left-1/2 top-2.5 z-30 flex max-w-[calc(100%-1.5rem)] h-7 -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--accent-focus)]/40 bg-[var(--bg-surface)]/95 px-3 text-[11.5px] font-medium text-[var(--text-primary)] shadow-md backdrop-blur select-none">
                <Crosshair className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span className="truncate whitespace-nowrap sm:hidden">点选页面元素定位修改</span>
                <span className="hidden sm:inline whitespace-nowrap">
                  点击元素定位修改 · Shift 多选(最多3个) · Esc 退出
                </span>
                {inspectAnchors.length > 0 && (
                  <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-[var(--accent-focus)]">
                    {inspectAnchors.length}/3
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setInspectMode(false)}
                  aria-label="退出视觉点选"
                  className="flex h-4 w-4 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* 生成期间查看旧画布或实时 HMR 画布时，右上角提供一键切回实时写码直播 */}
            {isGenerating && (srcdoc || activeLivePreviewUrl) && <GeneratingOverlayPill />}

            {/* 编译或历史版本切换加载胶囊 */}
            {!isGenerating &&
              (previewStatus === 'compiling' || Boolean(loadingVersionId)) &&
              srcdoc &&
              !previewError && (
                <div className="pointer-events-none absolute right-4 top-3 z-30 flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)]/90 px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] shadow-sm backdrop-blur">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>{loadingVersionId ? '加载版本快照…' : '正在编译沙箱…'}</span>
                </div>
              )}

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
                  'relative overflow-hidden bg-white dark:bg-[#09090b] transition-all duration-200',
                  viewport === 'desktop' && 'h-full w-full',
                  viewport === 'tablet' &&
                    'h-full w-full sm:max-h-[1024px] sm:w-[768px] sm:max-w-full sm:rounded-xl sm:border sm:border-[var(--border-default)] sm:shadow-2xl',
                  viewport === 'mobile' &&
                    'h-full w-full sm:h-[844px] sm:max-h-full sm:w-[390px] sm:max-w-full sm:rounded-[28px] sm:border-[4px] sm:border-[var(--border-strong)] sm:shadow-2xl',
                )}
              >
                {activeLivePreviewUrl ? (
                  <iframe
                    key={`live-${iframeKey}-${activeLivePreviewUrl}`}
                    ref={iframeRef}
                    title="SnapBuild 真实工作区实时预览"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
                    src={activeLivePreviewUrl}
                    onLoad={() => {
                      setPreviewStatus('ready');
                      setSandboxReadySeq((n) => n + 1);
                    }}
                    className="h-full w-full border-0 bg-transparent"
                  />
                ) : (
                  <iframe
                    key={iframeKey}
                    ref={iframeRef}
                    title="SnapBuild 隔离沙箱预览"
                    sandbox="allow-scripts allow-forms allow-modals"
                    srcDoc={srcdoc}
                    className="h-full w-full border-0 bg-transparent"
                  />
                )}
              </div>
            )}

            {/* 拖拽双栏时覆盖透明遮罩，防止鼠标滑入 iframe 导致事件丢失卡顿 */}
            {isResizingPane && (
              <div className="absolute inset-0 z-30 cursor-col-resize bg-transparent" />
            )}

            {/* 编译或运行时错误诊断浮层 */}
            {previewError && (
              <PreviewErrorOverlay
                error={previewError}
                isGenerating={isGenerating}
                hasPreviousVersion={hasPreviousVersion}
                onFixWithAI={(overrideError) => void fixPreviewError(overrideError)}
                onRetryCompile={restartSandbox}
                onJumpToCode={handleJumpToCode}
                onRollbackPrevious={() => void rollbackToPreviousVersion()}
              />
            )}
          </div>

          {!isFullscreenPreview && designMode && previewStatus === 'ready' && !isGenerating && (
            <Suspense fallback={null}>
              <DesignInspectorPanel
                selected={selectedDesignEl}
                onClose={() => setDesignMode(false)}
                onOpenThemeStudio={() => setThemeStudioOpen(true)}
                onJumpToCode={handleJumpToCode}
                onConvertToAiAnchor={handleConvertDesignToAiAnchor}
                onPreviewLiveStyle={handlePreviewLiveStyle}
                onApplyTailwindClasses={handleApplyDesignClasses}
                onCommitDirectText={handleCommitDesignText}
              />
            </Suspense>
          )}

          {!isFullscreenPreview &&
            themeStudioOpen &&
            previewStatus === 'ready' &&
            !isGenerating && (
              <Suspense fallback={null}>
                <ThemeStudioPanel
                  currentTheme={theme}
                  onClose={() => setThemeStudioOpen(false)}
                  onPreviewThemeTokens={handlePreviewThemeTokens}
                  onCommitThemeTokens={handleCommitThemeTokens}
                />
              </Suspense>
            )}
          </div>

          {/* L2 真实全栈后端运行态抽屉（仅全栈版本展示） */}
          {!isFullscreenPreview &&
            currentSession &&
            viewingVersion &&
            viewingVersion.backendStack !== 'none' && (
              <Suspense fallback={null}>
                <FullstackRuntimeDrawer
                  sessionId={currentSession.id}
                  versionId={viewingVersion.id}
                  backendStack={viewingVersion.backendStack}
                  enabledBySite={enableFullstackRuntime}
                  open={isRuntimeDrawerOpen}
                  onOpenChange={setRuntimeDrawerOpen}
                  onRuntimeProxyChange={setActiveRuntimeProxyUrl}
                  onRuntimeStatusChange={onRuntimeStatusChange}
                />
              </Suspense>
            )}

          {/* 底部沙箱控制台、实时服务日志与交互终端抽屉（全屏预览时隐藏） */}
          {!isFullscreenPreview && (
            <SandboxConsoleDrawer
              sessionId={currentSession?.id ?? null}
              sandboxStatus={liveSandbox}
              onRefreshSandboxStatus={refreshLiveSandboxStatus}
            />
          )}
        </>
      )}
    </div>
  );

  return stageContent;
}
