import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Blocks,
  Check,
  CheckCircle2,
  Code2,
  Cpu,
  ExternalLink,
  FolderArchive,
  Globe,
  LayoutTemplate,
  Loader2,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  InstalledPluginItem,
  MarketplaceCatalogItem,
  MarketplaceRegistrySource,
  McpApprovalPolicy,
  McpServerItem,
  McpTransportType,
  PluginPermission,
  ProviderSettingsItem,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore, type MarketplaceTab } from '../../stores/useWorkspaceStore';
import { StackBadge } from '../common/StackBadge';
import { CodePluginUploadModal } from './CodePluginUploadModal';
import { McpServerDrawer } from './McpServerDrawer';
import { RemoteRegistriesModal } from './RemoteRegistriesModal';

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

function matchesQuery(q: string, fields: Array<string | undefined | null>): boolean {
  if (!q) return true;
  return fields.some((f) => Boolean(f && f.toLowerCase().includes(q)));
}

export function PluginMarketplaceView() {
  const open = useWorkspaceStore((s) => s.marketplaceOpen);
  const initialTab = useWorkspaceStore((s) => s.marketplaceInitialTab);
  const closeMarketplace = useWorkspaceStore((s) => s.closeMarketplace);

  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const refreshProviders = useWorkspaceStore((s) => s.refreshProviders);
  const applyProviderUpdate = useWorkspaceStore((s) => s.applyProviderUpdate);
  const openModelSettings = useWorkspaceStore((s) => s.openModelSettings);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);

  const skills = useWorkspaceStore((s) => s.skills);
  const refreshSkills = useWorkspaceStore((s) => s.refreshSkills);
  const setSkillsModalOpen = useWorkspaceStore((s) => s.setSkillsModalOpen);
  const skillsModalOpen = useWorkspaceStore((s) => s.skillsModalOpen);

  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const refreshMcpServers = useWorkspaceStore((s) => s.refreshMcpServers);
  const setMcpServers = useWorkspaceStore((s) => s.setMcpServers);

  const installedPlugins = useWorkspaceStore((s) => s.installedPlugins);
  const refreshInstalledPlugins = useWorkspaceStore((s) => s.refreshInstalledPlugins);
  const refreshCustomTemplates = useWorkspaceStore((s) => s.refreshCustomTemplates);

  const [activeTab, setActiveTab] = useState<MarketplaceTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState('');

  const [catalogItems, setCatalogItems] = useState<MarketplaceCatalogItem[]>([]);
  const [registries, setRegistries] = useState<MarketplaceRegistrySource[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);

  // 子抽屉与子弹层状态
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(false);
  const [editingMcp, setEditingMcp] = useState<McpServerItem | null>(null);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [registriesModalOpen, setRegistriesModalOpen] = useState(false);

  // 第三方代码插件安全授权确认弹窗
  const [codeConfirmItem, setCodeConfirmItem] = useState<MarketplaceCatalogItem | null>(null);
  const [codeConfirmChecked, setCodeConfirmChecked] = useState(false);

  // 操作中状态
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [busyProviderId, setBusyProviderId] = useState<string | null>(null);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [togglingMcpId, setTogglingMcpId] = useState<string | null>(null);
  const [confirmDeleteMcpId, setConfirmDeleteMcpId] = useState<string | null>(null);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);

  const reloadAllData = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const [catalogRes] = await Promise.all([
        api.getMarketplaceCatalog(),
        refreshProviders(),
        refreshMcpServers(),
        refreshSkills(),
        refreshInstalledPlugins(),
        refreshCustomTemplates(),
      ]);
      setCatalogItems(catalogRes.items);
      setRegistries(catalogRes.registries);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '加载插件市场目录失败';
      toast.error('加载插件市场失败', msg);
    } finally {
      setCatalogLoading(false);
    }
  }, [
    refreshProviders,
    refreshMcpServers,
    refreshSkills,
    refreshInstalledPlugins,
    refreshCustomTemplates,
  ]);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setConfirmDeleteMcpId(null);
    setConfirmUninstallId(null);
    void reloadAllData();
  }, [open, initialTab, reloadAllData]);

  // Esc 优先关闭代码授权确认弹层，无子弹窗/抽屉时瞬时返回底层工作台
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (codeConfirmItem) {
        e.stopPropagation();
        if (!busyPluginId) {
          setCodeConfirmItem(null);
          setCodeConfirmChecked(false);
        }
        return;
      }
      if (
        mcpDrawerOpen ||
        uploadModalOpen ||
        registriesModalOpen ||
        settingsOpen ||
        skillsModalOpen
      ) {
        return;
      }
      closeMarketplace();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    open,
    mcpDrawerOpen,
    uploadModalOpen,
    registriesModalOpen,
    codeConfirmItem,
    busyPluginId,
    settingsOpen,
    skillsModalOpen,
    closeMarketplace,
  ]);

  const q = searchQuery.trim().toLowerCase();

  const installedMap = useMemo(() => {
    const map = new Map<string, InstalledPluginItem>();
    for (const item of installedPlugins) {
      map.set(item.pluginId, item);
    }
    return map;
  }, [installedPlugins]);

  const catalogIdSet = useMemo(
    () => new Set(catalogItems.map((item) => item.manifest.id)),
    [catalogItems],
  );

  // 本地上传的独立代码插件（不在市场目录中的插件）
  const uploadedOnlyPlugins = useMemo(
    () => installedPlugins.filter((p) => !catalogIdSet.has(p.pluginId)),
    [installedPlugins, catalogIdSet],
  );

  const filteredProviders = useMemo(
    () =>
      providers.filter((p) =>
        matchesQuery(q, [
          p.meta.name,
          p.meta.id,
          p.meta.description,
          typeof p.config.model === 'string' ? p.config.model : '',
        ]),
      ),
    [providers, q],
  );

  const filteredMcpServers = useMemo(
    () =>
      mcpServers.filter((srv) =>
        matchesQuery(q, [
          srv.name,
          srv.slug,
          srv.description,
          srv.endpointUrl,
          srv.command,
          srv.transport,
        ]),
      ),
    [mcpServers, q],
  );

  const filteredCatalog = useMemo(
    () =>
      catalogItems.filter((item) =>
        matchesQuery(q, [
          item.manifest.name,
          item.manifest.id,
          item.manifest.description,
          item.manifest.author,
          ...item.manifest.tags,
        ]),
      ),
    [catalogItems, q],
  );

  const filteredUploadedOnly = useMemo(
    () =>
      uploadedOnlyPlugins.filter((p) =>
        matchesQuery(q, [
          p.manifest.name,
          p.pluginId,
          p.manifest.description,
          p.manifest.author,
          ...p.manifest.tags,
        ]),
      ),
    [uploadedOnlyPlugins, q],
  );

  const catalogByKind = useMemo(() => {
    return {
      provider: filteredCatalog.filter((i) => i.manifest.kind === 'provider'),
      mcp: filteredCatalog.filter((i) => i.manifest.kind === 'mcp'),
      skill: filteredCatalog.filter((i) => i.manifest.kind === 'skill'),
      tool: filteredCatalog.filter((i) => i.manifest.kind === 'tool'),
      template: filteredCatalog.filter((i) => i.manifest.kind === 'template'),
    };
  }, [filteredCatalog]);

  const uploadedToolPlugins = useMemo(
    () => filteredUploadedOnly.filter((p) => p.kind === 'tool'),
    [filteredUploadedOnly],
  );
  const uploadedProviderPlugins = useMemo(
    () => filteredUploadedOnly.filter((p) => p.kind === 'provider'),
    [filteredUploadedOnly],
  );

  // 各分类实时计数（不受当前选中 Tab 影响，反映当前搜索词下的真实项目数）
  const tabCounts = useMemo(() => {
    const providerCount =
      filteredProviders.length + catalogByKind.provider.length + uploadedProviderPlugins.length;
    const mcpCount = filteredMcpServers.length + catalogByKind.mcp.length;
    const skillCount = catalogByKind.skill.length;
    const toolCount = catalogByKind.tool.length + uploadedToolPlugins.length;
    const templateCount = catalogByKind.template.length;
    return {
      all: providerCount + mcpCount + skillCount + toolCount + templateCount,
      provider: providerCount,
      mcp: mcpCount,
      skill: skillCount,
      tool: toolCount,
      template: templateCount,
    };
  }, [
    filteredProviders.length,
    catalogByKind,
    uploadedProviderPlugins.length,
    filteredMcpServers.length,
    uploadedToolPlugins.length,
  ]);

  if (!open) return null;

  const handleSetDefaultProvider = async (provider: ProviderSettingsItem) => {
    if (busyProviderId) return;
    const needsKey = provider.meta.requiresApiKey && !provider.isConfigured;
    if (needsKey) {
      openModelSettings(provider.meta.id);
      return;
    }
    setBusyProviderId(provider.meta.id);
    try {
      const res = await api.updateProviderConfig(provider.meta.id, { setActive: true });
      applyProviderUpdate(res.provider, res.activeProviderId);
      toast.success(`已切换默认模型为「${res.provider.meta.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '切换默认模型失败';
      toast.error('切换失败', msg);
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleToggleMcp = async (srv: McpServerItem) => {
    if (togglingMcpId) return;
    setTogglingMcpId(srv.id);
    try {
      const res = await api.updateMcpServer(srv.id, { enabled: !srv.enabled });
      setMcpServers(mcpServers.map((item) => (item.id === res.server.id ? res.server : item)));
      toast.success(
        res.server.enabled ? `已启用 MCP「${res.server.name}」` : `已停用 MCP「${res.server.name}」`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新 MCP 状态失败';
      toast.error('操作失败', msg);
    } finally {
      setTogglingMcpId(null);
    }
  };

  const handleTestMcp = async (srv: McpServerItem) => {
    if (testingMcpId) return;
    setTestingMcpId(srv.id);
    try {
      const res = await api.testMcpServer(srv.id);
      setMcpServers(
        mcpServers.map((item) =>
          item.id === srv.id
            ? {
                ...item,
                lastStatus: res.ok ? 'connected' : 'error',
                lastError: res.ok ? null : res.message,
                lastCheckedAt: Date.now(),
                cachedTools: res.ok ? res.tools : item.cachedTools,
              }
            : item,
        ),
      );
      if (res.ok) {
        toast.success(`「${srv.name}」连接正常`, `发现 ${res.tools.length} 个工具 · ${res.latencyMs}ms`);
      } else {
        toast.error(`「${srv.name}」连接失败`, res.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MCP 连接测试失败';
      toast.error('测试连接失败', msg);
    } finally {
      setTestingMcpId(null);
    }
  };

  const handleDeleteMcp = async (srv: McpServerItem) => {
    try {
      await api.deleteMcpServer(srv.id);
      setMcpServers(mcpServers.filter((item) => item.id !== srv.id));
      setConfirmDeleteMcpId(null);
      toast.success(`已删除 MCP 服务「${srv.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '删除 MCP 服务失败';
      toast.error('删除失败', msg);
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
          ? '新模板已同步至首页启动页'
          : item.manifest.kind === 'skill'
            ? '新 Skill 已加入技能库'
            : item.manifest.kind === 'mcp'
              ? 'MCP 连接器已添加，可立即配置或测试连接'
              : toolCount > 0
                ? `已加载 ${toolCount} 个隔离运行时工具`
                : '插件已安装并启用';
      toast.success(`已安装「${item.manifest.name}」`, hint);
      setCodeConfirmItem(null);
      setCodeConfirmChecked(false);
      await reloadAllData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '安装市场插件失败';
      toast.error('安装失败', msg);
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

  const handleToggleInstalledPlugin = async (plugin: InstalledPluginItem) => {
    if (busyPluginId) return;
    setBusyPluginId(plugin.pluginId);
    try {
      await api.updateInstalledPlugin(plugin.pluginId, { enabled: !plugin.enabled });
      toast.success(
        !plugin.enabled
          ? `已启用插件「${plugin.manifest.name}」`
          : `已停用插件「${plugin.manifest.name}」`,
      );
      await reloadAllData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '切换插件状态失败';
      toast.error('操作失败', msg);
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleUninstallPlugin = async (pluginId: string, displayName: string) => {
    if (busyPluginId) return;
    setBusyPluginId(pluginId);
    try {
      await api.uninstallPlugin(pluginId);
      setConfirmUninstallId(null);
      toast.success(`已卸载插件「${displayName}」`);
      await reloadAllData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '卸载插件失败';
      toast.error('卸载失败', msg);
    } finally {
      setBusyPluginId(null);
    }
  };

  const renderProviderCard = (provider: ProviderSettingsItem) => {
    const isActive = provider.meta.id === activeProviderId || provider.isActive;
    const isConfigured = !provider.meta.requiresApiKey || provider.isConfigured;
    const modelName =
      typeof provider.config.model === 'string' && provider.config.model
        ? provider.config.model
        : provider.meta.defaultModels[0]?.id ?? null;
    const isBusy = busyProviderId === provider.meta.id;

    return (
      <div
        key={`provider-${provider.meta.id}`}
        className={cn(
          'flex flex-col justify-between rounded-xl border bg-[var(--bg-surface)] p-4 transition-colors',
          isActive
            ? 'border-[var(--border-strong)] shadow-xs'
            : 'border-[var(--border-subtle)] hover:border-[var(--border-default)]',
        )}
      >
        <div className="space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    isActive
                      ? 'bg-[var(--status-success)]'
                      : isConfigured
                        ? 'bg-[var(--accent-focus)]'
                        : 'bg-[var(--status-warning)]',
                  )}
                />
                <h4 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {provider.meta.name}
                </h4>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                  {provider.meta.id}
                </span>
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px] font-medium',
                    provider.meta.isBuiltin
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      : 'bg-[var(--accent-soft)] text-[var(--accent-focus)]',
                  )}
                >
                  {provider.meta.isBuiltin ? '内置模型' : '扩展插件'}
                </span>
                {isActive && (
                  <span className="rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                    当前默认
                  </span>
                )}
              </div>
            </div>
          </div>

          <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
            {provider.meta.description}
          </p>

          {modelName && (
            <div className="inline-flex max-w-full items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
              <Cpu className="h-3 w-3 shrink-0" />
              <span className="truncate">{modelName}</span>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
          <span className="text-[11px] text-[var(--text-muted)]">
            {isConfigured ? '已就绪' : '待配置密钥'}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => openModelSettings(provider.meta.id)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Settings2 className="h-3 w-3" />
              <span>配置</span>
            </button>
            {!isActive && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleSetDefaultProvider(provider)}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>设为默认</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderMcpServerCard = (srv: McpServerItem) => {
    const isTesting = testingMcpId === srv.id;
    const isToggling = togglingMcpId === srv.id;
    const isConfirmDelete = confirmDeleteMcpId === srv.id;

    return (
      <div
        key={`mcp-srv-${srv.id}`}
        className={cn(
          'flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-default)]',
          !srv.enabled && 'opacity-70',
        )}
      >
        <div className="space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  title={
                    srv.lastStatus === 'connected'
                      ? '在线'
                      : srv.lastStatus === 'error'
                        ? '连接异常'
                        : '未测试'
                  }
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    srv.lastStatus === 'connected'
                      ? 'bg-[var(--status-success)]'
                      : srv.lastStatus === 'error'
                        ? 'bg-[var(--status-danger)]'
                        : 'bg-[var(--border-strong)]',
                  )}
                />
                <h4 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {srv.name}
                </h4>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">/{srv.slug}</span>
                <span className="rounded border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-focus)]">
                  {formatTransportLabel(srv.transport)}
                </span>
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                  {formatApprovalPolicyLabel(srv.approvalPolicy)}
                </span>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={srv.enabled}
              disabled={isToggling}
              title={srv.enabled ? '点击停用' : '点击启用'}
              onClick={() => void handleToggleMcp(srv)}
              className={cn(
                'relative mt-0.5 h-4.5 w-8 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50',
                srv.enabled ? 'bg-[var(--status-success)]' : 'bg-[var(--border-strong)]',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 left-0.5 h-3.5 w-3.5 rounded-full bg-white transition-transform',
                  srv.enabled && 'translate-x-3.5',
                )}
              />
            </button>
          </div>

          <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
            {srv.description || srv.endpointUrl || `${srv.command ?? ''} ${srv.args.join(' ')}`}
          </p>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono tabular-nums text-[10.5px] text-[var(--text-secondary)]">
              <Wrench className="h-3 w-3" />
              <span>{srv.cachedTools.length} 个工具</span>
            </span>
            {srv.lastStatus === 'connected' && (
              <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--status-success)]">
                <CheckCircle2 className="h-3 w-3" />
                <span>已连通</span>
              </span>
            )}
          </div>

          {srv.lastError && (
            <div className="flex items-start gap-1.5 rounded-md border border-[var(--status-danger)]/25 bg-[var(--status-danger-soft)] px-2 py-1 text-[11px] text-[var(--status-danger)]">
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="line-clamp-2 break-words">{srv.lastError}</span>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
          {isConfirmDelete ? (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-[var(--status-danger)]">确认删除？</span>
              <button
                type="button"
                onClick={() => void handleDeleteMcp(srv)}
                className="rounded bg-[var(--status-danger)] px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
              >
                删除
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteMcpId(null)}
                className="rounded border border-[var(--border-default)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] cursor-pointer"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDeleteMcpId(srv.id)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span>删除</span>
            </button>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={isTesting}
              onClick={() => void handleTestMcp(srv)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {isTesting ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              <span>测试连接</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingMcp(srv);
                setMcpDrawerOpen(true);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Settings2 className="h-3 w-3" />
              <span>配置</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderInstalledPluginControls = (plugin: InstalledPluginItem) => {
    const busy = busyPluginId === plugin.pluginId;
    const confirming = confirmUninstallId === plugin.pluginId;

    return (
      <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={plugin.enabled}
            disabled={busy}
            title={plugin.enabled ? '点击停用' : '点击启用'}
            onClick={() => void handleToggleInstalledPlugin(plugin)}
            className={cn(
              'relative h-4.5 w-8 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50',
              plugin.enabled ? 'bg-[var(--status-success)]' : 'bg-[var(--border-strong)]',
            )}
          >
            <span
              className={cn(
                'absolute top-0.5 left-0.5 h-3.5 w-3.5 rounded-full bg-white transition-transform',
                plugin.enabled && 'translate-x-3.5',
              )}
            />
          </button>
          <span className="text-[11px] text-[var(--text-muted)]">
            {plugin.enabled ? '已启用' : '已停用'}
          </span>
        </div>

        {confirming ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleUninstallPlugin(plugin.pluginId, plugin.manifest.name)}
              className="inline-flex h-6.5 items-center gap-1 rounded bg-[var(--status-danger)] px-2 text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
            >
              {busy && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>确认卸载</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmUninstallId(null)}
              className="inline-flex h-6.5 items-center rounded border border-[var(--border-default)] px-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer"
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmUninstallId(plugin.pluginId)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] text-[var(--text-muted)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
          >
            <Trash2 className="h-3 w-3" />
            <span>卸载</span>
          </button>
        )}
      </div>
    );
  };

  const renderCatalogCard = (item: MarketplaceCatalogItem) => {
    const { manifest } = item;
    const installed = installedMap.get(manifest.id) ?? item.installedPlugin;
    const isInstalled = Boolean(installed || item.installed);
    const busy = busyPluginId === manifest.id;
    const runtimeTools = installed?.runtimeTools ?? [];
    const needsCodeAuth = Boolean(manifest.requiresCodeExecution || manifest.codeUrl);

    return (
      <div
        key={`cat-${manifest.id}`}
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

          {/* 按插件类型展示专属元数据 */}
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
                  <span className="truncate text-[var(--text-primary)]">{tpl.title}</span>
                  <StackBadge
                    frontendStack={tpl.frontendStack}
                    backendStack={tpl.backendStack}
                    compact
                  />
                </div>
              ))}
            </div>
          )}

          {/* 已发现运行时工具预览 */}
          {runtimeTools.length > 0 && (
            <div className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
              <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-secondary)]">
                <Wrench className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>已发现运行时工具 ({runtimeTools.length})</span>
              </div>
              {runtimeTools.map((tool) => (
                <div key={tool.exposedName} className="text-[11px]">
                  <code className="font-mono font-medium text-[var(--text-primary)]">
                    {tool.name}
                  </code>
                  {tool.description && (
                    <span className="ml-1.5 text-[var(--text-muted)]">· {tool.description}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 标签行 */}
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

        {installed ? (
          renderInstalledPluginControls(installed)
        ) : (
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            <span className="truncate text-[10.5px] text-[var(--text-muted)]">
              来源：{item.registryName}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleInstallClick(item)}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
              <span>{needsCodeAuth ? '安全授权并安装' : '一键安装'}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderUploadedPluginCard = (plugin: InstalledPluginItem) => {
    const tools = plugin.runtimeTools ?? [];
    return (
      <div
        key={`uploaded-${plugin.pluginId}`}
        className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--border-default)] transition-colors"
      >
        <div className="space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h4 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {plugin.manifest.name}
                </h4>
                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
                  本地上传 JS
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                <span className="font-mono">{plugin.pluginId}</span>
                <span>·</span>
                <span className="font-mono">v{plugin.version}</span>
                {plugin.codeSha256 && (
                  <>
                    <span>·</span>
                    <span className="font-mono">sha256:{plugin.codeSha256.slice(0, 10)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
            {plugin.manifest.description}
          </p>

          {plugin.permissions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {plugin.permissions.map((perm) => (
                <span
                  key={perm}
                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                >
                  {perm}
                </span>
              ))}
            </div>
          )}

          {tools.length > 0 && (
            <div className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
              <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-secondary)]">
                <Wrench className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>已发现运行时工具 ({tools.length})</span>
              </div>
              {tools.map((tool) => (
                <div key={tool.exposedName} className="text-[11px]">
                  <code className="font-mono font-medium text-[var(--text-primary)]">
                    {tool.name}
                  </code>
                  {tool.description && (
                    <span className="ml-1.5 text-[var(--text-muted)]">· {tool.description}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {renderInstalledPluginControls(plugin)}
      </div>
    );
  };

  const TABS: Array<{ id: MarketplaceTab; label: string; Icon: typeof Blocks }> = [
    { id: 'all', label: '全部', Icon: Blocks },
    { id: 'provider', label: 'AI 模型', Icon: Cpu },
    { id: 'mcp', label: 'MCP 连接器', Icon: Plug },
    { id: 'skill', label: 'Skill 技能', Icon: Sparkles },
    { id: 'tool', label: '工具插件', Icon: Puzzle },
    { id: 'template', label: '模板包', Icon: LayoutTemplate },
  ];

  const showProviderSection = activeTab === 'all' || activeTab === 'provider';
  const showMcpSection = activeTab === 'all' || activeTab === 'mcp';
  const showSkillSection = activeTab === 'all' || activeTab === 'skill';
  const showToolSection = activeTab === 'all' || activeTab === 'tool';
  const showTemplateSection = activeTab === 'all' || activeTab === 'template';

  const hasAnyVisible =
    (showProviderSection && tabCounts.provider > 0) ||
    (showMcpSection && tabCounts.mcp > 0) ||
    (showSkillSection && tabCounts.skill > 0) ||
    (showToolSection && tabCounts.tool > 0) ||
    (showTemplateSection && tabCounts.template > 0);

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 顶栏 */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={closeMarketplace}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回工作台</span>
          </button>

          <div className="hidden sm:block h-4 w-px bg-[var(--border-subtle)]" />

          <div className="flex items-center gap-2">
            <Blocks className="h-4 w-4 text-[var(--text-primary)]" />
            <h1 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
              插件与能力市场
            </h1>
          </div>
        </div>

        {/* 搜索框 */}
        <div className="relative flex w-full max-w-sm items-center order-3 md:order-2">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索模型、MCP、Skill、工具插件或模板…"
            className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* 右侧操作按钮 */}
        <div className="flex flex-wrap items-center gap-2 order-2 md:order-3">
          <button
            type="button"
            onClick={() => {
              setEditingMcp(null);
              setMcpDrawerOpen(true);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>接入 MCP</span>
          </button>

          <button
            type="button"
            onClick={() => setUploadModalOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>上传 JS 插件</span>
          </button>

          <button
            type="button"
            onClick={() => setRegistriesModalOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <Globe className="h-3.5 w-3.5" />
            <span>远程源管理</span>
            {registries.length > 0 && (
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono tabular-nums text-[10px] leading-none text-[var(--text-primary)]">
                {registries.length}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* 分类标签栏 */}
      <div className="flex shrink-0 items-center justify-between gap-2 overflow-x-auto no-scrollbar border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3 sm:px-4 py-2">
        <div className="flex items-center gap-1">
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            const count = tabCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors cursor-pointer',
                  active
                    ? 'border-[var(--text-primary)] bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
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

        <button
          type="button"
          disabled={catalogLoading}
          onClick={() => void reloadAllData()}
          title="刷新插件与连接器状态"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11.5px] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <RefreshCw className={cn('h-3 w-3', catalogLoading && 'animate-spin')} />
          <span>刷新</span>
        </button>
      </div>

      {/* 主内容滚动网格区 */}
      <div className="flex-1 overflow-y-auto px-3.5 py-5 pb-[max(2rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-6">
        <div className="mx-auto max-w-6xl space-y-8">
          {catalogLoading && catalogItems.length === 0 && providers.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-20 text-[13px] text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
              <span>正在加载插件市场目录…</span>
            </div>
          ) : !hasAnyVisible ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] py-16 text-center">
              <Blocks className="h-6 w-6 text-[var(--text-muted)]" />
              <p className="text-[13px] font-medium text-[var(--text-primary)]">
                未找到匹配的插件或扩展能力
              </p>
              <p className="text-[12px] text-[var(--text-muted)]">
                可调整搜索关键词，或点击右上角接入自定义 MCP / 上传 JS 代码插件。
              </p>
            </div>
          ) : (
            <>
              {/* 1. AI 模型分区 */}
              {showProviderSection && tabCounts.provider > 0 && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Cpu className="h-4 w-4 text-[var(--text-secondary)]" />
                      <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        AI 模型引擎
                      </h2>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {tabCounts.provider}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => openModelSettings()}
                      className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <span>打开完整模型配置</span>
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {filteredProviders.map((p) => renderProviderCard(p))}
                    {catalogByKind.provider.map((item) => renderCatalogCard(item))}
                    {uploadedProviderPlugins.map((p) => renderUploadedPluginCard(p))}
                  </div>
                </section>
              )}

              {/* 2. MCP 连接器分区 */}
              {showMcpSection && (tabCounts.mcp > 0 || activeTab === 'mcp') && (
                <section className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Plug className="h-4 w-4 text-[var(--accent-focus)]" />
                      <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        MCP 连接器
                      </h2>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {filteredMcpServers.length} 已配置 · {catalogByKind.mcp.length} 市场配方
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingMcp(null);
                        setMcpDrawerOpen(true);
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      <span>接入 MCP 服务</span>
                    </button>
                  </div>

                  {filteredMcpServers.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11.5px] font-medium text-[var(--text-muted)]">
                        已配置的 MCP 服务
                      </div>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                        {filteredMcpServers.map((srv) => renderMcpServerCard(srv))}
                      </div>
                    </div>
                  )}

                  {catalogByKind.mcp.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11.5px] font-medium text-[var(--text-muted)]">
                        市场 MCP 配方（一键安装接入）
                      </div>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                        {catalogByKind.mcp.map((item) => renderCatalogCard(item))}
                      </div>
                    </div>
                  )}

                  {activeTab === 'mcp' &&
                    filteredMcpServers.length === 0 &&
                    catalogByKind.mcp.length === 0 && (
                      <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        暂未配置 MCP 连接器，点击右上角「+ 接入 MCP」即可连接外部工具。
                      </div>
                    )}
                </section>
              )}

              {/* 3. Skill 技能分区 */}
              {showSkillSection && (tabCounts.skill > 0 || activeTab === 'skill') && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-[var(--text-secondary)]" />
                      <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        Skill 技能包
                      </h2>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        本地已加载 {skills.length} 个 · 市场可安装 {catalogByKind.skill.length} 个
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSkillsModalOpen(true)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Terminal className="h-3 w-3" />
                      <span>管理 / 上传本地 Skill 包 (.zip)</span>
                    </button>
                  </div>

                  {catalogByKind.skill.length > 0 ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {catalogByKind.skill.map((item) => renderCatalogCard(item))}
                    </div>
                  ) : (
                    activeTab === 'skill' && (
                      <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        暂无额外市场 Skill 配方，可点击右上角管理或上传本地 .zip 技能包。
                      </div>
                    )
                  )}
                </section>
              )}

              {/* 4. 工具插件（含第三方 JS 代码插件）分区 */}
              {showToolSection && (tabCounts.tool > 0 || activeTab === 'tool') && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Puzzle className="h-4 w-4 text-[var(--text-secondary)]" />
                      <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        工具插件（隔离 JS 运行时）
                      </h2>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {tabCounts.tool}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setUploadModalOpen(true)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Code2 className="h-3 w-3" />
                      <span>+ 上传 JS 插件</span>
                    </button>
                  </div>

                  {tabCounts.tool > 0 ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {uploadedToolPlugins.map((p) => renderUploadedPluginCard(p))}
                      {catalogByKind.tool.map((item) => renderCatalogCard(item))}
                    </div>
                  ) : (
                    activeTab === 'tool' && (
                      <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        暂无已安装或市场工具插件，点击「+ 上传 JS 插件」即可挂载隔离运行的 .mjs 工具插件。
                      </div>
                    )
                  )}
                </section>
              )}

              {/* 5. 模板包分区 */}
              {showTemplateSection && (tabCounts.template > 0 || activeTab === 'template') && (
                <section className="space-y-3">
                  <div className="flex items-center gap-2">
                    <LayoutTemplate className="h-4 w-4 text-[var(--text-secondary)]" />
                    <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      精选模板包
                    </h2>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {catalogByKind.template.length}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      · 安装后即时同步至首页启动页
                    </span>
                  </div>

                  {catalogByKind.template.length > 0 ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {catalogByKind.template.map((item) => renderCatalogCard(item))}
                    </div>
                  ) : (
                    activeTab === 'template' && (
                      <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        暂无匹配的模板包。
                      </div>
                    )
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>

      {/* 子抽屉 / 弹层 */}
      <McpServerDrawer
        open={mcpDrawerOpen}
        server={editingMcp}
        onClose={() => {
          setMcpDrawerOpen(false);
          setEditingMcp(null);
        }}
        onSaved={(saved) => {
          const exists = mcpServers.some((item) => item.id === saved.id);
          setMcpServers(
            exists
              ? mcpServers.map((item) => (item.id === saved.id ? saved : item))
              : [saved, ...mcpServers],
          );
          void refreshMcpServers();
        }}
      />

      <CodePluginUploadModal
        open={uploadModalOpen}
        onClose={() => setUploadModalOpen(false)}
        onUploaded={() => {
          void reloadAllData();
        }}
      />

      <RemoteRegistriesModal
        open={registriesModalOpen}
        registries={registries}
        onClose={() => setRegistriesModalOpen(false)}
        onChanged={reloadAllData}
      />

      {/* 第三方 JS 代码执行显式安全授权确认对话框 */}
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
                安全隔离机制：该插件代码仅在独立的 Node.js 子进程中按需加载执行，与主服务进程隔离，受执行超时与输出体积上限约束；您可随时在市场中一键停用或卸载。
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
