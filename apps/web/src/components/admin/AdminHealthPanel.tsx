import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  Plug,
  Puzzle,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import type {
  AdminMcpHealthItem,
  AdminPluginHealthItem,
  AdminPluginHealthResponse,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatRelativeTime } from '../../lib/time';
import { toast } from '../../stores/useToastStore';
import { formatDateTime, truncateHash } from './adminFormat';

interface AdminHealthPanelProps {
  onUnauthorized: () => void;
  onNavigateSettings: () => void;
}

export function AdminHealthPanel({
  onUnauthorized,
  onNavigateSettings,
}: AdminHealthPanelProps) {
  const [data, setData] = useState<AdminPluginHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [restartingId, setRestartingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [copiedHash, setCopiedHash] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAdminPluginsHealth();
      setData(res);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('加载插件与 MCP 健康状态失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const handleRestartPlugin = async (plugin: AdminPluginHealthItem) => {
    if (restartingId) return;
    setRestartingId(plugin.pluginId);
    try {
      const res = await api.restartAdminPlugin(plugin.pluginId);
      setData((prev) =>
        prev
          ? {
              ...prev,
              plugins: prev.plugins.map((item) =>
                item.pluginId === plugin.pluginId
                  ? { ...item, workerAlive: res.workerAlive, toolCount: res.toolCount }
                  : item,
              ),
            }
          : prev,
      );
      toast.success(
        `插件 ${plugin.name} Worker 已重启`,
        res.workerAlive ? `存活中 · 已注册 ${res.toolCount} 个工具` : 'Worker 当前未运行',
      );
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('重启插件 Worker 失败', err instanceof Error ? err.message : undefined);
    } finally {
      setRestartingId(null);
    }
  };

  const handleTestMcp = async (server: AdminMcpHealthItem) => {
    if (testingId) return;
    setTestingId(server.id);
    try {
      const res = await api.testAdminMcpServer(server.id);
      if (res.ok) {
        toast.success(
          `MCP「${server.name}」测活通过`,
          `${res.latencyMs}ms · 发现 ${res.tools.length} 个工具`,
        );
      } else {
        toast.warning(`MCP「${server.name}」测活未通过`, res.message);
      }
      await loadHealth();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error(`MCP「${server.name}」测活失败`, err instanceof Error ? err.message : undefined);
      await loadHealth();
    } finally {
      setTestingId(null);
    }
  };

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedHash(sha);
      toast.success('已复制完整 SHA-256 摘要');
      window.setTimeout(() => setCopiedHash(null), 1500);
    } catch {
      toast.error('复制失败');
    }
  };

  const plugins = data?.plugins ?? [];
  const mcpServers = data?.mcpServers ?? [];
  const allowStdioMcp = data?.allowStdioMcp ?? true;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
            插件 Worker 与 MCP 连接健康
          </h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            监控已安装插件代码完整性、子进程 Worker 存活态与 MCP 连接池连通性
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadHealth()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          <span>刷新状态</span>
        </button>
      </div>

      {/* 本地 STDIO MCP 受限策略提示 */}
      {!allowStdioMcp && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-4 py-2.5 text-[12px] text-[var(--status-warning)]">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              当前运维策略已关闭 <strong>allowStdioMcp</strong>，所有本地 <code className="font-mono">stdio</code> 类型 MCP 服务已被禁止启动并断开连接。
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

      {/* 区块 1：已安装插件健康表 */}
      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <Puzzle className="h-4 w-4 text-[var(--text-secondary)]" />
            <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
              已安装插件 ({plugins.length})
            </h3>
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">
            存活 Worker：{plugins.filter((p) => p.workerAlive).length}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 text-[11px] font-medium text-[var(--text-muted)]">
                <th className="px-4 py-2.5">插件名称</th>
                <th className="px-3 py-2.5">类型 / 版本</th>
                <th className="px-3 py-2.5">启用态</th>
                <th className="px-3 py-2.5">代码 SHA-256 摘要</th>
                <th className="px-3 py-2.5">Worker 状态</th>
                <th className="px-3 py-2.5 text-right">工具数</th>
                <th className="px-4 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && !data ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>正在检查插件进程状态…</span>
                    </span>
                  </td>
                </tr>
              ) : plugins.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    尚未安装任何扩展插件
                  </td>
                </tr>
              ) : (
                plugins.map((plugin) => {
                  const busy = restartingId === plugin.pluginId;
                  return (
                    <tr
                      key={plugin.pluginId}
                      className="hover:bg-[var(--bg-hover)]/45 transition-colors"
                    >
                      <td className="px-4 py-3">
                        <div className="font-medium text-[var(--text-primary)]">{plugin.name}</div>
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
                        <span
                          className={cn(
                            'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none',
                            plugin.enabled
                              ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                          )}
                        >
                          {plugin.enabled ? '已启用' : '已停用'}
                        </span>
                      </td>

                      <td className="px-3 py-3">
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
                                title="复制完整 SHA-256"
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
                          <span className="text-[11.5px] text-[var(--text-muted)]">纯配置插件</span>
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

                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={busy || !plugin.hasCode || !plugin.enabled}
                          onClick={() => void handleRestartPlugin(plugin)}
                          title={
                            !plugin.hasCode
                              ? '无可执行代码 Worker'
                              : !plugin.enabled
                                ? '插件未启用'
                                : '重启该插件的隔离 Worker 进程'
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <RotateCw className={cn('h-3 w-3', busy && 'animate-spin')} />
                          <span>重启 Worker</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 区块 2：MCP 服务健康表 */}
      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-3">
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-[var(--accent-focus)]" />
            <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
              MCP 工具服务 ({mcpServers.length})
            </h3>
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">
            连接池活跃：{mcpServers.filter((m) => m.pooledConnected).length}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 text-[11px] font-medium text-[var(--text-muted)]">
                <th className="px-4 py-2.5">服务名称</th>
                <th className="px-3 py-2.5">传输方式</th>
                <th className="px-3 py-2.5">连接池</th>
                <th className="px-3 py-2.5">最近状态与诊断</th>
                <th className="px-3 py-2.5 text-right">工具数</th>
                <th className="px-3 py-2.5">最近检测</th>
                <th className="px-4 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loading && !data ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>正在加载 MCP 连接器…</span>
                    </span>
                  </td>
                </tr>
              ) : mcpServers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[var(--text-muted)]">
                    尚未接入任何 MCP 服务
                  </td>
                </tr>
              ) : (
                mcpServers.map((srv) => {
                  const busy = testingId === srv.id;
                  const stdioBlocked = srv.transport === 'stdio' && !allowStdioMcp;

                  return (
                    <tr
                      key={srv.id}
                      className={cn(
                        'hover:bg-[var(--bg-hover)]/45 transition-colors',
                        stdioBlocked && 'bg-[var(--status-warning-soft)]/35',
                      )}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[var(--text-primary)]">{srv.name}</span>
                          {!srv.enabled && (
                            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              已停用
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-[var(--text-muted)]">
                          /{srv.slug}
                        </div>
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              'rounded border px-1.5 py-0.5 font-mono text-[10.5px]',
                              stdioBlocked
                                ? 'border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)] font-medium text-[var(--status-warning)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                            )}
                          >
                            {srv.transport}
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
                              srv.pooledConnected
                                ? 'bg-[var(--status-success)]'
                                : 'bg-[var(--border-strong)]',
                            )}
                          />
                          <span
                            className={
                              srv.pooledConnected
                                ? 'font-medium text-[var(--status-success)]'
                                : 'text-[var(--text-muted)]'
                            }
                          >
                            {srv.pooledConnected ? '已连接' : '空闲'}
                          </span>
                        </span>
                      </td>

                      <td className="max-w-[280px] px-3 py-3">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              'inline-flex rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
                              srv.lastStatus === 'connected'
                                ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                                : srv.lastStatus === 'error'
                                  ? 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                            )}
                          >
                            {srv.lastStatus === 'connected'
                              ? '正常'
                              : srv.lastStatus === 'error'
                                ? '异常'
                                : '未检测'}
                          </span>
                        </div>
                        {srv.lastError && (
                          <div
                            title={srv.lastError}
                            className="mt-1 truncate font-mono text-[11px] text-[var(--status-danger)]"
                          >
                            {srv.lastError}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3 text-right font-mono tabular-nums text-[var(--text-primary)]">
                        {srv.toolCount}
                      </td>

                      <td
                        className="px-3 py-3 text-[11.5px] text-[var(--text-muted)] whitespace-nowrap"
                        title={formatDateTime(srv.lastCheckedAt)}
                      >
                        {srv.lastCheckedAt ? formatRelativeTime(srv.lastCheckedAt) : '—'}
                      </td>

                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={busy || stdioBlocked}
                          onClick={() => void handleTestMcp(srv)}
                          title={stdioBlocked ? '本地 STDIO MCP 已被策略禁止' : '立即发起连接与工具探活'}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {busy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Zap className="h-3 w-3 text-[var(--accent-focus)]" />
                          )}
                          <span>一键测活</span>
                        </button>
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
  );
}
