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
  fetchWithStreamTimeouts,
  formatHttpErrorMessage,
  iterateSSELines,
  normalizeBaseUrl,
  safeParseToolArguments,
} from './streamHelpers.js';

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_MODEL = 'claude-sonnet-4-20250514';
const ANTHROPIC_VERSION = '2023-06-01';

function buildMessagesEndpoint(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
  return clean.endsWith('/v1') ? `${clean}/messages` : `${clean}/v1/messages`;
}

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

function buildAnthropicUserBlocks(
  text: string,
  images?: LLMAttachmentImage[],
): AnthropicContentBlock[] {
  const blocks: AnthropicContentBlock[] = [];
  if (images && images.length > 0) {
    for (const img of images) {
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType,
          data: img.base64,
        },
      });
    }
  }
  blocks.push({ type: 'text', text });
  return blocks;
}

function convertAgentMessagesToAnthropic(
  messages: LLMAgentMessage[],
): Array<{ role: 'user' | 'assistant'; content: AnthropicContentBlock[] }> {
  const raw: Array<{ role: 'user' | 'assistant'; content: AnthropicContentBlock[] }> = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      raw.push({
        role: 'user',
        content: buildAnthropicUserBlocks(msg.content, msg.images),
      });
    } else if (msg.role === 'assistant') {
      const blocks: AnthropicContentBlock[] = [];
      if (msg.content) {
        blocks.push({ type: 'text', text: msg.content });
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments ?? {},
          });
        }
      }
      if (blocks.length > 0) {
        raw.push({ role: 'assistant', content: blocks });
      }
    } else {
      raw.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId,
            content: msg.content,
            ...(msg.isError ? { is_error: true } : {}),
          },
        ],
      });
    }
  }

  // Anthropic 要求 user/assistant 严格交替，合并连续同角色消息（如并行的多条 tool_result）
  const merged: Array<{ role: 'user' | 'assistant'; content: AnthropicContentBlock[] }> = [];
  for (const item of raw) {
    if (merged.length === 0 && item.role === 'assistant') {
      continue;
    }
    const last = merged[merged.length - 1];
    if (last && last.role === item.role) {
      last.content.push(...item.content);
    } else {
      merged.push({ role: item.role, content: [...item.content] });
    }
  }
  return merged;
}

export const claudePlugin: LLMProviderPlugin = {
  meta: {
    id: 'claude',
    name: 'Anthropic Claude',
    description: '直连 Anthropic Messages API，适合高质量多文件 React/Vue/全栈代码生成',
    isBuiltin: true,
    requiresApiKey: true,
    supportsStreaming: true,
    supportsToolCalling: true,
    defaultModels: [
      { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
      { id: 'claude-3-7-sonnet-20250219', label: 'Claude 3.7 Sonnet' },
      { id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku' },
    ],
    configSchema: [
      {
        key: 'baseUrl',
        label: '接口 Base URL',
        type: 'url',
        required: true,
        defaultValue: DEFAULT_BASE_URL,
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
        defaultValue: DEFAULT_MODEL,
        placeholder: DEFAULT_MODEL,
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
        message: '请先填写 Anthropic API Key',
        latencyMs: Date.now() - start,
      };
    }

    const endpoint = buildMessagesEndpoint(String(config.baseUrl ?? DEFAULT_BASE_URL));
    const { signal, cleanup } = createTimeoutSignal(TEST_CONNECTION_TIMEOUT_MS, externalSignal);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });

      if (res.ok) {
        return {
          ok: true,
          message: `Anthropic Claude 连接成功（模型：${model}）`,
          latencyMs: Date.now() - start,
        };
      }

      return {
        ok: false,
        message: await formatHttpErrorMessage(res, 'Anthropic Claude'),
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        message: signal.aborted
          ? '连接探测超时（15秒），请检查网络或代理设置'
          : `无法连接 Anthropic 接口：${err instanceof Error ? err.message : String(err)}`,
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
        'Anthropic Claude 尚未配置 API Key，请先在模型设置中填写',
      );
    }

    const model =
      req.model.trim() ||
      (typeof req.config.model === 'string' && req.config.model.trim()) ||
      DEFAULT_MODEL;
    const endpoint = buildMessagesEndpoint(String(req.config.baseUrl ?? DEFAULT_BASE_URL));

    const { response, controller, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify({
          model,
          max_tokens: 8192,
          system: req.systemPrompt,
          messages: req.messages.map((m) =>
            m.role === 'user' && m.images && m.images.length > 0
              ? {
                  role: 'user',
                  content: buildAnthropicUserBlocks(m.content, m.images),
                }
              : {
                  role: m.role,
                  content: m.content,
                },
          ),
          stream: true,
        }),
      },
      req.signal,
    );

    try {
      if (!response.ok) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          await formatHttpErrorMessage(response, 'Anthropic Claude'),
          response.status,
        );
      }

      if (!response.body) {
        throw new ProviderRequestError('PROVIDER_EMPTY_BODY', 'Anthropic 未返回可读流响应体');
      }

      const usage: TokenUsage = {};
      let hasUsage = false;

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
          type?: string;
          delta?: { type?: string; text?: string; thinking?: string };
          message?: { usage?: { input_tokens?: number; output_tokens?: number } };
          usage?: { output_tokens?: number };
          error?: { message?: string };
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        if (parsed.type === 'error' && parsed.error?.message) {
          throw new ProviderRequestError('PROVIDER_STREAM_ERROR', parsed.error.message);
        }

        if (
          parsed.type === 'content_block_delta' &&
          parsed.delta?.type === 'thinking_delta' &&
          typeof parsed.delta.thinking === 'string' &&
          parsed.delta.thinking.length > 0
        ) {
          yield { type: 'reasoning_delta', text: parsed.delta.thinking };
        } else if (
          parsed.type === 'content_block_delta' &&
          parsed.delta?.type === 'text_delta' &&
          typeof parsed.delta.text === 'string' &&
          parsed.delta.text.length > 0
        ) {
          yield { type: 'text_delta', text: parsed.delta.text };
        } else if (parsed.type === 'message_start' && parsed.message?.usage) {
          if (typeof parsed.message.usage.input_tokens === 'number') {
            usage.inputTokens = parsed.message.usage.input_tokens;
            hasUsage = true;
          }
          if (typeof parsed.message.usage.output_tokens === 'number') {
            usage.outputTokens = parsed.message.usage.output_tokens;
            hasUsage = true;
          }
        } else if (parsed.type === 'message_delta' && parsed.usage) {
          if (typeof parsed.usage.output_tokens === 'number') {
            usage.outputTokens = parsed.usage.output_tokens;
            hasUsage = true;
          }
        }
      }

      if (hasUsage) {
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
        'Anthropic Claude 尚未配置 API Key，请先在模型设置中填写',
      );
    }

    const model =
      req.model.trim() ||
      (typeof req.config.model === 'string' && req.config.model.trim()) ||
      DEFAULT_MODEL;
    const endpoint = buildMessagesEndpoint(String(req.config.baseUrl ?? DEFAULT_BASE_URL));

    const anthropicMessages = convertAgentMessagesToAnthropic(req.messages);
    const anthropicTools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));

    const { response, controller, cleanupTotalTimer } = await fetchWithStreamTimeouts(
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify({
          model,
          max_tokens: 8192,
          system: req.systemPrompt,
          tools: anthropicTools,
          messages: anthropicMessages,
          stream: true,
        }),
      },
      req.signal,
    );

    try {
      if (!response.ok) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          await formatHttpErrorMessage(response, 'Anthropic Claude'),
          response.status,
        );
      }

      if (!response.body) {
        throw new ProviderRequestError('PROVIDER_EMPTY_BODY', 'Anthropic 未返回可读流响应体');
      }

      const usage: TokenUsage = {};
      let hasUsage = false;
      const activeToolBlocks = new Map<
        number,
        { id: string; name: string; inputJson: string; initialInput?: Record<string, unknown> }
      >();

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
          type?: string;
          index?: number;
          content_block?: {
            type?: string;
            id?: string;
            name?: string;
            input?: Record<string, unknown>;
          };
          delta?: {
            type?: string;
            text?: string;
            thinking?: string;
            partial_json?: string;
          };
          message?: { usage?: { input_tokens?: number; output_tokens?: number } };
          usage?: { output_tokens?: number };
          error?: { message?: string };
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        if (parsed.type === 'error' && parsed.error?.message) {
          throw new ProviderRequestError('PROVIDER_STREAM_ERROR', parsed.error.message);
        }

        if (
          parsed.type === 'content_block_start' &&
          parsed.content_block?.type === 'tool_use' &&
          typeof parsed.index === 'number'
        ) {
          const blockId = parsed.content_block.id || `claude_call_${req.stepIndex}_${parsed.index}`;
          const blockName = parsed.content_block.name || '';
          activeToolBlocks.set(parsed.index, {
            id: blockId,
            name: blockName,
            inputJson: '',
            initialInput:
              parsed.content_block.input && typeof parsed.content_block.input === 'object'
                ? parsed.content_block.input
                : undefined,
          });
          if (blockName) {
            yield {
              type: 'tool_call_delta',
              index: parsed.index,
              callId: blockId,
              name: blockName,
            };
          }
        } else if (
          parsed.type === 'content_block_delta' &&
          parsed.delta?.type === 'input_json_delta' &&
          typeof parsed.index === 'number' &&
          typeof parsed.delta.partial_json === 'string'
        ) {
          const block = activeToolBlocks.get(parsed.index);
          if (block) {
            block.inputJson += parsed.delta.partial_json;
            yield {
              type: 'tool_call_delta',
              index: parsed.index,
              callId: block.id,
              ...(block.name ? { name: block.name } : {}),
              argumentsDelta: parsed.delta.partial_json,
            };
          }
        } else if (parsed.type === 'content_block_stop' && typeof parsed.index === 'number') {
          const block = activeToolBlocks.get(parsed.index);
          if (block && block.name) {
            const args = block.inputJson.trim()
              ? safeParseToolArguments(block.inputJson)
              : block.initialInput ?? {};
            yield {
              type: 'tool_call_complete',
              call: {
                id: block.id,
                name: block.name,
                arguments: args,
                rawArguments: block.inputJson || JSON.stringify(args),
              },
            };
            activeToolBlocks.delete(parsed.index);
          }
        } else if (
          parsed.type === 'content_block_delta' &&
          parsed.delta?.type === 'thinking_delta' &&
          typeof parsed.delta.thinking === 'string' &&
          parsed.delta.thinking.length > 0
        ) {
          yield { type: 'reasoning_delta', text: parsed.delta.thinking };
        } else if (
          parsed.type === 'content_block_delta' &&
          parsed.delta?.type === 'text_delta' &&
          typeof parsed.delta.text === 'string' &&
          parsed.delta.text.length > 0
        ) {
          yield { type: 'text_delta', text: parsed.delta.text };
        } else if (parsed.type === 'message_start' && parsed.message?.usage) {
          if (typeof parsed.message.usage.input_tokens === 'number') {
            usage.inputTokens = parsed.message.usage.input_tokens;
            hasUsage = true;
          }
          if (typeof parsed.message.usage.output_tokens === 'number') {
            usage.outputTokens = parsed.message.usage.output_tokens;
            hasUsage = true;
          }
        } else if (parsed.type === 'message_delta' && parsed.usage) {
          if (typeof parsed.usage.output_tokens === 'number') {
            usage.outputTokens = parsed.usage.output_tokens;
            hasUsage = true;
          }
        }
      }

      // 兜底冲刷未显式收到 content_block_stop 的工具调用块
      for (const [, block] of Array.from(activeToolBlocks.entries()).sort(([a], [b]) => a - b)) {
        if (!block.name) continue;
        const args = block.inputJson.trim()
          ? safeParseToolArguments(block.inputJson)
          : block.initialInput ?? {};
        yield {
          type: 'tool_call_complete',
          call: {
            id: block.id,
            name: block.name,
            arguments: args,
            rawArguments: block.inputJson || JSON.stringify(args),
          },
        };
      }

      if (hasUsage) {
        yield { type: 'usage', usage };
      }
    } finally {
      cleanupTotalTimer();
    }
  },
};
