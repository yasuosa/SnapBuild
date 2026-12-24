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
  iterateSSELines,
  normalizeBaseUrl,
  upstreamHttpFetch,
} from './streamHelpers.js';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com';
const DEFAULT_MODEL = 'gemini-2.5-flash';

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  cachedContentTokenCount?: number;
}

function parseGeminiUsage(meta: GeminiUsageMetadata): TokenUsage {
  return {
    ...(typeof meta.promptTokenCount === 'number' ? { inputTokens: meta.promptTokenCount } : {}),
    ...(typeof meta.candidatesTokenCount === 'number'
      ? { outputTokens: meta.candidatesTokenCount }
      : {}),
    ...(typeof meta.cachedContentTokenCount === 'number'
      ? { cachedInputTokens: meta.cachedContentTokenCount }
      : {}),
  };
}

function buildGeminiModelPath(baseUrl: string, model: string): string {
  const clean = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
  const cleanModel = model.replace(/^models\//, '');
  if (clean.endsWith('/v1beta')) {
    return `${clean}/models/${encodeURIComponent(cleanModel)}`;
  }
  return `${clean}/v1beta/models/${encodeURIComponent(cleanModel)}`;
}

// Gemini functionDeclarations 不支持 JSON Schema 的 additionalProperties，递归剥离防 400
function sanitizeGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(sanitizeGeminiSchema);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'additionalProperties') {
      continue;
    }
    out[k] = sanitizeGeminiSchema(v);
  }
  return out;
}

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: { ok: boolean; output: string } } };

function buildGeminiUserParts(
  text: string,
  images?: LLMAttachmentImage[],
  stripImages = false,
): GeminiPart[] {
  if (images && images.length > 0 && stripImages) {
    const names = images.map((img) => img.name).join('、');
    return [
      {
        text: `${text}\n\n[系统说明：用户附带了 ${images.length} 张参考图片（${names}），当前模型配置为不支持多模态，已按纯文本模式继续。]`,
      },
    ];
  }
  const parts: GeminiPart[] = [{ text }];
  if (images && images.length > 0) {
    for (const img of images) {
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64,
        },
      });
    }
  }
  return parts;
}

function convertAgentMessagesToGemini(
  messages: LLMAgentMessage[],
  stripImages = false,
): Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> {
  const raw: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      raw.push({ role: 'user', parts: buildGeminiUserParts(msg.content, msg.images, stripImages) });
    } else if (msg.role === 'assistant') {
      const parts: GeminiPart[] = [];
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments ?? {},
            },
          });
        }
      }
      if (parts.length > 0) {
        raw.push({ role: 'model', parts });
      }
    } else {
      const parts: GeminiPart[] = [
        {
          functionResponse: {
            name: msg.toolName,
            response: {
              ok: !msg.isError,
              output: msg.content,
            },
          },
        },
      ];
      if (msg.images && msg.images.length > 0 && !stripImages) {
        for (const img of msg.images) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.base64,
            },
          });
        }
      }
      raw.push({
        role: 'user',
        parts,
      });
    }
  }

  const merged: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];
  for (const item of raw) {
    if (merged.length === 0 && item.role === 'model') {
      continue;
    }
    const last = merged[merged.length - 1];
    if (last && last.role === item.role) {
      last.parts.push(...item.parts);
    } else {
      merged.push({ role: item.role, parts: [...item.parts] });
    }
  }
  return merged;
}

export const geminiPlugin: LLMProviderPlugin = {
  meta: {
    id: 'gemini',
    name: 'Google Gemini',
    description: '直连 Google Gemini 原生流式 API，长上下文与响应速度兼备',
    isBuiltin: true,
    requiresApiKey: true,
    supportsStreaming: true,
    supportsToolCalling: true,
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
        defaultValue: DEFAULT_BASE_URL,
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
        defaultValue: DEFAULT_MODEL,
        placeholder: DEFAULT_MODEL,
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
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    const model =
      typeof config.model === 'string' && config.model.trim() ? config.model.trim() : DEFAULT_MODEL;

    if (!apiKey) {
      return {
        ok: false,
        message: '请先填写 Google Gemini API Key',
        latencyMs: Date.now() - start,
      };
    }

    const endpoint = buildGeminiModelPath(String(config.baseUrl ?? DEFAULT_BASE_URL), model);
    const { signal, cleanup } = createTimeoutSignal(TEST_CONNECTION_TIMEOUT_MS, externalSignal);

    try {
      const res = await upstreamHttpFetch(
        endpoint,
        {
          method: 'GET',
          signal,
          headers: {
            'x-goog-api-key': apiKey,
          },
        },
        { connectTimeoutMs: TEST_CONNECTION_TIMEOUT_MS },
      );

      if (res.ok) {
        return {
          ok: true,
          message: `Google Gemini 连接成功（模型：${model}）`,
          latencyMs: Date.now() - start,
        };
      }

      return {
        ok: false,
        message: await formatHttpErrorMessage(res, 'Google Gemini'),
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const detail = extractNetworkErrorDetail(err);
      return {
        ok: false,
        message: signal.aborted
          ? `连接探测超时（${Math.round(TEST_CONNECTION_TIMEOUT_MS / 1000)}秒），请检查网络或代理设置`
          : err instanceof ProviderRequestError
            ? err.message
            : `无法连接 Gemini 接口（${detail.summary}）`,
        latencyMs: Date.now() - start,
      };
    } finally {
      cleanup();
    }
  },

  async *streamGenerate(req: LLMGenerateRequest): AsyncGenerator<LLMStreamChunk, void, unknown> {
    const apiKey = (req.secrets.apiKey ?? '').trim();
    if (!apiKey) {
      throw new ProviderRequestError(
        'PROVIDER_NOT_CONFIGURED',
        'Google Gemini 尚未配置 API Key，请先在模型设置中填写',
      );
    }

    const model =
      req.model.trim() ||
      (typeof req.config.model === 'string' && req.config.model.trim()) ||
      DEFAULT_MODEL;
    const endpoint = `${buildGeminiModelPath(String(req.config.baseUrl ?? DEFAULT_BASE_URL), model)}:streamGenerateContent?alt=sse`;

    const stripImages = req.config.supportsVision === false;

    const { response, controller, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: req.systemPrompt }],
          },
          contents: req.messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts:
              m.role === 'user'
                ? buildGeminiUserParts(m.content, m.images, stripImages)
                : [{ text: m.content }],
          })),
          generationConfig: {
            temperature: 0.2,
          },
        }),
      },
      req.signal,
    );

    try {
      if (!response.ok) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          await formatHttpErrorMessage(response, 'Google Gemini'),
          response.status,
        );
      }

      if (!response.body) {
        throw new ProviderRequestError('PROVIDER_EMPTY_BODY', 'Gemini 未返回可读流响应体');
      }

      let usage: TokenUsage | null = null;

      for await (const rawLine of iterateSSELines(response.body, controller.signal)) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) {
          continue;
        }
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') {
          continue;
        }

        let parsed: {
          candidates?: Array<{
            content?: {
              parts?: Array<{ text?: string; thought?: boolean }>;
            };
          }>;
          usageMetadata?: GeminiUsageMetadata;
          error?: { message?: string };
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        if (parsed.error?.message) {
          throw new ProviderRequestError('PROVIDER_STREAM_ERROR', parsed.error.message);
        }

        const parts = parsed.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            yield { type: part.thought ? 'reasoning_delta' : 'text_delta', text: part.text };
          }
        }

        if (parsed.usageMetadata) {
          usage = parseGeminiUsage(parsed.usageMetadata);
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
    const apiKey = (req.secrets.apiKey ?? '').trim();
    if (!apiKey) {
      throw new ProviderRequestError(
        'PROVIDER_NOT_CONFIGURED',
        'Google Gemini 尚未配置 API Key，请先在模型设置中填写',
      );
    }

    const model =
      req.model.trim() ||
      (typeof req.config.model === 'string' && req.config.model.trim()) ||
      DEFAULT_MODEL;
    const endpoint = `${buildGeminiModelPath(String(req.config.baseUrl ?? DEFAULT_BASE_URL), model)}:streamGenerateContent?alt=sse`;

    const stripImages = req.config.supportsVision === false;
    const geminiContents = convertAgentMessagesToGemini(req.messages, stripImages);
    const geminiTools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: sanitizeGeminiSchema(t.parameters),
        })),
      },
    ];

    const { response, controller, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: req.systemPrompt }],
          },
          contents: geminiContents,
          tools: geminiTools,
          generationConfig: {
            temperature: 0.2,
          },
        }),
      },
      req.signal,
    );

    try {
      if (!response.ok) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          await formatHttpErrorMessage(response, 'Google Gemini'),
          response.status,
        );
      }

      if (!response.body) {
        throw new ProviderRequestError('PROVIDER_EMPTY_BODY', 'Gemini 未返回可读流响应体');
      }

      let usage: TokenUsage | null = null;
      let callCounter = 0;

      for await (const rawLine of iterateSSELines(response.body, controller.signal)) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) {
          continue;
        }
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') {
          continue;
        }

        let parsed: {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                text?: string;
                thought?: boolean;
                functionCall?: {
                  name?: string;
                  args?: Record<string, unknown>;
                };
              }>;
            };
          }>;
          usageMetadata?: GeminiUsageMetadata;
          error?: { message?: string };
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        if (parsed.error?.message) {
          throw new ProviderRequestError('PROVIDER_STREAM_ERROR', parsed.error.message);
        }

        const parts = parsed.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            yield { type: part.thought ? 'reasoning_delta' : 'text_delta', text: part.text };
          }
          if (part.functionCall && typeof part.functionCall.name === 'string' && part.functionCall.name.trim()) {
            callCounter += 1;
            const args =
              part.functionCall.args &&
              typeof part.functionCall.args === 'object' &&
              !Array.isArray(part.functionCall.args)
                ? part.functionCall.args
                : {};
            yield {
              type: 'tool_call_complete',
              call: {
                id: `gemini_call_${req.stepIndex}_${callCounter}`,
                name: part.functionCall.name.trim(),
                arguments: args,
                rawArguments: JSON.stringify(args),
              },
            };
          }
        }

        if (parsed.usageMetadata) {
          usage = parseGeminiUsage(parsed.usageMetadata);
        }
      }

      if (usage) {
        yield { type: 'usage', usage };
      }
    } finally {
      cleanupTotalTimer();
    }
  },
};
