import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Blocks,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Plug,
  Puzzle,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ProviderConfigField,
  ProviderSettingsItem,
  TestProviderResponse,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { useWorkspaceStore } from '../../stores/useWorkspaceStore';

interface FormDraft {
  config: Record<string, string | number | boolean>;
  secrets: Record<string, string>;
  clearSecrets: string[];
}

function buildInitialDraft(provider: ProviderSettingsItem): FormDraft {
  const config: Record<string, string | number | boolean> = {};
  const secrets: Record<string, string> = {};

  for (const field of provider.meta.configSchema) {
    if (field.secret || field.type === 'password') {
      secrets[field.key] = '';
      continue;
    }
    const existing = provider.config[field.key];
    if (existing !== undefined) {
      config[field.key] = existing;
    } else if (field.defaultValue !== undefined) {
      config[field.key] = field.defaultValue;
    } else if (field.type === 'boolean') {
      config[field.key] = false;
    } else if (field.type === 'number') {
      config[field.key] = 0;
    } else {
      config[field.key] = '';
    }
  }

  return { config, secrets, clearSecrets: [] };
}

export function ModelSettingsModal() {
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const settingsTargetProviderId = useWorkspaceStore((s) => s.settingsTargetProviderId);
  const openMarketplace = useWorkspaceStore((s) => s.openMarketplace);
  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const providersLoading = useWorkspaceStore((s) => s.providersLoading);
  const refreshProviders = useWorkspaceStore((s) => s.refreshProviders);
  const applyProviderUpdate = useWorkspaceStore((s) => s.applyProviderUpdate);

  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<FormDraft>({ config: {}, secrets: {}, clearSecrets: [] });
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<TestProviderResponse | null>(null);
  const initializedProviderIdRef = useRef<string | null>(null);

  // 打开弹窗时定位到指定或当前激活插件并拉取最新列表；关闭时重置初始化标记
  useEffect(() => {
    if (!settingsOpen) {
      initializedProviderIdRef.current = null;
      return;
    }
    setSelectedId(settingsTargetProviderId || activeProviderId || providers[0]?.meta.id || '');
    void refreshProviders();
    // 仅在弹窗开关瞬间触发，避免刷新列表后覆盖用户手动切换的选项卡
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsOpen, settingsTargetProviderId]);

  useEffect(() => {
    if (!settingsOpen || providers.length === 0) return;
    if (!selectedId || !providers.some((p) => p.meta.id === selectedId)) {
      setSelectedId(activeProviderId || providers[0].meta.id);
    }
  }, [settingsOpen, providers, activeProviderId, selectedId]);

  const selectedProvider = useMemo(
    () => providers.find((p) => p.meta.id === selectedId) ?? providers[0] ?? null,
    [providers, selectedId],
  );

  // 仅在弹窗首次加载该插件或用户切换插件时重置草稿，避免后台刷新清空正在编辑的表单
  useEffect(() => {
    if (!settingsOpen || !selectedProvider) return;
    if (initializedProviderIdRef.current === selectedProvider.meta.id) return;
    initializedProviderIdRef.current = selectedProvider.meta.id;
    setDraft(buildInitialDraft(selectedProvider));
    setRevealedSecrets({});
    setTestResult(null);
  }, [settingsOpen, selectedProvider]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [settingsOpen, saving, setSettingsOpen]);

  if (!settingsOpen) return null;

  const updateConfigField = (key: string, value: string | number | boolean) => {
    setDraft((prev) => ({
      ...prev,
      config: { ...prev.config, [key]: value },
    }));
    setTestResult(null);
  };

  const handleSelectChange = (field: ProviderConfigField, nextValue: string) => {
    const matchedOption = field.options?.find((opt) => opt.value === nextValue);
    setDraft((prev) => {
      const nextConfig: Record<string, string | number | boolean> = {
        ...prev.config,
        [field.key]: nextValue,
      };
      if (matchedOption?.presets) {
        for (const [presetKey, presetVal] of Object.entries(matchedOption.presets)) {
          nextConfig[presetKey] = presetVal;
        }
      }
      return { ...prev, config: nextConfig };
    });
    setTestResult(null);
  };

  const updateSecretField = (key: string, value: string) => {
    setDraft((prev) => ({
      ...prev,
      secrets: { ...prev.secrets, [key]: value },
      // 用户输入新密钥时自动取消「待清除」标记
      clearSecrets: value ? prev.clearSecrets.filter((k) => k !== key) : prev.clearSecrets,
    }));
    setTestResult(null);
  };

  const toggleClearSecret = (key: string) => {
    setDraft((prev) => {
      const exists = prev.clearSecrets.includes(key);
      return {
        ...prev,
        secrets: exists ? prev.secrets : { ...prev.secrets, [key]: '' },
        clearSecrets: exists
          ? prev.clearSecrets.filter((k) => k !== key)
          : [...prev.clearSecrets, key],
      };
    });
    setTestResult(null);
  };

  const buildCleanedSecrets = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(draft.secrets)) {
      const trimmed = v.trim();
      if (trimmed) out[k] = trimmed;
    }
    return out;
  };

  const validateRequiredFields = (): string | null => {
    if (!selectedProvider) return '未选择模型插件';
    for (const field of selectedProvider.meta.configSchema) {
      if (!field.required) continue;
      if (field.secret || field.type === 'password') {
        const entered = (draft.secrets[field.key] ?? '').trim();
        const hasSaved = Boolean(selectedProvider.maskedSecrets[field.key]);
        const markedClear = draft.clearSecrets.includes(field.key);
        if (!entered && (!hasSaved || markedClear)) {
          return `请填写必填项「${field.label}」`;
        }
      } else {
        const val = draft.config[field.key];
        if (val === undefined || val === '' || val === null) {
          return `请填写必填项「${field.label}」`;
        }
      }
    }
    return null;
  };

  const handleTestConnection = async () => {
    if (!selectedProvider || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const secretsPayload = buildCleanedSecrets();
      const res = await api.testProvider(selectedProvider.meta.id, {
        config: draft.config,
        secrets: Object.keys(secretsPayload).length > 0 ? secretsPayload : undefined,
        clearSecrets: draft.clearSecrets.length > 0 ? draft.clearSecrets : undefined,
      });
      setTestResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接测试请求失败';
      setTestResult({ ok: false, message: msg, latencyMs: 0 });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndActivate = async () => {
    if (!selectedProvider || saving) return;
    const validationErr = validateRequiredFields();
    if (validationErr) {
      toast.warning(validationErr);
      return;
    }

    setSaving(true);
    try {
      const secretsPayload = buildCleanedSecrets();
      const res = await api.updateProviderConfig(selectedProvider.meta.id, {
        config: draft.config,
        secrets: Object.keys(secretsPayload).length > 0 ? secretsPayload : undefined,
        clearSecrets: draft.clearSecrets.length > 0 ? draft.clearSecrets : undefined,
        setActive: true,
      });
      applyProviderUpdate(res.provider, res.activeProviderId);
      toast.success(`已保存并启用「${res.provider.meta.name}」`);
      setSettingsOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存模型配置失败';
      toast.error('保存配置失败', msg);
    } finally {
      setSaving(false);
    }
  };

  const renderField = (field: ProviderConfigField) => {
    const isSecret = Boolean(field.secret || field.type === 'password');
    const savedMask = selectedProvider?.maskedSecrets[field.key];
    const markedClear = draft.clearSecrets.includes(field.key);
    const revealed = Boolean(revealedSecrets[field.key]);

    return (
      <div key={field.key} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`provider-field-${field.key}`}
            className="text-[12.5px] font-medium text-[var(--text-primary)]"
          >
            {field.label}
            {field.required && <span className="ml-1 text-[var(--status-danger)]">*</span>}
          </label>

          {isSecret && savedMask && (
            <div className="flex items-center gap-2">
              {markedClear ? (
                <span className="rounded bg-[var(--status-danger-soft)] px-1.5 py-0.5 text-[11px] text-[var(--status-danger)]">
                  保存后将清除已存密钥
                </span>
              ) : (
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                  已保存：{savedMask}
                </span>
              )}
              <button
                type="button"
                onClick={() => toggleClearSecret(field.key)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                <span>{markedClear ? '撤销清除' : '清除密钥'}</span>
              </button>
            </div>
          )}
        </div>

        {field.type === 'select' ? (
          <select
            id={`provider-field-${field.key}`}
            value={String(draft.config[field.key] ?? '')}
            onChange={(e) => handleSelectChange(field, e.target.value)}
            className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
          >
            {(field.options ?? []).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : isSecret ? (
          <div className="relative flex items-center">
            <input
              id={`provider-field-${field.key}`}
              type={revealed ? 'text' : 'password'}
              autoComplete="off"
              value={draft.secrets[field.key] ?? ''}
              onChange={(e) => updateSecretField(field.key, e.target.value)}
              placeholder={
                savedMask && !markedClear
                  ? '已保存密钥，留空保持不变或输入新密钥覆盖'
                  : field.placeholder || '请输入密钥…'
              }
              className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
            <button
              type="button"
              onClick={() =>
                setRevealedSecrets((prev) => ({ ...prev, [field.key]: !prev[field.key] }))
              }
              aria-label={revealed ? '隐藏密钥' : '显示密钥'}
              className="absolute right-2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
        ) : field.type === 'boolean' ? (
          <label className="inline-flex items-center gap-2.5 cursor-pointer">
            <button
              id={`provider-field-${field.key}`}
              type="button"
              role="switch"
              aria-checked={Boolean(draft.config[field.key])}
              onClick={() => updateConfigField(field.key, !draft.config[field.key])}
              className={cn(
                'relative h-5 w-9 rounded-full transition-colors cursor-pointer',
                draft.config[field.key] ? 'bg-[var(--accent-focus)]' : 'bg-[var(--border-strong)]',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform',
                  draft.config[field.key] && 'translate-x-4',
                )}
              />
            </button>
            <span className="text-[12.5px] text-[var(--text-secondary)]">
              {draft.config[field.key] ? '已开启' : '已关闭'}
            </span>
          </label>
        ) : field.type === 'number' ? (
          <input
            id={`provider-field-${field.key}`}
            type="number"
            value={String(draft.config[field.key] ?? '')}
            onChange={(e) => {
              const num = Number(e.target.value);
              updateConfigField(field.key, Number.isFinite(num) ? num : 0);
            }}
            placeholder={field.placeholder}
            className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono tabular-nums text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
          />
        ) : (
          <div className="space-y-1.5">
            <input
              id={`provider-field-${field.key}`}
              type={field.type === 'url' ? 'url' : 'text'}
              value={String(draft.config[field.key] ?? '')}
              onChange={(e) => updateConfigField(field.key, e.target.value)}
              placeholder={field.placeholder}
              className={cn(
                'h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none',
                (field.type === 'url' || field.key === 'model') && 'font-mono text-[12.5px]',
              )}
            />
            {field.key === 'model' &&
              selectedProvider &&
              selectedProvider.meta.defaultModels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="text-[11px] text-[var(--text-muted)]">推荐模型：</span>
                  {selectedProvider.meta.defaultModels.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => updateConfigField(field.key, m.id)}
                      className={cn(
                        'rounded border px-2 py-0.5 font-mono text-[11px] transition-colors cursor-pointer',
                        draft.config[field.key] === m.id
                          ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
          </div>
        )}

        {field.description && (
          <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
            {field.description}
          </p>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!saving) setSettingsOpen(false);
      }}
    >
      <div
        className="flex h-[580px] max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4 w-4 text-[var(--text-primary)]" />
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                模型插件与运行模式配置
              </h2>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                支持内置主流模型及 `plugins/providers/` 外部扩展插件，密钥仅保存在本地数据库
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={providersLoading}
              onClick={() => void refreshProviders()}
              title="重新读取插件列表"
              className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', providersLoading && 'animate-spin')} />
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => setSettingsOpen(false)}
              className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 主体：左侧插件列表 + 右侧动态 schema 表单 */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row overflow-hidden">
          {/* 左侧插件清单 */}
          <div className="flex shrink-0 flex-row gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2 sm:w-56 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0">
            {providers.map((item) => {
              const isSelected = selectedProvider?.meta.id === item.meta.id;
              const isActive = item.meta.id === activeProviderId || item.isActive;
              const configured = !item.meta.requiresApiKey || item.isConfigured;

              return (
                <button
                  key={item.meta.id}
                  type="button"
                  onClick={() => setSelectedId(item.meta.id)}
                  className={cn(
                    'flex shrink-0 flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer',
                    isSelected
                      ? 'border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xs'
                      : 'border-transparent hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                      {item.meta.name}
                    </span>
                    {isActive && (
                      <span
                        title="当前已启用"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-success)]"
                      />
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]',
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
                      {item.meta.isBuiltin ? '内置' : '扩展插件'}
                    </span>
                    {!configured && (
                      <span className="text-[10px] text-[var(--status-warning)]">未配置密钥</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* 右侧动态配置表单 */}
          <div className="flex-1 overflow-y-auto p-5">
            {selectedProvider ? (
              <div className="space-y-5">
                <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                      {selectedProvider.meta.name}
                    </h3>
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      {selectedProvider.meta.id}
                    </span>
                    {selectedProvider.meta.id === activeProviderId && (
                      <span className="rounded bg-[var(--status-success)]/15 px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                        当前激活
                      </span>
                    )}
                  </div>
                  <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                    {selectedProvider.meta.description}
                  </p>
                </div>

                {selectedProvider.meta.configSchema.length === 0 ? (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                    该插件开箱即用，无需配置 API Key 或外部地址，点击下方「保存并启用」即可切换使用。
                  </div>
                ) : (
                  <div className="space-y-4">
                    {selectedProvider.meta.configSchema.map((field) => renderField(field))}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-muted)]">
                {providersLoading ? '正在加载插件清单…' : '暂无可用模型插件'}
              </div>
            )}
          </div>
        </div>

        {/* 底部操作栏：快捷跳转插件市场 + 内联测试反馈 + 测试连接 + 保存并启用 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {testResult ? (
              <div
                className={cn(
                  'inline-flex max-w-full items-center gap-2 rounded-md border px-2.5 py-1 text-[12px]',
                  testResult.ok
                    ? 'border-[var(--status-success)]/35 bg-[var(--status-success)]/10 text-[var(--status-success)]'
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
                  <span className="shrink-0 font-mono tabular-nums text-[11px] opacity-85">
                    · {testResult.latencyMs}ms
                  </span>
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setSettingsOpen(false);
                  openMarketplace('provider');
                }}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <Blocks className="h-3.5 w-3.5" />
                <span>打开插件与能力市场 →</span>
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={!selectedProvider || testing || saving}
              onClick={() => void handleTestConnection()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>测试连接</span>
            </button>

            <button
              type="button"
              disabled={!selectedProvider || saving}
              onClick={() => void handleSaveAndActivate()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>保存并启用</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
