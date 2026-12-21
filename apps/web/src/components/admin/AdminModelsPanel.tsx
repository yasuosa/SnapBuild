import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Blocks,
  Brain,
  CheckCircle2,
  Code2,
  Cpu,
  Info,
  Layers,
  Loader2,
  Mic,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Route,
  Save,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ModelRoutingConfig,
  ModelRoutingResponse,
  ProviderApiFormat,
  ProviderConfigField,
  ProviderSettingsItem,
  TestProviderResponse,
} from '@snapbuild/shared';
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

const API_FORMAT_OPTIONS: Array<{
  id: ProviderApiFormat;
  label: string;
  shortLabel: string;
  endpointHint: string;
  description: string;
}> = [
  {
    id: 'openai',
    label: 'OpenAI 格式',
    shortLabel: 'OpenAI 格式',
    endpointHint: '/chat/completions',
    description: '兼容 OpenAI、DeepSeek、Grok、OpenRouter、硅基流动、Ollama / vLLM 等',
  },
  {
    id: 'anthropic',
    label: 'Anthropic 格式（A格式 / Claude）',
    shortLabel: 'Anthropic (A格式)',
    endpointHint: '/v1/messages',
    description: '兼容 Anthropic 官方接口与第三方 Claude / A格式中转站（x-api-key）',
  },
  {
    id: 'gemini',
    label: 'Google Gemini 格式',
    shortLabel: 'Gemini 格式',
    endpointHint: ':streamGenerateContent',
    description: '兼容 Google Gemini 原生流式协议与代理网关',
  },
];

function getApiFormatShortLabel(format?: ProviderApiFormat): string | null {
  if (!format) return null;
  return API_FORMAT_OPTIONS.find((item) => item.id === format)?.shortLabel ?? format;
}

function getCustomSchemaForFormat(apiFormat: ProviderApiFormat): ProviderConfigField[] {
  if (apiFormat === 'anthropic') {
    return [
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: 'https://api.anthropic.com',
        placeholder: 'https://api.anthropic.com（或 Anthropic / A格式中转地址）',
        description: '支持官方地址或第三方 Claude / A格式中转代理（自动拼接 /v1/messages）',
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        secret: true,
        required: true,
        placeholder: 'sk-ant-...',
        description: '通过 x-api-key 请求头鉴权，密钥加密落盘',
      },
      {
        key: 'model',
        label: '默认模型名称',
        type: 'text',
        required: true,
        defaultValue: 'claude-sonnet-4-20250514',
        placeholder: 'claude-sonnet-4-20250514 / claude-3-7-sonnet-latest',
      },
    ];
  }

  if (apiFormat === 'gemini') {
    return [
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: 'https://generativelanguage.googleapis.com',
        placeholder: 'https://generativelanguage.googleapis.com',
        description: '支持官方 Gemini 地址或兼容代理网关',
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        secret: true,
        required: true,
        placeholder: 'AIza...',
      },
      {
        key: 'model',
        label: '默认模型名称',
        type: 'text',
        required: true,
        defaultValue: 'gemini-2.5-flash',
        placeholder: 'gemini-2.5-flash / gemini-2.5-pro',
      },
    ];
  }

  return [
    {
      key: 'baseUrl',
      label: '接口 Base URL',
      type: 'url',
      required: true,
      defaultValue: 'https://api.openai.com/v1',
      placeholder: 'https://api.openai.com/v1（或 DeepSeek / Grok / 中转 / Ollama 地址）',
      description: 'OpenAI 兼容接口根地址（自动请求 /chat/completions，本机 Ollama 可免填 Key）',
    },
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      required: false,
      placeholder: 'sk-...',
      description: '云端模型必填；使用本机回环地址（如 Ollama / vLLM）时可留空',
    },
    {
      key: 'model',
      label: '默认模型名称',
      type: 'text',
      required: true,
      defaultValue: 'gpt-4o',
      placeholder: 'gpt-4o / deepseek-chat / grok-4.7',
    },
    {
      key: 'reasoningEffort',
      label: '思考深度（推理模型）',
      type: 'select',
      defaultValue: 'low',
      description: '针对 Grok / o3 / 推理模型控制思维链时长；不支持该参数的普通模型会自动兼容忽略',
      options: [
        { label: '快速模式（low · 推荐，秒级出代码）', value: 'low' },
        { label: '均衡模式（medium）', value: 'medium' },
        { label: '深度推理（high · 耗时较长）', value: 'high' },
        { label: '不传该参数（由模型默认决定）', value: 'off' },
      ],
    },
  ];
}

function getDefaultModelsForFormat(
  apiFormat: ProviderApiFormat,
): Array<{ id: string; label: string }> {
  if (apiFormat === 'anthropic') {
    return [
      { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
      { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet' },
      { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku' },
    ];
  }
  if (apiFormat === 'gemini') {
    return [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
    ];
  }
  return [
    { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-4.1', label: 'GPT-4.1' },
    { id: 'grok-4.7', label: 'Grok 4.7' },
  ];
}

function getDefaultInitialConfigForFormat(
  apiFormat: ProviderApiFormat,
): Record<string, string | number | boolean> {
  if (apiFormat === 'anthropic') {
    return {
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-20250514',
    };
  }
  if (apiFormat === 'gemini') {
    return {
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
    };
  }
  return {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    reasoningEffort: 'low',
  };
}

function isProviderReady(item: ProviderSettingsItem): boolean {
  return !item.meta.requiresApiKey || item.isConfigured;
}

function isOpenAiCompatibleProvider(item: ProviderSettingsItem): boolean {
  return item.meta.apiFormat === 'openai' || item.meta.id === 'openai-compatible';
}

function getProviderModelName(item: ProviderSettingsItem | null | undefined): string {
  if (!item) return '';
  return typeof item.config.model === 'string' ? item.config.model.trim() : '';
}

function createDefaultRoutingConfig(): ModelRoutingConfig {
  return {
    enableDualAgent: false,
    enableStuckConsult: false,
    thinking: { providerId: null, model: null },
    execution: { providerId: null, model: null },
    speech: { providerId: null, model: null },
  };
}

function normalizeRoutingForCompare(cfg: ModelRoutingConfig): ModelRoutingConfig {
  return {
    enableDualAgent: Boolean(cfg.enableDualAgent),
    enableStuckConsult: Boolean(cfg.enableStuckConsult),
    thinking: {
      providerId: cfg.thinking.providerId?.trim() || null,
      model: cfg.thinking.model?.trim() || null,
    },
    execution: {
      providerId: cfg.execution.providerId?.trim() || null,
      model: cfg.execution.model?.trim() || null,
    },
    speech: {
      providerId: cfg.speech.providerId?.trim() || null,
      model: cfg.speech.model?.trim() || null,
    },
  };
}

const SPEECH_MODEL_PRESETS = [
  'FunAudioLLM/SenseVoiceSmall',
  'whisper-1',
  'gpt-4o-mini-transcribe',
] as const;

const CUSTOM_ID_RE = /^[a-z0-9][a-z0-9-]{1,59}$/;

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

  // 新建自定义平台模型状态
  const [creating, setCreating] = useState(false);
  const [createFormat, setCreateFormat] = useState<ProviderApiFormat>('openai');
  const [createName, setCreateName] = useState('');
  const [createId, setCreateId] = useState('');
  const [createDescription, setCreateDescription] = useState('');

  // 编辑已有自定义平台模型的元信息草稿
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editFormat, setEditFormat] = useState<ProviderApiFormat>('openai');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  // v0.10.0: 多模型角色指派（思考 / 执行 / 语音）
  const [routingResponse, setRoutingResponse] = useState<ModelRoutingResponse | null>(null);
  const [routingDraft, setRoutingDraft] = useState<ModelRoutingConfig>(createDefaultRoutingConfig);
  const [routingSaving, setRoutingSaving] = useState(false);
  const [routingSavedNotice, setRoutingSavedNotice] = useState<string | null>(null);

  const syncRoutingState = useCallback((res: ModelRoutingResponse | null, fallbackCfg?: ModelRoutingConfig) => {
    if (res) {
      setRoutingResponse(res);
      setRoutingDraft(normalizeRoutingForCompare(res.routing));
    } else if (fallbackCfg) {
      setRoutingDraft(normalizeRoutingForCompare(fallbackCfg));
    }
  }, []);

  const refreshRoutingOnly = useCallback(async () => {
    try {
      const res = await api.getModelRouting();
      syncRoutingState(res);
    } catch {
      // 静默忽略非关键刷新失败
    }
  }, [syncRoutingState]);

  const loadProviders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, routingRes] = await Promise.all([
        api.listProviders(),
        api.getModelRouting().catch(() => null),
      ]);
      setProviders(res.providers);
      setActiveProviderId(res.activeProviderId);
      if (typeof res.allowUserByok === 'boolean') {
        setAllowUserByok(res.allowUserByok);
      }
      syncRoutingState(routingRes, res.modelRouting);
      setRoutingSavedNotice(null);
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
  }, [onUnauthorized, syncRoutingState]);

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

  // 切换选中项时同步自定义元信息草稿
  useEffect(() => {
    setConfirmDeleteId(null);
    if (!selectedProvider || !selectedProvider.meta.isCustom) return;
    setEditName(selectedProvider.meta.name);
    setEditDescription(selectedProvider.meta.description);
    setEditFormat(selectedProvider.meta.apiFormat ?? 'openai');
  }, [
    selectedProvider?.meta.id,
    selectedProvider?.meta.isCustom,
    selectedProvider?.meta.name,
    selectedProvider?.meta.description,
    selectedProvider?.meta.apiFormat,
    selectedProvider?.updatedAt,
  ]);

  const applyUpdate = useCallback(
    (updatedProvider: ProviderSettingsItem, nextActiveId: string) => {
      setActiveProviderId(nextActiveId);
      setProviders((prev) => {
        const exists = prev.some((p) => p.meta.id === updatedProvider.meta.id);
        const list = exists
          ? prev.map((p) => (p.meta.id === updatedProvider.meta.id ? updatedProvider : p))
          : [...prev, updatedProvider];
        return list.map((item) => ({
          ...item,
          isActive: item.meta.id === nextActiveId,
        }));
      });
    },
    [],
  );

  const handleStartCreate = () => {
    setCreating(true);
    setCreateFormat('openai');
    setCreateName('');
    setCreateId('');
    setCreateDescription('');
    setConfirmDeleteId(null);
  };

  const handleTestCreate = useCallback(
    async (payload: ProviderSubmitPayload): Promise<TestProviderResponse | null> => {
      try {
        return await api.testCustomProvider({
          apiFormat: createFormat,
          ...payload,
        });
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized();
          return null;
        }
        throw err;
      }
    },
    [createFormat, onUnauthorized],
  );

  const handleSaveCreate = useCallback(
    async (payload: ProviderSubmitPayload, setActive: boolean) => {
      const trimmedName = createName.trim();
      if (!trimmedName) {
        toast.warning('请填写自定义模型配置名称');
        return;
      }
      const trimmedId = createId.trim().toLowerCase();
      if (trimmedId && !CUSTOM_ID_RE.test(trimmedId)) {
        toast.warning('自定义 ID 须以小写字母或数字开头，长度 2~60，仅允许小写字母、数字和连字符');
        return;
      }

      try {
        const res = await api.createCustomProvider({
          ...(trimmedId ? { id: trimmedId } : {}),
          name: trimmedName,
          ...(createDescription.trim() ? { description: createDescription.trim() } : {}),
          apiFormat: createFormat,
          config: payload.config,
          secrets: payload.secrets,
          setActive,
        });
        applyUpdate(res.provider, res.activeProviderId);
        void refreshRoutingOnly();
        setSelectedId(res.provider.meta.id);
        setCreating(false);
        toast.success(
          setActive
            ? `已新增并设为全站默认模型「${res.provider.meta.name}」`
            : `已新增自定义平台模型「${res.provider.meta.name}」`,
        );
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized();
          return;
        }
        toast.error('新增自定义模型失败', err instanceof Error ? err.message : undefined);
        throw err;
      }
    },
    [createName, createId, createDescription, createFormat, applyUpdate, onUnauthorized],
  );

  const handleTestSelected = useCallback(
    async (payload: ProviderSubmitPayload): Promise<TestProviderResponse | null> => {
      if (!selectedProvider) return null;
      try {
        return await api.testProvider(selectedProvider.meta.id, {
          ...(selectedProvider.meta.isCustom ? { apiFormat: editFormat } : {}),
          ...payload,
        });
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          onUnauthorized();
          return null;
        }
        throw err;
      }
    },
    [selectedProvider, editFormat, onUnauthorized],
  );

  const handleSaveSelected = useCallback(
    async (payload: ProviderSubmitPayload, setActive: boolean) => {
      if (!selectedProvider) return;
      const isCustom = Boolean(selectedProvider.meta.isCustom);
      if (isCustom && !editName.trim()) {
        toast.warning('请填写模型配置名称');
        return;
      }
      try {
        const res = await api.updateProviderConfig(selectedProvider.meta.id, {
          ...(isCustom
            ? {
                name: editName.trim(),
                description: editDescription.trim(),
                apiFormat: editFormat,
              }
            : {}),
          ...payload,
          setActive,
        });
        applyUpdate(res.provider, res.activeProviderId);
        void refreshRoutingOnly();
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
    [selectedProvider, editName, editDescription, editFormat, applyUpdate, onUnauthorized],
  );

  const handleDeleteCustom = async (provider: ProviderSettingsItem) => {
    if (!provider.meta.isCustom || deleting) return;
    setDeleting(true);
    try {
      const res = await api.deleteCustomProvider(provider.meta.id);
      setProviders((prev) =>
        prev
          .filter((p) => p.meta.id !== res.deletedId)
          .map((p) => ({ ...p, isActive: p.meta.id === res.activeProviderId })),
      );
      setActiveProviderId(res.activeProviderId);
      setSelectedId(res.activeProviderId);
      setConfirmDeleteId(null);
      void refreshRoutingOnly();
      toast.success(`已删除自定义模型「${provider.meta.name}」`);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('删除自定义模型失败', err instanceof Error ? err.message : undefined);
    } finally {
      setDeleting(false);
    }
  };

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
      void refreshRoutingOnly();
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

  const customCount = useMemo(
    () => providers.filter((p) => p.meta.isCustom).length,
    [providers],
  );

  const savedRouting = useMemo(
    () => normalizeRoutingForCompare(routingResponse?.routing ?? createDefaultRoutingConfig()),
    [routingResponse],
  );

  const routingDirty = useMemo(() => {
    const cur = normalizeRoutingForCompare(routingDraft);
    return JSON.stringify(cur) !== JSON.stringify(savedRouting);
  }, [routingDraft, savedRouting]);

  const roleCandidateProviders = useMemo(() => {
    const ready = providers.filter((p) => isProviderReady(p));
    const extras = new Set(
      [routingDraft.thinking.providerId, routingDraft.execution.providerId].filter(
        (id): id is string => Boolean(id),
      ),
    );
    const readyIds = new Set(ready.map((p) => p.meta.id));
    const extraItems = providers.filter((p) => extras.has(p.meta.id) && !readyIds.has(p.meta.id));
    return [...ready, ...extraItems];
  }, [providers, routingDraft.thinking.providerId, routingDraft.execution.providerId]);

  const speechCandidateProviders = useMemo(() => {
    const readyOpenAi = providers.filter(
      (p) => isOpenAiCompatibleProvider(p) && isProviderReady(p),
    );
    const savedId = routingDraft.speech.providerId;
    if (savedId && !readyOpenAi.some((p) => p.meta.id === savedId)) {
      const matched = providers.find((p) => p.meta.id === savedId);
      if (matched) return [...readyOpenAi, matched];
    }
    return readyOpenAi;
  }, [providers, routingDraft.speech.providerId]);

  const effectiveRoleSummary = useMemo(() => {
    const resolveTargetText = (
      resolvedTarget: ModelRoutingResponse['resolved']['thinking'] | undefined,
      slot: ModelRoutingConfig['thinking'],
      fallbackToGlobal: boolean,
    ): string => {
      if (resolvedTarget) {
        const model = resolvedTarget.model?.trim();
        return model ? `${resolvedTarget.providerName} (${model})` : resolvedTarget.providerName;
      }
      const targetId = slot.providerId || (fallbackToGlobal ? activeProviderId : null);
      if (!targetId) return '未启用（降级浏览器原生）';
      const prov = providers.find((p) => p.meta.id === targetId);
      if (!prov) return targetId;
      const model = slot.model?.trim() || getProviderModelName(prov);
      return model ? `${prov.meta.name} (${model})` : prov.meta.name;
    };

    return {
      thinking: resolveTargetText(routingResponse?.resolved.thinking, savedRouting.thinking, true),
      execution: resolveTargetText(routingResponse?.resolved.execution, savedRouting.execution, true),
      speech: savedRouting.speech.providerId
        ? resolveTargetText(routingResponse?.resolved.speech, savedRouting.speech, false)
        : '未启用（降级浏览器原生）',
    };
  }, [routingResponse, savedRouting, providers, activeProviderId]);

  const handleSaveRouting = async () => {
    if (routingSaving) return;
    setRoutingSaving(true);
    setRoutingSavedNotice(null);
    const normalized = normalizeRoutingForCompare(routingDraft);
    try {
      const res = await api.updateModelRouting({
        enableDualAgent: normalized.enableDualAgent,
        enableStuckConsult: normalized.enableStuckConsult,
        thinking: normalized.thinking,
        execution: normalized.execution,
        speech: normalized.speech,
      });
      syncRoutingState(res);
      setRoutingSavedNotice('已保存并全站生效');
      toast.success('模型角色分工已保存', '思考 / 执行 / 语音角色指派已立即生效');
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('保存角色分工失败', err instanceof Error ? err.message : undefined);
    } finally {
      setRoutingSaving(false);
    }
  };

  // 编辑自定义模型切换协议时实时切换字段结构并保留已有配置
  const effectiveEditSchema = useMemo(() => {
    if (!selectedProvider) return [];
    if (selectedProvider.meta.isCustom) {
      return getCustomSchemaForFormat(editFormat);
    }
    return selectedProvider.meta.configSchema;
  }, [selectedProvider, editFormat]);

  const effectiveEditDefaultModels = useMemo(() => {
    if (!selectedProvider) return [];
    if (selectedProvider.meta.isCustom) {
      return getDefaultModelsForFormat(editFormat);
    }
    return selectedProvider.meta.defaultModels;
  }, [selectedProvider, editFormat]);

  const effectiveEditInitialConfig = useMemo(() => {
    if (!selectedProvider) return {};
    if (selectedProvider.meta.isCustom && editFormat !== (selectedProvider.meta.apiFormat ?? 'openai')) {
      return {
        ...getDefaultInitialConfigForFormat(editFormat),
        ...selectedProvider.config,
      };
    }
    return selectedProvider.config;
  }, [selectedProvider, editFormat]);

  const renderFormatSelector = (
    value: ProviderApiFormat,
    onChange: (next: ProviderApiFormat) => void,
  ) => (
    <div className="space-y-1.5">
      <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
        API 协议格式 <span className="text-[var(--status-danger)]">*</span>
      </label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {API_FORMAT_OPTIONS.map((opt) => {
          const active = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChange(opt.id)}
              className={cn(
                'flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer',
                active
                  ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/70 shadow-xs'
                  : 'border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <div className="flex w-full items-center justify-between gap-1.5">
                <span
                  className={cn(
                    'text-[12.5px] font-semibold',
                    active ? 'text-[var(--accent-focus)]' : 'text-[var(--text-primary)]',
                  )}
                >
                  {opt.label}
                </span>
              </div>
              <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                {opt.endpointHint}
              </span>
              <span className="text-[11px] leading-snug text-[var(--text-secondary)]">
                {opt.description}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
            平台内置模型与 API 配置
          </h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            支持自定义添加多个模型渠道，自由选择 OpenAI 格式、Anthropic（A格式）或 Gemini 协议并一键切换全站默认
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleStartCreate}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--action-primary-bg)] px-3 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增自定义模型</span>
          </button>
          {onNavigatePlugins && (
            <button
              type="button"
              onClick={onNavigatePlugins}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Blocks className="h-3.5 w-3.5" />
              <span>扩展模型插件</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadProviders()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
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
              此处配置的是<strong>全站平台内置/托管模型 API</strong>（已创建 <strong>{customCount}</strong> 个自定义渠道）；普通用户默认使用当前全站默认模型，也可在站点允许 BYOK 时自行填写个人密钥。
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-secondary)]">
              <span>
                当前全站默认：
                <strong className="font-medium text-[var(--text-primary)]">
                  {activeProvider ? activeProvider.meta.name : '未设置'}
                </strong>
                {activeProvider?.meta.apiFormat && (
                  <span className="ml-1.5 inline-flex whitespace-nowrap rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                    {getApiFormatShortLabel(activeProvider.meta.apiFormat)}
                  </span>
                )}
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
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-0.5 text-[11px] text-[var(--text-secondary)]">
              <span className="inline-flex min-w-0 items-baseline gap-1">
                <Brain className="h-3 w-3 shrink-0 self-center text-[var(--accent-focus)]" />
                <span className="shrink-0 whitespace-nowrap">思考：</span>
                <strong className="min-w-0 break-all font-mono font-medium text-[var(--text-primary)]">
                  {effectiveRoleSummary.thinking}
                </strong>
              </span>
              <span className="inline-flex min-w-0 items-baseline gap-1">
                <Code2 className="h-3 w-3 shrink-0 self-center text-[var(--status-success)]" />
                <span className="shrink-0 whitespace-nowrap">执行：</span>
                <strong className="min-w-0 break-all font-mono font-medium text-[var(--text-primary)]">
                  {effectiveRoleSummary.execution}
                </strong>
              </span>
              <span className="inline-flex min-w-0 items-baseline gap-1">
                <Mic className="h-3 w-3 shrink-0 self-center text-[var(--text-muted)]" />
                <span className="shrink-0 whitespace-nowrap">语音：</span>
                <strong className="min-w-0 break-all font-mono font-medium text-[var(--text-primary)]">
                  {effectiveRoleSummary.speech}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {onNavigateSettings && (
          <button
            type="button"
            onClick={onNavigateSettings}
            className="shrink-0 whitespace-nowrap text-[11.5px] font-medium text-[var(--accent-focus)] hover:underline cursor-pointer"
          >
            调整 BYOK 与额度策略 →
          </button>
        )}
      </div>

      {/* v0.10.0: 模型角色指派（思考 / 执行 / 语音）卡片 */}
      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Route className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                模型角色指派（思考 / 执行 / 语音）
              </h3>
              {routingDirty ? (
                <span className="rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warning)]">
                  有未保存更改
                </span>
              ) : routingSavedNotice ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>{routingSavedNotice}</span>
                </span>
              ) : null}
            </div>
            <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
              为不同阶段按需指定最擅长的模型：支持深度推理模型负责架构规划、写码模型高速执行、OpenAI 兼容渠道提供服务端语音转写
            </p>
          </div>

          <button
            type="button"
            disabled={routingSaving || loading}
            onClick={() => void handleSaveRouting()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--action-primary-bg)] px-3.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {routingSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>保存角色分工</span>
          </button>
        </div>

        <div className="space-y-4 p-4">
          {/* 三个角色槽位 */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* 思考 / 规划模型 */}
            <div className="min-w-0 space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3">
              <div className="flex items-center gap-1.5">
                <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  思考 / 规划模型
                </span>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="admin-routing-thinking-provider"
                  className="text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  指派渠道
                </label>
                <select
                  id="admin-routing-thinking-provider"
                  value={routingDraft.thinking.providerId ?? ''}
                  onChange={(e) => {
                    const nextId = e.target.value || null;
                    setRoutingSavedNotice(null);
                    setRoutingDraft((prev) => ({
                      ...prev,
                      thinking: {
                        providerId: nextId,
                        model: nextId === prev.thinking.providerId ? prev.thinking.model : null,
                      },
                    }));
                  }}
                  className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                >
                  <option value="">
                    跟随全局默认模型{activeProvider ? `（${activeProvider.meta.name}）` : ''}
                  </option>
                  {roleCandidateProviders.map((item) => {
                    const modelTag = getProviderModelName(item);
                    const ready = isProviderReady(item);
                    return (
                      <option key={item.meta.id} value={item.meta.id}>
                        {item.meta.name}
                        {modelTag ? ` · ${modelTag}` : ''}
                        {!ready ? '（未配置）' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="admin-routing-thinking-model"
                  className="text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  模型名覆盖 <span className="font-normal text-[var(--text-muted)]">（可选）</span>
                </label>
                <input
                  id="admin-routing-thinking-model"
                  type="text"
                  value={routingDraft.thinking.model ?? ''}
                  onChange={(e) => {
                    setRoutingSavedNotice(null);
                    setRoutingDraft((prev) => ({
                      ...prev,
                      thinking: { ...prev.thinking, model: e.target.value },
                    }));
                  }}
                  placeholder="留空沿用该渠道默认模型（如 deepseek-reasoner）"
                  className="h-8.5 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>
            </div>

            {/* 执行 / 写码模型 */}
            <div className="min-w-0 space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3">
              <div className="flex items-center gap-1.5">
                <Code2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  执行 / 写码模型
                </span>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="admin-routing-execution-provider"
                  className="text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  指派渠道
                </label>
                <select
                  id="admin-routing-execution-provider"
                  value={routingDraft.execution.providerId ?? ''}
                  onChange={(e) => {
                    const nextId = e.target.value || null;
                    setRoutingSavedNotice(null);
                    setRoutingDraft((prev) => ({
                      ...prev,
                      execution: {
                        providerId: nextId,
                        model: nextId === prev.execution.providerId ? prev.execution.model : null,
                      },
                    }));
                  }}
                  className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                >
                  <option value="">
                    跟随全局默认模型{activeProvider ? `（${activeProvider.meta.name}）` : ''}
                  </option>
                  {roleCandidateProviders.map((item) => {
                    const modelTag = getProviderModelName(item);
                    const ready = isProviderReady(item);
                    return (
                      <option key={item.meta.id} value={item.meta.id}>
                        {item.meta.name}
                        {modelTag ? ` · ${modelTag}` : ''}
                        {!ready ? '（未配置）' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="admin-routing-execution-model"
                  className="text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  模型名覆盖 <span className="font-normal text-[var(--text-muted)]">（可选）</span>
                </label>
                <input
                  id="admin-routing-execution-model"
                  type="text"
                  value={routingDraft.execution.model ?? ''}
                  onChange={(e) => {
                    setRoutingSavedNotice(null);
                    setRoutingDraft((prev) => ({
                      ...prev,
                      execution: { ...prev.execution, model: e.target.value },
                    }));
                  }}
                  placeholder="留空沿用该渠道默认模型（如 claude-sonnet-4）"
                  className="h-8.5 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
              </div>
            </div>

            {/* 语音转写模型（可选） */}
            <div className="min-w-0 space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3">
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Mic className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                    语音转写模型（可选）
                  </span>
                </div>
                <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  OpenAI 兼容
                </span>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="admin-routing-speech-provider"
                  className="text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  转写渠道
                </label>
                <select
                  id="admin-routing-speech-provider"
                  value={routingDraft.speech.providerId ?? ''}
                  onChange={(e) => {
                    const nextId = e.target.value || null;
                    setRoutingSavedNotice(null);
                    setRoutingDraft((prev) => ({
                      ...prev,
                      speech: {
                        providerId: nextId,
                        model: nextId
                          ? prev.speech.model || 'FunAudioLLM/SenseVoiceSmall'
                          : null,
                      },
                    }));
                  }}
                  className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                >
                  <option value="">未启用服务端转写，降级浏览器原生识别</option>
                  {speechCandidateProviders.map((item) => {
                    const ready = isProviderReady(item);
                    return (
                      <option key={item.meta.id} value={item.meta.id}>
                        {item.meta.name}
                        {!ready ? '（未配置）' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="admin-routing-speech-model"
                  className="text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  转写模型名
                </label>
                <input
                  id="admin-routing-speech-model"
                  type="text"
                  disabled={!routingDraft.speech.providerId}
                  value={routingDraft.speech.model ?? ''}
                  onChange={(e) => {
                    setRoutingSavedNotice(null);
                    setRoutingDraft((prev) => ({
                      ...prev,
                      speech: { ...prev.speech, model: e.target.value },
                    }));
                  }}
                  placeholder="FunAudioLLM/SenseVoiceSmall / whisper-1"
                  className="h-8.5 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] disabled:opacity-50 outline-none"
                />
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {SPEECH_MODEL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={!routingDraft.speech.providerId}
                      onClick={() => {
                        setRoutingSavedNotice(null);
                        setRoutingDraft((prev) => ({
                          ...prev,
                          speech: { ...prev.speech, model: preset },
                        }));
                      }}
                      className={cn(
                        'rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                        routingDraft.speech.model === preset
                          ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* 两个简洁策略开关 */}
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 px-3.5 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  构建模式双阶段接力
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  思考与执行模型不同时，构建前先由思考模型出架构简报，再交由执行模型写码
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={routingDraft.enableDualAgent}
                aria-label="构建模式双阶段接力"
                onClick={() => {
                  setRoutingSavedNotice(null);
                  setRoutingDraft((prev) => ({
                    ...prev,
                    enableDualAgent: !prev.enableDualAgent,
                  }));
                }}
                className={cn(
                  'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer',
                  routingDraft.enableDualAgent
                    ? 'bg-[var(--accent-focus)]'
                    : 'bg-[var(--border-strong)]',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform',
                    routingDraft.enableDualAgent && 'translate-x-4',
                  )}
                />
              </button>
            </div>

            <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 px-3.5 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  卡壳架构会诊
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  连续构建校验失败时，请思考模型会诊 1 次
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={routingDraft.enableStuckConsult}
                aria-label="卡壳架构会诊"
                onClick={() => {
                  setRoutingSavedNotice(null);
                  setRoutingDraft((prev) => ({
                    ...prev,
                    enableStuckConsult: !prev.enableStuckConsult,
                  }));
                }}
                className={cn(
                  'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer',
                  routingDraft.enableStuckConsult
                    ? 'bg-[var(--accent-focus)]'
                    : 'bg-[var(--border-strong)]',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform',
                    routingDraft.enableStuckConsult && 'translate-x-4',
                  )}
                />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 若当前默认是 demo 或未配置，提示建议配置真实模型 */}
      {!loading && activeIsDemoOrUnconfigured && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-4 py-2.5 text-[12px] text-[var(--status-warning)]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            {activeProvider?.meta.id === 'demo'
              ? '当前全站默认提供方为「内置演示模式 (Demo)」，生成结果仅作本地示例。建议配置内置渠道或点击「新增自定义模型」接入 OpenAI / Anthropic（A格式）接口并设为默认。'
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
        /* 主体：左侧/顶部提供方列表 + 右侧配置表单或新建面板 */
        <div className="flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:flex-row">
          {/* 左侧 / 移动端顶部提供方列表 */}
          <div className="flex shrink-0 flex-row gap-1.5 overflow-x-auto no-scrollbar border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 lg:w-72 lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0">
            <button
              type="button"
              onClick={handleStartCreate}
              className={cn(
                'flex w-44 lg:w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-dashed px-3 py-2.5 text-[12.5px] font-medium transition-colors cursor-pointer',
                creating
                  ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-surface)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
              )}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增自定义模型</span>
            </button>

            {providers.map((item) => {
              const isSelected = !creating && selectedProvider?.meta.id === item.meta.id;
              const isActive = item.meta.id === activeProviderId || item.isActive;
              const ready = isProviderReady(item);
              const modelLabel =
                typeof item.config.model === 'string' && item.config.model.trim()
                  ? item.config.model.trim()
                  : null;
              const formatLabel = getApiFormatShortLabel(item.meta.apiFormat);

              return (
                <button
                  key={item.meta.id}
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setSelectedId(item.meta.id);
                  }}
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
                    {savedRouting.thinking.providerId === item.meta.id && (
                      <span className="rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
                        思考
                      </span>
                    )}
                    {savedRouting.execution.providerId === item.meta.id && (
                      <span className="rounded border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                        执行
                      </span>
                    )}
                    {savedRouting.speech.providerId === item.meta.id && (
                      <span className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]">
                        语音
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
                    {item.meta.isCustom ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-focus)]">
                        <Layers className="h-2.5 w-2.5" />
                        <span>自定义</span>
                      </span>
                    ) : item.meta.isBuiltin ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        <Plug className="h-2.5 w-2.5" />
                        <span>内置</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent-focus)]">
                        <Puzzle className="h-2.5 w-2.5" />
                        <span>插件</span>
                      </span>
                    )}
                    {formatLabel && (
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {formatLabel}
                      </span>
                    )}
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
            {creating ? (
              <div className="space-y-5">
                <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Layers className="h-4 w-4 text-[var(--accent-focus)]" />
                      <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                        新增自定义平台模型与 API
                      </h3>
                    </div>
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      可添加任意多个独立模型端点与密钥；选择 OpenAI 格式、Anthropic（A格式）或 Gemini 协议后即可测试连接并保存
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>取消</span>
                  </button>
                </div>

                {/* 协议格式选择 */}
                {renderFormatSelector(createFormat, setCreateFormat)}

                {/* 名称 / 可选 ID / 备注 */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      配置名称 <span className="text-[var(--status-danger)]">*</span>
                    </label>
                    <input
                      type="text"
                      value={createName}
                      onChange={(e) => setCreateName(e.target.value)}
                      placeholder={
                        createFormat === 'anthropic'
                          ? '例如：Claude Sonnet 4 中转主力'
                          : createFormat === 'gemini'
                            ? '例如：Gemini 2.5 Pro 通道'
                            : '例如：DeepSeek V3 官方 / Grok 中转'
                      }
                      className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      唯一标识 ID <span className="text-[11px] font-normal text-[var(--text-muted)]">（可选，留空自动生成）</span>
                    </label>
                    <input
                      type="text"
                      value={createId}
                      onChange={(e) => setCreateId(e.target.value)}
                      placeholder="例如：claude-relay-main"
                      className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                    备注说明 <span className="text-[11px] font-normal text-[var(--text-muted)]">（可选）</span>
                  </label>
                  <input
                    type="text"
                    value={createDescription}
                    onChange={(e) => setCreateDescription(e.target.value)}
                    placeholder="用于记录中转商来源、用途或速率限制备注…"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>

                {/* 协议动态表单（切换 OpenAI / Anthropic / Gemini 自动重置默认地址与推荐模型） */}
                <ProviderConfigForm
                  providerId={`new-custom-${createFormat}`}
                  resetKey={`create-${createFormat}`}
                  schema={getCustomSchemaForFormat(createFormat)}
                  initialConfig={getDefaultInitialConfigForFormat(createFormat)}
                  maskedSecrets={{}}
                  defaultModels={getDefaultModelsForFormat(createFormat)}
                  onTest={handleTestCreate}
                  onSave={(payload) => handleSaveCreate(payload, false)}
                  saveLabel="保存配置"
                  onSecondarySave={(payload) => handleSaveCreate(payload, true)}
                  secondarySaveLabel="保存并设为全站默认"
                  footerLeftSlot={
                    <span className="text-[11.5px] text-[var(--text-muted)]">
                      保存前可直接点击「测试连接」验证 Base URL、协议格式与 API Key 是否匹配。
                    </span>
                  }
                />
              </div>
            ) : selectedProvider ? (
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
                      {selectedProvider.meta.apiFormat && (
                        <span className="rounded border border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-focus)]">
                          {getApiFormatShortLabel(selectedProvider.meta.apiFormat)}
                        </span>
                      )}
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

                  <div className="flex flex-wrap items-center gap-2">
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

                    {selectedProvider.meta.isCustom &&
                      (confirmDeleteId === selectedProvider.meta.id ? (
                        <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-2.5 py-1">
                          <span className="text-[11.5px] text-[var(--status-danger)]">确认删除？</span>
                          <button
                            type="button"
                            disabled={deleting}
                            onClick={() => void handleDeleteCustom(selectedProvider)}
                            className="inline-flex h-6 items-center gap-1 rounded bg-[var(--status-danger)] px-2 text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
                          >
                            {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                            <span>删除</span>
                          </button>
                          <button
                            type="button"
                            disabled={deleting}
                            onClick={() => setConfirmDeleteId(null)}
                            className="inline-flex h-6 items-center rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(selectedProvider.meta.id)}
                          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-muted)] hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>删除</span>
                        </button>
                      ))}
                  </div>
                </div>

                {/* 自定义模型专属：可随时修改名称、备注与切换协议格式（OpenAI / Anthropic A格式 / Gemini） */}
                {selectedProvider.meta.isCustom && (
                  <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 p-4">
                    {renderFormatSelector(editFormat, setEditFormat)}

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <label className="text-[12px] font-medium text-[var(--text-primary)]">
                          配置名称 <span className="text-[var(--status-danger)]">*</span>
                        </label>
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          placeholder="配置名称"
                          className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-[12px] font-medium text-[var(--text-primary)]">
                          备注说明
                        </label>
                        <input
                          type="text"
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          placeholder="可选备注…"
                          className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* 通用模型配置表单（无 Store 依赖） */}
                <ProviderConfigForm
                  providerId={selectedProvider.meta.id}
                  resetKey={`${selectedProvider.updatedAt ?? 'none'}-${editFormat}`}
                  schema={effectiveEditSchema}
                  initialConfig={effectiveEditInitialConfig}
                  maskedSecrets={selectedProvider.maskedSecrets}
                  defaultModels={effectiveEditDefaultModels}
                  emptySchemaHint={
                    selectedIsActive
                      ? '当前提供方无需填写密钥或外部地址，并已设为全站默认提供方。'
                      : '该提供方开箱即用，无需配置 API Key 或外部接口地址；点击下方按钮即可将其设为全站默认提供方。'
                  }
                  onTest={handleTestSelected}
                  onSave={
                    effectiveEditSchema.length === 0
                      ? undefined
                      : (payload) => handleSaveSelected(payload, selectedIsActive)
                  }
                  saveLabel={selectedIsActive ? '保存配置' : '仅保存配置'}
                  onSecondarySave={(payload) => handleSaveSelected(payload, true)}
                  secondarySaveLabel={
                    effectiveEditSchema.length === 0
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
