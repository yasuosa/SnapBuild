import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Blocks,
  Check,
  Code2,
  Copy,
  Cpu,
  FolderArchive,
  Globe,
  LayoutTemplate,
  Loader2,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  User,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type {
  AdminMcpHealthItem,
  AdminPluginHealthItem,
  InstalledPluginItem,
  MarketplaceCatalogItem,
  MarketplaceRegistrySource,
  McpApprovalPolicy,
  McpServerItem,
  McpTransportType,
  PluginKind,
  PluginPermission,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatRelativeTime } from '../../lib/time';
import { toast } from '../../stores/useToastStore';
import { StackBadge } from '../common/StackBadge';
import { CodePluginUploadModal } from '../marketplace/CodePluginUploadModal';
import { McpServerDrawer } from '../marketplace/McpServerDrawer';
import { RemoteRegistriesModal } from '../marketplace/RemoteRegistriesModal';
import { SkillEditorWorkspace } from '../skills/SkillEditorWorkspace';
import { formatDateTime, truncateHash } from './adminFormat';

export type AdminExtensionsSubTab = 'skills' | 'mcp' | 'plugins';

interface AdminExtensionsPanelProps {
  subTab: AdminExtensionsSubTab;
  onSubTabChange: (tab: AdminExtensionsSubTab) => void;
  onUnauthorized: () => void;
  onNavigateSettings: () => void;
  onNavigateModels?: () => void;
}

type AdminMcpScopeFilter = 'global' | 'all';
type CatalogKindFilter = 'all' | PluginKind;

const SUB_TABS: Array<{
  id: AdminExtensionsSubTab;
  label: string;
  description: string;
  Icon: typeof Sparkles;
}> = [
  { id: 'skills', label: 'Skill 技能库', description: '全站与用户技能规范', Icon: Sparkles },
  { id: 'mcp', label: 'MCP 连接器', description: '连接池监控与测活管理', Icon: Plug },
  { id: 'plugins', label: '插件与市场', description: 'Worker 健康与市场目录', Icon: Puzzle },
];

const CATALOG_KIND_TABS: Array<{
  id: CatalogKindFilter;
  label: string;
  Icon: typeof Blocks;
}> = [
  { id: 'all', label: '全部', Icon: Blocks },
  { id: 'provider', label: 'AI 模型', Icon: Cpu },
  { id: 'tool', label: '工具插件', Icon: Puzzle },
  { id: 'mcp', label: 'MCP 配方', Icon: Plug },
  { id: 'skill', label: 'Skill 技能', Icon: Sparkles },
  { id: 'template', label: '模板包', Icon: LayoutTemplate },
];

const PERMISSION_LABELS: Record<PluginPermission, string> = {
  network: 'network（网络访问）',
  env: 'env（插件环境变量）',
  workspace_read: 'workspace_read（只读工作区）',
};

function formatTransportLabel(transport: McpTransportType): string {
  if (transport === 'streamable-http') return 'HTTP';
  if (transport === 'sse') return 'SSE';
  return 'STDIO';
}

function formatApprovalPolicyLabel(policy: McpApprovalPolicy): string {
  if (policy === 'always') return '始终审批';
  if (policy === 'write_only') return '写操作审批';
  return '自动放行';
}

function isPersonalMcp(srv: McpServerItem): boolean {
  return srv.scope === 'personal' || Boolean(srv.ownerId);
}

function matchesText(q: string, fields: Array<string | null | undefined>): boolean {
  if (!q) return true;
  return fields.some((f) => Boolean(f && f.toLowerCase().includes(q)));
}

export function AdminExtensionsPanel({
  subTab,
  onSubTabChange,
  onUnauthorized,
  onNavigateSettings,
  onNavigateModels,
}: AdminExtensionsPanelProps) {
  // ========== MCP Tab 状态 ==========
  const [mcpScope, setMcpScope] = useState<AdminMcpScopeFilter>('global');
  const [mcpSearch, setMcpSearch] = useState('');
  const [mcpServers, setMcpServers] = useState<McpServerItem[]>([]);
  const [mcpHealthMap, setMcpHealthMap] = useState<Record<string, AdminMcpHealthItem>>({});
  const [allowStdioMcp, setAllowStdioMcp] = useState<boolean>(true);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [togglingMcpId, setTogglingMcpId] = useState<string | null>(null);
  const [deletingMcpId, setDeletingMcpId] = useState<string | null>(null);
  const [confirmDeleteMcpId, setConfirmDeleteMcpId] = useState<string | null>(null);
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(false);
  const [editingMcp, setEditingMcp] = useState<McpServerItem | null>(null);

  // ========== Plugins & Marketplace Tab 状态 ==========
  const [pluginsLoading, setPluginsLoading] = useState(false);
  const [pluginHealthItems, setPluginHealthItems] = useState<AdminPluginHealthItem[]>([]);
  const [installedPlugins, setInstalledPlugins] = useState<InstalledPluginItem[]>([]);
  const [catalogItems, setCatalogItems] = useState<MarketplaceCatalogItem[]>([]);
  const [registries, setRegistries] = useState<MarketplaceRegistrySource[]>([]);
  const [catalogKind, setCatalogKind] = useState<CatalogKindFilter>('all');
  const [catalogQuery, setCatalogQuery] = useState('');

  const [restartingPluginId, setRestartingPluginId] = useState<string | null>(null);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);
  const [copiedHash, setCopiedHash] = useState<string | null>(null);

  // 插件相关弹层状态
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [registriesModalOpen, setRegistriesModalOpen] = useState(false);
  const [codeConfirmItem, setCodeConfirmItem] = useState<MarketplaceCatalogItem | null>(null);
  const [codeConfirmChecked, setCodeConfirmChecked] = useState(false);

  const handleApiError = useCallback(
    (err: unknown, title: string) => {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return true;
      }
      toast.error(title, err instanceof Error ? err.message : undefined);
      return false;
    },
    [onUnauthorized],
  );

  // ========== 加载 MCP 列表 + 连接池健康 ==========
  const loadMcpData = useCallback(
    async (scopeOverride?: AdminMcpScopeFilter) => {
      const targetScope = scopeOverride ?? mcpScope;
      setMcpLoading(true);
      try {
        const [serversRes, healthRes] = await Promise.all([
          api.listMcpServers(targetScope),
          api.getAdminPluginsHealth(),
        ]);
        setMcpServers(serversRes.servers);
        setAllowStdioMcp(serversRes.allowStdioMcp ?? healthRes.allowStdioMcp ?? true);
        const map: Record<string, AdminMcpHealthItem> = {};
        for (const item of healthRes.mcpServers) {
          map[item.id] = item;
        }
        setMcpHealthMap(map);
      } catch (err) {
        handleApiError(err, '加载 MCP 连接器与健康状态失败');
      } finally {
        setMcpLoading(false);
      }
    },
    [mcpScope, handleApiError],
  );

  // ========== 加载已安装插件健康 + 市场目录 ==========
  const loadPluginsData = useCallback(async () => {
    setPluginsLoading(true);
    try {
      const [healthRes, installedRes, catalogRes] = await Promise.all([
        api.getAdminPluginsHealth(),
        api.listInstalledPlugins(),
        api.getMarketplaceCatalog(),
      ]);
      setPluginHealthItems(healthRes.plugins);
      setAllowStdioMcp(healthRes.allowStdioMcp);
      setInstalledPlugins(installedRes.plugins);
      setCatalogItems(catalogRes.items);
      setRegistries(catalogRes.registries);
    } catch (err) {
      handleApiError(err, '加载插件健康状态与市场目录失败');
    } finally {
      setPluginsLoading(false);
    }
  }, [handleApiError]);

  useEffect(() => {
    if (subTab === 'mcp') {
      void loadMcpData(mcpScope);
    }
  }, [subTab, mcpScope, loadMcpData]);

  useEffect(() => {
    if (subTab === 'plugins') {
      void loadPluginsData();
    }
  }, [subTab, loadPluginsData]);

  // Esc 关闭代码插件安全确认弹层
  useEffect(() => {
    if (!codeConfirmItem) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyPluginId) {
        setCodeConfirmItem(null);
        setCodeConfirmChecked(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [codeConfirmItem, busyPluginId]);

  // ========== MCP 操作处理 ==========
  const handleTestMcp = async (srv: McpServerItem) => {
    if (testingMcpId) return;
    setTestingMcpId(srv.id);
    try {
      const res = await api.testAdminMcpServer(srv.id);
      if (res.ok) {
        toast.success(
          `MCP「${srv.name}」测活通过`,
          `${res.latencyMs}ms · 发现 ${res.tools.length} 个工具`,
        );
      } else {
        toast.warning(`MCP「${srv.name}」测活未通过`, res.message);
      }
      await loadMcpData();
    } catch (err) {
      if (!handleApiError(err, `MCP「${srv.name}」测活失败`)) {
        await loadMcpData();
      }
    } finally {
      setTestingMcpId(null);
    }
  };

  const handleToggleMcp = async (srv: McpServerItem) => {
    if (togglingMcpId) return;
    setTogglingMcpId(srv.id);
    try {
      const res = await api.updateMcpServer(srv.id, { enabled: !srv.enabled });
      setMcpServers((prev) => prev.map((item) => (item.id === res.server.id ? res.server : item)));
      toast.success(
        res.server.enabled ? `已启用 MCP「${res.server.name}」` : `已停用 MCP「${res.server.name}」`,
      );
      void loadMcpData();
    } catch (err) {
      handleApiError(err, '切换 MCP 启用状态失败');
    } finally {
      setTogglingMcpId(null);
    }
  };

  const handleDeleteMcp = async (srv: McpServerItem) => {
    if (deletingMcpId) return;
    setDeletingMcpId(srv.id);
    try {
      await api.deleteMcpServer(srv.id);
      setMcpServers((prev) => prev.filter((item) => item.id !== srv.id));
      setConfirmDeleteMcpId(null);
      toast.success(`已删除 MCP 服务「${srv.name}」`);
    } catch (err) {
      handleApiError(err, '删除 MCP 服务失败');
    } finally {
      setDeletingMcpId(null);
    }
  };

  // ========== 插件与市场操作处理 ==========
  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedHash(sha);
      toast.success('已复制完整 SHA-256 摘要');
      window.setTimeout(() => setCopiedHash((prev) => (prev === sha ? null : prev)), 1500);
    } catch {
      toast.error('复制失败');
    }
  };

  const handleRestartPlugin = async (plugin: AdminPluginHealthItem) => {
    if (restartingPluginId) return;
    setRestartingPluginId(plugin.pluginId);
    try {
      const res = await api.restartAdminPlugin(plugin.pluginId);
      setPluginHealthItems((prev) =>
        prev.map((item) =>
          item.pluginId === plugin.pluginId
            ? { ...item, workerAlive: res.workerAlive, toolCount: res.toolCount }
            : item,
        ),
      );
      toast.success(
        `插件「${plugin.name}」Worker 已重启`,
        res.workerAlive ? `存活中 · 已注册 ${res.toolCount} 个工具` : 'Worker 当前未运行',
      );
    } catch (err) {
      handleApiError(err, '重启插件 Worker 失败');
    } finally {
      setRestartingPluginId(null);
    }
  };

  const handleToggleInstalledPlugin = async (pluginId: string, name: string, nextEnabled: boolean) => {
    if (busyPluginId) return;
    setBusyPluginId(pluginId);
    try {
      await api.updateInstalledPlugin(pluginId, { enabled: nextEnabled });
      toast.success(nextEnabled ? `已启用插件「${name}」` : `已停用插件「${name}」`);
      await loadPluginsData();
    } catch (err) {
      handleApiError(err, '切换插件启用状态失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleUninstallPlugin = async (pluginId: string, name: string) => {
    if (busyPluginId) return;
    setBusyPluginId(pluginId);
    try {
      await api.uninstallPlugin(pluginId);
      setConfirmUninstallId(null);
      toast.success(`已卸载插件「${name}」`);
      await loadPluginsData();
    } catch (err) {
      handleApiError(err, '卸载插件失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const executeInstallPlugin = async (
    item: MarketplaceCatalogItem,
    confirmCodeExecution = false,
  ) => {
    const pluginId = item.manifest.id;
    if (busyPluginId) return;
    setBusyPluginId(pluginId);
    try {
      const res = await api.installMarketplacePlugin({
        pluginId,
        ...(confirmCodeExecution ? { confirmCodeExecution: true } : {}),
      });
      const toolCount = res.plugin.runtimeTools?.length ?? 0;
      const hint =
        item.manifest.kind === 'template'
          ? '新模板已同步至工作台启动页'
          : item.manifest.kind === 'skill'
            ? '新 Skill 已加入全站技能库'
            : item.manifest.kind === 'mcp'
              ? 'MCP 连接器已添加，可切至 MCP 标签页配置与测活'
              : item.manifest.kind === 'provider'
                ? '模型插件已安装，可前往「模型与 API」配置密钥'
                : toolCount > 0
                  ? `已加载 ${toolCount} 个隔离运行时工具`
                  : '插件已安装并启用';
      toast.success(`已安装「${item.manifest.name}」`, hint);
      setCodeConfirmItem(null);
      setCodeConfirmChecked(false);
      await loadPluginsData();
    } catch (err) {
      handleApiError(err, '安装市场插件失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleInstallClick = (item: MarketplaceCatalogItem) => {
    if (item.manifest.requiresCodeExecution || item.manifest.codeUrl) {
      setCodeConfirmItem(item);
      setCodeConfirmChecked(false);
      return;
    }
    void executeInstallPlugin(item, false);
  };

  // ========== 派生数据 ==========
  const filteredMcpServers = useMemo(() => {
    const q = mcpSearch.trim().toLowerCase();
    return mcpServers.filter((srv) =>
      matchesText(q, [
        srv.name,
        srv.slug,
        srv.description,
        srv.endpointUrl,
        srv.command,
        srv.transport,
        srv.ownerId,
      ]),
    );
  }, [mcpServers, mcpSearch]);

  const pooledConnectedCount = useMemo(
    () =>
      filteredMcpServers.filter((srv) => mcpHealthMap[srv.id]?.pooledConnected).length,
    [filteredMcpServers, mcpHealthMap],
  );

  // 合并插件健康监控与已安装详情
  const mergedInstalledPlugins = useMemo(() => {
    const byId = new Map<string, AdminPluginHealthItem>();
    for (const h of pluginHealthItems) {
      byId.set(h.pluginId, h);
    }
    for (const inst of installedPlugins) {
      if (!byId.has(inst.pluginId)) {
        byId.set(inst.pluginId, {
          pluginId: inst.pluginId,
          name: inst.manifest.name,
          kind: inst.kind,
          sourceType: inst.sourceType,
          version: inst.version,
          enabled: inst.enabled,
          hasCode: inst.hasCode,
          codeApproved: inst.codeApproved,
          codeSha256: inst.codeSha256,
          workerAlive: false,
          toolCount: inst.runtimeTools?.length ?? 0,
          updatedAt: inst.updatedAt,
        });
      }
    }
    return Array.from(byId.values());
  }, [pluginHealthItems, installedPlugins]);

  const installedMap = useMemo(() => {
    const map = new Map<string, InstalledPluginItem>();
    for (const p of installedPlugins) {
      map.set(p.pluginId, p);
    }
    return map;
  }, [installedPlugins]);

  const filteredCatalogByQuery = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    return catalogItems.filter((item) =>
      matchesText(q, [
        item.manifest.name,
        item.manifest.id,
        item.manifest.description,
        item.manifest.author,
        item.registryName,
        ...item.manifest.tags,
      ]),
    );
  }, [catalogItems, catalogQuery]);

  const catalogCounts = useMemo(() => {
    const counts: Record<CatalogKindFilter, number> = {
      all: filteredCatalogByQuery.length,
      provider: 0,
      tool: 0,
      mcp: 0,
      skill: 0,
      template: 0,
    };
    for (const item of filteredCatalogByQuery) {
      counts[item.manifest.kind] += 1;
    }
    return counts;
  }, [filteredCatalogByQuery]);

  const visibleCatalogItems = useMemo(() => {
    if (catalogKind === 'all') return filteredCatalogByQuery;
    return filteredCatalogByQuery.filter((item) => item.manifest.kind === catalogKind);
  }, [filteredCatalogByQuery, catalogKind]);

  return (
    <div className="space-y-5">
      {/* 顶栏标题 + 横向胶囊子 Tab */}
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
              能力与扩展中心
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              统一管理全站 Skill 技能库、MCP 工具连接器、扩展插件市场与 Worker 运行健康
            </p>
          </div>
        </div>

        {/* 3 个横向胶囊子 Tab */}
        <div className="overflow-x-auto no-scrollbar -mx-1 px-1">
          <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
            {SUB_TABS.map((tab) => {
              const active = subTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onSubTabChange(tab.id)}
                  className={cn(
                    'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-colors cursor-pointer whitespace-nowrap',
                    active
                      ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <tab.Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ==================== Tab 1: Skill 技能库 ==================== */}
      {subTab === 'skills' && (
        <SkillEditorWorkspace
          mode="admin"
          onUnauthorized={onUnauthorized}
          className="min-h-[620px] lg:h-[calc(100dvh-220px)] lg:min-h-[560px]"
        />
      )}

      {/* ==================== Tab 2: MCP 连接器 ==================== */}
      {subTab === 'mcp' && (
        <div className="space-y-4">
          {/* allowStdioMcp 关闭警告条 */}
          {!allowStdioMcp && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-4 py-2.5 text-[12px] text-[var(--status-warning)]">
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  当前运维策略已关闭 <strong>allowStdioMcp</strong>，所有本地{' '}
                  <code className="font-mono">stdio</code> 类型 MCP 服务已被禁止启动并断开连接，新建连接器仅支持远端 HTTP/SSE。
                </span>
              </div>
              <button
                type="button"
                onClick={onNavigateSettings}
                className="shrink-0 font-medium underline hover:opacity-80 cursor-pointer"
              >
                前往策略设置 →
              </button>
            </div>
          )}

          {/* MCP 工具栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                {(
                  [
                    { id: 'global', label: '全站公共' },
                    { id: 'all', label: '全部（含用户个人）' },
                  ] as const
                ).map((opt) => {
                  const active = mcpScope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setMcpScope(opt.id)}
                      className={cn(
                        'h-7 rounded-md px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap',
                        active
                          ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                          : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="relative flex w-full sm:w-60 items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={mcpSearch}
                  onChange={(e) => setMcpSearch(e.target.value)}
                  placeholder="搜索 MCP 名称、slug、地址…"
                  className="h-8 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
                {mcpSearch && (
                  <button
                    type="button"
                    onClick={() => setMcpSearch('')}
                    className="absolute right-2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="hidden sm:inline text-[11.5px] text-[var(--text-muted)]">
                连接池活跃：
                <strong className="font-mono tabular-nums text-[var(--text-primary)]">
                  {pooledConnectedCount}
                </strong>{' '}
                / {filteredMcpServers.length}
              </span>

              <button
                type="button"
                disabled={mcpLoading}
                onClick={() => void loadMcpData()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', mcpLoading && 'animate-spin')} />
                <span>刷新状态</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setEditingMcp(null);
                  setMcpDrawerOpen(true);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>添加全局 MCP</span>
              </button>
            </div>
          </div>

          {/* MCP 服务监控与管理表 */}
          <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 text-[11px] font-medium text-[var(--text-muted)]">
                    <th className="px-4 py-2.5">服务名称 / 作用域</th>
                    <th className="px-3 py-2.5">传输与审批策略</th>
                    <th className="px-3 py-2.5">连接池</th>
                    <th className="px-3 py-2.5">最近状态与报错诊断</th>
                    <th className="px-3 py-2.5 text-right">工具数</th>
                    <th className="px-3 py-2.5">启用</th>
                    <th className="px-4 py-2.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {mcpLoading && mcpServers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-12 text-center text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>正在加载 MCP 连接器与连接池状态…</span>
                        </span>
                      </td>
                    </tr>
                  ) : filteredMcpServers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-12 text-center text-[var(--text-muted)]">
                        {mcpSearch
                          ? '没有匹配的 MCP 连接器'
                          : '尚未配置任何 MCP 服务，点击右上角「+ 添加全局 MCP」接入外部工具'}
                      </td>
                    </tr>
                  ) : (
                    filteredMcpServers.map((srv) => {
                      const health = mcpHealthMap[srv.id];
                      const pooledConnected = Boolean(health?.pooledConnected);
                      const toolCount = health?.toolCount ?? srv.cachedTools.length;
                      const lastStatus = health?.lastStatus ?? srv.lastStatus;
                      const lastError = health?.lastError ?? srv.lastError;
                      const lastCheckedAt = health?.lastCheckedAt ?? srv.lastCheckedAt;
                      const stdioBlocked = srv.transport === 'stdio' && !allowStdioMcp;
                      const personal = isPersonalMcp(srv);
                      const isTesting = testingMcpId === srv.id;
                      const isToggling = togglingMcpId === srv.id;
                      const isDeleting = deletingMcpId === srv.id;
                      const isConfirmDelete = confirmDeleteMcpId === srv.id;

                      return (
                        <tr
                          key={srv.id}
                          className={cn(
                            'hover:bg-[var(--bg-hover)]/40 transition-colors',
                            stdioBlocked && 'bg-[var(--status-warning-soft)]/35',
                            !srv.enabled && 'opacity-70',
                          )}
                        >
                          <td className="px-4 py-3 max-w-[230px]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-[var(--text-primary)]">
                                {srv.name}
                              </span>
                              {personal ? (
                                <span
                                  title={srv.ownerId ? `用户 ID：${srv.ownerId}` : '用户个人私有'}
                                  className="inline-flex items-center gap-0.5 rounded border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]"
                                >
                                  <User className="h-2.5 w-2.5" />
                                  <span>个人私有</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  <Globe className="h-2.5 w-2.5" />
                                  <span>全站公共</span>
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-muted)]">
                              /{srv.slug}
                              {srv.endpointUrl ? ` · ${srv.endpointUrl}` : ''}
                            </div>
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  'rounded border px-1.5 py-0.5 font-mono text-[10.5px]',
                                  stdioBlocked
                                    ? 'border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)] font-medium text-[var(--status-warning)]'
                                    : 'border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] text-[var(--accent-focus)]',
                                )}
                              >
                                {formatTransportLabel(srv.transport)}
                              </span>
                              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                                {formatApprovalPolicyLabel(srv.approvalPolicy)}
                              </span>
                              {stdioBlocked && (
                                <span
                                  title="allowStdioMcp 已关闭，本地子进程连接被拒绝"
                                  className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-[var(--status-warning)]"
                                >
                                  <AlertTriangle className="h-3 w-3" />
                                  <span>受限</span>
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5 text-[12px]">
                              <span
                                className={cn(
                                  'h-2 w-2 rounded-full',
                                  pooledConnected
                                    ? 'bg-[var(--status-success)]'
                                    : 'bg-[var(--border-strong)]',
                                )}
                              />
                              <span
                                className={
                                  pooledConnected
                                    ? 'font-medium text-[var(--status-success)]'
                                    : 'text-[var(--text-muted)]'
                                }
                              >
                                {pooledConnected ? '已连接' : '空闲'}
                              </span>
                            </span>
                          </td>

                          <td className="max-w-[260px] px-3 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  'inline-flex rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
                                  lastStatus === 'connected'
                                    ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                                    : lastStatus === 'error'
                                      ? 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                                )}
                              >
                                {lastStatus === 'connected'
                                  ? '正常'
                                  : lastStatus === 'error'
                                    ? '异常'
                                    : '未检测'}
                              </span>
                              {lastCheckedAt && (
                                <span
                                  title={formatDateTime(lastCheckedAt)}
                                  className="text-[10.5px] text-[var(--text-muted)]"
                                >
                                  {formatRelativeTime(lastCheckedAt)}
                                </span>
                              )}
                            </div>
                            {lastError && (
                              <div
                                title={lastError}
                                className="mt-1 flex items-start gap-1 text-[11px] text-[var(--status-danger)]"
                              >
                                <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                                <span className="truncate font-mono">{lastError}</span>
                              </div>
                            )}
                          </td>

                          <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-primary)]">
                            {toolCount}
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={srv.enabled}
                              disabled={isToggling}
                              title={srv.enabled ? '点击停用' : '点击启用'}
                              onClick={() => void handleToggleMcp(srv)}
                              className={cn(
                                'relative h-4.5 w-8 rounded-full transition-colors cursor-pointer disabled:opacity-50',
                                srv.enabled
                                  ? 'bg-[var(--status-success)]'
                                  : 'bg-[var(--border-strong)]',
                              )}
                            >
                              <span
                                className={cn(
                                  'absolute top-0.5 left-0.5 h-3.5 w-3.5 rounded-full bg-white transition-transform',
                                  srv.enabled && 'translate-x-3.5',
                                )}
                              />
                            </button>
                          </td>

                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={isTesting || stdioBlocked}
                                onClick={() => void handleTestMcp(srv)}
                                title={
                                  stdioBlocked ? '本地 STDIO MCP 已被策略禁止' : '立即发起连接与工具探活'
                                }
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                              >
                                {isTesting ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Zap className="h-3 w-3 text-[var(--accent-focus)]" />
                                )}
                                <span>测活</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMcp(srv);
                                  setMcpDrawerOpen(true);
                                }}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                              >
                                <Settings2 className="h-3 w-3" />
                                <span>编辑</span>
                              </button>

                              {isConfirmDelete ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => void handleDeleteMcp(srv)}
                                    className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--status-danger)] px-2 text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
                                  >
                                    {isDeleting && <Loader2 className="h-3 w-3 animate-spin" />}
                                    <span>确认</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => setConfirmDeleteMcpId(null)}
                                    className="inline-flex h-7 items-center rounded-md border border-[var(--border-default)] px-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteMcpId(srv.id)}
                                  title="删除该 MCP 服务"
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* ==================== Tab 3: 插件与市场 ==================== */}
      {subTab === 'plugins' && (
        <div className="space-y-6">
          {/* 顶部工具栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
            <div className="text-[12px] text-[var(--text-secondary)]">
              已安装{' '}
              <strong className="font-mono tabular-nums text-[var(--text-primary)]">
                {mergedInstalledPlugins.length}
              </strong>{' '}
              个插件 · 存活 Worker{' '}
              <strong className="font-mono tabular-nums text-[var(--status-success)]">
                {mergedInstalledPlugins.filter((p) => p.workerAlive).length}
              </strong>{' '}
              · 市场收录{' '}
              <strong className="font-mono tabular-nums text-[var(--text-primary)]">
                {catalogItems.length}
              </strong>{' '}
              项
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setUploadModalOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>上传代码插件</span>
              </button>

              <button
                type="button"
                onClick={() => setRegistriesModalOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <Globe className="h-3.5 w-3.5" />
                <span>远程市场源</span>
                {registries.length > 0 && (
                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-primary)]">
                    {registries.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                disabled={pluginsLoading}
                onClick={() => void loadPluginsData()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', pluginsLoading && 'animate-spin')} />
                <span>刷新状态</span>
              </button>
            </div>
          </div>

          {/* 区块 A：已安装插件与 Worker 健康（融合原 AdminHealthPanel 插件监控） */}
          <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
              <div className="flex items-center gap-2">
                <Puzzle className="h-4 w-4 text-[var(--accent-focus)]" />
                <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  已安装插件与 Worker 健康 ({mergedInstalledPlugins.length})
                </h3>
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">
                监控代码 SHA-256 完整性、隔离进程 Worker 存活态，支持热启停与一键重启
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 text-[11px] font-medium text-[var(--text-muted)]">
                    <th className="px-4 py-2.5">插件名称</th>
                    <th className="px-3 py-2.5">类型 / 版本</th>
                    <th className="px-3 py-2.5">代码 SHA-256 摘要</th>
                    <th className="px-3 py-2.5">Worker 状态</th>
                    <th className="px-3 py-2.5 text-right">工具数</th>
                    <th className="px-3 py-2.5">启用</th>
                    <th className="px-4 py-2.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {pluginsLoading && mergedInstalledPlugins.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>正在检查已安装插件与 Worker 状态…</span>
                        </span>
                      </td>
                    </tr>
                  ) : mergedInstalledPlugins.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-[var(--text-muted)]">
                        尚未安装任何扩展插件，可从下方插件市场一键安装或点击上方「上传代码插件」
                      </td>
                    </tr>
                  ) : (
                    mergedInstalledPlugins.map((plugin) => {
                      const restarting = restartingPluginId === plugin.pluginId;
                      const busy = busyPluginId === plugin.pluginId;
                      const confirmingUninstall = confirmUninstallId === plugin.pluginId;

                      return (
                        <tr
                          key={plugin.pluginId}
                          className="hover:bg-[var(--bg-hover)]/45 transition-colors"
                        >
                          <td className="px-4 py-3">
                            <div className="font-medium text-[var(--text-primary)]">
                              {plugin.name}
                            </div>
                            <div className="font-mono text-[11px] text-[var(--text-muted)]">
                              {plugin.pluginId}
                            </div>
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                                {plugin.kind}
                              </span>
                              <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                                v{plugin.version}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                              来源：{plugin.sourceType}
                            </div>
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            {plugin.hasCode ? (
                              <div className="flex items-center gap-1.5">
                                <code
                                  title={plugin.codeSha256 ?? undefined}
                                  className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                                >
                                  {truncateHash(plugin.codeSha256, 8, 6)}
                                </code>
                                {plugin.codeSha256 && (
                                  <button
                                    type="button"
                                    onClick={() => void handleCopySha(plugin.codeSha256!)}
                                    title="复制完整 SHA-256 摘要"
                                    className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                                  >
                                    {copiedHash === plugin.codeSha256 ? (
                                      <Check className="h-3 w-3 text-[var(--status-success)]" />
                                    ) : (
                                      <Copy className="h-3 w-3" />
                                    )}
                                  </button>
                                )}
                                {!plugin.codeApproved && (
                                  <span className="rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-warning)]">
                                    未信任
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-[11.5px] text-[var(--text-muted)]">
                                纯配置插件
                              </span>
                            )}
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            {plugin.hasCode ? (
                              <span className="inline-flex items-center gap-1.5 text-[12px]">
                                <span
                                  className={cn(
                                    'h-2 w-2 rounded-full',
                                    plugin.workerAlive
                                      ? 'bg-[var(--status-success)]'
                                      : 'bg-[var(--border-strong)]',
                                  )}
                                />
                                <span
                                  className={
                                    plugin.workerAlive
                                      ? 'font-medium text-[var(--status-success)]'
                                      : 'text-[var(--text-muted)]'
                                  }
                                >
                                  {plugin.workerAlive ? '存活' : '未运行'}
                                </span>
                              </span>
                            ) : (
                              <span className="text-[11.5px] text-[var(--text-muted)]">—</span>
                            )}
                          </td>

                          <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-primary)]">
                            {plugin.toolCount}
                          </td>

                          <td className="px-3 py-3 whitespace-nowrap">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={plugin.enabled}
                              disabled={busy}
                              title={plugin.enabled ? '点击停用' : '点击启用'}
                              onClick={() =>
                                void handleToggleInstalledPlugin(
                                  plugin.pluginId,
                                  plugin.name,
                                  !plugin.enabled,
                                )
                              }
                              className={cn(
                                'relative h-4.5 w-8 rounded-full transition-colors cursor-pointer disabled:opacity-50',
                                plugin.enabled
                                  ? 'bg-[var(--status-success)]'
                                  : 'bg-[var(--border-strong)]',
                              )}
                            >
                              <span
                                className={cn(
                                  'absolute top-0.5 left-0.5 h-3.5 w-3.5 rounded-full bg-white transition-transform',
                                  plugin.enabled && 'translate-x-3.5',
                                )}
                              />
                            </button>
                          </td>

                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {plugin.kind === 'provider' && onNavigateModels && (
                                <button
                                  type="button"
                                  onClick={onNavigateModels}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                >
                                  <Cpu className="h-3 w-3" />
                                  <span>配置</span>
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={restarting || !plugin.hasCode || !plugin.enabled}
                                onClick={() => void handleRestartPlugin(plugin)}
                                title={
                                  !plugin.hasCode
                                    ? '纯配置插件无独立 Worker'
                                    : !plugin.enabled
                                      ? '请先启用插件'
                                      : '重启该插件的隔离 Worker 进程'
                                }
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                              >
                                <RotateCw className={cn('h-3 w-3', restarting && 'animate-spin')} />
                                <span>重启 Worker</span>
                              </button>

                              {confirmingUninstall ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleUninstallPlugin(plugin.pluginId, plugin.name)
                                    }
                                    className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--status-danger)] px-2 text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
                                  >
                                    {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                                    <span>确认卸载</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => setConfirmUninstallId(null)}
                                    className="inline-flex h-7 items-center rounded-md border border-[var(--border-default)] px-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmUninstallId(plugin.pluginId)}
                                  title="卸载该插件"
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11.5px] text-[var(--text-muted)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-40 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>卸载</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* 区块 B：插件市场目录 */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Blocks className="h-4 w-4 text-[var(--text-secondary)]" />
                <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                  插件市场目录
                </h3>
                <span className="font-mono text-[11.5px] text-[var(--text-muted)]">
                  ({visibleCatalogItems.length})
                </span>
              </div>

              <div className="relative flex w-full sm:w-64 items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="搜索插件名称、作者或标签…"
                  className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
                {catalogQuery && (
                  <button
                    type="button"
                    onClick={() => setCatalogQuery('')}
                    className="absolute right-2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {/* 分类筛选胶囊 */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {CATALOG_KIND_TABS.map((tab) => {
                const active = catalogKind === tab.id;
                const count = catalogCounts[tab.id];
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCatalogKind(tab.id)}
                    className={cn(
                      'inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                      active
                        ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <tab.Icon className="h-3.5 w-3.5" />
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none',
                        active
                          ? 'bg-white/15 text-current'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {pluginsLoading && catalogItems.length === 0 ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-14 text-[12.5px] text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
                <span>正在拉取插件市场目录…</span>
              </div>
            ) : visibleCatalogItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] py-12 text-center text-[12.5px] text-[var(--text-muted)]">
                没有匹配当前筛选条件的市场插件
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
                {visibleCatalogItems.map((item) => {
                  const { manifest } = item;
                  const installed = installedMap.get(manifest.id) ?? item.installedPlugin;
                  const isInstalled = Boolean(installed || item.installed);
                  const busy = busyPluginId === manifest.id;
                  const needsCodeAuth = Boolean(manifest.requiresCodeExecution || manifest.codeUrl);
                  const runtimeTools = installed?.runtimeTools ?? [];

                  return (
                    <div
                      key={manifest.id}
                      className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border-default)] transition-colors"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h4 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                {manifest.name}
                              </h4>
                              {isInstalled && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                                  <Check className="h-2.5 w-2.5" />
                                  <span>已安装</span>
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)]">
                                {manifest.kind}
                              </span>
                              <span className="font-mono">{manifest.id}</span>
                              <span>·</span>
                              <span className="font-mono">v{manifest.version}</span>
                              <span>·</span>
                              <span>{manifest.author}</span>
                            </div>
                          </div>

                          {needsCodeAuth && (
                            <span
                              title="包含第三方 JS 代码，将在独立隔离 Node 子进程中运行"
                              className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-warning)]"
                            >
                              <Code2 className="h-2.5 w-2.5" />
                              <span>JS 隔离执行</span>
                            </span>
                          )}
                        </div>

                        <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                          {manifest.description}
                        </p>

                        {manifest.mcpPreset && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            <span className="rounded border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[var(--accent-focus)]">
                              MCP · {formatTransportLabel(manifest.mcpPreset.transport)}
                            </span>
                            {manifest.mcpPreset.endpointUrl && (
                              <span className="truncate font-mono text-[var(--text-muted)]">
                                {manifest.mcpPreset.endpointUrl}
                              </span>
                            )}
                          </div>
                        )}

                        {manifest.skillBundle && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[var(--text-secondary)]">
                              /{manifest.skillBundle.slug}
                            </span>
                            {(manifest.skillBundle.files?.length ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[var(--text-muted)]">
                                <FolderArchive className="h-3 w-3" />
                                <span>含 {manifest.skillBundle.files!.length} 个附属文件</span>
                              </span>
                            )}
                          </div>
                        )}

                        {manifest.templates && manifest.templates.length > 0 && (
                          <div className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                            <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                              包含 {manifest.templates.length} 个精选模板：
                            </div>
                            {manifest.templates.slice(0, 3).map((tpl) => (
                              <div
                                key={tpl.slug}
                                className="flex items-center justify-between gap-2 text-[11px]"
                              >
                                <span className="truncate text-[var(--text-primary)]">
                                  {tpl.title}
                                </span>
                                <StackBadge
                                  frontendStack={tpl.frontendStack}
                                  backendStack={tpl.backendStack}
                                  compact
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        {runtimeTools.length > 0 && (
                          <div className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                            <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-secondary)]">
                              <Wrench className="h-3 w-3 text-[var(--accent-focus)]" />
                              <span>已发现运行时工具 ({runtimeTools.length})</span>
                            </div>
                            {runtimeTools.slice(0, 3).map((tool) => (
                              <div key={tool.exposedName} className="truncate text-[11px]">
                                <code className="font-mono font-medium text-[var(--text-primary)]">
                                  {tool.name}
                                </code>
                                {tool.description && (
                                  <span className="ml-1.5 text-[var(--text-muted)]">
                                    · {tool.description}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {manifest.tags.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1">
                            {manifest.tags.slice(0, 4).map((tag) => (
                              <span
                                key={tag}
                                className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                        <span className="truncate text-[10.5px] text-[var(--text-muted)]">
                          来源：{item.registryName}
                        </span>
                        {installed ? (
                          <div className="flex items-center gap-1.5">
                            {manifest.kind === 'provider' && onNavigateModels && (
                              <button
                                type="button"
                                onClick={onNavigateModels}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                              >
                                <Cpu className="h-3 w-3" />
                                <span>配置模型</span>
                              </button>
                            )}
                            <span className="text-[11px] font-medium text-[var(--status-success)]">
                              {installed.enabled ? '已启用' : '已停用'}
                            </span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleInstallClick(item)}
                            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            {busy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Plus className="h-3 w-3" />
                            )}
                            <span>{needsCodeAuth ? '安全授权并安装' : '一键安装'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* MCP 配置抽屉（复用增强版 McpServerDrawer） */}
      <McpServerDrawer
        open={mcpDrawerOpen}
        server={editingMcp}
        allowStdio={allowStdioMcp}
        scope={editingMcp?.scope ?? 'global'}
        onUnauthorized={onUnauthorized}
        onClose={() => {
          setMcpDrawerOpen(false);
          setEditingMcp(null);
        }}
        onSaved={(saved) => {
          setMcpServers((prev) => {
            const exists = prev.some((item) => item.id === saved.id);
            return exists
              ? prev.map((item) => (item.id === saved.id ? saved : item))
              : [saved, ...prev];
          });
          void loadMcpData();
        }}
      />

      {/* 上传代码插件弹层（复用 CodePluginUploadModal） */}
      <CodePluginUploadModal
        open={uploadModalOpen}
        onClose={() => setUploadModalOpen(false)}
        onUploaded={() => {
          void loadPluginsData();
        }}
      />

      {/* 远程市场源管理弹层（复用 RemoteRegistriesModal） */}
      <RemoteRegistriesModal
        open={registriesModalOpen}
        registries={registries}
        onClose={() => setRegistriesModalOpen(false)}
        onChanged={loadPluginsData}
      />

      {/* 第三方 JS 代码插件显式安全授权确认对话框 */}
      {codeConfirmItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!busyPluginId) {
              setCodeConfirmItem(null);
              setCodeConfirmChecked(false);
            }
          }}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--status-warning)]/60 bg-[var(--bg-surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--status-warning)]/25 bg-[var(--status-warning-soft)]/55 px-5 py-3.5">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" />
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    第三方 JS 代码插件安全授权确认
                  </h3>
                  <p className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                    该插件包含可执行 JavaScript 代码，需您核实来源与权限后方可安装启用。
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(busyPluginId)}
                onClick={() => {
                  setCodeConfirmItem(null);
                  setCodeConfirmChecked(false);
                }}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-[12px]">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-muted)]">插件名称</span>
                  <span className="font-semibold text-[var(--text-primary)]">
                    {codeConfirmItem.manifest.name}{' '}
                    <span className="font-mono font-normal text-[11px] text-[var(--text-muted)]">
                      ({codeConfirmItem.manifest.id}@{codeConfirmItem.manifest.version})
                    </span>
                  </span>
                </div>

                <div className="flex items-start justify-between gap-3">
                  <span className="shrink-0 text-[var(--text-muted)]">代码来源</span>
                  <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                    {codeConfirmItem.manifest.codeUrl || `内置市场 (${codeConfirmItem.registryName})`}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-3">
                  <span className="shrink-0 text-[var(--text-muted)]">SHA-256 摘要</span>
                  <span className="break-all text-right font-mono text-[10.5px] text-[var(--text-secondary)]">
                    {codeConfirmItem.manifest.sha256 || '安装时服务端实时校验摘要'}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                  声明权限清单
                </div>
                {codeConfirmItem.manifest.permissions &&
                codeConfirmItem.manifest.permissions.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {codeConfirmItem.manifest.permissions.map((perm) => (
                      <span
                        key={perm}
                        className="rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                      >
                        {PERMISSION_LABELS[perm] ?? perm}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-muted)]">
                    未申请额外系统权限（纯计算 / 数据处理）
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                安全隔离机制：该插件代码仅在独立的 Node.js 子进程中按需加载执行，与主服务进程隔离，受执行超时与输出体积上限约束；您可随时在扩展中心一键停用或卸载。
              </div>

              <label className="flex items-start gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={codeConfirmChecked}
                  onChange={(e) => setCodeConfirmChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--action-primary-bg)] cursor-pointer"
                />
                <span className="text-[12px] leading-snug text-[var(--text-primary)]">
                  我已核实上述插件来源、摘要与权限清单，确认授权在隔离独立子进程中执行该插件代码。
                </span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
              <button
                type="button"
                disabled={Boolean(busyPluginId)}
                onClick={() => {
                  setCodeConfirmItem(null);
                  setCodeConfirmChecked(false);
                }}
                className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!codeConfirmChecked || Boolean(busyPluginId)}
                onClick={() => void executeInstallPlugin(codeConfirmItem, true)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {busyPluginId === codeConfirmItem.manifest.id && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>确认授权并安装</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
