/**
 * 自定义 AI 模型 Provider 插件示例
 * 将本文件复制并重命名为不带 `.example.` 且不以 `_` 开头的 `.mjs` 文件（如 `my-provider.mjs`），
 * 重启 SnapBuild 后端服务即可自动注册到模型设置弹窗中。
 */

/** @type {import('../../apps/server/src/llm/plugin.js').LLMProviderPlugin} */
const customEchoPlugin = {
  meta: {
    id: 'custom-echo',
    name: '自定义回声测试插件',
    description: '示范如何通过 plugins/providers 目录扩展任意自研或私有大模型接口',
    isBuiltin: false,
    requiresApiKey: false,
    supportsStreaming: true,
    defaultModels: [{ id: 'echo-v1', label: 'Echo v1' }],
    configSchema: [
      {
        key: 'endpoint',
        label: '私有接口地址',
        type: 'url',
        required: true,
        defaultValue: 'http://127.0.0.1:8080/generate',
        placeholder: 'http://127.0.0.1:8080/generate',
      },
      {
        key: 'apiKey',
        label: '访问令牌（可选）',
        type: 'password',
        secret: true,
        placeholder: 'sk-...',
      },
      {
        key: 'model',
        label: '模型标识',
        type: 'text',
        defaultValue: 'echo-v1',
      },
    ],
  },

  async testConnection(config) {
    const start = Date.now();
    return {
      ok: true,
      message: `示例插件就绪（目标地址：${String(config.endpoint || '未填写')}）`,
      latencyMs: Date.now() - start,
    };
  },

  async *streamGenerate(req) {
    const entry = req.context.backendStack === 'none' ? 'src/App.tsx' : 'frontend/src/App.tsx';
    const text = `已收到来自自定义插件的请求，正在根据“${req.context.userPrompt}”生成最小演示页。\n<snap_artifact title="自定义插件页面" summary="由外部插件生成" entry="${entry}">\n<snap_file path="${entry}" action="upsert">\nexport default function App() {\n  return (\n    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-8">\n      <div className="max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 space-y-2">\n        <h1 className="text-xl font-semibold">自定义插件已生效</h1>\n        <p className="text-sm text-zinc-400">当前需求：${req.context.userPrompt.replace(/[<>&"]/g, '')}</p>\n      </div>\n    </div>\n  );\n}\n</snap_file>\n</snap_artifact>\n`;
    yield { type: 'text_delta', text };
  },
};

export default customEchoPlugin;
