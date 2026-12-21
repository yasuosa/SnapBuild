import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Globe,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  Terminal,
  Trash2,
  User,
  Wrench,
  X,
} from 'lucide-react';
import type {
  McpApprovalPolicy,
  McpServerItem,
  McpTestResponse,
  McpTransportType,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';

interface McpServerDrawerProps {
  open: boolean;
  server: McpServerItem | null;
  onClose: () => void;
  onSaved: (server: McpServerItem) => void;
  /** 是否允许新建或使用本地 STDIO 子进程传输（默认 true） */
  allowStdio?: boolean;
  /** 作用域：后台全站公共 global 或工作台个人私有 personal */
  scope?: 'global' | 'personal';
  /** 捕获 401 未认证时的回调 */
  onUnauthorized?: () => void;
}

interface KvRow {
  id: string;
  key: string;
  value: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

const TRANSPORT_OPTIONS: Array<{
  id: McpTransportType;
  label: string;
  desc: string;
}> = [
  { id: 'streamable-http', label: 'Streamable HTTP', desc: '推荐，现代标准 HTTP MCP 端点' },
  { id: 'sse', label: 'SSE', desc: '兼容旧版 Server-Sent Events 端点' },
  { id: 'stdio', label: 'STDIO', desc: '本地受控命令行子进程服务' },
];

const APPROVAL_OPTIONS: Array<{
  id: McpApprovalPolicy;
  label: string;
  desc: string;
}> = [
  { id: 'write_only', label: '写操作确认（推荐）', desc: '只读工具自动放行，修改类工具弹窗审批' },
  { id: 'always', label: '始终确认', desc: '每次调用该 MCP 工具均需人工审批' },
  { id: 'never', label: '自动放行', desc: '仅建议用于完全可信的只读内部服务' },
];

function recordToRows(rec: Record<string, string> | undefined): KvRow[] {
  if (!rec) return [];
  return Object.entries(rec).map(([key, value], idx) => ({
    id: `row-${idx}-${key}`,
    key,
    value,
  }));
}

function rowsToRecord(rows: KvRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    const v = row.value.trim();
    if (k && v) out[k] = v;
  }
  return out;
}

export function McpServerDrawer({
  open,
  server,
  onClose,
  onSaved,
  allowStdio = true,
  scope,
  onUnauthorized,
}: McpServerDrawerProps) {
  const isEdit = Boolean(server);

  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [transport, setTransport] = useState<McpTransportType>('streamable-http');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [headerRows, setHeaderRows] = useState<KvRow[]>([]);
  const [secretRows, setSecretRows] = useState<KvRow[]>([]);
  const [clearSecrets, setClearSecrets] = useState<string[]>([]);
  const [approvalPolicy, setApprovalPolicy] = useState<McpApprovalPolicy>('write_only');
  const [enabled, setEnabled] = useState(true);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpTestResponse | null>(null);
  const [liveServer, setLiveServer] = useState<McpServerItem | null>(server);

  useEffect(() => {
    if (!open) return;
    setLiveServer(server);
    setTestResult(null);
    if (server) {
      setSlug(server.slug);
      setName(server.name);
      setDescription(server.description);
      setTransport(server.transport);
      setEndpointUrl(server.endpointUrl ?? '');
      setCommand(server.command ?? '');
      setArgsText(server.args.join('\n'));
      setHeaderRows(recordToRows(server.headers));
      setSecretRows([]);
      setClearSecrets([]);
      setApprovalPolicy(server.approvalPolicy);
      setEnabled(server.enabled);
    } else {
      setSlug('');
      setName('');
      setDescription('');
      setTransport('streamable-http');
      setEndpointUrl('');
      setCommand('');
      setArgsText('');
      setHeaderRows([]);
      setSecretRows([]);
      setClearSecrets([]);
      setApprovalPolicy('write_only');
      setEnabled(true);
    }
  }, [open, server]);

  useEffect(() => {
    if (!open || isEdit) return;
    if (!allowStdio && transport === 'stdio') {
      setTransport('streamable-http');
    }
  }, [open, isEdit, allowStdio, transport]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, saving, onClose]);

  if (!open) return null;

  const isRemote = transport === 'streamable-http' || transport === 'sse';
  const visibleTransportOptions = allowStdio
    ? TRANSPORT_OPTIONS
    : TRANSPORT_OPTIONS.filter((opt) => opt.id !== 'stdio' || (isEdit && server?.transport === 'stdio'));
  const editingBlockedStdio = isEdit && transport === 'stdio' && !allowStdio;

  const addKvRow = (setter: React.Dispatch<React.SetStateAction<KvRow[]>>) => {
    setter((prev) => [...prev, { id: `kv-${Date.now()}-${Math.random()}`, key: '', value: '' }]);
  };

  const updateKvRow = (
    setter: React.Dispatch<React.SetStateAction<KvRow[]>>,
    id: string,
    field: 'key' | 'value',
    val: string,
  ) => {
    setter((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: val } : r)));
  };

  const removeKvRow = (setter: React.Dispatch<React.SetStateAction<KvRow[]>>, id: string) => {
    setter((prev) => prev.filter((r) => r.id !== id));
  };

  const toggleClearSecret = (key: string) => {
    setClearSecrets((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleSave = async () => {
    if (saving) return;
    const cleanSlug = slug.trim().toLowerCase();
    if (!isEdit && !SLUG_RE.test(cleanSlug)) {
      toast.warning('slug 需为 2~48 位小写字母、数字或连字符，且以字母或数字开头');
      return;
    }
    if (!name.trim()) {
      toast.warning('请填写 MCP 服务名称');
      return;
    }
    if (isRemote && !endpointUrl.trim()) {
      toast.warning('请填写远程 MCP 服务的 Endpoint URL');
      return;
    }
    if (!isRemote && !allowStdio) {
      toast.warning('当前环境已禁用本地 STDIO MCP，请使用公网 HTTPS/HTTP 或 SSE 远程端点');
      return;
    }
    if (!isRemote && !command.trim()) {
      toast.warning('请填写 STDIO 启动命令（如 npx、node）');
      return;
    }

    const parsedArgs = argsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const headers = rowsToRecord(headerRows);
    const secrets = rowsToRecord(secretRows);

    setSaving(true);
    try {
      if (isEdit && liveServer) {
        const res = await api.updateMcpServer(liveServer.id, {
          name: name.trim(),
          description: description.trim(),
          endpointUrl: isRemote ? endpointUrl.trim() : null,
          command: !isRemote ? command.trim() : null,
          args: !isRemote ? parsedArgs : [],
          headers: isRemote ? headers : {},
          ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
          ...(clearSecrets.length > 0 ? { clearSecrets } : {}),
          approvalPolicy,
          enabled,
        });
        setLiveServer(res.server);
        setSecretRows([]);
        setClearSecrets([]);
        onSaved(res.server);
        toast.success(`已保存 MCP 服务「${res.server.name}」`);
        onClose();
      } else {
        const res = await api.createMcpServer({
          slug: cleanSlug,
          name: name.trim(),
          description: description.trim(),
          transport,
          ...(isRemote ? { endpointUrl: endpointUrl.trim(), headers } : {}),
          ...(!isRemote ? { command: command.trim(), args: parsedArgs } : {}),
          ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
          approvalPolicy,
          enabled,
          ...(scope ? { scope } : {}),
        });
        onSaved(res.server);
        toast.success(`已接入 MCP 服务「${res.server.name}」`);
        onClose();
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized?.();
        return;
      }
      const msg = err instanceof Error ? err.message : '保存 MCP 配置失败';
      toast.error('保存 MCP 失败', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!liveServer || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testMcpServer(liveServer.id);
      setTestResult(res);
      const updatedServer: McpServerItem = {
        ...liveServer,
        lastStatus: res.ok ? 'connected' : 'error',
        lastError: res.ok ? null : res.message,
        lastCheckedAt: Date.now(),
        cachedTools: res.ok ? res.tools : liveServer.cachedTools,
      };
      setLiveServer(updatedServer);
      onSaved(updatedServer);
      if (res.ok) {
        toast.success(`连接成功，发现 ${res.tools.length} 个工具（${res.latencyMs}ms）`);
      } else {
        toast.error('连接测试失败', res.message);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized?.();
        return;
      }
      const msg = err instanceof Error ? err.message : '连接测试请求失败';
      setTestResult({ ok: false, message: msg, latencyMs: 0, tools: [] });
      toast.error('测试连接失败', msg);
    } finally {
      setTesting(false);
    }
  };

  const discoveredTools = testResult?.ok ? testResult.tools : (liveServer?.cachedTools ?? []);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="flex h-dvh w-full max-w-xl flex-col border-l border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 sm:px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Plug className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                  {isEdit ? `配置 MCP 服务 · ${liveServer?.name}` : '接入新的 MCP 连接器'}
                </h2>
                {scope && (
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium',
                      scope === 'personal'
                        ? 'border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                    )}
                  >
                    {scope === 'personal' ? (
                      <>
                        <User className="h-2.5 w-2.5" />
                        <span>个人私有</span>
                      </>
                    ) : (
                      <>
                        <Globe className="h-2.5 w-2.5" />
                        <span>全站公共</span>
                      </>
                    )}
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                {allowStdio
                  ? '支持 Streamable HTTP、SSE 与受控本地 STDIO 传输，敏感请求头使用本地密钥加密落库'
                  : '仅支持公网 HTTPS/HTTP 远程 Streamable HTTP 与 SSE 传输，敏感请求头加密落库'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 表单主体 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">
                唯一标识 (slug) <span className="text-[var(--status-danger)]">*</span>
              </label>
              <input
                type="text"
                disabled={isEdit}
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                placeholder="例如：github-docs"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[var(--text-primary)]">
                服务名称 <span className="text-[var(--status-danger)]">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：GitHub 文档检索"
                className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-primary)]">服务简介</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简述该 MCP 提供的工具用途"
              className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
          </div>

          {/* 传输方式选择 */}
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-primary)]">传输方式</label>
            <div
              className={cn(
                'grid gap-2',
                visibleTransportOptions.length === 2 ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-3',
              )}
            >
              {visibleTransportOptions.map((opt) => {
                const active = transport === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isEdit}
                    onClick={() => setTransport(opt.id)}
                    className={cn(
                      'flex flex-col gap-0.5 rounded-lg border p-2.5 text-left transition-colors cursor-pointer disabled:cursor-not-allowed',
                      active
                        ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-default)] disabled:opacity-55',
                    )}
                  >
                    <span className="font-mono text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {opt.label}
                    </span>
                    <span className="text-[10.5px] leading-snug text-[var(--text-muted)]">
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>

            {!allowStdio && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)]/70 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--status-warning)]">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  {editingBlockedStdio
                    ? '当前站点运维策略已关闭本地 STDIO MCP，该历史 STDIO 服务已被禁止启动或重新启用。'
                    : '安全策略提示：仅允许连接公网 HTTPS/HTTP 远程 MCP 端点，本机回环地址（127.0.0.1 / localhost）及内网私有网段将由 SSRF 防护自动拦截，本地 STDIO 传输不可用。'}
                </span>
              </div>
            )}
          </div>

          {/* 远程端点或 STDIO 配置 */}
          {isRemote ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[var(--text-primary)]">
                  Endpoint URL <span className="text-[var(--status-danger)]">*</span>
                </label>
                <input
                  type="url"
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="https://example.com/mcp"
                  className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>

              {/* 普通请求头 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[12px] font-medium text-[var(--text-primary)]">
                    自定义请求头 (Headers)
                  </label>
                  <button
                    type="button"
                    onClick={() => addKvRow(setHeaderRows)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>添加 Header</span>
                  </button>
                </div>
                {headerRows.length === 0 ? (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    无需额外明文请求头时可留空。敏感令牌请填写在下方加密区。
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {headerRows.map((row) => (
                      <div key={row.id} className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={row.key}
                          onChange={(e) => updateKvRow(setHeaderRows, row.id, 'key', e.target.value)}
                          placeholder="Header-Name"
                          className="h-8 w-28 sm:w-40 shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 font-mono text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                        />
                        <input
                          type="text"
                          value={row.value}
                          onChange={(e) =>
                            updateKvRow(setHeaderRows, row.id, 'value', e.target.value)
                          }
                          placeholder="Value"
                          className="h-8 min-w-0 flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 font-mono text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                        />
                        <button
                          type="button"
                          onClick={() => removeKvRow(setHeaderRows, row.id)}
                          className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[var(--text-primary)]">
                  启动命令 (Command) <span className="text-[var(--status-danger)]">*</span>
                </label>
                <div className="relative flex items-center">
                  <Terminal className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="例如：npx 或 node"
                    className="h-8.5 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-8 pr-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[var(--text-primary)]">
                  命令参数（每行一个参数）
                </label>
                <textarea
                  rows={3}
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem\n./workspace'}
                  className="w-full resize-y rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[12px] leading-[1.55] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>
            </div>
          )}

          {/* 加密请求头 / 密钥区 */}
          <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                <Shield className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <span>{isRemote ? '加密请求头 / 认证令牌' : '加密环境变量 (Secrets)'}</span>
              </div>
              <button
                type="button"
                onClick={() => addKvRow(setSecretRows)}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>新增密钥</span>
              </button>
            </div>

            {liveServer && Object.keys(liveServer.maskedSecrets).length > 0 && (
              <div className="space-y-1.5 pt-1">
                {Object.entries(liveServer.maskedSecrets).map(([k, masked]) => {
                  const marked = clearSecrets.includes(k);
                  return (
                    <div
                      key={k}
                      className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11.5px]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="font-mono font-medium text-[var(--text-primary)]">{k}</span>
                        <span
                          className={cn(
                            'truncate font-mono text-[11px]',
                            marked ? 'text-[var(--status-danger)] line-through' : 'text-[var(--text-muted)]',
                          )}
                        >
                          {masked}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleClearSecret(k)}
                        className="shrink-0 text-[11px] text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        {marked ? '撤销清除' : '清除'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {secretRows.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {secretRows.map((row) => (
                  <div key={row.id} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={row.key}
                      onChange={(e) => updateKvRow(setSecretRows, row.id, 'key', e.target.value)}
                      placeholder={isRemote ? 'Authorization' : 'API_TOKEN'}
                      className="h-8 w-28 sm:w-40 shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-mono text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <input
                      type="password"
                      autoComplete="off"
                      value={row.value}
                      onChange={(e) => updateKvRow(setSecretRows, row.id, 'value', e.target.value)}
                      placeholder="Bearer sk-..."
                      className="h-8 min-w-0 flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 font-mono text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <button
                      type="button"
                      onClick={() => removeKvRow(setSecretRows, row.id)}
                      className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 审批策略 */}
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--text-primary)]">
              工具调用审批策略
            </label>
            <div className="space-y-1.5">
              {APPROVAL_OPTIONS.map((opt) => {
                const active = approvalPolicy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setApprovalPolicy(opt.id)}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer',
                      active
                        ? 'border-[var(--text-primary)] bg-[var(--bg-subtle)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-default)]',
                    )}
                  >
                    <div>
                      <div className="text-[12px] font-medium text-[var(--text-primary)]">
                        {opt.label}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">{opt.desc}</div>
                    </div>
                    <span
                      className={cn(
                        'h-3.5 w-3.5 shrink-0 rounded-full border',
                        active
                          ? 'border-[var(--action-primary-bg)] bg-[var(--action-primary-bg)]'
                          : 'border-[var(--border-strong)]',
                      )}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          {/* 启用开关 */}
          <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                启用该 MCP 连接器
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                开启后 Agent 模式将按配置自动发现并调用该服务工具
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={() => setEnabled((prev) => !prev)}
              className={cn(
                'relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer',
                enabled ? 'bg-[var(--status-success)]' : 'bg-[var(--border-strong)]',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform',
                  enabled && 'translate-x-4',
                )}
              />
            </button>
          </div>

          {/* 编辑态：已发现工具列表与即时连接测试 */}
          {isEdit && liveServer && (
            <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <Wrench className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>已发现工具 ({discoveredTools.length})</span>
                </div>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => void handleTest()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  {testing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  <span>测试连接并刷新</span>
                </button>
              </div>

              {testResult && (
                <div
                  className={cn(
                    'flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-[11.5px]',
                    testResult.ok
                      ? 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                      : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
                  )}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate">{testResult.message}</span>
                  {testResult.ok && testResult.latencyMs > 0 && (
                    <span className="shrink-0 font-mono tabular-nums text-[10.5px]">
                      · {testResult.latencyMs}ms
                    </span>
                  )}
                </div>
              )}

              {discoveredTools.length === 0 ? (
                <p className="py-2 text-[11.5px] text-[var(--text-muted)]">
                  暂无已缓存工具清单，保存后点击「测试连接并刷新」即可拉取服务端可用工具。
                </p>
              ) : (
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {discoveredTools.map((tool) => (
                    <div
                      key={tool.exposedName}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <code className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                          {tool.name}
                        </code>
                        {tool.readOnlyHint && (
                          <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] text-[var(--text-secondary)]">
                            只读
                          </span>
                        )}
                      </div>
                      {tool.description && (
                        <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                          {tool.description}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 sm:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-4 py-1.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{isEdit ? '保存配置' : '接入 MCP 服务'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
