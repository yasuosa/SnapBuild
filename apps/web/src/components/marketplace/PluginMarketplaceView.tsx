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
  KeyRound,
  LayoutTemplate,
  Loader2,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Terminal,
  Trash2,
  User,
  Wrench,
  X,
} from 'lucide-react';
import type {
  InstalledPluginItem,
  MarketplaceCatalogItem,
  McpApprovalPolicy,
  McpServerItem,
  McpTransportType,
  ProviderSettingsItem,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore, type MarketplaceTab } from '../../stores/useWorkspaceStore';
import { StackBadge } from '../common/StackBadge';
import { McpServerDrawer } from './McpServerDrawer';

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

function isPersonalMcp(srv: McpServerItem): boolean {
  return srv.scope === 'personal' || Boolean(srv.ownerId);
}

export function PluginMarketplaceView() {
  const open = useWorkspaceStore((s) => s.marketplaceOpen);
  const initialTab = useWorkspaceStore((s) => s.marketplaceInitialTab);
  const closeMarketplace = useWorkspaceStore((s) => s.closeMarketplace);
  const canEditGlobal = useWorkspaceStore((s) => s.canEditGlobal);
  const siteConfig = useWorkspaceStore((s) => s.siteConfig);

  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const refreshProviders = useWorkspaceStore((s) => s.refreshProviders);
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

  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const isAdmin = canEditGlobal || isAdminSession || user?.role === 'admin';
  const allowUserCustomMcp = siteConfig?.allowUserCustomMcp !== false;
  const allowUserCustomSkills = siteConfig?.allowUserCustomSkills !== false;

  const [activeTab, setActiveTab] = useState<MarketplaceTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState('');

  const [catalogItems, setCatalogItems] = useState<MarketplaceCatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);

  // 个人远程 MCP 抽屉状态（全站公共 MCP / 插件安装 / 代码插件上传统一收归 /admin/extensions）
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(false);
  const [editingMcp, setEditingMcp] = useState<McpServerItem | null>(null);

  // 个人 MCP 操作中状态
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [togglingMcpId, setTogglingMcpId] = useState<string | null>(null);
  const [confirmDeleteMcpId, setConfirmDeleteMcpId] = useState<string | null>(null);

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
    } catch (err) {
      const msg = err instanceof Error ? err.message : '加载能力目录失败';
      toast.error('加载能力与扩展失败', msg);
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
    void reloadAllData();
  }, [open, initialTab, reloadAllData]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (mcpDrawerOpen || settingsOpen || skillsModalOpen) {
        return;
      }
      closeMarketplace();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, mcpDrawerOpen, settingsOpen, skillsModalOpen, closeMarketplace]);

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

  const personalSkillCount = useMemo(
    () => skills.filter((s) => s.scope === 'personal' || Boolean(s.ownerId)).length,
    [skills],
  );
  const personalMcpCount = useMemo(
    () => mcpServers.filter((srv) => isPersonalMcp(srv)).length,
    [mcpServers],
  );

  const tabCounts = useMemo(() => {
    const providerCount =
      filteredProviders.length + catalogByKind.provider.length + uploadedProviderPlugins.length;
    const mcpCount = filteredMcpServers.length + catalogByKind.mcp.length;
    const skillCount = skills.length + catalogByKind.skill.length;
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
    skills.length,
    uploadedToolPlugins.length,
  ]);

  if (!open) return null;

  const openAdminUrl = (path: string) => {
    window.open(path, '_blank', 'noopener,noreferrer');
  };

  const getAdminManagePath = (): string => {
    if (activeTab === 'provider') return '/admin/models';
    if (activeTab === 'mcp') return '/admin/extensions?tab=mcp';
    if (activeTab === 'skill') return '/admin/extensions?tab=skills';
    return '/admin/extensions?tab=plugins';
  };

  const handleOpenAddPersonalMcp = () => {
    if (!allowUserCustomMcp) {
      toast.info('当前站点暂未开放用户自定义 MCP 连接器');
      return;
    }
    if (!authenticated) {
      closeMarketplace();
      openAuthModal('login', '登录后可接入你私有的远程 MCP 服务（HTTP / SSE）');
      return;
    }
    setEditingMcp(null);
    setMcpDrawerOpen(true);
  };

  const handleToggleMcp = async (srv: McpServerItem) => {
    if (!isPersonalMcp(srv) || srv.canEdit === false || togglingMcpId) return;
    setTogglingMcpId(srv.id);
    try {
      const res = await api.updateMcpServer(srv.id, { enabled: !srv.enabled });
      setMcpServers(mcpServers.map((item) => (item.id === srv.id ? res.server : item)));
      toast.success(res.server.enabled ? `已启用个人 MCP「${srv.name}」` : `已停用「${srv.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '切换 MCP 状态失败';
      toast.error('操作失败', msg);
    } finally {
      setTogglingMcpId(null);
    }
  };

  const handleTestMcp = async (srv: McpServerItem) => {
    if (!isPersonalMcp(srv) || srv.canEdit === false || testingMcpId) return;
    setTestingMcpId(srv.id);
    try {
      const res = await api.testMcpServer(srv.id);
      if (res.ok) {
        toast.success(`MCP「${srv.name}」连通正常`, res.message);
      } else {
        toast.warning(`MCP「${srv.name}」测试未通过`, res.message);
      }
      await refreshMcpServers();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '测试 MCP 连接失败';
      toast.error('测试连接失败', msg);
    } finally {
      setTestingMcpId(null);
    }
  };

  const handleDeleteMcp = async (srv: McpServerItem) => {
    if (!isPersonalMcp(srv) || srv.canEdit === false) return;
    try {
      await api.deleteMcpServer(srv.id);
      setMcpServers(mcpServers.filter((item) => item.id !== srv.id));
      setConfirmDeleteMcpId(null);
      toast.success(`已删除个人 MCP「${srv.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '删除 MCP 服务失败';
      toast.error('删除失败', msg);
    }
  };

  const renderProviderCard = (provider: ProviderSettingsItem) => {
    const isActive = provider.meta.id === activeProviderId || provider.isActive;
    const isConfigured = !provider.meta.requiresApiKey || provider.isConfigured;
    const modelName =
      typeof provider.config.model === 'string' && provider.config.model
        ? provider.config.model
        : null;

    return (
      <div
        key={`prov-${provider.meta.id}`}
        className={cn(
          'flex flex-col justify-between rounded-xl border bg-[var(--bg-surface)] p-4 transition-colors',
          isActive
            ? 'border-[var(--accent-focus)]/50'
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
                  {provider.meta.isBuiltin ? '平台托管' : '扩展插件'}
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
            {isConfigured ? '平台已就绪' : '待后台配置'}
          </span>
          <div className="flex items-center gap-1.5">
            {authenticated && siteConfig?.allowUserByok !== false && (
              <button
                type="button"
                onClick={() => openModelSettings(undefined, 'byok')}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <KeyRound className="h-3 w-3" />
                <span>个人 Key</span>
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => openAdminUrl('/admin/models')}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <span>后台配置</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderMcpServerCard = (srv: McpServerItem) => {
    const personal = isPersonalMcp(srv);
    const editable = personal && srv.canEdit !== false;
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
                {personal ? (
                  <span className="inline-flex items-center gap-0.5 rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
                    <User className="h-2.5 w-2.5" />
                    <span>个人私有</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                    <Globe className="h-2.5 w-2.5" />
                    <span>全站公共</span>
                  </span>
                )}
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-secondary)]">
                  {formatTransportLabel(srv.transport)}
                </span>
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                  {formatApprovalPolicyLabel(srv.approvalPolicy)}
                </span>
              </div>
            </div>

            {editable ? (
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
            ) : (
              <span
                className={cn(
                  'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                  srv.enabled
                    ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                )}
              >
                {srv.enabled ? '已启用' : '已停用'}
              </span>
            )}
          </div>

          <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">
            {srv.description ||
              (personal ? srv.endpointUrl : null) ||
              '由站点管理员统一托管的公共 MCP 工具服务，可在对话输入框直接勾选启用'}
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

          {personal && srv.lastError && (
            <div className="flex items-start gap-1.5 rounded-md border border-[var(--status-danger)]/25 bg-[var(--status-danger-soft)] px-2 py-1 text-[11px] text-[var(--status-danger)]">
              <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="line-clamp-2 break-words">{srv.lastError}</span>
            </div>
          )}
        </div>

        {editable ? (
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
                <span>编辑</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
            <span>对话输入框中可直接勾选启用</span>
            {isAdmin && (
              <button
                type="button"
                onClick={() => openAdminUrl('/admin/extensions?tab=mcp')}
                className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
              >
                <span>后台管理</span>
                <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderCatalogCard = (item: MarketplaceCatalogItem) => {
    const { manifest } = item;
    const installed = installedMap.get(manifest.id) ?? item.installedPlugin;
    const isInstalled = Boolean(installed || item.installed);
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
                    <span>全站已安装</span>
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
                title="包含服务端隔离 JS 代码插件，仅管理员可在后台授权安装"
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
            {isInstalled
              ? installed?.enabled !== false
                ? '全站已启用'
                : '全站已停用'
              : `来源：${item.registryName} · 管理员可在后台安装`}
          </span>
          {isAdmin && (
            <button
              type="button"
              onClick={() => openAdminUrl('/admin/extensions?tab=plugins')}
              className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span>后台管理</span>
              <ExternalLink className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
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
                  扩展 JS 插件
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                <span className="font-mono">{plugin.pluginId}</span>
                <span>·</span>
                <span className="font-mono">v{plugin.version}</span>
              </div>
            </div>
          </div>

          <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
            {plugin.manifest.description}
          </p>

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

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
          <span>{plugin.enabled ? '全站已启用' : '全站已停用'}</span>
          {isAdmin && (
            <button
              type="button"
              onClick={() => openAdminUrl('/admin/extensions?tab=plugins')}
              className="inline-flex items-center gap-1 font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
            >
              <span>后台管理</span>
              <ExternalLink className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    );
  };

  const TABS: Array<{ id: MarketplaceTab; label: string; Icon: typeof Blocks }> = [
    { id: 'all', label: '全部', Icon: Blocks },
    { id: 'mcp', label: 'MCP 连接器', Icon: Plug },
    { id: 'skill', label: 'Skill 技能', Icon: Sparkles },
    { id: 'provider', label: 'AI 模型', Icon: Cpu },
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
    (showMcpSection && (tabCounts.mcp > 0 || activeTab === 'mcp')) ||
    (showSkillSection && (tabCounts.skill > 0 || activeTab === 'skill')) ||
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
              能力与扩展中心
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

        {/* 右侧操作按钮：普通用户可上传/管理个人 Skill 与远程 MCP；管理员可一键跳后台 */}
        <div className="flex flex-wrap items-center gap-2 order-2 md:order-3">
          {allowUserCustomMcp && (
            <button
              type="button"
              onClick={handleOpenAddPersonalMcp}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>接入个人 MCP</span>
            </button>
          )}

          {allowUserCustomSkills && (
            <button
              type="button"
              onClick={() => setSkillsModalOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>个人 Skill 管理</span>
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => openAdminUrl(getAdminManagePath())}
              title="前往管理后台统一管理全站模型 API、公共 Skill/MCP 与插件市场"
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-2.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
            >
              <span>后台管理</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          )}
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
          title="刷新能力与连接器状态"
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
              <span>正在加载能力与扩展目录…</span>
            </div>
          ) : !hasAnyVisible ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] py-16 text-center">
              <Blocks className="h-6 w-6 text-[var(--text-muted)]" />
              <p className="text-[13px] font-medium text-[var(--text-primary)]">
                未找到匹配的扩展能力
              </p>
              <p className="text-[12px] text-[var(--text-muted)]">
                可调整搜索关键词，或点击右上角接入个人远程 MCP / 上传个人 Skill 技能包。
              </p>
            </div>
          ) : (
            <>
              {/* 1. MCP 连接器分区 */}
              {showMcpSection && (tabCounts.mcp > 0 || activeTab === 'mcp') && (
                <section className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Plug className="h-4 w-4 text-[var(--accent-focus)]" />
                      <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        MCP 连接器
                      </h2>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        可用 {filteredMcpServers.length} 个（含个人私有 {personalMcpCount} 个）
                      </span>
                    </div>
                    {allowUserCustomMcp && (
                      <button
                        type="button"
                        onClick={handleOpenAddPersonalMcp}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        <span>接入个人远程 MCP</span>
                      </button>
                    )}
                  </div>

                  {filteredMcpServers.length > 0 && (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {filteredMcpServers.map((srv) => renderMcpServerCard(srv))}
                    </div>
                  )}

                  {catalogByKind.mcp.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11.5px] font-medium text-[var(--text-muted)]">
                        官方 MCP 配方目录（管理员在后台统一安装）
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
                        暂未配置 MCP 连接器，点击右上角「+ 接入个人远程 MCP」即可连接你的 HTTP / SSE 工具服务。
                      </div>
                    )}
                </section>
              )}

              {/* 2. Skill 技能分区 */}
              {showSkillSection && (tabCounts.skill > 0 || activeTab === 'skill') && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-[var(--text-secondary)]" />
                      <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        Skill 技能包
                      </h2>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        可用 {skills.length} 个（含个人私有 {personalSkillCount} 个）
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSkillsModalOpen(true)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Terminal className="h-3 w-3" />
                      <span>
                        {allowUserCustomSkills
                          ? '管理 / 上传个人 Skill 包 (.zip)'
                          : '查看全部可用 Skill'}
                      </span>
                    </button>
                  </div>

                  {catalogByKind.skill.length > 0 ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {catalogByKind.skill.map((item) => renderCatalogCard(item))}
                    </div>
                  ) : (
                    activeTab === 'skill' && (
                      <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        当前已加载 {skills.length} 个 Skill，点击右上角可新建、编辑或上传你的个人 .zip 技能包。
                      </div>
                    )
                  )}
                </section>
              )}

              {/* 3. AI 模型引擎只读概览分区 */}
              {showProviderSection && tabCounts.provider > 0 && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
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
                      <span>配置个人 Key / 查看托管状态</span>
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

              {/* 4. 工具插件分区（只读展示，安装与上传收归 /admin/extensions） */}
              {showToolSection && (tabCounts.tool > 0 || activeTab === 'tool') && (
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Puzzle className="h-4 w-4 text-[var(--text-secondary)]" />
                      <h2 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        工具插件（服务端隔离运行时）
                      </h2>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {tabCounts.tool}
                      </span>
                    </div>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => openAdminUrl('/admin/extensions?tab=plugins')}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Code2 className="h-3 w-3" />
                        <span>前往后台上传 / 安装</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  {tabCounts.tool > 0 ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                      {uploadedToolPlugins.map((p) => renderUploadedPluginCard(p))}
                      {catalogByKind.tool.map((item) => renderCatalogCard(item))}
                    </div>
                  ) : (
                    activeTab === 'tool' && (
                      <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        暂无已安装的扩展工具插件（服务端代码插件由管理员在管理后台统一审核安装）。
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

      {/* 个人远程 MCP 配置抽屉（严格禁用 STDIO，仅允许公网 HTTP/SSE） */}
      <McpServerDrawer
        open={mcpDrawerOpen}
        server={editingMcp}
        scope="personal"
        allowStdio={false}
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
    </div>
  );
}
