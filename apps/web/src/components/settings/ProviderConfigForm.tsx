import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Trash2,
} from 'lucide-react';
import type { ProviderConfigField, TestProviderResponse } from '@snapbuild/shared';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';

export interface ProviderFormDraft {
  config: Record<string, string | number | boolean>;
  secrets: Record<string, string>;
  clearSecrets: string[];
}

export interface ProviderSubmitPayload {
  config: Record<string, string | number | boolean>;
  secrets?: Record<string, string>;
  clearSecrets?: string[];
}

export function buildProviderDraftFromSchema(
  schema: ProviderConfigField[],
  existingConfig: Record<string, string | number | boolean>,
): ProviderFormDraft {
  const config: Record<string, string | number | boolean> = {};
  const secrets: Record<string, string> = {};

  for (const field of schema) {
    if (field.secret || field.type === 'password') {
      secrets[field.key] = '';
      continue;
    }
    const existing = existingConfig[field.key];
    if (existing !== undefined) {
      if (
        field.type === 'select' &&
        field.options &&
        field.options.length > 0 &&
        !field.options.some((opt) => opt.value === String(existing))
      ) {
        const customOpt = field.options.find((opt) => opt.value === 'custom');
        config[field.key] = customOpt?.value ?? field.defaultValue ?? field.options[0].value;
      } else {
        config[field.key] = existing;
      }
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

export function cleanProviderSecrets(secrets: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(secrets)) {
    const trimmed = v.trim();
    if (trimmed) out[k] = trimmed;
  }
  return out;
}

export function validateProviderDraft(
  schema: ProviderConfigField[],
  draft: ProviderFormDraft,
  maskedSecrets: Record<string, string>,
): string | null {
  for (const field of schema) {
    if (!field.required) continue;
    if (field.secret || field.type === 'password') {
      const entered = (draft.secrets[field.key] ?? '').trim();
      const hasSaved = Boolean(maskedSecrets[field.key]);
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
}

export interface ProviderConfigFormProps {
  /** 模型商唯一标识，同时用作表单元素 ID 前缀 */
  providerId: string;
  /** 外部刷新标识（如 updatedAt），变更时从 initialConfig 重置草稿 */
  resetKey?: string | number | null;
  /** 配置字段 Schema */
  schema: ProviderConfigField[];
  /** 已保存的非敏感配置 */
  initialConfig: Record<string, string | number | boolean>;
  /** 已保存的掩码密钥映射 */
  maskedSecrets: Record<string, string>;
  /** 推荐模型快捷芯片列表 */
  defaultModels?: Array<{ id: string; label: string }>;
  /** 针对特定字段键名的额外说明文案（例如 baseUrl 的 SSRF 提示） */
  extraFieldHints?: Record<string, string>;
  /** 无可配置字段时的提示说明（如 demo 演示模式） */
  emptySchemaHint?: string;
  /** 表单是否禁用（只读态） */
  disabled?: boolean;
  /** 是否展示「测试连接」按钮（默认 true） */
  showTestButton?: boolean;
  /** 触发连接测试的异步回调 */
  onTest?: (payload: ProviderSubmitPayload) => Promise<TestProviderResponse | null>;
  /** 主保存回调 */
  onSave?: (payload: ProviderSubmitPayload) => Promise<void>;
  /** 主保存按钮文案 */
  saveLabel?: string;
  /** 可选次要保存操作（如「保存并设为全站默认」） */
  onSecondarySave?: (payload: ProviderSubmitPayload) => Promise<void>;
  /** 次要保存按钮文案 */
  secondarySaveLabel?: string;
  /** 隐藏主保存按钮（例如已激活且无 schema 的提供方） */
  hideSaveButton?: boolean;
  /** 隐藏次要保存按钮 */
  hideSecondarySave?: boolean;
  /** 操作栏左侧自定义插槽（当无测试结果时展示） */
  footerLeftSlot?: ReactNode;
  className?: string;
}

export function ProviderConfigForm({
  providerId,
  resetKey,
  schema,
  initialConfig,
  maskedSecrets,
  defaultModels = [],
  extraFieldHints,
  emptySchemaHint = '该提供方开箱即用，无需配置 API Key 或外部接口地址。',
  disabled = false,
  showTestButton = true,
  onTest,
  onSave,
  saveLabel = '保存配置',
  onSecondarySave,
  secondarySaveLabel = '保存并设为全站默认',
  hideSaveButton = false,
  hideSecondarySave = false,
  footerLeftSlot,
  className,
}: ProviderConfigFormProps) {
  const [draft, setDraft] = useState<ProviderFormDraft>(() =>
    buildProviderDraftFromSchema(schema, initialConfig),
  );
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [testing, setTesting] = useState(false);
  const [savingPrimary, setSavingPrimary] = useState(false);
  const [savingSecondary, setSavingSecondary] = useState(false);
  const [testResult, setTestResult] = useState<TestProviderResponse | null>(null);

  const syncSignature = `${providerId}::${String(resetKey ?? 'init')}`;
  const lastSyncedRef = useRef<string>(syncSignature);

  // 仅在切换提供方或服务端配置更新时间戳变更时重建表单草稿，避免打断用户输入
  useEffect(() => {
    if (lastSyncedRef.current === syncSignature) return;
    lastSyncedRef.current = syncSignature;
    setDraft(buildProviderDraftFromSchema(schema, initialConfig));
    setRevealedSecrets({});
    setTestResult(null);
  }, [syncSignature, schema, initialConfig]);

  const isBusy = testing || savingPrimary || savingSecondary;

  const buildPayload = (): ProviderSubmitPayload => {
    const secretsPayload = cleanProviderSecrets(draft.secrets);
    return {
      config: draft.config,
      ...(Object.keys(secretsPayload).length > 0 ? { secrets: secretsPayload } : {}),
      ...(draft.clearSecrets.length > 0 ? { clearSecrets: draft.clearSecrets } : {}),
    };
  };

  const updateConfigField = (key: string, value: string | number | boolean) => {
    setDraft((prev) => ({ ...prev, config: { ...prev.config, [key]: value } }));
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

  const handleTest = async () => {
    if (!onTest || disabled || isBusy) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTest(buildPayload());
      if (res) {
        setTestResult(res);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接测试失败';
      setTestResult({ ok: false, message: msg, latencyMs: 0 });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (kind: 'primary' | 'secondary') => {
    const handler = kind === 'primary' ? onSave : onSecondarySave;
    if (!handler || disabled || isBusy) return;

    const validationErr = validateProviderDraft(schema, draft, maskedSecrets);
    if (validationErr) {
      toast.warning(validationErr);
      return;
    }

    if (kind === 'primary') {
      setSavingPrimary(true);
    } else {
      setSavingSecondary(true);
    }
    try {
      await handler(buildPayload());
      // 保存成功后清空明文密钥输入框与清除标记，等待外部更新 maskedSecrets
      setDraft((prev) => {
        const clearedSecrets: Record<string, string> = {};
        for (const key of Object.keys(prev.secrets)) {
          clearedSecrets[key] = '';
        }
        return { ...prev, secrets: clearedSecrets, clearSecrets: [] };
      });
    } finally {
      if (kind === 'primary') {
        setSavingPrimary(false);
      } else {
        setSavingSecondary(false);
      }
    }
  };

  const showPrimarySave = Boolean(onSave && !hideSaveButton);
  const showSecondarySave = Boolean(onSecondarySave && !hideSecondarySave);
  const showFooter =
    Boolean(footerLeftSlot) ||
    Boolean(testResult) ||
    (showTestButton && Boolean(onTest)) ||
    showPrimarySave ||
    showSecondarySave;

  return (
    <div className={cn('space-y-5', className)}>
      {schema.length === 0 ? (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
          {emptySchemaHint}
        </div>
      ) : (
        <div className="space-y-4">
          {schema.map((field) => {
            const isSecret = Boolean(field.secret || field.type === 'password');
            const savedMask = maskedSecrets[field.key];
            const markedClear = draft.clearSecrets.includes(field.key);
            const revealed = Boolean(revealedSecrets[field.key]);
            const inputId = `provider-${providerId}-field-${field.key}`;

            return (
              <div key={field.key} className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor={inputId}
                    className="text-[12.5px] font-medium text-[var(--text-primary)]"
                  >
                    {field.label}
                    {field.required && <span className="ml-1 text-[var(--status-danger)]">*</span>}
                  </label>

                  {isSecret && savedMask && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {markedClear ? (
                        <span className="rounded bg-[var(--status-danger-soft)] px-1.5 py-0.5 text-[11px] text-[var(--status-danger)]">
                          保存后将清除已存密钥
                        </span>
                      ) : (
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                          已保存：{savedMask}
                        </span>
                      )}
                      {!disabled && (
                        <button
                          type="button"
                          onClick={() => toggleClearSecret(field.key)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>{markedClear ? '撤销清除' : '清空已保存密钥'}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {field.type === 'select' ? (
                  <select
                    id={inputId}
                    disabled={disabled}
                    value={String(draft.config[field.key] ?? '')}
                    onChange={(e) => handleSelectChange(field, e.target.value)}
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-60"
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
                      id={inputId}
                      type={revealed ? 'text' : 'password'}
                      autoComplete="off"
                      disabled={disabled}
                      value={draft.secrets[field.key] ?? ''}
                      onChange={(e) => updateSecretField(field.key, e.target.value)}
                      placeholder={
                        savedMask && !markedClear
                          ? '已保存密钥，留空保持不变或输入新密钥覆盖'
                          : field.placeholder || '请输入密钥…'
                      }
                      className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-60"
                    />
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        setRevealedSecrets((prev) => ({
                          ...prev,
                          [field.key]: !prev[field.key],
                        }))
                      }
                      aria-label={revealed ? '隐藏密钥' : '显示密钥'}
                      className="absolute right-2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
                    >
                      {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                ) : field.type === 'boolean' ? (
                  <label className="inline-flex items-center gap-2.5 cursor-pointer">
                    <button
                      id={inputId}
                      type="button"
                      role="switch"
                      disabled={disabled}
                      aria-checked={Boolean(draft.config[field.key])}
                      onClick={() => updateConfigField(field.key, !draft.config[field.key])}
                      className={cn(
                        'relative h-5 w-9 rounded-full transition-colors cursor-pointer disabled:opacity-50',
                        draft.config[field.key]
                          ? 'bg-[var(--accent-focus)]'
                          : 'bg-[var(--border-strong)]',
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
                    id={inputId}
                    type="number"
                    disabled={disabled}
                    value={String(draft.config[field.key] ?? '')}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      updateConfigField(field.key, Number.isFinite(num) ? num : 0);
                    }}
                    placeholder={field.placeholder}
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono tabular-nums text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-60"
                  />
                ) : (
                  <div className="space-y-1.5">
                    <input
                      id={inputId}
                      type={field.type === 'url' ? 'url' : 'text'}
                      disabled={disabled}
                      value={String(draft.config[field.key] ?? '')}
                      onChange={(e) => updateConfigField(field.key, e.target.value)}
                      placeholder={field.placeholder}
                      className={cn(
                        'h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none disabled:opacity-60',
                        (field.type === 'url' || field.key === 'model') && 'font-mono text-[12.5px]',
                      )}
                    />
                    {field.key === 'model' && defaultModels.length > 0 && !disabled && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-[11px] text-[var(--text-muted)]">推荐模型：</span>
                        {defaultModels.map((m) => (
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
                {extraFieldHints?.[field.key] && (
                  <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    {extraFieldHints[field.key]}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 测试结果反馈条 */}
      {testResult && (
        <div
          className={cn(
            'flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px]',
            testResult.ok
              ? 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)] text-[var(--status-success)]'
              : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
          )}
        >
          {testResult.ok ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <div className="min-w-0 flex-1 break-words">
            <span>{testResult.message}</span>
            {testResult.ok && testResult.latencyMs > 0 && (
              <span className="ml-1.5 font-mono tabular-nums text-[11px] opacity-85">
                · {testResult.latencyMs}ms
              </span>
            )}
          </div>
        </div>
      )}

      {/* 底部操作栏 */}
      {showFooter && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <div className="min-w-0 flex-1">{footerLeftSlot}</div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {showTestButton && onTest && (
              <button
                type="button"
                disabled={disabled || isBusy}
                onClick={() => void handleTest()}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>测试连接</span>
              </button>
            )}

            {showPrimarySave && (
              <button
                type="button"
                disabled={disabled || isBusy}
                onClick={() => void handleSubmit('primary')}
                className={cn(
                  'inline-flex h-8.5 items-center gap-1.5 rounded-lg px-3.5 text-[12.5px] font-medium disabled:opacity-50 transition-colors cursor-pointer',
                  showSecondarySave
                    ? 'border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    : 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)]',
                )}
              >
                {savingPrimary && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{saveLabel}</span>
              </button>
            )}

            {showSecondarySave && (
              <button
                type="button"
                disabled={disabled || isBusy}
                onClick={() => void handleSubmit('secondary')}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {savingSecondary && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{secondarySaveLabel}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
