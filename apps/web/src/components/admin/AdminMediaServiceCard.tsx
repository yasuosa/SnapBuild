import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Images,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import type {
  ImageServiceConfigResponse,
  ImageServiceConfigView,
  ImageServicePreset,
  StockImageProvider,
  TestProviderResponse,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';

interface AdminMediaServiceCardProps {
  onUnauthorized: () => void;
}

interface ImagePresetMeta {
  id: ImageServicePreset;
  label: string;
  providerName: string;
  baseUrl: string;
  defaultModel: string;
  defaultSize: string;
  recommendedModels: string[];
  description: string;
}

const IMAGE_SERVICE_PRESETS: ImagePresetMeta[] = [
  {
    id: 'openai',
    label: 'OpenAI Images',
    providerName: 'OpenAI Images',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-image-1',
    defaultSize: '1536x1024',
    recommendedModels: ['gpt-image-1', 'dall-e-3'],
    description: '官方 gpt-image-1 / DALL-E 3 接口，构图与文字还原能力突出',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 Flux',
    providerName: '硅基流动 Flux',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'black-forest-labs/FLUX.1-schnell',
    defaultSize: '1024x1024',
    recommendedModels: [
      'black-forest-labs/FLUX.1-schnell',
      'Kwai-Kolors/Kolors',
    ],
    description: '国内高速直连 Flux / Kolors 端点，生成快速且性价比高',
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容',
    providerName: '自定义生图服务',
    baseUrl: '',
    defaultModel: '',
    defaultSize: '1024x1024',
    recommendedModels: ['gpt-image-1', 'flux-1-schnell'],
    description: '任意兼容 /images/generations 协议的中转或本地生图网关',
  },
];

const IMAGE_SIZE_OPTIONS = [
  { value: '1536x1024', label: '1536x1024（宽屏横图，推荐）' },
  { value: '1024x1024', label: '1024x1024（方形通用）' },
  { value: '1024x1536', label: '1024x1536（竖屏展示）' },
  { value: '1792x1024', label: '1792x1024（超宽 Hero 横幅）' },
] as const;

const STOCK_PROVIDER_OPTIONS: Array<{
  id: StockImageProvider;
  label: string;
  description: string;
}> = [
  { id: 'none', label: '关闭图库检索', description: '不调用外部正版图库 API' },
  { id: 'unsplash', label: 'Unsplash', description: '使用 Unsplash Access Key 检索高质量摄影素材' },
  { id: 'pexels', label: 'Pexels', description: '使用 Pexels API Key 检索免费商用图库' },
];

interface MediaDraftState {
  enabled: boolean;
  preset: ImageServicePreset;
  providerName: string;
  baseUrl: string;
  model: string;
  defaultSize: string;
  apiKey: string;
  clearApiKey: boolean;
  stockProvider: StockImageProvider;
  stockApiKey: string;
  clearStockApiKey: boolean;
}

function createDefaultMediaDraft(): MediaDraftState {
  const first = IMAGE_SERVICE_PRESETS[0];
  return {
    enabled: false,
    preset: first.id,
    providerName: first.providerName,
    baseUrl: first.baseUrl,
    model: first.defaultModel,
    defaultSize: first.defaultSize,
    apiKey: '',
    clearApiKey: false,
    stockProvider: 'none',
    stockApiKey: '',
    clearStockApiKey: false,
  };
}

function mediaViewToDraft(view: ImageServiceConfigView): MediaDraftState {
  return {
    enabled: Boolean(view.enabled),
    preset: view.preset || 'openai',
    providerName: view.providerName ?? '',
    baseUrl: view.baseUrl ?? '',
    model: view.model ?? '',
    defaultSize: view.defaultSize || '1536x1024',
    apiKey: '',
    clearApiKey: false,
    stockProvider: view.stockProvider || 'none',
    stockApiKey: '',
    clearStockApiKey: false,
  };
}

function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return '';
  }
}

export function AdminMediaServiceCard({ onUnauthorized }: AdminMediaServiceCardProps) {
  const [response, setResponse] = useState<ImageServiceConfigResponse | null>(null);
  const [draft, setDraft] = useState<MediaDraftState>(createDefaultMediaDraft);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingTarget, setTestingTarget] = useState<'image' | 'stock' | null>(null);
  const [testResult, setTestResult] = useState<{
    target: 'image' | 'stock';
    result: TestProviderResponse;
  } | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [apiKeyRevealed, setApiKeyRevealed] = useState(false);
  const [stockKeyRevealed, setStockKeyRevealed] = useState(false);

  const syncState = useCallback((res: ImageServiceConfigResponse) => {
    setResponse(res);
    setDraft(mediaViewToDraft(res.config));
    setError(null);
  }, []);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getMediaConfig();
      syncState(res);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : '加载图片与素材服务配置失败');
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized, syncState]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const activePreset = useMemo(
    () =>
      IMAGE_SERVICE_PRESETS.find((item) => item.id === draft.preset) ?? IMAGE_SERVICE_PRESETS[0],
    [draft.preset],
  );

  const isDirty = useMemo(() => {
    if (!response) return false;
    const saved = response.config;
    return (
      draft.enabled !== saved.enabled ||
      draft.preset !== saved.preset ||
      draft.providerName.trim() !== (saved.providerName ?? '').trim() ||
      draft.baseUrl.trim() !== (saved.baseUrl ?? '').trim() ||
      draft.model.trim() !== (saved.model ?? '').trim() ||
      draft.defaultSize.trim() !== (saved.defaultSize ?? '').trim() ||
      draft.apiKey.trim().length > 0 ||
      draft.clearApiKey ||
      draft.stockProvider !== saved.stockProvider ||
      draft.stockApiKey.trim().length > 0 ||
      draft.clearStockApiKey
    );
  }, [draft, response]);

  const handleSelectPreset = (presetId: ImageServicePreset) => {
    const nextPreset = IMAGE_SERVICE_PRESETS.find((p) => p.id === presetId);
    if (!nextPreset) return;
    setSavedNotice(null);
    setTestResult(null);
    setDraft((prev) => {
      const isDefaultName =
        !prev.providerName.trim() ||
        IMAGE_SERVICE_PRESETS.some((p) => p.providerName === prev.providerName.trim());
      return {
        ...prev,
        preset: presetId,
        providerName: isDefaultName ? nextPreset.providerName : prev.providerName,
        baseUrl: presetId === 'custom' ? prev.baseUrl : nextPreset.baseUrl,
        model: presetId === 'custom' ? prev.model || nextPreset.defaultModel : nextPreset.defaultModel,
        defaultSize: presetId === 'custom' ? prev.defaultSize : nextPreset.defaultSize,
      };
    });
  };

  const handleTest = async (target: 'image' | 'stock') => {
    if (testingTarget || saving) return;
    if (target === 'image') {
      if (!draft.baseUrl.trim()) {
        toast.warning('请先填写生图服务接口 Base URL');
        return;
      }
      if (!draft.model.trim()) {
        toast.warning('请先填写生图模型名称');
        return;
      }
    } else if (draft.stockProvider === 'none') {
      toast.warning('请先选择 Unsplash 或 Pexels 图库服务商');
      return;
    }

    setTestingTarget(target);
    setTestResult(null);
    try {
      const trimmedApiKey = draft.apiKey.trim();
      const trimmedStockKey = draft.stockApiKey.trim();
      const res = await api.testMediaConfig({
        target,
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
        ...(draft.clearApiKey ? { clearApiKey: true } : {}),
        stockProvider: draft.stockProvider,
        ...(trimmedStockKey ? { stockApiKey: trimmedStockKey } : {}),
        ...(draft.clearStockApiKey ? { clearStockApiKey: true } : {}),
      });
      setTestResult({ target, result: res });
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setTestResult({
        target,
        result: {
          ok: false,
          message: err instanceof Error ? err.message : '素材服务连接测试失败',
          latencyMs: 0,
        },
      });
    } finally {
      setTestingTarget(null);
    }
  };

  const handleSave = async () => {
    if (saving || testingTarget) return;
    const baseUrl = draft.baseUrl.trim();
    const model = draft.model.trim();
    if (draft.enabled && (!baseUrl || !model)) {
      toast.warning('启用 AI 生图前，请填写完整的接口 Base URL 与模型名称');
      return;
    }
    setSaving(true);
    setSavedNotice(null);
    try {
      const trimmedApiKey = draft.apiKey.trim();
      const trimmedStockKey = draft.stockApiKey.trim();
      const res = await api.updateMediaConfig({
        enabled: draft.enabled,
        preset: draft.preset,
        providerName: draft.providerName.trim() || activePreset.providerName,
        baseUrl,
        model,
        defaultSize: draft.defaultSize || activePreset.defaultSize,
        ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
        ...(draft.clearApiKey ? { clearApiKey: true } : {}),
        stockProvider: draft.stockProvider,
        ...(trimmedStockKey ? { stockApiKey: trimmedStockKey } : {}),
        ...(draft.clearStockApiKey ? { clearStockApiKey: true } : {}),
      });
      syncState(res);
      const summaryParts: string[] = [];
      if (res.capabilities.imageGenerationEnabled) {
        summaryParts.push(`生图已启用（${res.config.model}）`);
      }
      if (res.capabilities.stockSearchEnabled) {
        summaryParts.push(`图库已启用（${res.config.stockProvider}）`);
      }
      setSavedNotice(summaryParts.length > 0 ? summaryParts.join(' · ') : '已保存配置');
      toast.success(
        'AI 图片与素材服务配置已保存',
        summaryParts.length > 0
          ? summaryParts.join('；')
          : '当前未启用外部生图或图库，Agent 将自动平滑回退到 /placeholder.svg',
      );
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error('保存图片与素材服务配置失败', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const imageEnabledLive = Boolean(response?.capabilities.imageGenerationEnabled);
  const stockEnabledLive = Boolean(response?.capabilities.stockSearchEnabled);

  return (
    <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <ImageIcon className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              AI 图片生成与图库素材服务
            </h3>
            {imageEnabledLive ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" />
                <span>AI 生图已就绪</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                <span>AI 生图未启用</span>
              </span>
            )}
            {stockEnabledLive && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                <span>图库：{response?.config.stockProvider}</span>
              </span>
            )}
            {isDirty ? (
              <span className="rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warning)]">
                有未保存更改
              </span>
            ) : savedNotice ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
                <CheckCircle2 className="h-3 w-3" />
                <span>{savedNotice}</span>
              </span>
            ) : null}
          </div>
          <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
            供 Agent 通过 <code className="font-mono">generate_image</code> 与{' '}
            <code className="font-mono">search_stock_image</code> 生成或检索真实摄影/主图素材并落盘为离线{' '}
            <code className="font-mono">/__snap_asset__/...</code>；未配置时自动降级到{' '}
            <code className="font-mono">/placeholder.svg</code>
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadConfig()}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          <span>刷新</span>
        </button>
      </div>

      <div className="space-y-5 p-4 sm:p-5">
        {error && !response && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3 py-2 text-[12px] text-[var(--status-warning)]">
            <div className="flex min-w-0 items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="break-words">{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadConfig()}
              className="shrink-0 rounded border border-current/30 bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium cursor-pointer"
            >
              重试
            </button>
          </div>
        )}

        {/* AI 生图启用开关 */}
        <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-3.5 py-3">
          <div className="min-w-0 space-y-0.5">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              启用 AI 图片生成（generate_image）
            </div>
            <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
              开启后 Agent 在生成官网主图、商品摄影与品牌视觉时可直接调用文生图模型并保存为当前会话签名素材（单次运行上限 6 张）
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draft.enabled}
            aria-label="启用 AI 图片生成"
            onClick={() => {
              setSavedNotice(null);
              setDraft((prev) => ({ ...prev, enabled: !prev.enabled }));
            }}
            className={cn(
              'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer',
              draft.enabled ? 'bg-[var(--status-success)]' : 'bg-[var(--border-strong)]',
            )}
          >
            <span
              className={cn(
                'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform',
                draft.enabled && 'translate-x-4',
              )}
            />
          </button>
        </div>

        {/* 生图预设 */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
              生图服务预设
            </label>
            <span className="text-[11px] text-[var(--text-muted)]">
              兼容 OpenAI <code className="font-mono">/images/generations</code> 协议
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {IMAGE_SERVICE_PRESETS.map((preset) => {
              const active = draft.preset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset.id)}
                  className={cn(
                    'flex min-w-0 flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/70 shadow-xs'
                      : 'border-[var(--border-default)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <span
                    className={cn(
                      'text-[12px] font-semibold leading-snug',
                      active ? 'text-[var(--accent-focus)]' : 'text-[var(--text-primary)]',
                    )}
                  >
                    {preset.label}
                  </span>
                  <span className="text-[10.5px] leading-snug text-[var(--text-secondary)] line-clamp-2">
                    {preset.description}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 生图服务表单 */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <label
              htmlFor="admin-media-provider-name"
              className="text-[12.5px] font-medium text-[var(--text-primary)]"
            >
              服务名称
            </label>
            <input
              id="admin-media-provider-name"
              type="text"
              value={draft.providerName}
              onChange={(e) => {
                setSavedNotice(null);
                setDraft((prev) => ({ ...prev, providerName: e.target.value }));
              }}
              placeholder="例如：OpenAI Images / 硅基流动 Flux"
              className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label
              htmlFor="admin-media-default-size"
              className="text-[12.5px] font-medium text-[var(--text-primary)]"
            >
              默认输出尺寸
            </label>
            <select
              id="admin-media-default-size"
              value={draft.defaultSize}
              onChange={(e) => {
                setSavedNotice(null);
                setDraft((prev) => ({ ...prev, defaultSize: e.target.value }));
              }}
              className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
            >
              {IMAGE_SIZE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1.5 sm:col-span-2">
            <label
              htmlFor="admin-media-base-url"
              className="text-[12.5px] font-medium text-[var(--text-primary)]"
            >
              生图接口 Base URL <span className="text-[var(--status-danger)]">*</span>
            </label>
            <input
              id="admin-media-base-url"
              type="url"
              value={draft.baseUrl}
              onChange={(e) => {
                setSavedNotice(null);
                setTestResult(null);
                setDraft((prev) => ({ ...prev, baseUrl: e.target.value }));
              }}
              placeholder="https://api.openai.com/v1（自动拼接 /images/generations）"
              className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="admin-media-api-key"
                className="text-[12.5px] font-medium text-[var(--text-primary)]"
              >
                生图 API Key
              </label>
              {response?.config.hasApiKey && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {draft.clearApiKey ? (
                    <span className="rounded bg-[var(--status-danger-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--status-danger)]">
                      保存后将清除已存密钥
                    </span>
                  ) : (
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                      已保存：{response.config.maskedApiKey || '****'}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSavedNotice(null);
                      setTestResult(null);
                      setDraft((prev) => ({
                        ...prev,
                        apiKey: prev.clearApiKey ? prev.apiKey : '',
                        clearApiKey: !prev.clearApiKey,
                      }));
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{draft.clearApiKey ? '撤销清除' : '清除密钥'}</span>
                  </button>
                </div>
              )}
            </div>
            <div className="relative flex items-center">
              <input
                id="admin-media-api-key"
                type={apiKeyRevealed ? 'text' : 'password'}
                autoComplete="off"
                value={draft.apiKey}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setSavedNotice(null);
                  setTestResult(null);
                  setDraft((prev) => ({
                    ...prev,
                    apiKey: nextVal,
                    clearApiKey: nextVal ? false : prev.clearApiKey,
                  }));
                }}
                placeholder={
                  response?.config.hasApiKey && !draft.clearApiKey
                    ? '已保存密钥，留空保持不变或输入新密钥覆盖'
                    : 'sk-...（独立加密存储）'
                }
                className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
              <button
                type="button"
                onClick={() => setApiKeyRevealed((prev) => !prev)}
                aria-label={apiKeyRevealed ? '隐藏生图 API Key' : '显示生图 API Key'}
                className="absolute right-2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {apiKeyRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label
              htmlFor="admin-media-model"
              className="text-[12.5px] font-medium text-[var(--text-primary)]"
            >
              生图模型名 <span className="text-[var(--status-danger)]">*</span>
            </label>
            <input
              id="admin-media-model"
              type="text"
              value={draft.model}
              onChange={(e) => {
                setSavedNotice(null);
                setTestResult(null);
                setDraft((prev) => ({ ...prev, model: e.target.value }));
              }}
              placeholder="gpt-image-1 / black-forest-labs/FLUX.1-schnell"
              className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
            />
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <span className="text-[10.5px] text-[var(--text-muted)]">快捷填入：</span>
              {activePreset.recommendedModels.map((modelId) => (
                <button
                  key={modelId}
                  type="button"
                  onClick={() => {
                    setSavedNotice(null);
                    setTestResult(null);
                    setDraft((prev) => ({ ...prev, model: modelId }));
                  }}
                  className={cn(
                    'rounded border px-1.5 py-0.5 font-mono text-[10.5px] transition-colors cursor-pointer',
                    draft.model === modelId
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)] text-[var(--accent-focus)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {modelId}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 正版图库检索（Unsplash / Pexels） */}
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
              <Images className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>正版摄影图库检索（search_stock_image）</span>
            </div>
            <span className="text-[11px] text-[var(--text-muted)]">
              检索结果会自动安全下载并落盘为离线 <code className="font-mono">/__snap_asset__/</code>
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {STOCK_PROVIDER_OPTIONS.map((opt) => {
              const active = draft.stockProvider === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setSavedNotice(null);
                    setTestResult(null);
                    setDraft((prev) => ({ ...prev, stockProvider: opt.id }));
                  }}
                  className={cn(
                    'flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/70'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <span
                    className={cn(
                      'text-[12px] font-medium',
                      active ? 'text-[var(--accent-focus)]' : 'text-[var(--text-primary)]',
                    )}
                  >
                    {opt.label}
                  </span>
                  <span className="text-[10.5px] text-[var(--text-muted)]">{opt.description}</span>
                </button>
              );
            })}
          </div>

          {draft.stockProvider !== 'none' && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="admin-media-stock-key"
                  className="text-[12px] font-medium text-[var(--text-primary)]"
                >
                  {draft.stockProvider === 'unsplash' ? 'Unsplash Access Key' : 'Pexels API Key'}
                </label>
                {response?.config.hasStockApiKey && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {draft.clearStockApiKey ? (
                      <span className="rounded bg-[var(--status-danger-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--status-danger)]">
                        保存后将清除已存图库密钥
                      </span>
                    ) : (
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                        已保存：{response.config.maskedStockApiKey || '****'}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setSavedNotice(null);
                        setTestResult(null);
                        setDraft((prev) => ({
                          ...prev,
                          stockApiKey: prev.clearStockApiKey ? prev.stockApiKey : '',
                          clearStockApiKey: !prev.clearStockApiKey,
                        }));
                      }}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{draft.clearStockApiKey ? '撤销清除' : '清除密钥'}</span>
                    </button>
                  </div>
                )}
              </div>
              <div className="relative flex items-center">
                <input
                  id="admin-media-stock-key"
                  type={stockKeyRevealed ? 'text' : 'password'}
                  autoComplete="off"
                  value={draft.stockApiKey}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSavedNotice(null);
                    setTestResult(null);
                    setDraft((prev) => ({
                      ...prev,
                      stockApiKey: nextVal,
                      clearStockApiKey: nextVal ? false : prev.clearStockApiKey,
                    }));
                  }}
                  placeholder={
                    response?.config.hasStockApiKey && !draft.clearStockApiKey
                      ? '已保存图库密钥，留空保持不变或输入新密钥覆盖'
                      : draft.stockProvider === 'unsplash'
                        ? '填写 Unsplash Application Access Key'
                        : '填写 Pexels API Key'
                  }
                  className="h-9 w-full min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setStockKeyRevealed((prev) => !prev)}
                  aria-label={stockKeyRevealed ? '隐藏图库密钥' : '显示图库密钥'}
                  className="absolute right-2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {stockKeyRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 连接测试反馈 */}
        {testResult && (
          <div
            className={cn(
              'flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px]',
              testResult.result.ok
                ? 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
            )}
          >
            {testResult.result.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <div className="min-w-0 flex-1 break-words">
              <span className="font-medium">
                {testResult.target === 'stock' ? '图库接口测试：' : '生图服务测试：'}
              </span>
              <span>{testResult.result.message}</span>
              {testResult.result.ok && testResult.result.latencyMs > 0 && (
                <span className="ml-1.5 font-mono tabular-nums text-[11px] opacity-85">
                  · {testResult.result.latencyMs}ms
                </span>
              )}
            </div>
          </div>
        )}

        {/* 底部操作栏 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <span className="min-w-0 flex-1 text-[11.5px] text-[var(--text-muted)]">
            {response?.config.updatedAt
              ? `密钥加密存储于本地保险库 · 上次更新于 ${formatDateTime(response.config.updatedAt)}`
              : '图片与图库配置独立于对话模型渠道，不向非管理员客户端下发明文密钥或地址。'}
          </span>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={Boolean(testingTarget) || saving}
              onClick={() => void handleTest('image')}
              className="inline-flex h-8.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {testingTarget === 'image' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>测试生图服务</span>
            </button>

            {draft.stockProvider !== 'none' && (
              <button
                type="button"
                disabled={Boolean(testingTarget) || saving}
                onClick={() => void handleTest('stock')}
                className="inline-flex h-8.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {testingTarget === 'stock' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>测试图库接口</span>
              </button>
            )}

            <button
              type="button"
              disabled={saving || Boolean(testingTarget)}
              onClick={() => void handleSave()}
              className="inline-flex h-8.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span>保存素材配置</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
