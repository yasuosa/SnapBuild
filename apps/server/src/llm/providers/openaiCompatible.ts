import type { TokenUsage } from '@snapbuild/shared';
import type {
  LLMAgentChunk,
  LLMAgentMessage,
  LLMAgentTurnRequest,
  LLMAttachmentImage,
  LLMGenerateRequest,
  LLMProviderPlugin,
  LLMStreamChunk,
} from '../plugin.js';
import {
  TEST_CONNECTION_TIMEOUT_MS,
  ProviderRequestError,
  createTimeoutSignal,
  extractNetworkErrorDetail,
  fetchWithStreamTimeouts,
  formatHttpErrorMessage,
  isLocalhostUrl,
  iterateSSELines,
  normalizeBaseUrl,
  safeParseToolArguments,
  upstreamHttpFetch,
} from './streamHelpers.js';

const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
const DEFAULT_MODEL = 'deepseek-chat';

interface OpenAiUsagePayload {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
  };
  prompt_cache_hit_tokens?: number;
}

function parseOpenAiUsage(raw: OpenAiUsagePayload): TokenUsage {
  const cachedTokens = raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens;
  return {
    ...(typeof raw.prompt_tokens === 'number' ? { inputTokens: raw.prompt_tokens } : {}),
    ...(typeof raw.completion_tokens === 'number' ? { outputTokens: raw.completion_tokens } : {}),
    ...(typeof cachedTokens === 'number' ? { cachedInputTokens: cachedTokens } : {}),
  };
}

// 记住近期明确不支持视觉输入的 OpenAI 兼容端点+模型，避免多步 Agent 每轮重复触发 400 重试
const NON_VISION_MODEL_TTL_MS = 30 * 60 * 1000;
const nonVisionModelCache = new Map<string, number>();

function isCachedNonVisionModel(key: string): boolean {
  const expiresAt = nonVisionModelCache.get(key);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    nonVisionModelCache.delete(key);
    return false;
  }
  return true;
}

function markCachedNonVisionModel(key: string): void {
  const now = Date.now();
  if (nonVisionModelCache.size >= 200) {
    for (const [k, exp] of nonVisionModelCache.entries()) {
      if (exp <= now) nonVisionModelCache.delete(k);
    }
    if (nonVisionModelCache.size >= 200) {
      const oldestKey = nonVisionModelCache.keys().next().value;
      if (oldestKey) nonVisionModelCache.delete(oldestKey);
    }
  }
  nonVisionModelCache.set(key, now + NON_VISION_MODEL_TTL_MS);
}

function formatOpenAiUserContent(
  content: string,
  images?: LLMAttachmentImage[],
  stripImages = false,
): string | Array<Record<string, unknown>> {
  if (!images || images.length === 0) {
    return content;
  }
  if (stripImages) {
    const names = images.map((img) => img.name).join('、');
    return `${content}\n\n[系统说明：用户附带了 ${images.length} 张参考图片（${names}），当前模型接口不支持视觉图片输入，已自动剥离图片内容并以纯文本继续生成。]`;
  }
  return [
    { type: 'text', text: content },
    ...images.map((img) => ({
      type: 'image_url',
      image_url: {
        url: `data:${img.mimeType};base64,${img.base64}`,
      },
    })),
  ];
}

function isVisionUnsupportedError(lowerErr: string): boolean {
  return (
    lowerErr.includes('image_url') ||
    lowerErr.includes('image') ||
    lowerErr.includes('vision') ||
    lowerErr.includes('multimodal') ||
    lowerErr.includes('视觉') ||
    lowerErr.includes('图片') ||
    lowerErr.includes('多模态') ||
    (lowerErr.includes('content') &&
      (lowerErr.includes('string') || lowerErr.includes('array') || lowerErr.includes('expected')))
  );
}

function convertAgentMessagesToOpenAI(
  systemPrompt: string,
  messages: LLMAgentMessage[],
  stripImages = false,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }];
  let pendingToolImages: LLMAttachmentImage[] = [];

  // OpenAI Chat Completions 的 role=tool 仅接受纯文本，因此将同一批工具结果产出的截图紧跟在该批 tool 消息之后以 user 多模态消息注入
  const flushPendingToolImages = () => {
    if (pendingToolImages.length === 0) return;
    if (!stripImages) {
      const labels = pendingToolImages.map((img) => img.name).join('、');
      out.push({
        role: 'user',
        content: formatOpenAiUserContent(
          `[浏览器实时自检实拍截图：${labels}。请直接结合画面像素、布局、渲染效果与上述工具返回的 DOM/控制台数据判断是否需要继续排查或修补。]`,
          pendingToolImages,
          false,
        ),
      });
    }
    pendingToolImages = [];
  };

  for (const msg of messages) {
    if (msg.role !== 'tool') {
      flushPendingToolImages();
    }
    if (msg.role === 'user') {
      out.push({
        role: 'user',
        content: formatOpenAiUserContent(msg.content, msg.images, stripImages),
      });
    } else if (msg.role === 'assistant') {
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        out.push({
          role: 'assistant',
          content: msg.content || null,
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: tc.rawArguments ?? JSON.stringify(tc.arguments ?? {}),
            },
          })),
        });
      } else {
        out.push({ role: 'assistant', content: msg.content });
      }
    } else {
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: msg.content,
      });
      if (msg.images && msg.images.length > 0 && !stripImages) {
        pendingToolImages.push(...msg.images);
      }
    }
  }
  flushPendingToolImages();
  return out;
}

export const openaiCompatiblePlugin: LLMProviderPlugin = {
  meta: {
    id: 'openai-compatible',
    name: 'OpenAI 兼容接口',
    description: '支持 DeepSeek、OpenAI、OpenRouter、Ollama 本地及任意 OpenAI 协议兼容服务',
    isBuiltin: true,
    requiresApiKey: true,
    supportsStreaming: true,
    supportsToolCalling: true,
    defaultModels: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)' },
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'gpt-4.1', label: 'GPT-4.1' },
      { id: 'qwen2.5-coder:14b', label: 'Ollama Qwen2.5 Coder 14B' },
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
            presets: {
              baseUrl: 'https://api.deepseek.com/v1',
              model: 'deepseek-chat',
            },
          },
          {
            label: 'OpenAI',
            value: 'openai',
            presets: {
              baseUrl: 'https://api.openai.com/v1',
              model: 'gpt-4o',
            },
          },
          {
            label: 'OpenRouter',
            value: 'openrouter',
            presets: {
              baseUrl: 'https://openrouter.ai/api/v1',
              model: 'anthropic/claude-3.7-sonnet',
            },
          },
          {
            label: 'Ollama 本地',
            value: 'ollama',
            presets: {
              baseUrl: 'http://127.0.0.1:11434/v1',
              model: 'qwen2.5-coder:14b',
            },
          },
          {
            label: '自定义',
            value: 'custom',
          },
        ],
      },
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: DEFAULT_BASE_URL,
        placeholder: 'https://api.deepseek.com/v1',
      },
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        secret: true,
        required: false,
        placeholder: 'sk-...',
        description: '云端模型必填；使用本地 Ollama 时可留空',
      },
      {
        key: 'model',
        label: '默认模型',
        type: 'text',
        required: true,
        defaultValue: DEFAULT_MODEL,
        placeholder: 'deepseek-chat',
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
          { label: '深度思考（high · 耗时较长）', value: 'high' },
          { label: '模型默认（不传递参数）', value: 'auto' },
        ],
      },
      {
        key: 'supportsVision',
        label: '支持多模态（视觉看图）',
        type: 'boolean',
        defaultValue: true,
        description: '勾选表示可直接读取上传图片；取消勾选后上传图片时将跳过直传，并可自动交由视觉组合模型解析',
      },
    ],
  },

  async testConnection(config, externalSignal) {
    const start = Date.now();
    const baseUrl = normalizeBaseUrl(config.baseUrl, DEFAULT_BASE_URL);
    const model =
      typeof config.model === 'string' && config.model.trim() ? config.model.trim() : DEFAULT_MODEL;
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    const isLocal = isLocalhostUrl(baseUrl) || config.preset === 'ollama';

    if (!isLocal && !apiKey) {
      return {
        ok: false,
        message: '请先填写 API Key 再测试连接',
        latencyMs: Date.now() - start,
      };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const { signal, cleanup } = createTimeoutSignal(TEST_CONNECTION_TIMEOUT_MS, externalSignal);
    try {
      const modelsRes = await upstreamHttpFetch(
        `${baseUrl}/models`,
        {
          method: 'GET',
          headers,
          signal,
        },
        { connectTimeoutMs: TEST_CONNECTION_TIMEOUT_MS },
      );

      if (modelsRes.ok) {
        return {
          ok: true,
          message: `连接成功（${baseUrl}，当前模型：${model}）`,
          latencyMs: Date.now() - start,
        };
      }

      // 部分兼容网关不开放 /models，回退到极简 1-token 对话探测
      if (modelsRes.status === 404 || modelsRes.status === 405) {
        const chatRes = await upstreamHttpFetch(
          `${baseUrl}/chat/completions`,
          {
            method: 'POST',
            headers,
            signal,
            body: JSON.stringify({
              model,
              max_tokens: 1,
              messages: [{ role: 'user', content: 'ping' }],
            }),
          },
          { connectTimeoutMs: TEST_CONNECTION_TIMEOUT_MS },
        );

        if (chatRes.ok) {
          return {
            ok: true,
            message: `连接成功（对话探测通过，模型：${model}）`,
            latencyMs: Date.now() - start,
          };
        }

        return {
          ok: false,
          message: await formatHttpErrorMessage(chatRes, 'OpenAI 兼容接口'),
          latencyMs: Date.now() - start,
        };
      }

      return {
        ok: false,
        message: await formatHttpErrorMessage(modelsRes, 'OpenAI 兼容接口'),
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const detail = extractNetworkErrorDetail(err);
      const msg = signal.aborted
        ? `连接探测超时（${Math.round(TEST_CONNECTION_TIMEOUT_MS / 1000)}秒），请检查网络或代理设置`
        : err instanceof ProviderRequestError
          ? err.message
          : `无法连接接口（${detail.summary}）`;
      return {
        ok: false,
        message: msg,
        latencyMs: Date.now() - start,
      };
    } finally {
      cleanup();
    }
  },

  async *streamGenerate(req: LLMGenerateRequest): AsyncGenerator<LLMStreamChunk, void, unknown> {
    const baseUrl = normalizeBaseUrl(req.config.baseUrl, DEFAULT_BASE_URL);
    const model =
      req.model.trim() ||
      (typeof req.config.model === 'string' && req.config.model.trim()) ||
      DEFAULT_MODEL;
    const apiKey = (req.secrets.apiKey ?? '').trim();
    const isLocal = isLocalhostUrl(baseUrl) || req.config.preset === 'ollama';

    if (!isLocal && !apiKey) {
      throw new ProviderRequestError(
        'PROVIDER_NOT_CONFIGURED',
        '当前 OpenAI 兼容接口未配置 API Key，请先在模型设置中填写',
      );
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const rawEffort =
      typeof req.config.reasoningEffort === 'string' ? req.config.reasoningEffort.trim() : 'low';
    const initialEffort =
      rawEffort === 'low' || rawEffort === 'medium' || rawEffort === 'high' ? rawEffort : null;

    const hasImages = req.messages.some(
      (m) => m.role === 'user' && Array.isArray(m.images) && m.images.length > 0,
    );

    const buildBody = (opts: {
      includeStreamOptions: boolean;
      reasoningEffort: string | null;
      stripImages: boolean;
    }) =>
      JSON.stringify({
        model,
        messages: [
          { role: 'system', content: req.systemPrompt },
          ...req.messages.map((m) =>
            m.role === 'user'
              ? {
                  role: 'user',
                  content: formatOpenAiUserContent(m.content, m.images, opts.stripImages),
                }
              : { role: 'assistant', content: m.content },
          ),
        ],
        stream: true,
        temperature: 0.2,
        ...(opts.includeStreamOptions ? { stream_options: { include_usage: true } } : {}),
        ...(opts.reasoningEffort ? { reasoning_effort: opts.reasoningEffort } : {}),
      });

    const visionCacheKey = `${baseUrl}|${model}`;
    const explicitDisableVision = req.config.supportsVision === false;
    let useStreamOptions = true;
    let useReasoningEffort: string | null = initialEffort;
    let stripImages =
      hasImages && (explicitDisableVision || isCachedNonVisionModel(visionCacheKey));
    let strippedDuringRetry = false;

    let attempt = await fetchWithStreamTimeouts(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers,
        body: buildBody({
          includeStreamOptions: useStreamOptions,
          reasoningEffort: useReasoningEffort,
          stripImages,
        }),
      },
      req.signal,
    );

    // 兼容部分不支持视觉图片、reasoning_effort 或 stream_options 的第三方网关/模型，遇 400 自动降级重试
    for (let retry = 0; retry < 3 && attempt.response.status === 400; retry++) {
      const errText = await attempt.response.text().catch(() => '');
      attempt.cleanupTotalTimer();
      const lowerErr = errText.toLowerCase();

      let changed = false;
      if (hasImages && !stripImages && isVisionUnsupportedError(lowerErr)) {
        stripImages = true;
        strippedDuringRetry = true;
        changed = true;
      } else if (
        useReasoningEffort &&
        (lowerErr.includes('reasoning') || lowerErr.includes('effort'))
      ) {
        useReasoningEffort = null;
        changed = true;
      } else if (useStreamOptions && lowerErr.includes('stream_options')) {
        useStreamOptions = false;
        changed = true;
      } else if (useReasoningEffort || useStreamOptions) {
        // 部分聚合网关仅返回泛化的 "Upstream error: 400"，先剥离可选扩展参数兜底重试
        useReasoningEffort = null;
        useStreamOptions = false;
        changed = true;
      } else if (hasImages && !stripImages) {
        stripImages = true;
        strippedDuringRetry = true;
        changed = true;
      }

      if (!changed) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          `OpenAI 兼容接口返回 400：${errText.slice(0, 260) || '参数校验失败'}`,
          400,
        );
      }

      attempt = await fetchWithStreamTimeouts(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers,
          body: buildBody({
            includeStreamOptions: useStreamOptions,
            reasoningEffort: useReasoningEffort,
            stripImages,
          }),
        },
        req.signal,
      );
    }

    const { response, controller, cleanupTotalTimer } = attempt;
    try {
      if (!response.ok) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          await formatHttpErrorMessage(response, 'OpenAI 兼容接口'),
          response.status,
        );
      }
      if (strippedDuringRetry) {
        markCachedNonVisionModel(visionCacheKey);
      }

      if (!response.body) {
        throw new ProviderRequestError('PROVIDER_EMPTY_BODY', '上游模型未返回可读流响应体');
      }

      let usage: TokenUsage | null = null;

      for await (const rawLine of iterateSSELines(response.body, controller.signal)) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':') || !line.startsWith('data:')) {
          continue;
        }
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          break;
        }

        let parsed: {
          choices?: Array<{
            delta?: {
              content?: string | Array<{ type?: string; text?: string }> | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
            };
          }>;
          usage?: OpenAiUsagePayload;
          error?: { message?: string } | string;
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        if (parsed.error) {
          const errMsg =
            typeof parsed.error === 'string'
              ? parsed.error
              : parsed.error.message || '上游模型流式响应返回错误';
          throw new ProviderRequestError('PROVIDER_STREAM_ERROR', errMsg);
        }

        const delta = parsed.choices?.[0]?.delta;
        const reasoningText = delta?.reasoning_content ?? delta?.reasoning;
        if (typeof reasoningText === 'string' && reasoningText.length > 0) {
          yield { type: 'reasoning_delta', text: reasoningText };
        }

        const rawContent = delta?.content;
        if (typeof rawContent === 'string' && rawContent.length > 0) {
          yield { type: 'text_delta', text: rawContent };
        } else if (Array.isArray(rawContent)) {
          for (const part of rawContent) {
            if (typeof part?.text === 'string' && part.text.length > 0) {
              yield { type: 'text_delta', text: part.text };
            }
          }
        }

        if (parsed.usage) {
          usage = parseOpenAiUsage(parsed.usage);
        }
      }

      if (usage) {
        yield { type: 'usage', usage };
      }
    } finally {
      cleanupTotalTimer();
    }
  },

  async *streamAgentTurn(req: LLMAgentTurnRequest): AsyncGenerator<LLMAgentChunk, void, unknown> {
    const baseUrl = normalizeBaseUrl(req.config.baseUrl, DEFAULT_BASE_URL);
    const model =
      req.model.trim() ||
      (typeof req.config.model === 'string' && req.config.model.trim()) ||
      DEFAULT_MODEL;
    const apiKey = (req.secrets.apiKey ?? '').trim();
    const isLocal = isLocalhostUrl(baseUrl) || req.config.preset === 'ollama';

    if (!isLocal && !apiKey) {
      throw new ProviderRequestError(
        'PROVIDER_NOT_CONFIGURED',
        '当前 OpenAI 兼容接口未配置 API Key，请先在模型设置中填写',
      );
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const rawEffort =
      typeof req.config.reasoningEffort === 'string' ? req.config.reasoningEffort.trim() : 'low';
    const initialEffort =
      rawEffort === 'low' || rawEffort === 'medium' || rawEffort === 'high' ? rawEffort : null;

    const hasImages = req.messages.some(
      (m) =>
        (m.role === 'user' || m.role === 'tool') &&
        Array.isArray(m.images) &&
        m.images.length > 0,
    );
    const openaiTools = req.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    const buildBody = (opts: {
      includeStreamOptions: boolean;
      reasoningEffort: string | null;
      stripImages: boolean;
    }) =>
      JSON.stringify({
        model,
        messages: convertAgentMessagesToOpenAI(req.systemPrompt, req.messages, opts.stripImages),
        tools: openaiTools,
        tool_choice: 'auto',
        stream: true,
        temperature: 0.2,
        ...(opts.includeStreamOptions ? { stream_options: { include_usage: true } } : {}),
        ...(opts.reasoningEffort ? { reasoning_effort: opts.reasoningEffort } : {}),
      });

    const visionCacheKey = `${baseUrl}|${model}`;
    const explicitDisableVision = req.config.supportsVision === false;
    let useStreamOptions = true;
    let useReasoningEffort: string | null = initialEffort;
    let stripImages =
      hasImages && (explicitDisableVision || isCachedNonVisionModel(visionCacheKey));
    let strippedDuringRetry = false;

    let attempt = await fetchWithStreamTimeouts(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers,
        body: buildBody({
          includeStreamOptions: useStreamOptions,
          reasoningEffort: useReasoningEffort,
          stripImages,
        }),
      },
      req.signal,
    );

    // 遇 400 剥离视觉图片或可选扩展参数重试；若错误明确指向 tools/function 不支持则原样上抛供上层回退 fast 模式
    for (let retry = 0; retry < 3 && attempt.response.status === 400; retry++) {
      const errText = await attempt.response.text().catch(() => '');
      attempt.cleanupTotalTimer();
      const lowerErr = errText.toLowerCase();

      const mentionsVision = isVisionUnsupportedError(lowerErr);
      const mentionsReasoning = lowerErr.includes('reasoning') || lowerErr.includes('effort');
      const mentionsStreamOpts = lowerErr.includes('stream_options');
      const mentionsToolsUnsupported =
        (lowerErr.includes('tool') || lowerErr.includes('function')) &&
        !mentionsReasoning &&
        !mentionsStreamOpts &&
        !(hasImages && !stripImages && mentionsVision);

      if (mentionsToolsUnsupported) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          `OpenAI 兼容接口返回 400（不支持 tools/function calling）：${errText.slice(0, 260)}`,
          400,
        );
      }

      let changed = false;
      if (hasImages && !stripImages && mentionsVision) {
        stripImages = true;
        strippedDuringRetry = true;
        changed = true;
      } else if (useReasoningEffort && mentionsReasoning) {
        useReasoningEffort = null;
        changed = true;
      } else if (useStreamOptions && mentionsStreamOpts) {
        useStreamOptions = false;
        changed = true;
      } else if (useReasoningEffort || useStreamOptions) {
        useReasoningEffort = null;
        useStreamOptions = false;
        changed = true;
      } else if (hasImages && !stripImages) {
        stripImages = true;
        strippedDuringRetry = true;
        changed = true;
      }

      if (!changed) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          `OpenAI 兼容接口返回 400：${errText.slice(0, 260) || '参数校验失败'}`,
          400,
        );
      }

      attempt = await fetchWithStreamTimeouts(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers,
          body: buildBody({
            includeStreamOptions: useStreamOptions,
            reasoningEffort: useReasoningEffort,
            stripImages,
          }),
        },
        req.signal,
      );
    }

    const { response, controller, cleanupTotalTimer } = attempt;
    try {
      if (!response.ok) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          await formatHttpErrorMessage(response, 'OpenAI 兼容接口'),
          response.status,
        );
      }
      if (strippedDuringRetry) {
        markCachedNonVisionModel(visionCacheKey);
      }

      if (!response.body) {
        throw new ProviderRequestError('PROVIDER_EMPTY_BODY', '上游模型未返回可读流响应体');
      }

      let usage: TokenUsage | null = null;
      const toolBuffers = new Map<
        number,
        { id: string; name: string; rawArguments: string }
      >();
      // 兼容部分未返回 tool_calls[].index 的 OpenAI 兼容网关，按 id 映射独立槽位避免并行调用覆盖
      const idToIndex = new Map<string, number>();

      for await (const rawLine of iterateSSELines(response.body, controller.signal)) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':') || !line.startsWith('data:')) {
          continue;
        }
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          break;
        }

        let parsed: {
          choices?: Array<{
            delta?: {
              content?: string | Array<{ type?: string; text?: string }> | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                function?: {
                  name?: string;
                  arguments?: string;
                };
              }>;
            };
          }>;
          usage?: OpenAiUsagePayload;
          error?: { message?: string } | string;
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        if (parsed.error) {
          const errMsg =
            typeof parsed.error === 'string'
              ? parsed.error
              : parsed.error.message || '上游模型流式响应返回错误';
          throw new ProviderRequestError('PROVIDER_STREAM_ERROR', errMsg);
        }

        const delta = parsed.choices?.[0]?.delta;
        const reasoningText = delta?.reasoning_content ?? delta?.reasoning;
        if (typeof reasoningText === 'string' && reasoningText.length > 0) {
          yield { type: 'reasoning_delta', text: reasoningText };
        }

        const rawContent = delta?.content;
        if (typeof rawContent === 'string' && rawContent.length > 0) {
          yield { type: 'text_delta', text: rawContent };
        } else if (Array.isArray(rawContent)) {
          for (const part of rawContent) {
            if (typeof part?.text === 'string' && part.text.length > 0) {
              yield { type: 'text_delta', text: part.text };
            }
          }
        }

        if (Array.isArray(delta?.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const tcId = typeof tc.id === 'string' && tc.id.trim() ? tc.id.trim() : '';
            let idx: number;
            if (typeof tc.index === 'number') {
              idx = tc.index;
              if (tcId) {
                idToIndex.set(tcId, idx);
              }
            } else if (tcId) {
              const mapped = idToIndex.get(tcId);
              if (mapped !== undefined) {
                idx = mapped;
              } else {
                idx = toolBuffers.size;
                while (toolBuffers.has(idx)) {
                  idx += 1;
                }
                idToIndex.set(tcId, idx);
              }
            } else {
              idx = Math.max(0, toolBuffers.size - 1);
            }

            const existing = toolBuffers.get(idx) ?? {
              id: tcId || `call_${req.stepIndex}_${idx}`,
              name: '',
              rawArguments: '',
            };
            if (tcId) {
              existing.id = tcId;
            }
            if (typeof tc.function?.name === 'string' && tc.function.name) {
              existing.name += tc.function.name;
            }
            const argDelta =
              typeof tc.function?.arguments === 'string' && tc.function.arguments
                ? tc.function.arguments
                : '';
            if (argDelta) {
              existing.rawArguments += argDelta;
            }
            toolBuffers.set(idx, existing);

            if (existing.name || argDelta) {
              yield {
                type: 'tool_call_delta',
                index: idx,
                callId: existing.id,
                ...(existing.name ? { name: existing.name } : {}),
                ...(argDelta ? { argumentsDelta: argDelta } : {}),
              };
            }
          }
        }

        if (parsed.usage) {
          usage = parseOpenAiUsage(parsed.usage);
        }
      }

      const orderedIndices = Array.from(toolBuffers.keys()).sort((a, b) => a - b);
      for (const idx of orderedIndices) {
        const entry = toolBuffers.get(idx)!;
        if (!entry.name.trim()) {
          continue;
        }
        yield {
          type: 'tool_call_complete',
          call: {
            id: entry.id,
            name: entry.name.trim(),
            arguments: safeParseToolArguments(entry.rawArguments),
            rawArguments: entry.rawArguments,
          },
        };
      }

      if (usage) {
        yield { type: 'usage', usage };
      }
    } finally {
      cleanupTotalTimer();
    }
  },
};
