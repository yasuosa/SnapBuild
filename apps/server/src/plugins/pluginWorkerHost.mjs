import { pathToFileURL } from 'node:url';

function sendIpc(msg) {
  if (typeof process.send === 'function' && process.connected) {
    process.send(msg);
  }
}

function normalizeParameters(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} };
  }
  return {
    type: 'object',
    ...raw,
    properties:
      raw.properties && typeof raw.properties === 'object' && !Array.isArray(raw.properties)
        ? raw.properties
        : {},
  };
}

function isValidProviderPlugin(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  const meta = candidate.meta;
  if (!meta || typeof meta !== 'object') return false;
  if (
    typeof meta.id !== 'string' ||
    !meta.id.trim() ||
    typeof meta.name !== 'string' ||
    typeof meta.description !== 'string' ||
    !Array.isArray(meta.defaultModels) ||
    !Array.isArray(meta.configSchema)
  ) {
    return false;
  }
  return (
    typeof candidate.testConnection === 'function' &&
    typeof candidate.streamGenerate === 'function'
  );
}

function isValidToolPlugin(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.kind !== 'tool' || !Array.isArray(candidate.tools) || candidate.tools.length === 0) {
    return false;
  }
  return candidate.tools.every(
    (t) =>
      t &&
      typeof t === 'object' &&
      typeof t.name === 'string' &&
      t.name.trim().length > 0 &&
      typeof t.description === 'string' &&
      typeof t.execute === 'function',
  );
}

const activeAborts = new Map();
let loadedPlugin = null;
let loadedKind = null;
const toolByName = new Map();

async function init() {
  const entryPath = process.argv[2];
  if (!entryPath) {
    sendIpc({ type: 'init_error', message: '缺少插件入口文件路径参数' });
    process.exit(1);
  }

  let mod;
  try {
    mod = await import(pathToFileURL(entryPath).href);
  } catch (err) {
    sendIpc({
      type: 'init_error',
      message: `加载插件模块失败：${err instanceof Error ? err.message : String(err)}`,
    });
    process.exit(1);
  }

  const candidate = mod?.default ?? mod;
  if (isValidToolPlugin(candidate)) {
    loadedPlugin = candidate;
    loadedKind = 'tool';
    const toolsSummary = [];
    for (const tool of candidate.tools) {
      const cleanName = tool.name.trim();
      toolByName.set(cleanName, tool);
      toolsSummary.push({
        name: cleanName,
        description: tool.description,
        readOnly: Boolean(tool.readOnly),
        parameters: normalizeParameters(tool.parameters),
      });
    }
    sendIpc({
      type: 'ready',
      kind: 'tool',
      tools: toolsSummary,
    });
    return;
  }

  if (isValidProviderPlugin(candidate)) {
    loadedPlugin = candidate;
    loadedKind = 'provider';
    sendIpc({
      type: 'ready',
      kind: 'provider',
      meta: candidate.meta,
      supportsAgentTurn: typeof candidate.streamAgentTurn === 'function',
    });
    return;
  }

  sendIpc({
    type: 'init_error',
    message:
      '插件默认导出不符合协议：tool 插件需导出 { kind: "tool", tools: [{ name, description, parameters, execute }] }；provider 插件需导出 { meta, testConnection, streamGenerate }',
  });
  process.exit(1);
}

process.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') {
    return;
  }

  if (msg.type === 'abort') {
    const controller = activeAborts.get(msg.requestId);
    if (controller) {
      controller.abort('aborted');
      activeAborts.delete(msg.requestId);
    }
    return;
  }

  if (msg.type === 'invoke_tool') {
    const { requestId, toolName, args, config, secrets } = msg;
    if (loadedKind !== 'tool') {
      sendIpc({
        type: 'tool_result',
        requestId,
        ok: false,
        summary: '当前插件不是 tool 类型',
        error: '当前插件不是 tool 类型',
      });
      return;
    }

    const tool = toolByName.get(toolName);
    if (!tool) {
      sendIpc({
        type: 'tool_result',
        requestId,
        ok: false,
        summary: `插件中未找到工具：${toolName}`,
        error: `插件中未找到工具：${toolName}`,
      });
      return;
    }

    const ac = new AbortController();
    activeAborts.set(requestId, ac);
    try {
      const mergedConfig = { ...(config ?? {}), ...(secrets ?? {}) };
      const rawRes = await tool.execute(args ?? {}, mergedConfig, {
        config: config ?? {},
        secrets: secrets ?? {},
        signal: ac.signal,
      });

      if (typeof rawRes === 'string') {
        sendIpc({
          type: 'tool_result',
          requestId,
          ok: true,
          summary: `工具 ${toolName} 执行完成`,
          output: rawRes,
        });
      } else if (rawRes && typeof rawRes === 'object') {
        const ok = rawRes.ok !== false;
        const output =
          typeof rawRes.output === 'string'
            ? rawRes.output
            : rawRes.output !== undefined
              ? JSON.stringify(rawRes.output, null, 2)
              : rawRes.error
                ? String(rawRes.error)
                : JSON.stringify(rawRes, null, 2);
        sendIpc({
          type: 'tool_result',
          requestId,
          ok,
          summary:
            typeof rawRes.summary === 'string' && rawRes.summary.trim()
              ? rawRes.summary
              : ok
                ? `工具 ${toolName} 执行成功`
                : `工具 ${toolName} 返回失败`,
          output,
          ...(rawRes.error ? { error: String(rawRes.error) } : {}),
        });
      } else {
        sendIpc({
          type: 'tool_result',
          requestId,
          ok: true,
          summary: `工具 ${toolName} 执行完成`,
          output: String(rawRes ?? ''),
        });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      sendIpc({
        type: 'tool_result',
        requestId,
        ok: false,
        summary: `工具 ${toolName} 抛出异常：${errMsg.slice(0, 100)}`,
        output: JSON.stringify({ ok: false, error: errMsg }),
        error: errMsg,
      });
    } finally {
      activeAborts.delete(requestId);
    }
    return;
  }

  if (msg.type === 'provider_test') {
    const { requestId, config } = msg;
    if (loadedKind !== 'provider' || !loadedPlugin) {
      sendIpc({
        type: 'provider_test_result',
        requestId,
        result: { ok: false, message: '当前插件不是 provider 类型', latencyMs: 0 },
      });
      return;
    }

    const ac = new AbortController();
    activeAborts.set(requestId, ac);
    const start = Date.now();
    try {
      const result = await loadedPlugin.testConnection(config ?? {}, ac.signal);
      sendIpc({
        type: 'provider_test_result',
        requestId,
        result: {
          ok: Boolean(result?.ok),
          message: String(result?.message ?? (result?.ok ? '连接成功' : '连接失败')),
          latencyMs: typeof result?.latencyMs === 'number' ? result.latencyMs : Date.now() - start,
        },
      });
    } catch (err) {
      sendIpc({
        type: 'provider_test_result',
        requestId,
        result: {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - start,
        },
      });
    } finally {
      activeAborts.delete(requestId);
    }
    return;
  }

  if (msg.type === 'provider_stream') {
    const { requestId, mode, payload } = msg;
    if (loadedKind !== 'provider' || !loadedPlugin) {
      sendIpc({
        type: 'stream_end',
        requestId,
        ok: false,
        code: 'INVALID_PLUGIN_KIND',
        error: '当前插件不是 provider 类型',
      });
      return;
    }

    const ac = new AbortController();
    activeAborts.set(requestId, ac);
    try {
      const generator =
        mode === 'agent' && typeof loadedPlugin.streamAgentTurn === 'function'
          ? loadedPlugin.streamAgentTurn({ ...payload, signal: ac.signal })
          : loadedPlugin.streamGenerate({ ...payload, signal: ac.signal });

      for await (const chunk of generator) {
        if (ac.signal.aborted) {
          break;
        }
        sendIpc({ type: 'stream_chunk', requestId, chunk });
      }
      sendIpc({ type: 'stream_end', requestId, ok: true });
    } catch (err) {
      sendIpc({
        type: 'stream_end',
        requestId,
        ok: false,
        code: err && typeof err === 'object' && typeof err.code === 'string' ? err.code : 'PLUGIN_STREAM_ERROR',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      activeAborts.delete(requestId);
    }
  }
});

process.on('disconnect', () => {
  process.exit(0);
});

init().catch((err) => {
  sendIpc({
    type: 'init_error',
    message: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
