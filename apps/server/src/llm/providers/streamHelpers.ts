export const FIRST_BYTE_TIMEOUT_MS = 60_000;
export const IDLE_CHUNK_TIMEOUT_MS = 60_000;
export const TOTAL_STREAM_TIMEOUT_MS = 300_000;
export const TEST_CONNECTION_TIMEOUT_MS = 15_000;

export class ProviderRequestError extends Error {
  public readonly code: string;
  public readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'ProviderRequestError';
    this.code = code;
    this.status = status;
  }
}

export function normalizeBaseUrl(raw: unknown, fallback: string): string {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ProviderRequestError('INVALID_BASE_URL', `接口地址格式无效：${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProviderRequestError('INVALID_BASE_URL', '接口地址仅支持 http:// 或 https:// 协议');
  }
  return value.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
}

export function isLocalhostUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '0.0.0.0'
    );
  } catch {
    return false;
  }
}

export function formatHttpErrorFromText(
  status: number,
  rawText: string,
  providerLabel: string,
): string {
  let detail = '';
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string') {
        detail = parsed.error;
      } else if (parsed.error?.message) {
        detail = parsed.error.message;
      } else if (parsed.message) {
        detail = parsed.message;
      } else {
        detail = rawText.slice(0, 240);
      }
    } catch {
      detail = rawText.slice(0, 240);
    }
  }

  if (status === 401 || status === 403) {
    return `${providerLabel} 鉴权失败（HTTP ${status}），请检查 API Key 是否有效${detail ? `：${detail}` : ''}`;
  }
  if (status === 404) {
    return `${providerLabel} 接口或模型不存在（HTTP 404），请检查 Base URL 与模型名称${detail ? `：${detail}` : ''}`;
  }
  if (status === 429) {
    return `${providerLabel} 触发限流或配额不足（HTTP 429）${detail ? `：${detail}` : ''}`;
  }
  return `${providerLabel} 请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`;
}

export async function formatHttpErrorMessage(res: Response, providerLabel: string): Promise<string> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    // 忽略读取响应体失败
  }
  return formatHttpErrorFromText(res.status, rawText, providerLabel);
}

/**
 * 带首字节超时、总超时及外部取消信号绑定的 fetch 封装。
 */
export async function fetchWithStreamTimeouts(
  url: string,
  init: RequestInit,
  externalSignal: AbortSignal,
  options?: {
    firstByteTimeoutMs?: number;
    totalTimeoutMs?: number;
  },
): Promise<{
  response: Response;
  controller: AbortController;
  cleanupTotalTimer: () => void;
}> {
  const firstByteMs = options?.firstByteTimeoutMs ?? FIRST_BYTE_TIMEOUT_MS;
  const totalMs = options?.totalTimeoutMs ?? TOTAL_STREAM_TIMEOUT_MS;

  const controller = new AbortController();

  const onExternalAbort = () => {
    controller.abort(externalSignal.reason ?? 'aborted');
  };
  if (externalSignal.aborted) {
    controller.abort(externalSignal.reason ?? 'aborted');
  } else {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let totalTimedOut = false;
  let firstByteTimedOut = false;

  const totalTimer = setTimeout(() => {
    totalTimedOut = true;
    controller.abort(
      new ProviderRequestError(
        'PROVIDER_TIMEOUT',
        `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒），可尝试将思考深度调低或切换更快模型`,
      ),
    );
  }, totalMs);

  const firstByteTimer = setTimeout(() => {
    firstByteTimedOut = true;
    controller.abort(
      new ProviderRequestError(
        'PROVIDER_TIMEOUT',
        `上游模型首字节响应超时（${Math.round(firstByteMs / 1000)}秒）`,
      ),
    );
  }, firstByteMs);

  const cleanupTotalTimer = () => {
    clearTimeout(firstByteTimer);
    clearTimeout(totalTimer);
    externalSignal.removeEventListener('abort', onExternalAbort);
  };

  try {
    // 强制禁用自动重定向，防止恶意自定义端点通过 302/307 跳转到云元数据或内网回环地址
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: controller.signal,
    });
    clearTimeout(firstByteTimer);
    return { response, controller, cleanupTotalTimer };
  } catch (err) {
    cleanupTotalTimer();
    if (externalSignal.aborted) {
      throw err;
    }
    if (firstByteTimedOut) {
      throw new ProviderRequestError(
        'PROVIDER_TIMEOUT',
        `上游模型首字节响应超时（${Math.round(firstByteMs / 1000)}秒）`,
      );
    }
    if (totalTimedOut) {
      throw new ProviderRequestError(
        'PROVIDER_TIMEOUT',
        `上游模型请求总耗时超时（${Math.round(totalMs / 1000)}秒）`,
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderRequestError('PROVIDER_NETWORK_ERROR', `无法连接到上游模型接口：${msg}`);
  }
}

/**
 * 逐行读取 SSE 响应流，内置单段静默超时保护（默认 30 秒）。
 */
export async function* iterateSSELines(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  idleTimeoutMs = IDLE_CHUNK_TIMEOUT_MS,
): AsyncGenerator<string, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      if (signal.aborted) {
        if (signal.reason instanceof ProviderRequestError) {
          throw signal.reason;
        }
        break;
      }

      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const readPromise = reader.read();
      // 防止静默超时退出后挂起的 readPromise 后续 reject 引发 Node 进程 UnhandledPromiseRejection
      readPromise.catch(() => {});
      const timeoutPromise = new Promise<never>((_, reject) => {
        idleTimer = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(
            new ProviderRequestError(
              'PROVIDER_IDLE_TIMEOUT',
              `上游模型流式响应静默超时（${Math.round(idleTimeoutMs / 1000)}秒）`,
            ),
          );
        }, idleTimeoutMs);
      });

      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await Promise.race([readPromise, timeoutPromise]);
      } finally {
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
        }
      }

      if (result.done) {
        break;
      }

      buffer += decoder.decode(result.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        yield line;
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split(/\r?\n/)) {
        yield line;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // 忽略取消流时的冗余错误
    }
    reader.releaseLock();
  }
}

export function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
  const onAbort = () => controller.abort(externalSignal?.reason ?? 'aborted');

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason ?? 'aborted');
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    },
  };
}

export function safeParseToolArguments(raw: string | undefined | null): Record<string, unknown> {
  if (!raw || !raw.trim()) {
    return {};
  }
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    // 兼容部分代理在流末尾拼入多余字符或包裹代码块的情况
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        const sliced = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        // 回退为空对象，交由工具执行层返回参数校验错误引导模型自纠
      }
    }
    return {};
  }
}
