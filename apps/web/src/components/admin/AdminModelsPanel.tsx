import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Blocks,
  CheckCircle2,
  Cpu,
  Info,
  Loader2,
  Plug,
  Puzzle,
  RefreshCw,
  Star,
} from 'lucide-react';
import type { ProviderSettingsItem, TestProviderResponse } from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import {
  ProviderConfigForm,
  type ProviderSubmitPayload,
} from '../settings/ProviderConfigForm';
import { formatDateTime } from './adminFormat';

interface AdminModelsPanelProps {
  onUnauthorized: () => void;
  onNavigateSettings?: () => void;
  onNavigatePlugins?: () => void;
}

function isProviderReady(item: ProviderSettingsItem): boolean {
  return !item.meta.requiresApiKey || item.isConfigured;
}

export function AdminModelsPanel({
  onUnauthorized,
  onNavigateSettings,
  onNavigatePlugins,
}: AdminModelsPanelProps) {
  const [providers, setProviders] = useState<ProviderSettingsItem[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string>('');
  const [allowUserByok, setAllowUserByok] = useState<boolean>(true);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settingDefault, setSettingDefault] = useState(false);

  const loadProviders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listProviders();
      setProviders(res.providers);
      setActiveProviderId(res.activeProviderId);
      if (typeof res.allowUserByok === 'boolean') {
        setAllowUserByok(res.allowUserByok);
      }
      setSelectedId((prev) => {
        if (prev && res.providers.some((p) => p.meta.id === prev)) return prev;
        return res.activeProviderId || res.providers[0]?.meta.id || '';
      });
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      const msg = err instanceof Error ? err.message : '加载平台模型配置失败';
      setError(msg);
      toast.error('加载模型提供方失败', msg);
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.meta.id === activeProviderId || p.isActive) ?? null,
    [providers, activeProviderId],
  );

  const selectedProvider = useMemo(
    () => providers.find((p) => p.meta.id === selectedId) ?? providers[0] ?? null,
    [providers, selectedId],
  );

  const applyUpdate = useCallback(
    (updatedProvider: ProviderSettingsItem, nextActiveId: string) => {
      setActiveProviderId(nextActiveId);
      setProviders((prev) =>
        prev.map((p) => {
          const item = p.meta.id === updatedProvider.meta.id ? updatedProvider : p;
          return {
            ...item,
            isActive: item.meta.id === nextActiveId,
          };
        }),
      );
    },
    [],
  );

  const handleTestSelected = useCallback(
    async (payload: ProviderSubmitPayload): Promise<TestProviderResponse | null> => {
      if (!selectedProvider) return null;
      try {
        return await api.testProvider(selectedProvider.meta.id, payload);
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized();
          return null;
        }
        throw err;
      }
    },
    [selectedProvider, onUnauthorized],
  );

  const handleSaveSelected = useCallback(
    async (payload: ProviderSubmitPayload, setActive: boolean) => {
      if (!selectedProvider) return;
      try {
        const res = await api.updateProviderConfig(selectedProvider.meta.id, {
          ...payload,
          setActive,
        });
        applyUpdate(res.provider, res.activeProviderId);
        toast.success(
          setActive
            ? `已保存并设为全站默认模型「${res.provider.meta.name}」`
            : `已保存「${res.provider.meta.name}」配置`,
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized();
          return;
        }
        toast.error('保存模型配置失败', err instanceof Error ? err.message : undefined);
        throw err;
      }
    },
    [selectedProvider, applyUpdate, onUnauthorized],
  );

  const handleQuickSetDefault = async (provider: ProviderSettingsItem) => {
    if (settingDefault) return;
    if (!isProviderReady(provider)) {
      toast.warning(`请先填写「${provider.meta.name}」的必填密钥并保存`);
      return;
    }
    setSettingDefault(true);
    try {
      const res = await api.updateProviderConfig(provider.meta.id, { setActive: true });
      applyUpdate(res.provider, res.activeProviderId);
      toast.success(`已将「${res.provider.meta.name}」设为全站默认模型提供方`);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('切换全站默认提供方失败', err instanceof Error ? err.message : undefined);
    } finally {
      setSettingDefault(false);
    }
  };

  const activeIsDemoOrUnconfigured =
    !activeProvider ||
    activeProvider.meta.id === 'demo' ||
    !isProviderReady(activeProvider);

  const selectedIsActive = Boolean(
    selectedProvider &&
      (selectedProvider.meta.id === activeProviderId || selectedProvider.isActive),
  );
  const selectedReady = selectedProvider ? isProviderReady(selectedProvider) : false;
  const activeModelName =
    activeProvider &&
    typeof activeProvider.config.model === 'string' &&
    activeProvider.config.model.trim()
      ? activeProvider.config.model.trim()
      : null;

  return (
    <div className="space-y-5">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
            平台内置模型与 API 配置
          </h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            统一维护全站托管模型接口、加密 API Key 与默认推理模型，保存后立即生效
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onNavigatePlugins && (
            <button
              type="button"
              onClick={onNavigatePlugins}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Blocks className="h-3.5 w-3.5" />
              <span>扩展模型插件</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadProviders()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            <span>刷新配置</span>
          </button>
        </div>
      </div>

      {/* 全站托管定位与 BYOK 关系说明横幅 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-focus)]/25 bg-[var(--accent-soft)]/60 px-4 py-3 text-[12px] text-[var(--text-primary)]">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
          <div className="space-y-0.5 leading-relaxed">
            <div>
              此处配置的是<strong>全站平台内置/托管模型 API</strong>；普通用户默认使用此配置，也可在站点允许 BYOK 时自行填写个人密钥。
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-secondary)]">
              <span>
                当前全站默认：
                <strong className="font-medium text-[var(--text-primary)]">
                  {activeProvider ? activeProvider.meta.name : '未设置'}
                </strong>
                {activeModelName && (
                  <code className="ml-1.5 rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                    {activeModelName}
                  </code>
                )}
              </span>
              <span>
                个人 BYOK 策略：
                <strong
                  className={
                    allowUserByok
                      ? 'font-medium text-[var(--status-success)]'
                      : 'font-medium text-[var(--text-muted)]'
                  }
                >
                  {allowUserByok ? '已允许' : '已关闭'}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {onNavigateSettings && (
          <button
            type="button"
            onClick={onNavigateSettings}
            className="shrink-0 text-[11.5px] font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
          >
            调整 BYOK 与额度策略 →
          </button>
        )}
      </div>

      {/* 若当前默认是 demo 或未配置，提示建议配置真实模型 */}
      {!loading && activeIsDemoOrUnconfigured && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-4 py-2.5 text-[12px] text-[var(--status-warning)]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {activeProvider?.meta.id === 'demo'
              ? '当前全站默认提供方为「内置演示模式 (Demo)」，生成结果仅作本地示例。建议在下方配置 OpenAI 兼容接口、Claude 或 Gemini 并设为全站默认。'
              : '当前全站默认模型尚未配置有效密钥，普通用户可能无法发起真实 AI 生成，请尽快完成下方配置并测试连通性。'}
          </span>
        </div>
      )}

      {/* 加载或报错态 */}
      {loading && providers.length === 0 ? (
        <div className="flex h-64 items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-focus)]" />
          <span>正在读取平台模型提供方列表…</span>
        </div>
      ) : error && providers.length === 0 ? (
        <div className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] p-5 text-[13px] text-[var(--status-danger)] space-y-3">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadProviders()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重试</span>
          </button>
        </div>
      ) : (
        /* 主体：左侧/顶部提供方列表 + 右侧配置表单 */
        <div className="flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:flex-row">
          {/* 左侧 / 移动端顶部提供方列表 */}
          <div className="flex shrink-0 flex-row gap-1.5 overflow-x-auto no-scrollbar border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 lg:w-68 lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0">
            {providers.map((item) => {
              const isSelected = selectedProvider?.meta.id === item.meta.id;
              const isActive = item.meta.id === activeProviderId || item.isActive;
              const ready = isProviderReady(item);
              const modelLabel =
                typeof item.config.model === 'string' && item.config.model.trim()
                  ? item.config.model.trim()
                  : null;

              return (
                <button
                  key={item.meta.id}
                  type="button"
                  onClick={() => setSelectedId(item.meta.id)}
                  className={cn(
                    'flex w-52 lg:w-full shrink-0 flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer',
                    isSelected
                      ? 'border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xs'
                      : 'border-transparent hover:bg-[var(--bg-hover)]/75',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {item.meta.name}
                    </span>
                    <span
                      title={isActive ? '当前全站默认' : ready ? '已就绪' : '未配置'}
                      className={cn(
                        'h-2 w-2 shrink-0 rounded-full',
                        isActive
                          ? 'bg-[var(--status-success)]'
                          : ready
                            ? 'bg-[var(--accent-focus)]'
                            : 'bg-[var(--status-warning)]',
                      )}
                    />
                  </div>

                  <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                    {item.meta.id}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {isActive && (
                      <span className="rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                        当前默认
                      </span>
                    )}
                    {ready ? (
                      <span className="rounded border border-[var(--status-success)]/25 bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                        已就绪
                      </span>
                    ) : (
                      <span className="rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-warning)]">
                        未配置
                      </span>
                    )}
                    <span
                      className={cn(
                        'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px]',
                        item.meta.isBuiltin
                          ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                          : 'bg-[var(--accent-soft)] text-[var(--accent-focus)]',
                      )}
                    >
                      {item.meta.isBuiltin ? (
                        <Plug className="h-2.5 w-2.5" />
                      ) : (
                        <Puzzle className="h-2.5 w-2.5" />
                      )}
                      <span>{item.meta.isBuiltin ? '内置' : '插件'}</span>
                    </span>
                  </div>

                  {modelLabel && (
                    <div className="flex items-center gap-1 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                      <Cpu className="h-3 w-3 shrink-0" />
                      <span className="truncate">{modelLabel}</span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* 右侧详情与配置表单 */}
          <div className="min-w-0 flex-1 p-4 sm:p-6">
            {selectedProvider ? (
              <div className="space-y-5">
                {/* 提供方头部信息 */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                        {selectedProvider.meta.name}
                      </h3>
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                        {selectedProvider.meta.id}
                      </span>
                      {selectedIsActive && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-success)]">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>当前全站默认</span>
                        </span>
                      )}
                      {!selectedReady && (
                        <span className="rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warning)]">
                          未配置密钥
                        </span>
                      )}
                    </div>

                    <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                      {selectedProvider.meta.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                      {selectedProvider.meta.supportsStreaming && (
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[var(--text-secondary)]">
                          流式输出
                        </span>
                      )}
                      {selectedProvider.meta.supportsToolCalling && (
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[var(--text-secondary)]">
                          Agent 工具调用
                        </span>
                      )}
                      {selectedProvider.updatedAt && (
                        <span className="text-[var(--text-muted)]">
                          · 更新于 {formatDateTime(selectedProvider.updatedAt)}
                        </span>
                      )}
                    </div>
                  </div>

                  {!selectedIsActive && selectedReady && (
                    <button
                      type="button"
                      disabled={settingDefault}
                      onClick={() => void handleQuickSetDefault(selectedProvider)}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--accent-focus)]/40 bg-[var(--accent-soft)] px-3 text-[12px] font-medium text-[var(--accent-focus)] hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                    >
                      {settingDefault ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Star className="h-3.5 w-3.5" />
                      )}
                      <span>设为全站默认提供方</span>
                    </button>
                  )}
                </div>

                {/* 通用模型配置表单（无 Store 依赖） */}
                <ProviderConfigForm
                  providerId={selectedProvider.meta.id}
                  resetKey={selectedProvider.updatedAt ?? 'none'}
                  schema={selectedProvider.meta.configSchema}
                  initialConfig={selectedProvider.config}
                  maskedSecrets={selectedProvider.maskedSecrets}
                  defaultModels={selectedProvider.meta.defaultModels}
                  emptySchemaHint={
                    selectedIsActive
                      ? '当前提供方无需填写密钥或外部地址，并已设为全站默认提供方。'
                      : '该提供方开箱即用，无需配置 API Key 或外部接口地址；点击下方按钮即可将其设为全站默认提供方。'
                  }
                  onTest={handleTestSelected}
                  onSave={
                    selectedProvider.meta.configSchema.length === 0
                      ? undefined
                      : (payload) => handleSaveSelected(payload, selectedIsActive)
                  }
                  saveLabel={selectedIsActive ? '保存配置' : '仅保存配置'}
                  onSecondarySave={(payload) => handleSaveSelected(payload, true)}
                  secondarySaveLabel={
                    selectedProvider.meta.configSchema.length === 0
                      ? '设为全站默认提供方'
                      : '保存并设为全站默认'
                  }
                  hideSecondarySave={selectedIsActive}
                  footerLeftSlot={
                    <span className="text-[11.5px] text-[var(--text-muted)]">
                      密钥均通过本地密钥保险库加密持久化，不向非管理员客户端明文下发。
                    </span>
                  }
                />
              </div>
            ) : (
              <div className="flex h-56 items-center justify-center text-[13px] text-[var(--text-muted)]">
                暂无可用模型提供方
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
