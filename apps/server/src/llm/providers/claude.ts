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
import { splitPromptForCache } from '../prompts.js';
import {
  TEST_CONNECTION_TIMEOUT_MS,
  ProviderRequestError,
  createTimeoutSignal,
  extractNetworkErrorDetail,
  fetchWithStreamTimeouts,
  formatHttpErrorFromText,
  formatHttpErrorMessage,
  iterateSSELines,
  normalizeBaseUrl,
  safeParseToolArguments,
  upstreamHttpFetch,
} from './streamHelpers.js';

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_MODEL = 'claude-sonnet-4-20250514';
const ANTHROPIC_VERSION = '2023-06-01';

function buildMessagesEndpoint(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
  if (/\/messages$/i.test(clean)) {
    return clean;
  }
  return clean.endsWith('/v1') ? `${clean}/messages` : `${clean}/v1/messages`;
}

type AnthropicCacheControl = { type: 'ephemeral' };

type AnthropicSystemBlock = {
  type: 'text';
  text: string;
  cache_control?: AnthropicCacheControl;
};

type AnthropicToolResultInnerBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

type AnthropicContentBlock =
  | { type: 'text'; text: string; cache_control?: AnthropicCacheControl }
  | {
      type: 'image';
      source: { type: 'base64'; media_type: string; data: string };
      cache_control?: AnthropicCacheControl;
    }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
      cache_control?: AnthropicCacheControl;
    }
  | {
      type: 'tool_result';
      tool_use_id: string;
      content: string | AnthropicToolResultInnerBlock[];
      is_error?: boolean;
      cache_control?: AnthropicCacheControl;
    };

type AnthropicMessage = {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
};

interface AnthropicUsagePayload {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

class AnthropicUsageAccumulator {
  private inputTokens?: number;
  private outputTokens?: number;
  private cacheReadTokens?: number;
  private cacheCreationTokens?: number;

  ingest(raw?: AnthropicUsagePayload): void {
    if (!raw) return;
    if (typeof raw.input_tokens === 'number') {
      this.inputTokens = raw.input_tokens;
    }
    if (typeof raw.output_tokens === 'number') {
      this.outputTokens = raw.output_tokens;
    }
    if (typeof raw.cache_read_input_tokens === 'number') {
      this.cacheReadTokens = raw.cache_read_input_tokens;
    }
    if (typeof raw.cache_creation_input_tokens === 'number') {
      this.cacheCreationTokens = raw.cache_creation_input_tokens;
    }
  }

  toTokenUsage(): TokenUsage | null {
    const hasInput =
      this.inputTokens !== undefined ||
      this.cacheReadTokens !== undefined ||
      this.cacheCreationTokens !== undefined;
    const hasOutput = this.outputTokens !== undefined;
    if (!hasInput && !hasOutput) {
      return null;
    }

    const usage: TokenUsage = {};
    if (hasInput) {
      // Anthropic 的 input_tokens 仅包含最后一个缓存断点之后的未缓存部分，总输入需合并三者
      usage.inputTokens =
        (this.inputTokens ?? 0) + (this.cacheReadTokens ?? 0) + (this.cacheCreationTokens ?? 0);
    }
    if (this.cacheReadTokens !== undefined) {
      usage.cachedInputTokens = this.cacheReadTokens;
    }
    if (this.cacheCreationTokens !== undefined) {
      usage.cacheCreationTokens = this.cacheCreationTokens;
    }
    if (hasOutput) {
      usage.outputTokens = this.outputTokens;
    }
    return usage;
  }
}

function buildAnthropicSystemBlocks(systemPrompt: string): AnthropicSystemBlock[] {
  const { staticPrefix, dynamicSuffix } = splitPromptForCache(systemPrompt);
  const blocks: AnthropicSystemBlock[] = [];
  if (staticPrefix.trim()) {
    blocks.push({
      type: 'text',
      text: staticPrefix,
      cache_control: { type: 'ephemeral' },
    });
  }
  if (dynamicSuffix.trim()) {
    blocks.push({
      type: 'text',
      text: dynamicSuffix,
    });
  }
  return blocks;
}

function attachCacheControlToMessage(msg: AnthropicMessage): boolean {
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const block = msg.content[i];
    // Anthropic 不允许在空文本块或空 tool_result 块上设置 cache_control
    if (block.type === 'text' && block.text.trim().length === 0) {
      continue;
    }
    if (block.type === 'tool_result') {
      if (typeof block.content === 'string' && !block.content.trim()) {
        continue;
      }
      if (Array.isArray(block.content) && block.content.length === 0) {
        continue;
      }
    }
    msg.content[i] = {
      ...block,
      cache_control: { type: 'ephemeral' },
    };
    return true;
  }
  return false;
}

function stripCacheControlFromMessages(messages: AnthropicMessage[]): AnthropicMessage[] {
  return messages.map((msg) => ({
    role: msg.role,
    content: msg.content.map((block) => {
      const { cache_control: _cacheControl, ...rest } = block;
      return rest as AnthropicContentBlock;
    }),
  }));
}

function isCacheControlOrSystemFormatError(errText: string): boolean {
  const lower = errText.toLowerCase();
  if (lower.includes('cache_control') || lower.includes('prompt caching')) {
    return true;
  }
  if (
    lower.includes('system') &&
    (lower.includes('string') ||
      lower.includes('array') ||
      lower.includes('format') ||
      lower.includes('invalid') ||
      lower.includes('unsupported') ||
      lower.includes('expected') ||
      lower.includes('not support') ||
      lower.includes('type') ||
      lower.includes('block') ||
      lower.includes('格式') ||
      lower.includes('不支持'))
  ) {
    return true;
  }
  return false;
}

/**
 * 为对话历史标注最多 remainingBreakpoints 个消息级缓存断点（严格守住 Anthropic 全局 4 断点上限）。
 * 优先标注倒数第 2 条稳定历史消息，再标注最后 1 条（如本步最新 tool_result），最大化多步循环命中率。
 */
function applyMessageCacheBreakpoints(
  messages: AnthropicMessage[],
  remainingBreakpoints: number,
): void {
  if (remainingBreakpoints <= 0 || messages.length === 0) {
    return;
  }
  let used = 0;
  if (messages.length >= 2 && used < remainingBreakpoints) {
    if (attachCacheControlToMessage(messages[messages.length - 2])) {
      used += 1;
    }
  }
  if (used < remainingBreakpoints) {
    attachCacheControlToMessage(messages[messages.length - 1]);
  }
}

function buildAnthropicUserBlocks(
  text: string,
  images?: LLMAttachmentImage[],
  stripImages = false,
): AnthropicContentBlock[] {
  const blocks: AnthropicContentBlock[] = [];
  if (images && images.length > 0) {
    if (stripImages) {
      const names = images.map((img) => img.name).join('、');
      blocks.push({
        type: 'text',
        text: `${text}\n\n[系统说明：用户附带了 ${images.length} 张参考图片（${names}），当前模型配置为不支持多模态，已按纯文本模式继续。]`,
      });
      return blocks;
    }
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
  stripImages = false,
): Array<{ role: 'user' | 'assistant'; content: AnthropicContentBlock[] }> {
  const raw: Array<{ role: 'user' | 'assistant'; content: AnthropicContentBlock[] }> = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      raw.push({
        role: 'user',
        content: buildAnthropicUserBlocks(msg.content, msg.images, stripImages),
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
      const hasImages = Boolean(msg.images && msg.images.length > 0 && !stripImages);
      const toolResultContent: string | AnthropicToolResultInnerBlock[] = hasImages
        ? [
            { type: 'text', text: msg.content || '(tool screenshot attached)' },
            ...msg.images!.map((img) => ({
              type: 'image' as const,
              source: {
                type: 'base64' as const,
                media_type: img.mimeType,
                data: img.base64,
              },
            })),
          ]
        : msg.content;
      raw.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: msg.toolCallId,
            content: toolResultContent,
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
        message: '请先填写 Anthropic API Key',
        latencyMs: Date.now() - start,
      };
    }

    const endpoint = buildMessagesEndpoint(String(config.baseUrl ?? DEFAULT_BASE_URL));
    const { signal, cleanup } = createTimeoutSignal(TEST_CONNECTION_TIMEOUT_MS, externalSignal);

    try {
      const res = await upstreamHttpFetch(
        endpoint,
        {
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
        },
        { connectTimeoutMs: TEST_CONNECTION_TIMEOUT_MS },
      );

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
      const detail = extractNetworkErrorDetail(err);
      return {
        ok: false,
        message: signal.aborted
          ? `连接探测超时（${Math.round(TEST_CONNECTION_TIMEOUT_MS / 1000)}秒），请检查网络或代理设置`
          : err instanceof ProviderRequestError
            ? err.message
            : `无法连接 Anthropic 接口（${detail.summary}）`,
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

    const stripImages = req.config.supportsVision === false;
    const systemBlocks = buildAnthropicSystemBlocks(req.systemPrompt);
    const anthropicMessages: AnthropicMessage[] = req.messages.map((m) =>
      m.role === 'user'
        ? {
            role: 'user',
            content: buildAnthropicUserBlocks(m.content, m.images, stripImages),
          }
        : {
            role: 'assistant',
            content: [{ type: 'text', text: m.content }],
          },
    );
    const systemBreakpoints = systemBlocks.some((b) => Boolean(b.cache_control)) ? 1 : 0;
    applyMessageCacheBreakpoints(anthropicMessages, Math.max(0, 4 - systemBreakpoints));

    const headers = {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    };

    const buildBody = (enableCache: boolean) =>
      JSON.stringify({
        model,
        max_tokens: 8192,
        ...(enableCache
          ? systemBlocks.length > 0
            ? { system: systemBlocks }
            : {}
          : req.systemPrompt.trim()
            ? { system: req.systemPrompt }
            : {}),
        messages: enableCache
          ? anthropicMessages
          : stripCacheControlFromMessages(anthropicMessages),
        stream: true,
      });

    let attempt = await fetchWithStreamTimeouts(
      endpoint,
      {
        method: 'POST',
        headers,
        body: buildBody(true),
      },
      req.signal,
    );

    // 兼容部分第三方 Anthropic 代理不支持 cache_control 或数组形式 system，遇 400 自动剥离降级重试一次
    if (attempt.response.status === 400) {
      const errText = await attempt.response.text().catch(() => '');
      attempt.cleanupTotalTimer();
      if (!isCacheControlOrSystemFormatError(errText)) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          formatHttpErrorFromText(400, errText, 'Anthropic Claude'),
          400,
        );
      }
      attempt = await fetchWithStreamTimeouts(
        endpoint,
        {
          method: 'POST',
          headers,
          body: buildBody(false),
        },
        req.signal,
      );
    }

    const { response, controller, cleanupTotalTimer } = attempt;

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

      const usageAcc = new AnthropicUsageAccumulator();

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
          message?: { usage?: AnthropicUsagePayload };
          usage?: AnthropicUsagePayload;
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
          usageAcc.ingest(parsed.message.usage);
        } else if (parsed.type === 'message_delta' && parsed.usage) {
          usageAcc.ingest(parsed.usage);
        }
      }

      const finalUsage = usageAcc.toTokenUsage();
      if (finalUsage) {
        yield { type: 'usage', usage: finalUsage };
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

    const stripImages = req.config.supportsVision === false;
    const systemBlocks = buildAnthropicSystemBlocks(req.systemPrompt);
    const anthropicMessages = convertAgentMessagesToAnthropic(req.messages, stripImages);
    const buildAnthropicTools = (enableCache: boolean) =>
      req.tools.map((t, idx) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
        ...(enableCache && idx === req.tools.length - 1
          ? { cache_control: { type: 'ephemeral' as const } }
          : {}),
      }));

    const usedBreakpoints =
      (systemBlocks.some((b) => Boolean(b.cache_control)) ? 1 : 0) +
      (req.tools.length > 0 ? 1 : 0);
    applyMessageCacheBreakpoints(anthropicMessages, Math.max(0, 4 - usedBreakpoints));

    const headers = {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    };

    const buildBody = (enableCache: boolean) =>
      JSON.stringify({
        model,
        max_tokens: 8192,
        ...(enableCache
          ? systemBlocks.length > 0
            ? { system: systemBlocks }
            : {}
          : req.systemPrompt.trim()
            ? { system: req.systemPrompt }
            : {}),
        tools: buildAnthropicTools(enableCache),
        messages: enableCache
          ? anthropicMessages
          : stripCacheControlFromMessages(anthropicMessages),
        stream: true,
      });

    let attempt = await fetchWithStreamTimeouts(
      endpoint,
      {
        method: 'POST',
        headers,
        body: buildBody(true),
      },
      req.signal,
    );

    // 兼容部分第三方 Anthropic 代理不支持 cache_control 或数组形式 system，遇 400 自动剥离降级重试一次
    if (attempt.response.status === 400) {
      const errText = await attempt.response.text().catch(() => '');
      attempt.cleanupTotalTimer();
      if (!isCacheControlOrSystemFormatError(errText)) {
        throw new ProviderRequestError(
          'PROVIDER_HTTP_ERROR',
          formatHttpErrorFromText(400, errText, 'Anthropic Claude'),
          400,
        );
      }
      attempt = await fetchWithStreamTimeouts(
        endpoint,
        {
          method: 'POST',
          headers,
          body: buildBody(false),
        },
        req.signal,
      );
    }

    const { response, controller, cleanupTotalTimer } = attempt;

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

      const usageAcc = new AnthropicUsageAccumulator();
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
          message?: { usage?: AnthropicUsagePayload };
          usage?: AnthropicUsagePayload;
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
          usageAcc.ingest(parsed.message.usage);
        } else if (parsed.type === 'message_delta' && parsed.usage) {
          usageAcc.ingest(parsed.usage);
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

      const finalUsage = usageAcc.toTokenUsage();
      if (finalUsage) {
        yield { type: 'usage', usage: finalUsage };
      }
    } finally {
      cleanupTotalTimer();
    }
  },
};
