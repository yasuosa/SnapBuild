import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Route,
  Server,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ProviderConfigField,
  TestProviderResponse,
  UserByokProviderItem,
  UserByokSettingsResponse,
} from '@snapbuild/shared';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useAuthStore } from '../../stores/useAuthStore';
import { toast } from '../../stores/useToastStore';
import {
  DRAFT_ROUTING_KEY,
  isProviderVisionCapable,
  resolveEffectivePlatformRouting,
  sanitizeSessionRoutingOverride,
  useWorkspaceStore,
} from '../../stores/useWorkspaceStore';

type SettingsTab = 'byok' | 'global';

interface FormDraft {
  config: Record<string, string | number | boolean>;
  secrets: Record<string, string>;
  clearSecrets: string[];
}

interface ByokProviderMetaFallback {
  id: string;
  name: string;
  description: string;
  defaultModels: Array<{ id: string; label: string }>;
  configSchema: ProviderConfigField[];
}

const BYOK_PROVIDER_IDS = ['openai-compatible', 'claude', 'gemini'] as const;
const BYOK_SSRF_HINT = '个人自带 Key 仅支持公网 HTTPS/HTTP 模型接口，已禁止本机回环与内网地址';

const BYOK_FALLBACK_META: Record<string, ByokProviderMetaFallback> = {
  'openai-compatible': {
    id: 'openai-compatible',
    name: 'OpenAI 兼容接口',
    description: '支持 DeepSeek、OpenAI、OpenRouter 及任意公网 OpenAI 协议兼容服务',
    defaultModels: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)' },
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'gpt-4.1', label: 'GPT-4.1' },
    ],
    configSchema: [
      {
        key: 'preset',
        label: '服务商预设',
        type: 'select',
        defaultValue: 'deepseek',
        description: '选择预设将自动填充接口地址与推荐模型',
        options: [
          {
            label: 'DeepSeek',
            value: 'deepseek',
            presets: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
          },
          {
            label: 'OpenAI',
            value: 'openai',
            presets: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
          },
          {
            label: 'OpenRouter',
            value: 'openrouter',
            presets: {
              baseUrl: 'https://openrouter.ai/api/v1',
              model: 'anthropic/claude-3.7-sonnet',
            },
          },
          { label: '自定义', value: 'custom' },
        ],
      },
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: 'https://api.deepseek.com/v1',
        placeholder: 'https://api.deepseek.com/v1',
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        secret: true,
        required: true,
        placeholder: 'sk-...',
      },
      {
        key: 'model',
        label: '模型名称',
        type: 'text',
        required: true,
        defaultValue: 'deepseek-chat',
        placeholder: 'deepseek-chat / gpt-4o',
      },
    ],
  },
  claude: {
    id: 'claude',
    name: 'Anthropic Claude',
    description: '直连 Anthropic Messages API，支持 Claude 系列原生流式与工具调用',
    defaultModels: [
      { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
      { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet' },
      { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku' },
    ],
    configSchema: [
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: 'https://api.anthropic.com',
        placeholder: 'https://api.anthropic.com',
      },
      {
        key: 'apiKey',
        label: 'Anthropic API Key',
        type: 'password',
        secret: true,
        required: true,
        placeholder: 'sk-ant-...',
      },
      {
        key: 'model',
        label: '默认模型',
        type: 'text',
        required: true,
        defaultValue: 'claude-sonnet-4-20250514',
        placeholder: 'claude-sonnet-4-20250514',
      },
    ],
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    description: '直连 Google Gemini 原生流式 API，长上下文与响应速度兼备',
    defaultModels: [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
    ],
    configSchema: [
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: 'https://generativelanguage.googleapis.com',
        placeholder: 'https://generativelanguage.googleapis.com',
      },
      {
        key: 'apiKey',
        label: 'Gemini API Key',
        type: 'password',
        secret: true,
        required: true,
        placeholder: 'AIza...',
      },
      {
        key: 'model',
        label: '默认模型',
        type: 'text',
        required: true,
        defaultValue: 'gemini-2.5-flash',
        placeholder: 'gemini-2.5-flash',
      },
    ],
  },
};

/**
 * 个人 BYOK 受后端 SSRF 防护禁止本机回环与内网地址，前端隐藏会被拦截的 Ollama 本地预设。
 */
function sanitizeByokConfigSchema(schema: ProviderConfigField[]): ProviderConfigField[] {
  return schema.map((field) => {
    if (field.type === 'select' && field.options) {
      const filteredOptions = field.options.filter((opt) => opt.value !== 'ollama');
      const nextDefault =
        field.defaultValue === 'ollama'
          ? (filteredOptions[0]?.value ?? 'custom')
          : field.defaultValue;
      return {
        ...field,
        ...(nextDefault !== undefined ? { defaultValue: nextDefault } : {}),
        options: filteredOptions,
      };
    }
    if (field.key === 'apiKey' && field.description && /ollama/i.test(field.description)) {
      return {
        ...field,
        required: true,
        description: '请填写公网模型服务商提供的 API Key',
      };
    }
    return field;
  });
}

function buildDraftFromSchema(
  schema: ProviderConfigField[],
  existingConfig: Record<string, string | number | boolean>,
): FormDraft {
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

function cleanSecretsMap(secrets: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(secrets)) {
    const trimmed = v.trim();
    if (trimmed) out[k] = trimmed;
  }
  return out;
}

function validateDraftBySchema(
  schema: ProviderConfigField[],
  draft: FormDraft,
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

export function ModelSettingsModal() {
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const settingsTargetProviderId = useWorkspaceStore((s) => s.settingsTargetProviderId);
  const settingsInitialTab = useWorkspaceStore((s) => s.settingsInitialTab);
  const providers = useWorkspaceStore((s) => s.providers);
  const activeProviderId = useWorkspaceStore((s) => s.activeProviderId);
  const providersLoading = useWorkspaceStore((s) => s.providersLoading);
  const canEditGlobal = useWorkspaceStore((s) => s.canEditGlobal);
  const allowUserByokFromStore = useWorkspaceStore((s) => s.allowUserByok);
  const currentSession = useWorkspaceStore((s) => s.currentSession);
  const modelRouting = useWorkspaceStore((s) => s.modelRouting);
  const sessionRoutingOverrides = useWorkspaceStore((s) => s.sessionRoutingOverrides);
  const setSessionRoutingOverride = useWorkspaceStore((s) => s.setSessionRoutingOverride);
  const clearSessionRoutingOverride = useWorkspaceStore((s) => s.clearSessionRoutingOverride);
  const refreshProviders = useWorkspaceStore((s) => s.refreshProviders);
  const refreshModelRouting = useWorkspaceStore((s) => s.refreshModelRouting);

  const authenticated = useAuthStore((s) => s.authenticated);
  const user = useAuthStore((s) => s.user);
  const isAdminSession = useAuthStore((s) => s.isAdminSession);
  const authConfig = useAuthStore((s) => s.authConfig);
  const quota = useAuthStore((s) => s.quota);
  const refreshQuota = useAuthStore((s) => s.refreshQuota);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const isAdmin = canEditGlobal || isAdminSession || user?.role === 'admin';

  // 个人 BYOK 状态
  const [byokSettings, setByokSettings] = useState<UserByokSettingsResponse | null>(null);
  const [byokLoading, setByokLoading] = useState(false);
  const [byokToggling, setByokToggling] = useState(false);
  const [byokSelectedId, setByokSelectedId] = useState<string>('openai-compatible');
  const [byokDraft, setByokDraft] = useState<FormDraft>({
    config: {},
    secrets: {},
    clearSecrets: [],
  });
  const [byokTesting, setByokTesting] = useState(false);
  const [byokSaving, setByokSaving] = useState(false);
  const [byokDeleting, setByokDeleting] = useState(false);
  const [byokTestResult, setByokTestResult] = useState<TestProviderResponse | null>(null);
  const [byokRevealedSecrets, setByokRevealedSecrets] = useState<Record<string, boolean>>({});
  const initializedByokKeyRef = useRef<string | null>(null);

  // 全站托管模型只读浏览状态（全局模型写操作统一收归 /admin/models）
  const [selectedGlobalId, setSelectedGlobalId] = useState<string>('');
  const [routingSectionOpen, setRoutingSectionOpen] = useState<boolean>(true);

  const effectiveAllowByok =
    byokSettings?.allowUserByok ??
    (allowUserByokFromStore !== false &&
      authConfig.allowUserByok !== false &&
      quota?.allowUserByok !== false);
  const canShowByokTab = authenticated && effectiveAllowByok !== false;

  const [activeTab, setActiveTab] = useState<SettingsTab>('global');

  const isBusy = byokSaving || byokDeleting || byokToggling;

  const loadByokSettings = useCallback(async () => {
    if (!authenticated) return;
    setByokLoading(true);
    try {
      const res = await api.getMyByokSettings();
      setByokSettings(res);
      setByokSelectedId((prev) => {
        if (prev && res.providers.some((p) => p.providerId === prev)) return prev;
        return res.activeProviderId || res.providers[0]?.providerId || 'openai-compatible';
      });
    } catch {
      // 若接口暂不可用，保留默认列表供展示
    } finally {
      setByokLoading(false);
    }
  }, [authenticated]);

  // 弹窗打开瞬间初始化 Tab、目标插件并拉取最新数据
  useEffect(() => {
    if (!settingsOpen) {
      initializedByokKeyRef.current = null;
      setByokTestResult(null);
      return;
    }

    const nextTab: SettingsTab = (() => {
      if (settingsInitialTab === 'byok' && canShowByokTab) return 'byok';
      if (settingsInitialTab === 'global') return 'global';
      if (settingsTargetProviderId) return 'global';
      if (canShowByokTab) return 'byok';
      return 'global';
    })();

    setActiveTab(nextTab);
    setSelectedGlobalId(
      settingsTargetProviderId || activeProviderId || providers[0]?.meta.id || '',
    );
    void refreshProviders();
    void refreshModelRouting();
    if (authenticated) {
      void loadByokSettings();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsOpen, settingsTargetProviderId, settingsInitialTab]);

  // 如果站点动态关闭了 BYOK，回退到全站视图
  useEffect(() => {
    if (settingsOpen && activeTab === 'byok' && !canShowByokTab) {
      setActiveTab('global');
    }
  }, [settingsOpen, activeTab, canShowByokTab]);

  useEffect(() => {
    if (!settingsOpen || providers.length === 0) return;
    if (!selectedGlobalId || !providers.some((p) => p.meta.id === selectedGlobalId)) {
      setSelectedGlobalId(activeProviderId || providers[0].meta.id);
    }
  }, [settingsOpen, providers, activeProviderId, selectedGlobalId]);

  const selectedGlobalProvider = useMemo(
    () => providers.find((p) => p.meta.id === selectedGlobalId) ?? providers[0] ?? null,
    [providers, selectedGlobalId],
  );

  // 合并 BYOK provider 清单（保底提供 openai-compatible / claude / gemini 三项）
  const byokProviderList = useMemo<UserByokProviderItem[]>(() => {
    const map = new Map<string, UserByokProviderItem>();
    for (const item of byokSettings?.providers ?? []) {
      map.set(item.providerId, item);
    }
    for (const id of BYOK_PROVIDER_IDS) {
      if (!map.has(id)) {
        const globalMeta = providers.find((p) => p.meta.id === id)?.meta;
        map.set(id, {
          providerId: id,
          name: globalMeta?.name ?? BYOK_FALLBACK_META[id]?.name ?? id,
          isConfigured: false,
          isActive: false,
          config: {},
          maskedSecrets: {},
          updatedAt: null,
        });
      }
    }
    return Array.from(map.values());
  }, [byokSettings, providers]);

  const selectedByokItem = useMemo(
    () =>
      byokProviderList.find((p) => p.providerId === byokSelectedId) ?? byokProviderList[0] ?? null,
    [byokProviderList, byokSelectedId],
  );

  const selectedByokMeta = useMemo<ByokProviderMetaFallback | null>(() => {
    if (!selectedByokItem) return null;
    const fromGlobal = providers.find((p) => p.meta.id === selectedByokItem.providerId)?.meta;
    if (fromGlobal && fromGlobal.configSchema.length > 0) {
      const sanitizedDescription =
        fromGlobal.id === 'openai-compatible' && /ollama/i.test(fromGlobal.description)
          ? BYOK_FALLBACK_META['openai-compatible'].description
          : fromGlobal.description;
      return {
        id: fromGlobal.id,
        name: fromGlobal.name,
        description: sanitizedDescription,
        defaultModels: fromGlobal.defaultModels.filter((m) => !/ollama/i.test(m.label)),
        configSchema: sanitizeByokConfigSchema(fromGlobal.configSchema),
      };
    }
    const fallback = BYOK_FALLBACK_META[selectedByokItem.providerId];
    if (fallback) {
      return {
        ...fallback,
        configSchema: sanitizeByokConfigSchema(fallback.configSchema),
      };
    }
    return {
      id: selectedByokItem.providerId,
      name: selectedByokItem.name,
      description: '使用你自己的 API Key 直接请求模型服务，不计入站点每日配额。',
      defaultModels: [],
      configSchema: [
        {
          key: 'baseUrl',
          label: '接口 Base URL',
          type: 'url',
          required: false,
          placeholder: 'https://...',
        },
        {
          key: 'apiKey',
          label: 'API Key',
          type: 'password',
          secret: true,
          required: true,
          placeholder: '请输入 API Key…',
        },
        {
          key: 'model',
          label: '模型名称',
          type: 'text',
          required: true,
          placeholder: '请输入模型名称…',
        },
      ],
    };
  }, [selectedByokItem, providers]);

  // 仅在首次加载或切换个人 BYOK 插件（或服务端更新时间戳变更）时同步 BYOK 草稿
  useEffect(() => {
    if (!settingsOpen || !selectedByokItem || !selectedByokMeta) return;
    const key = `${selectedByokItem.providerId}:${selectedByokItem.updatedAt ?? 'none'}`;
    if (initializedByokKeyRef.current === key) return;
    initializedByokKeyRef.current = key;
    setByokDraft(buildDraftFromSchema(selectedByokMeta.configSchema, selectedByokItem.config));
    setByokRevealedSecrets({});
    setByokTestResult(null);
  }, [settingsOpen, selectedByokItem, selectedByokMeta]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [settingsOpen, isBusy, setSettingsOpen]);

  if (!settingsOpen) return null;

  // ========== BYOK 表单与交互处理 ==========

  const handleToggleUsePersonalKey = async () => {
    if (byokToggling) return;
    const nextVal = !(byokSettings?.usePersonalKey ?? false);
    const hasAnyConfigured = byokProviderList.some((p) => p.isConfigured);
    if (nextVal && !hasAnyConfigured) {
      toast.info('请先在下方填写并保存至少一个模型密钥', '保存后将自动开启个人自带 Key 模式');
      return;
    }
    setByokToggling(true);
    try {
      const updated = await api.toggleMyByok(nextVal);
      setByokSettings(updated);
      await refreshQuota();
      toast.success(
        updated.usePersonalKey
          ? '已开启个人自带 Key 模式（不消耗站点每日额度）'
          : '已切回站点托管模型额度',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '切换个人 Key 模式失败';
      toast.error('切换失败', msg);
    } finally {
      setByokToggling(false);
    }
  };

  const handleTestByok = async () => {
    if (!selectedByokItem || byokTesting) return;
    setByokTesting(true);
    setByokTestResult(null);
    try {
      const secretsPayload = cleanSecretsMap(byokDraft.secrets);
      const res = await api.testMyByokProvider(selectedByokItem.providerId, {
        config: byokDraft.config,
        secrets: Object.keys(secretsPayload).length > 0 ? secretsPayload : undefined,
        clearSecrets: byokDraft.clearSecrets.length > 0 ? byokDraft.clearSecrets : undefined,
      });
      setByokTestResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接测试失败';
      setByokTestResult({ ok: false, message: msg, latencyMs: 0 });
    } finally {
      setByokTesting(false);
    }
  };

  const handleSaveByok = async () => {
    if (!selectedByokItem || !selectedByokMeta || byokSaving) return;
    const validationErr = validateDraftBySchema(
      selectedByokMeta.configSchema,
      byokDraft,
      selectedByokItem.maskedSecrets,
    );
    if (validationErr) {
      toast.warning(validationErr);
      return;
    }
    setByokSaving(true);
    try {
      const secretsPayload = cleanSecretsMap(byokDraft.secrets);
      const updated = await api.updateMyByokProvider(selectedByokItem.providerId, {
        config: byokDraft.config,
        secrets: Object.keys(secretsPayload).length > 0 ? secretsPayload : undefined,
        clearSecrets: byokDraft.clearSecrets.length > 0 ? byokDraft.clearSecrets : undefined,
        setActive: true,
        usePersonalKey: true,
      });
      setByokSettings(updated);
      initializedByokKeyRef.current = null;
      await refreshQuota();
      toast.success(`已保存并启用个人「${selectedByokMeta.name}」密钥`);
      setSettingsOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存个人密钥失败';
      toast.error('保存失败', msg);
    } finally {
      setByokSaving(false);
    }
  };

  const handleDeleteByok = async () => {
    if (!selectedByokItem || byokDeleting) return;
    setByokDeleting(true);
    setByokTestResult(null);
    try {
      const updated = await api.deleteMyByokProvider(selectedByokItem.providerId);
      setByokSettings(updated);
      initializedByokKeyRef.current = null;
      await refreshQuota();
      toast.success(`已清除「${selectedByokItem.name}」的个人密钥`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '清除个人密钥失败';
      toast.error('清除失败', msg);
    } finally {
      setByokDeleting(false);
    }
  };

  const openAdminModels = () => {
    window.open('/admin/models', '_blank', 'noopener,noreferrer');
  };

  // ========== 共享动态字段渲染器 ==========

  const renderSchemaField = (params: {
    prefix: string;
    field: ProviderConfigField;
    draft: FormDraft;
    setDraft: React.Dispatch<React.SetStateAction<FormDraft>>;
    maskedSecrets: Record<string, string>;
    revealedSecrets: Record<string, boolean>;
    setRevealedSecrets: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
    defaultModels: Array<{ id: string; label: string }>;
    clearTestResult: () => void;
    extraFieldHints?: Record<string, string>;
  }) => {
    const {
      prefix,
      field,
      draft,
      setDraft,
      maskedSecrets,
      revealedSecrets,
      setRevealedSecrets,
      defaultModels,
      clearTestResult,
      extraFieldHints,
    } = params;
    const isSecret = Boolean(field.secret || field.type === 'password');
    const savedMask = maskedSecrets[field.key];
    const markedClear = draft.clearSecrets.includes(field.key);
    const revealed = Boolean(revealedSecrets[field.key]);
    const inputId = `${prefix}-field-${field.key}`;

    const updateConfigField = (key: string, value: string | number | boolean) => {
      setDraft((prev) => ({ ...prev, config: { ...prev.config, [key]: value } }));
      clearTestResult();
    };

    const handleSelectChange = (nextValue: string) => {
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
      clearTestResult();
    };

    const updateSecretField = (value: string) => {
      setDraft((prev) => ({
        ...prev,
        secrets: { ...prev.secrets, [field.key]: value },
        clearSecrets: value ? prev.clearSecrets.filter((k) => k !== field.key) : prev.clearSecrets,
      }));
      clearTestResult();
    };

    const toggleClearSecret = () => {
      setDraft((prev) => {
        const exists = prev.clearSecrets.includes(field.key);
        return {
          ...prev,
          secrets: exists ? prev.secrets : { ...prev.secrets, [field.key]: '' },
          clearSecrets: exists
            ? prev.clearSecrets.filter((k) => k !== field.key)
            : [...prev.clearSecrets, field.key],
        };
      });
      clearTestResult();
    };

    return (
      <div key={field.key} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={inputId}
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
                onClick={toggleClearSecret}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                <span>{markedClear ? '撤销清除' : '标记清除'}</span>
              </button>
            </div>
          )}
        </div>

        {field.type === 'select' ? (
          <select
            id={inputId}
            value={String(draft.config[field.key] ?? '')}
            onChange={(e) => handleSelectChange(e.target.value)}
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
              id={inputId}
              type={revealed ? 'text' : 'password'}
              autoComplete="off"
              value={draft.secrets[field.key] ?? ''}
              onChange={(e) => updateSecretField(e.target.value)}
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
              id={inputId}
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
            id={inputId}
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
              id={inputId}
              type={field.type === 'url' ? 'url' : 'text'}
              value={String(draft.config[field.key] ?? '')}
              onChange={(e) => updateConfigField(field.key, e.target.value)}
              placeholder={field.placeholder}
              className={cn(
                'h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none',
                (field.type === 'url' || field.key === 'model') && 'font-mono text-[12.5px]',
              )}
            />
            {field.key === 'model' && defaultModels.length > 0 && (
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
  };

  const renderTestFeedback = (res: TestProviderResponse) => (
    <div
      className={cn(
        'inline-flex max-w-full items-center gap-2 rounded-md border px-2.5 py-1 text-[12px]',
        res.ok
          ? 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)] text-[var(--status-success)]'
          : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
      )}
    >
      {res.ok ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
      ) : (
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
      )}
      <span className="truncate">{res.message}</span>
      {res.ok && res.latencyMs > 0 && (
        <span className="shrink-0 font-mono tabular-nums text-[11px] opacity-85">
          · {res.latencyMs}ms
        </span>
      )}
    </div>
  );

  const selectedGlobalModelName =
    selectedGlobalProvider &&
    typeof selectedGlobalProvider.config.model === 'string' &&
    selectedGlobalProvider.config.model
      ? selectedGlobalProvider.config.model
      : null;

  // ========== 本会话模型分工（思考 / 执行 / 视觉组合）状态解析 ==========
  const routingKey = currentSession?.id ?? DRAFT_ROUTING_KEY;
  const sessionOverride = sanitizeSessionRoutingOverride(sessionRoutingOverrides[routingKey]);
  const isPersonalByokActive = Boolean(
    authenticated && (byokSettings ? byokSettings.usePersonalKey : quota?.isByokActive),
  );

  const readyPlatformProviders = providers.filter(
    (p) => !p.meta.requiresApiKey || p.isConfigured,
  );
  const readyVisionPlatformProviders = readyPlatformProviders.filter((p) =>
    isProviderVisionCapable(p),
  );
  const configuredByokProviders = byokProviderList.filter((p) => p.isConfigured);

  const platformDefaultRouting = resolveEffectivePlatformRouting({
    providers,
    activeProviderId,
    modelRouting,
    sessionOverride: null,
  });
  const effectivePlatformRouting = resolveEffectivePlatformRouting({
    providers,
    activeProviderId,
    modelRouting,
    sessionOverride,
  });

  const activeByokDefaultItem =
    byokProviderList.find(
      (p) => p.providerId === byokSettings?.activeProviderId || (p.isConfigured && p.isActive),
    ) ??
    configuredByokProviders[0] ??
    null;

  const activeByokDefaultLabel = activeByokDefaultItem
    ? `${activeByokDefaultItem.name}${
        typeof activeByokDefaultItem.config.model === 'string' &&
        activeByokDefaultItem.config.model.trim()
          ? ` · ${activeByokDefaultItem.config.model.trim()}`
          : ''
      }`
    : '尚未配置个人渠道';

  const platformThinkingDefaultLabel = `${platformDefaultRouting.thinking.providerName}${
    platformDefaultRouting.thinking.model ? ` · ${platformDefaultRouting.thinking.model}` : ''
  } ${platformDefaultRouting.thinking.supportsVision ? '[多模态]' : '[纯文本]'}`;
  const platformExecutionDefaultLabel = `${platformDefaultRouting.execution.providerName}${
    platformDefaultRouting.execution.model ? ` · ${platformDefaultRouting.execution.model}` : ''
  } ${platformDefaultRouting.execution.supportsVision ? '[多模态]' : '[纯文本]'}`;
  const platformVisionDefaultLabel = platformDefaultRouting.vision
    ? `${platformDefaultRouting.vision.providerName}${
        platformDefaultRouting.vision.model ? ` · ${platformDefaultRouting.vision.model}` : ''
      }`
    : null;

  const selectableRoleProviders: Array<{ id: string; label: string }> = isPersonalByokActive
    ? configuredByokProviders.map((item) => {
        const model =
          typeof item.config.model === 'string' && item.config.model.trim()
            ? item.config.model.trim()
            : '';
        return {
          id: item.providerId,
          label: model ? `${item.name} · ${model}` : item.name,
        };
      })
    : readyPlatformProviders.map((item) => {
        const model =
          typeof item.config.model === 'string' && item.config.model.trim()
            ? item.config.model.trim()
            : '';
        const visionTag = isProviderVisionCapable(item) ? '[多模态]' : '[纯文本]';
        return {
          id: item.meta.id,
          label: `${model ? `${item.meta.name} · ${model}` : item.meta.name} ${visionTag}`,
        };
      });

  const selectableVisionProviders: Array<{ id: string; label: string }> = isPersonalByokActive
    ? configuredByokProviders.map((item) => {
        const model =
          typeof item.config.model === 'string' && item.config.model.trim()
            ? item.config.model.trim()
            : '';
        return {
          id: item.providerId,
          label: model ? `${item.name} · ${model}` : item.name,
        };
      })
    : readyVisionPlatformProviders.map((item) => {
        const model =
          typeof item.config.model === 'string' && item.config.model.trim()
            ? item.config.model.trim()
            : '';
        return {
          id: item.meta.id,
          label: `${model ? `${item.meta.name} · ${model}` : item.meta.name} [多模态]`,
        };
      });

  const thinkingSelectValue =
    sessionOverride?.thinkingProviderId &&
    selectableRoleProviders.some((p) => p.id === sessionOverride.thinkingProviderId)
      ? sessionOverride.thinkingProviderId
      : '';
  const executionSelectValue =
    sessionOverride?.executionProviderId &&
    selectableRoleProviders.some((p) => p.id === sessionOverride.executionProviderId)
      ? sessionOverride.executionProviderId
      : '';
  const visionSelectValue =
    sessionOverride?.visionProviderId &&
    selectableVisionProviders.some((p) => p.id === sessionOverride.visionProviderId)
      ? sessionOverride.visionProviderId
      : '';

  const effectiveDualAgentEnabled =
    sessionOverride?.enableDualAgent !== undefined
      ? sessionOverride.enableDualAgent
      : isPersonalByokActive
        ? false
        : Boolean(modelRouting?.enableDualAgent);

  const effectiveVisionBridgeEnabled =
    sessionOverride?.enableVisionBridge !== undefined
      ? sessionOverride.enableVisionBridge
      : isPersonalByokActive
        ? Boolean(visionSelectValue)
        : effectivePlatformRouting.enableVisionBridge;

  const hasPureTextRoleSelected =
    !isPersonalByokActive &&
    (!effectivePlatformRouting.thinking.supportsVision ||
      !effectivePlatformRouting.execution.supportsVision);

  const effectiveVisionReadyTarget =
    !isPersonalByokActive &&
    effectivePlatformRouting.vision &&
    effectivePlatformRouting.vision.ready &&
    effectivePlatformRouting.vision.supportsVision
      ? effectivePlatformRouting.vision
      : null;

  const hasMismatchOverrideInCurrentMode = Boolean(
    (sessionOverride?.thinkingProviderId && !thinkingSelectValue) ||
      (sessionOverride?.executionProviderId && !executionSelectValue) ||
      (sessionOverride?.visionProviderId && !visionSelectValue),
  );

  const renderVisionBadge = (supportsVision: boolean, labelMulti = '多模态') =>
    supportsVision ? (
      <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:border-indigo-400/30 dark:bg-indigo-400/15 dark:text-indigo-300">
        <Eye className="h-2.5 w-2.5" />
        <span>{labelMulti}</span>
      </span>
    ) : (
      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
        纯文本
      </span>
    );

  const handleResetSessionRouting = () => {
    clearSessionRoutingOverride(routingKey);
    toast.info(
      isPersonalByokActive ? '已恢复个人默认模型分工' : '已恢复跟随平台默认分工',
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!isBusy) setSettingsOpen(false);
      }}
    >
      <div
        className="flex h-[min(720px,92dvh)] max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4 w-4 text-[var(--text-primary)]" />
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                模型与密钥设置
              </h2>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                {canShowByokTab
                  ? '支持配置个人自带 Key (BYOK) 无限生成，或查看站点托管模型状态'
                  : '查看与管理站点模型插件及运行模式，密钥均加密保存在本地数据库'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={providersLoading || byokLoading}
              onClick={() => {
                void refreshProviders();
                void refreshModelRouting();
                if (authenticated) void loadByokSettings();
              }}
              title="刷新模型配置"
              className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', (providersLoading || byokLoading) && 'animate-spin')}
              />
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setSettingsOpen(false)}
              aria-label="关闭模型设置"
              className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 极简双 Tab 切换条（个人 BYOK + 全站托管模型） */}
        {canShowByokTab && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-5 py-2">
            <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('byok')}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors cursor-pointer',
                  activeTab === 'byok'
                    ? 'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>个人自带 Key (BYOK)</span>
                {byokSettings?.usePersonalKey && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('global')}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors cursor-pointer',
                  activeTab === 'global'
                    ? 'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                    : 'border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Server className="h-3.5 w-3.5" />
                <span>平台托管模型</span>
                <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-muted)]">
                  概览
                </span>
              </button>
            </div>

            {activeTab === 'byok' && byokSettings?.usePersonalKey && (
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-success)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" />
                <span>个人 Key 已生效</span>
              </span>
            )}
          </div>
        )}

        {/* ==================== 本会话模型分工（思考 / 执行 / 视觉组合）分区 ==================== */}
        <div className="shrink-0 max-h-[45dvh] overflow-y-auto border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-4 py-2.5 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setRoutingSectionOpen((prev) => !prev)}
              className="flex min-w-0 items-center gap-1.5 text-left cursor-pointer"
            >
              <Route className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                本会话模型分工（思考 / 执行 / 视觉）
              </span>
              <span className="hidden sm:inline shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                {currentSession ? '当前会话生效' : '新建会话草稿'}
              </span>
              {sessionOverride && (
                <span className="shrink-0 rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
                  已自定义
                </span>
              )}
              {routingSectionOpen ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              )}
            </button>

            <div className="flex flex-wrap items-center gap-2">
              {sessionOverride && (
                <button
                  type="button"
                  onClick={handleResetSessionRouting}
                  className="inline-flex h-6.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>{isPersonalByokActive ? '恢复个人默认' : '恢复跟随平台默认'}</span>
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={openAdminModels}
                  title="将在新标签打开管理后台修改全站默认思考/执行/视觉组合模型分工"
                  className="inline-flex h-6.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)]/70 px-2 text-[11px] font-medium text-[var(--accent-focus)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                >
                  <span>前往后台修改全站默认分工</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {routingSectionOpen && (
            <div className="mt-2.5 space-y-2.5">
              {isPersonalByokActive && (
                <div className="flex items-start gap-1.5 rounded-lg border border-[var(--status-success)]/30 bg-[var(--status-success-soft)]/80 px-2.5 py-1.5 text-[11px] leading-snug text-[var(--status-success)]">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    已开启个人 BYOK：个人密钥与平台密钥严格隔离，此处仅从你已配置的个人 BYOK 渠道（
                    {configuredByokProviders.length} 个）中选择模型分工。
                  </span>
                </div>
              )}

              {hasMismatchOverrideInCurrentMode && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]">
                  <span>当前会话曾指定其他密钥池或已不可用的模型渠道，已自动回退默认，可重新选择或一键恢复。</span>
                </div>
              )}

              {/* 纯文本模型引导组合多模态视觉模型提示 */}
              {hasPureTextRoleSelected && (
                <div className="flex items-start gap-1.5 rounded-lg border border-indigo-500/25 bg-indigo-500/8 px-2.5 py-1.5 text-[11px] leading-snug text-[var(--text-secondary)] dark:border-indigo-400/25 dark:bg-indigo-400/12">
                  <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                  <span>
                    {effectiveVisionReadyTarget && effectiveVisionBridgeEnabled
                      ? `当前已选纯文本模型，上传图片时将自动组合视觉模型（${effectiveVisionReadyTarget.model || effectiveVisionReadyTarget.providerName}）解析图片。`
                      : effectiveVisionReadyTarget && !effectiveVisionBridgeEnabled
                        ? '当前已选纯文本模型，开启下方「纯文本模型自动组合视觉模型」开关即可由视觉模型自动看图。'
                        : '当前已选纯文本模型，可在此组合一个多模态模型负责看图。'}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {/* 1. 思考 / 规划模型 */}
                <div className="min-w-0 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <label
                      htmlFor="session-routing-thinking"
                      className="inline-flex min-w-0 items-center gap-1 text-[11.5px] font-medium text-[var(--text-primary)]"
                    >
                      <Brain className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
                      <span className="truncate">思考 / 规划</span>
                    </label>
                    {!isPersonalByokActive ? (
                      renderVisionBadge(effectivePlatformRouting.thinking.supportsVision)
                    ) : (
                      <span className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                        架构简报
                      </span>
                    )}
                  </div>
                  <select
                    id="session-routing-thinking"
                    value={thinkingSelectValue}
                    disabled={isPersonalByokActive && configuredByokProviders.length === 0}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSessionRoutingOverride(routingKey, {
                        thinkingProviderId: val || null,
                        thinkingModel: null,
                      });
                    }}
                    className="h-8 w-full min-w-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] disabled:opacity-50 outline-none"
                  >
                    <option value="">
                      {isPersonalByokActive
                        ? `跟随个人激活模型（${activeByokDefaultLabel}）`
                        : `跟随平台默认（${platformThinkingDefaultLabel}）`}
                    </option>
                    {selectableRoleProviders.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={sessionOverride?.thinkingModel ?? ''}
                    disabled={isPersonalByokActive && configuredByokProviders.length === 0}
                    onChange={(e) =>
                      setSessionRoutingOverride(routingKey, {
                        thinkingModel: e.target.value,
                      })
                    }
                    placeholder="可选：覆盖思考模型名"
                    className="h-7.5 w-full min-w-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] disabled:opacity-50 outline-none"
                  />
                </div>

                {/* 2. 执行 / 写码模型 */}
                <div className="min-w-0 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <label
                      htmlFor="session-routing-execution"
                      className="inline-flex min-w-0 items-center gap-1 text-[11.5px] font-medium text-[var(--text-primary)]"
                    >
                      <Code2 className="h-3 w-3 shrink-0 text-[var(--status-success)]" />
                      <span className="truncate">执行 / 写码</span>
                    </label>
                    {!isPersonalByokActive ? (
                      renderVisionBadge(effectivePlatformRouting.execution.supportsVision)
                    ) : (
                      <span className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                        代码与自愈
                      </span>
                    )}
                  </div>
                  <select
                    id="session-routing-execution"
                    value={executionSelectValue}
                    disabled={isPersonalByokActive && configuredByokProviders.length === 0}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSessionRoutingOverride(routingKey, {
                        executionProviderId: val || null,
                        executionModel: null,
                      });
                    }}
                    className="h-8 w-full min-w-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] disabled:opacity-50 outline-none"
                  >
                    <option value="">
                      {isPersonalByokActive
                        ? `跟随个人激活模型（${activeByokDefaultLabel}）`
                        : `跟随平台默认（${platformExecutionDefaultLabel}）`}
                    </option>
                    {selectableRoleProviders.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={sessionOverride?.executionModel ?? ''}
                    disabled={isPersonalByokActive && configuredByokProviders.length === 0}
                    onChange={(e) =>
                      setSessionRoutingOverride(routingKey, {
                        executionModel: e.target.value,
                      })
                    }
                    placeholder="可选：覆盖执行模型名"
                    className="h-7.5 w-full min-w-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] disabled:opacity-50 outline-none"
                  />
                </div>

                {/* 3. 视觉 / 多模态组合模型 */}
                <div className="min-w-0 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <label
                      htmlFor="session-routing-vision"
                      className="inline-flex min-w-0 items-center gap-1 text-[11.5px] font-medium text-[var(--text-primary)]"
                    >
                      <Eye className="h-3 w-3 shrink-0 text-indigo-500 dark:text-indigo-400" />
                      <span className="truncate">视觉组合</span>
                    </label>
                    <span className="shrink-0 whitespace-nowrap rounded border border-indigo-500/25 bg-indigo-500/10 px-1 py-0.5 text-[9.5px] font-medium text-indigo-600 dark:border-indigo-400/25 dark:bg-indigo-400/15 dark:text-indigo-300">
                      多模态看图
                    </span>
                  </div>
                  <select
                    id="session-routing-vision"
                    value={visionSelectValue}
                    disabled={
                      (isPersonalByokActive && configuredByokProviders.length === 0) ||
                      (!isPersonalByokActive && selectableVisionProviders.length === 0)
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      setSessionRoutingOverride(routingKey, {
                        visionProviderId: val || null,
                        visionModel: null,
                        ...(val ? { enableVisionBridge: true } : {}),
                      });
                    }}
                    className="h-8 w-full min-w-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] disabled:opacity-50 outline-none"
                  >
                    <option value="">
                      {isPersonalByokActive
                        ? '不额外组合视觉模型'
                        : platformVisionDefaultLabel
                          ? `跟随平台默认（${platformVisionDefaultLabel}）`
                          : '暂不组合视觉模型'}
                    </option>
                    {selectableVisionProviders.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={sessionOverride?.visionModel ?? ''}
                    disabled={
                      (isPersonalByokActive && !visionSelectValue) ||
                      (!isPersonalByokActive && !visionSelectValue && !platformVisionDefaultLabel)
                    }
                    onChange={(e) =>
                      setSessionRoutingOverride(routingKey, {
                        visionModel: e.target.value,
                      })
                    }
                    placeholder="可选：覆盖视觉模型名"
                    className="h-7.5 w-full min-w-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] disabled:opacity-50 outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {/* 开关 1：构建双阶段接力 */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 py-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={effectiveDualAgentEnabled}
                      aria-label="构建双阶段接力"
                      onClick={() =>
                        setSessionRoutingOverride(routingKey, {
                          enableDualAgent: !effectiveDualAgentEnabled,
                        })
                      }
                      className={cn(
                        'relative h-4.5 w-8 shrink-0 rounded-full transition-colors cursor-pointer',
                        effectiveDualAgentEnabled
                          ? 'bg-[var(--accent-focus)]'
                          : 'bg-[var(--border-strong)]',
                      )}
                    >
                      <span
                        className={cn(
                          'absolute top-0.5 left-0.5 h-3.5 w-3.5 rounded-full bg-white transition-transform',
                          effectiveDualAgentEnabled && 'translate-x-3.5',
                        )}
                      />
                    </button>
                    <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                      构建双阶段接力
                    </span>
                  </div>

                  {!isPersonalByokActive && effectivePlatformRouting.isDualDistinct && (
                    effectiveDualAgentEnabled ? (
                      <span className="truncate font-mono text-[10px] text-[var(--accent-focus)]">
                        {effectivePlatformRouting.thinking.model ||
                          effectivePlatformRouting.thinking.providerName}{' '}
                        →{' '}
                        {effectivePlatformRouting.execution.model ||
                          effectivePlatformRouting.execution.providerName}
                      </span>
                    ) : (
                      <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
                        已关闭
                      </span>
                    )
                  )}
                </div>

                {/* 开关 2：纯文本模型自动组合视觉模型 */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-3 py-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={effectiveVisionBridgeEnabled}
                      aria-label="纯文本模型自动组合视觉模型"
                      onClick={() =>
                        setSessionRoutingOverride(routingKey, {
                          enableVisionBridge: !effectiveVisionBridgeEnabled,
                        })
                      }
                      className={cn(
                        'relative h-4.5 w-8 shrink-0 rounded-full transition-colors cursor-pointer',
                        effectiveVisionBridgeEnabled
                          ? 'bg-indigo-500 dark:bg-indigo-400'
                          : 'bg-[var(--border-strong)]',
                      )}
                    >
                      <span
                        className={cn(
                          'absolute top-0.5 left-0.5 h-3.5 w-3.5 rounded-full bg-white transition-transform',
                          effectiveVisionBridgeEnabled && 'translate-x-3.5',
                        )}
                      />
                    </button>
                    <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                      纯文本模型自动组合视觉模型
                    </span>
                  </div>

                  {effectiveVisionReadyTarget && effectiveVisionBridgeEnabled && (
                    <span className="truncate font-mono text-[10px] text-indigo-600 dark:text-indigo-300">
                      {effectiveVisionReadyTarget.model || effectiveVisionReadyTarget.providerName}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ==================== Tab 1: 个人自带 Key (BYOK) ==================== */}
        {activeTab === 'byok' && canShowByokTab ? (
          <>
            {/* 总开关条 */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 px-5 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  优先使用个人 Key（不消耗站点每日额度）
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  密钥仅归当前账号私有并加密落库，开启后所有对话生成均走你的个人配置
                </div>
              </div>
              <button
                type="button"
                role="switch"
                disabled={byokToggling || byokLoading}
                aria-checked={Boolean(byokSettings?.usePersonalKey)}
                onClick={() => void handleToggleUsePersonalKey()}
                className={cn(
                  'relative h-5.5 w-10 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50',
                  byokSettings?.usePersonalKey
                    ? 'bg-[var(--status-success)]'
                    : 'bg-[var(--border-strong)]',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 left-0.5 h-4.5 w-4.5 rounded-full bg-white transition-transform',
                    byokSettings?.usePersonalKey && 'translate-x-4.5',
                  )}
                />
              </button>
            </div>

            {/* 主体：左侧 3 大模型选择 + 右侧个人配置表单 */}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto sm:flex-row sm:overflow-hidden">
              <div className="flex shrink-0 flex-row gap-1 overflow-x-auto no-scrollbar border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2 sm:w-56 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0">
                {byokProviderList.map((item) => {
                  const isSelected = selectedByokItem?.providerId === item.providerId;
                  const isPersonalActive =
                    Boolean(byokSettings?.usePersonalKey) &&
                    (byokSettings?.activeProviderId === item.providerId || item.isActive);

                  return (
                    <button
                      key={item.providerId}
                      type="button"
                      onClick={() => setByokSelectedId(item.providerId)}
                      className={cn(
                        'flex shrink-0 flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer',
                        isSelected
                          ? 'border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xs'
                          : 'border-transparent hover:bg-[var(--bg-hover)]',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                          {item.name}
                        </span>
                        {isPersonalActive && (
                          <span
                            title="当前个人 Key 生效中"
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-success)]"
                          />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {item.isConfigured ? (
                          <span className="rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                            已配置
                          </span>
                        ) : (
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                            未配置
                          </span>
                        )}
                        {isPersonalActive && (
                          <span className="text-[10px] text-[var(--status-success)]">使用中</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex-1 overflow-y-auto p-5">
                {selectedByokItem && selectedByokMeta ? (
                  <div className="space-y-5">
                    <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                          {selectedByokMeta.name}
                        </h3>
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {selectedByokMeta.id}
                        </span>
                        {selectedByokItem.isConfigured && (
                          <span className="rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                            已保存个人密钥
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                        {selectedByokMeta.description}
                      </p>
                    </div>

                    <div className="space-y-4">
                      {!selectedByokMeta.configSchema.some((f) => f.key === 'baseUrl') && (
                        <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                          {BYOK_SSRF_HINT}
                        </p>
                      )}
                      {selectedByokMeta.configSchema.map((field) =>
                        renderSchemaField({
                          prefix: `byok-${selectedByokItem.providerId}`,
                          field,
                          draft: byokDraft,
                          setDraft: setByokDraft,
                          maskedSecrets: selectedByokItem.maskedSecrets,
                          revealedSecrets: byokRevealedSecrets,
                          setRevealedSecrets: setByokRevealedSecrets,
                          defaultModels: selectedByokMeta.defaultModels,
                          clearTestResult: () => setByokTestResult(null),
                          extraFieldHints: { baseUrl: BYOK_SSRF_HINT },
                        }),
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-muted)]">
                    {byokLoading ? '正在加载个人密钥配置…' : '暂无可用模型选项'}
                  </div>
                )}
              </div>
            </div>

            {/* BYOK 底部操作栏 */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {byokTestResult ? (
                  renderTestFeedback(byokTestResult)
                ) : selectedByokItem?.isConfigured ? (
                  <button
                    type="button"
                    disabled={byokDeleting || byokSaving || byokTesting}
                    onClick={() => void handleDeleteByok()}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {byokDeleting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    <span>清除密钥</span>
                  </button>
                ) : (
                  <span className="text-[11.5px] text-[var(--text-muted)]">
                    保存后将自动切换为个人 Key 优先模式
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={!selectedByokItem || byokTesting || byokSaving || byokDeleting}
                  onClick={() => void handleTestByok()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {byokTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>测试连接</span>
                </button>

                <button
                  type="button"
                  disabled={!selectedByokItem || byokSaving || byokDeleting}
                  onClick={() => void handleSaveByok()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {byokSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>保存并启用</span>
                </button>
              </div>
            </div>
          </>
        ) : (
          /* ==================== Tab 2: 平台托管模型（C 端统一只读概览，配置收归 /admin/models） ==================== */
          <>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-5 py-2 text-[11.5px] text-[var(--text-secondary)]">
              <div className="flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span>
                  平台内置模型 API 与密钥统一在管理后台（<code className="font-mono">/admin/models</code>）维护。
                </span>
              </div>
              {isAdmin ? (
                <button
                  type="button"
                  onClick={openAdminModels}
                  title="将在新标签打开管理后台（首次访问需验证后台独立口令）"
                  className="inline-flex items-center gap-1 font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
                >
                  <span>前往后台配置平台模型</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              ) : canShowByokTab ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('byok')}
                  className="font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
                >
                  配置个人自带 Key →
                </button>
              ) : !authenticated ? (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    openAuthModal('login', '登录后可配置你的个人自带 Key (BYOK)');
                  }}
                  className="font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
                >
                  登录以配置个人 Key →
                </button>
              ) : null}
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto sm:flex-row sm:overflow-hidden">
              {/* 左侧插件清单 */}
              <div className="flex shrink-0 flex-row gap-1 overflow-x-auto no-scrollbar border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2 sm:w-56 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0">
                {providers.map((item) => {
                  const isSelected = selectedGlobalProvider?.meta.id === item.meta.id;
                  const isActive = item.meta.id === activeProviderId || item.isActive;
                  const configured = !item.meta.requiresApiKey || item.isConfigured;

                  return (
                    <button
                      key={item.meta.id}
                      type="button"
                      onClick={() => setSelectedGlobalId(item.meta.id)}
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
                            title="站点当前已启用"
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-success)]"
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {renderVisionBadge(isProviderVisionCapable(item))}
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
                          {item.meta.isCustom
                            ? item.meta.apiFormat === 'anthropic'
                              ? '自定义 · A格式'
                              : item.meta.apiFormat === 'gemini'
                                ? '自定义 · Gemini'
                                : '自定义 · OpenAI'
                            : item.meta.isBuiltin
                              ? '内置'
                              : '扩展插件'}
                        </span>
                        {!configured && (
                          <span className="text-[10px] text-[var(--status-warning)]">未配置</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* 右侧内容区：管理员可编辑，普通用户只读展示状态 */}
              <div className="flex-1 overflow-y-auto p-5">
                {selectedGlobalProvider ? (
                  <div className="space-y-5">
                    <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                          {selectedGlobalProvider.meta.name}
                        </h3>
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {selectedGlobalProvider.meta.id}
                        </span>
                        {renderVisionBadge(isProviderVisionCapable(selectedGlobalProvider))}
                        {selectedGlobalProvider.meta.id === activeProviderId && (
                          <span className="rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                            当前托管激活
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                        {selectedGlobalProvider.meta.description}
                      </p>
                    </div>

                    <div className="space-y-3">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-4 space-y-2.5 text-[12.5px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--text-muted)]">站点托管状态</span>
                          <span
                            className={cn(
                              'inline-flex items-center gap-1.5 font-medium',
                              !selectedGlobalProvider.meta.requiresApiKey ||
                                selectedGlobalProvider.isConfigured
                                ? 'text-[var(--status-success)]'
                                : 'text-[var(--status-warning)]',
                            )}
                          >
                            <span
                              className={cn(
                                'h-1.5 w-1.5 rounded-full',
                                !selectedGlobalProvider.meta.requiresApiKey ||
                                  selectedGlobalProvider.isConfigured
                                  ? 'bg-[var(--status-success)]'
                                  : 'bg-[var(--status-warning)]',
                              )}
                            />
                            {!selectedGlobalProvider.meta.requiresApiKey ||
                            selectedGlobalProvider.isConfigured
                              ? '已就绪'
                              : '管理员尚未配置'}
                          </span>
                        </div>

                        {selectedGlobalModelName && (
                          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                            <span className="text-[var(--text-muted)]">当前托管模型</span>
                            <span className="font-mono text-[12px] text-[var(--text-primary)]">
                              {selectedGlobalModelName}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                          <span className="text-[var(--text-muted)]">能力支持</span>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {renderVisionBadge(
                              isProviderVisionCapable(selectedGlobalProvider),
                              '多模态看图',
                            )}
                            {selectedGlobalProvider.meta.supportsStreaming && (
                              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                                流式输出
                              </span>
                            )}
                            {selectedGlobalProvider.meta.supportsToolCalling && (
                              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                                Agent 工具调用
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {canShowByokTab && (
                        <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)]">
                          <span>想使用自己的模型或跳过每日额度限制？</span>
                          <button
                            type="button"
                            onClick={() => setActiveTab('byok')}
                            className="shrink-0 rounded-md bg-[var(--action-primary-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
                          >
                            配置个人 Key
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-muted)]">
                    {providersLoading ? '正在加载插件清单…' : '暂无可用模型插件'}
                  </div>
                )}
              </div>
            </div>

            {/* 平台托管模型底部操作栏：管理配置统一跳转 /admin/models */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="text-[11.5px] text-[var(--text-muted)]">
                  {isAdmin
                    ? '修改全站默认模型、API Base URL 与托管密钥请前往管理后台'
                    : '平台内置模型由站点管理员在后台统一配置'}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {isAdmin && (
                  <button
                    type="button"
                    onClick={openAdminModels}
                    title="将在新标签打开管理后台（首次访问需验证后台独立口令）"
                    className="inline-flex items-center gap-1.5 rounded-md bg-[var(--action-primary-bg)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
                  >
                    <span>前往后台配置</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <span>关闭</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
